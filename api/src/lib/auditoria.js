// auditoria.js — Fase 3: bitácora inmutable de TODO lo que pasa en el sistema.
//
// Tabla Auditoria:  PartitionKey = día en Chile (AAAA-MM-DD)   RowKey = fechaUTC_id
//   - Una partición por día: consultar un rango = leer solo esos días (nunca la tabla completa).
//   - Solo se agregan filas; nunca se modifican ni se borran (upsert idempotente con el mismo id).
//   - Cada evento guarda quién, qué, cuándo, desde qué dispositivo, y el valor anterior y el nuevo.
const crypto = require('node:crypto');
const { TableTransaction } = require('@azure/data-tables');
const { NOMBRES, tabla, listar, odata } = require('./tablas');

/** Tipos de evento (el panel los muestra con estas etiquetas). */
const TIPOS = {
  ASISTENCIA_REGISTRADA: 'Asistencia registrada',
  ASISTENCIA_RECHAZADA: 'Asistencia rechazada',
  ASISTENCIA_ANULADA: 'Asistencia anulada',
  ASISTENCIA_CONTRATISTA: 'Contratista de marca corregido',
  SINCRONIZACION: 'Sincronización',
  ERROR_SINCRONIZACION: 'Error de sincronización',
  PERSONA_CREADA: 'Persona creada',
  PERSONA_MODIFICADA: 'Persona modificada',
  PERSONA_ESTADO: 'Cambio de estado',
  PERSONA_FUSION: 'Fusión de personas',
  PERSONA_SEPARACION: 'Fusión deshecha',
  PERSONA_DISTINTAS: 'Marcadas como distintas',
  CONTRATISTA_CREADO: 'Contratista creado',
  CONTRATISTA_MODIFICADO: 'Contratista modificado',
  DOCUMENTO_SUBIDO: 'Documento subido',
  DOCUMENTO_VENCIMIENTO: 'Vencimiento de documento',
  INICIO_SESION: 'Inicio de sesión (teléfono)',
  CIERRE_SESION: 'Cierre de sesión (teléfono)',
  INICIO_SESION_PANEL: 'Inicio de sesión (panel)',
  CAMBIO_EMPRESA: 'Cambio de empresa',
  IMPORTACION: 'Importación',
  MIGRACION: 'Migración',
  RAPIDA_REGISTRADA: 'Asistencia rápida (sin identificar)',
  RAPIDA_IDENTIFICADA: 'Asistencia rápida identificada',
  RAPIDA_DESCARTADA: 'Asistencia rápida descartada',
  QR_RECHAZADO: 'QR: datos de cédula no coinciden',
  QR_REINICIADO: 'QR: cédula reiniciada',
  BUS_CERRADO: 'Bus cerrado (conteo)',
  CREDENCIALES_EMITIDAS: 'Credenciales emitidas',
  CREDENCIAL_REEMITIDA: 'Credencial reemitida',
};
/** Eventos que puede enviar un teléfono (los demás los genera el servidor). */
const TIPOS_TELEFONO = new Set(['INICIO_SESION', 'CIERRE_SESION', 'CAMBIO_EMPRESA', 'ERROR_SINCRONIZACION']);

const ZONA = new Intl.DateTimeFormat('en-CA', { timeZone: 'America/Santiago', year: 'numeric', month: '2-digit', day: '2-digit' });
const diaChile = (d) => ZONA.format(d);
const json = (v) => {
  if (v === undefined || v === null) return '';
  const s = JSON.stringify(v);
  return s.length > 30000 ? s.slice(0, 30000) : s;
};
const corto = (v, n) => String(v ?? '').slice(0, n);

/**
 * Registra uno o varios eventos. Nunca hace fallar la operación principal: si la bitácora falla,
 * se informa en el log del servidor y la operación sigue.
 * evento: { tipo, usuario: {id, nombre, email}, dispositivoId, empresaId, entidad, entidadId, rut, resumen, antes, despues, origen, id?, fecha? }
 */
