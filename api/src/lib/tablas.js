// tablas.js — Acceso a Azure Table Storage y Blob Storage (ambos en la misma cuenta de almacenamiento).
//
// Diseño de tablas (claves elegidas para que la propia base impida duplicados):
//   Contratistas   PartitionKey 'C'       RowKey = id del contratista
//   Trabajadores   PartitionKey 'T'       RowKey = id del trabajador
//   TrabajadoresRut PartitionKey 'R'      RowKey = RUT sin puntos (ej 123456785) → trabajadorId   (RUT único)
//   Asistencias    PartitionKey = fecha   RowKey = id principal del trabajador   (1 por persona y día)
//   Documentos     PartitionKey = trabajadorId  RowKey = id del documento
//   (Fase 1: ver NOMBRES más abajo para Empresas, Usuarios, Personas, AsistenciasV2 y AsistenciaPersona)
const { TableClient, TableServiceClient, odata } = require('@azure/data-tables');
const { BlobServiceClient } = require('@azure/storage-blob');

const NOMBRES = {
  // Fase 0 (se conservan, solo lectura para la migración)
  TRAB: 'Trabajadores', RUT: 'TrabajadoresRut', ASIS: 'Asistencias',
  // Compartidas
  CONT: 'Contratistas', DOCS: 'Documentos',
  // Fase 1: multiempresa
  EMP: 'Empresas',              // PK 'EMPRESA'  RK empresaId
  USR: 'Usuarios',              // PK 'USUARIO'  RK email
  PER: 'Personas',              // PK 'P'        RK RUT sin puntos (12345678K)
  HPER: 'HistorialPersona',     // PK RUT        RK AAAAMMDDhhmmssSSS_uuid
  ASIS2: 'AsistenciasV2',       // PK empresa_AAAAMM  RK AAAA-MM-DD_RUT   (1 por persona, día y empresa)
  APER: 'AsistenciaPersona',    // PK RUT        RK AAAA-MM-DD_empresa  (índice inverso)
  // Fase 3: auditoría y salud
  AUD: 'Auditoria',             // PK día en Chile AAAA-MM-DD   RK fechaUTC_id  (solo se agregan filas)
  DISP: 'Dispositivos',         // PK 'D'        RK dispositivoId  (último estado informado por cada teléfono)
  // Asistencia rápida (foto + contratista, se identifica después)
  RAP: 'AsistenciasRapidas',    // PK empresa_AAAAMM  RK AAAA-MM-DD_id
  // QR de autoservicio: qué celular marcó a quién cada día (alerta "mismo celular")
  QRC: 'QrCelulares',           // PK AAAA-MM-DD  RK dispositivo_rutK
  // Modo Bus: cada llegada de bus (contratista, hora, quién registró) y cuántas personas bajaron
  BUS: 'Buses',                 // PK empresa_AAAAMM  RK AAAA-MM-DD_id
  // Credencial personal con QR: el código es único (la clave lo garantiza) y las reemplazadas quedan revocadas
  CRED: 'Credenciales',         // PK 'K'        RK código (8 caracteres) → rutK
};

function cadena() {
  const cs = process.env.STORAGE_CONNECTION_STRING;
  if (!cs) throw new Error('Falta STORAGE_CONNECTION_STRING en la configuración de la aplicación.');
  return cs;
}
const opciones = () => (/127\.0\.0\.1|localhost|UseDevelopmentStorage/.test(cadena()) ? { allowInsecureConnection: true } : {});

const clientes = new Map();
let listas = null;

/** Crea las tablas si no existen (una sola vez por instancia). */
async function asegurarTablas() {
  if (!listas) {
    const svc = TableServiceClient.fromConnectionString(cadena(), opciones());
    listas = Promise.all(Object.values(NOMBRES).map(n => svc.createTable(n).catch(e => {
      if (e.statusCode !== 409) throw e;
    }))).catch(e => { listas = null; throw e; });
  }
  return listas;
}

async function tabla(nombre) {
  await asegurarTablas();
  if (!clientes.has(nombre)) clientes.set(nombre, TableClient.fromConnectionString(cadena(), nombre, opciones()));
  return clientes.get(nombre);
}

/** Lee una entidad o null si no existe. */
async function leer(t, pk, rk) {
  try { return await t.getEntity(pk, rk); } catch (e) { if (e.statusCode === 404) return null; throw e; }
}

/** Inserta solo si no existe. Devuelve true si la insertó, false si ya existía (409). */
async function insertarSiNoExiste(t, entidad) {
  try { await t.createEntity(entidad); return true; } catch (e) { if (e.statusCode === 409) return false; throw e; }
}

async function listar(t, filtro, campos) {
  const out = [];
  const queryOptions = {};
  if (filtro) queryOptions.filter = filtro;
  if (campos) queryOptions.select = campos; // solo esas columnas (más rápido en listados grandes)
  for await (const e of t.listEntities(filtro || campos ? { queryOptions } : undefined)) out.push(e);
  return out;
}

let contenedor = null;
function blobs() {
  if (!contenedor) {
    contenedor = BlobServiceClient.fromConnectionString(cadena()).getContainerClient(process.env.BLOB_CONTAINER || 'documentos-trabajadores');
  }
  return contenedor;
}

/** Caracteres no permitidos en PartitionKey/RowKey de Table Storage. */
const claveValida = (s) => typeof s === 'string' && s.length > 0 && s.length <= 64 && !/[\/\\#?\u0000-\u001f\u007f-\u009f]/.test(s);

/** Fuerza a recrear tablas en el próximo uso (solo pruebas). */
function _reiniciar() { listas = null; clientes.clear(); contenedor = null; }

module.exports = { NOMBRES, tabla, leer, insertarSiNoExiste, listar, blobs, claveValida, odata, asegurarTablas, _reiniciar };