async function auditar(eventos, contexto) {
  const lista = (Array.isArray(eventos) ? eventos : [eventos]).filter(Boolean);
  if (!lista.length) return 0;
  try {
    const t = await tabla(NOMBRES.AUD);
    const porDia = new Map();
    for (const ev of lista) {
      const cuando = ev.fecha ? new Date(ev.fecha) : new Date();
      const f = Number.isFinite(cuando.getTime()) ? cuando : new Date();
      const id = ev.id || crypto.randomUUID();
      const e = {
        partitionKey: diaChile(f), rowKey: `${f.toISOString()}_${id}`,
        tipo: corto(ev.tipo, 40), fechaUtc: f.toISOString(),
        usuarioId: corto(ev.usuario?.id, 100), usuarioNombre: corto(ev.usuario?.nombre, 200), usuarioEmail: corto(ev.usuario?.email, 200),
        conSesion: !!ev.usuario?.conSesion,
        dispositivoId: corto(ev.dispositivoId, 64), empresaId: corto(ev.empresaId, 40), origen: corto(ev.origen || 'servidor', 20),
        entidad: corto(ev.entidad, 30), entidadId: corto(ev.entidadId, 100), rut: corto(ev.rut, 20),
        resumen: corto(ev.resumen, 1000), antes: json(ev.antes), despues: json(ev.despues),
      };
      if (!porDia.has(e.partitionKey)) porDia.set(e.partitionKey, new Map());
      porDia.get(e.partitionKey).set(e.rowKey, e); // mismo id repetido en el lote → una sola fila (una transacción no admite duplicados)
    }
    for (const [, mapa] of porDia) {
      const filas = [...mapa.values()];
      for (let i = 0; i < filas.length; i += 100) { // una transacción = misma partición, hasta 100 filas
        const tx = new TableTransaction();
        filas.slice(i, i + 100).forEach(f => tx.upsertEntity(f, 'Replace'));
        await t.submitTransaction(tx.actions);
      }
    }
    return lista.length;
  } catch (err) {
    (contexto?.error || console.error)('auditoria: no se pudo registrar', err.message);
    return 0;
  }
}

/** Quién hizo algo, a partir del perfil (y del nombre que mandó el teléfono si no hay sesión). */
function quien(perfil, nombreTelefono) {
  const u = perfil?.usuario || {};
  const conSesion = !!perfil?.conSesion;
  return { id: u.id || 'sin-sesion', nombre: conSesion ? (u.email || u.nombre || u.id) : (nombreTelefono || 'Sin sesión'), email: conSesion ? (u.email || '') : '', conSesion };
}

function diasEntre(desde, hasta) {
  const out = [];
  for (let d = new Date(`${desde}T12:00:00Z`); d <= new Date(`${hasta}T12:00:00Z`); d.setUTCDate(d.getUTCDate() + 1)) out.push(d.toISOString().slice(0, 10));
  return out;
}
const norm = (s) => String(s || '').normalize('NFD').replace(/[̀-ͯ]/g, '').toLowerCase();

/** Consulta la bitácora por rango de días (máx. 92) con filtros. Devuelve lo más reciente primero. */
async function consultar({ desde, hasta, tipo, usuario, texto, empresa, limite = 5000 } = {}) {
  const t = await tabla(NOMBRES.AUD);
  const dias = diasEntre(desde, hasta);
  const filas = (await Promise.all(dias.map(d => listar(t, odata`PartitionKey eq ${d}`)))).flat();
  const u = norm(usuario), q = norm(texto), qRut = String(texto || '').replace(/[^0-9kK]/g, '').toUpperCase();
  const out = filas.filter(e =>
    (!tipo || e.tipo === tipo) && (!empresa || e.empresaId === empresa) &&
    (!u || norm(`${e.usuarioNombre} ${e.usuarioEmail}`).includes(u)) &&
    (!q || norm(`${e.resumen} ${e.entidadId} ${e.dispositivoId}`).includes(q) || (qRut.length >= 4 && String(e.rut || '').includes(qRut))))
    .sort((a, b) => b.rowKey.localeCompare(a.rowKey));
  const parse = (s) => { if (!s) return null; try { return JSON.parse(s); } catch { return s; } };
  return {
    total: out.length, truncado: out.length > limite,
    eventos: out.slice(0, limite).map(e => ({
      id: e.rowKey, fecha: e.fechaUtc, dia: e.partitionKey, tipo: e.tipo, usuarioNombre: e.usuarioNombre, usuarioEmail: e.usuarioEmail,
      conSesion: e.conSesion, dispositivoId: e.dispositivoId, empresaId: e.empresaId, origen: e.origen, entidad: e.entidad,
      entidadId: e.entidadId, rut: e.rut, resumen: e.resumen, antes: parse(e.antes), despues: parse(e.despues),
    })),
  };
}

module.exports = { TIPOS, TIPOS_TELEFONO, auditar, consultar, quien, diaChile };
