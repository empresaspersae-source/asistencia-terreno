// attendance.js — Lógica de asistencia: creación inmutable, control de duplicados, historial.
import { STORES, getAll, getAllByIndex, insertarAsistenciaUnica } from './db.js';
import { fechaLocal, horaLocal, timestampLocal, generarUUID, coincide, formatearFecha, compactar } from './utils.js';

export const SYNC = { PENDING: 'PENDING', SYNCED: 'SYNCED', ERROR: 'ERROR' };

/**
 * Crea UN registro nuevo e independiente de asistencia.
 * Copia (snapshot) los datos del trabajador y contratista TAL COMO ESTÁN AHORA.
 */
export async function pasarAsistencia({ trabajador, contratista, usuario, dispositivoId, empresa, metodo = 'MANUAL', busId = null }) {
  if (!trabajador) throw new Error('Falta el trabajador.');
  if (!empresa?.id) throw new Error('Elige la empresa para la que pasas asistencia.');
  if (trabajador.estado === 'BLOQUEADO') throw new Error(`${trabajador.nombre} está bloqueado: ${trabajador.motivoEstado || 'por administración'}. Habla con el administrador.`);
  if (trabajador.estado === 'FUSIONADA') throw new Error('Esta persona fue fusionada con otra ficha: búscala por su RUT correcto.');
  if (trabajador.activo === false) throw new Error('El trabajador está desactivado.');
  if (!usuario) throw new Error('Selecciona quién está pasando asistencia.');

  const ahora = new Date(); // un solo instante para fecha, hora y timestamp
  const registro = Object.freeze({
    id: generarUUID(),
    empresaId: empresa.id,          // la asistencia diaria es SIEMPRE para una empresa
    empresaNombre: empresa.nombre,
    trabajadorId: trabajador.id,
    rut: trabajador.rut,
    rutK: compactar(trabajador.rut),
    nombre: trabajador.nombre,
    contratistaId: contratista ? contratista.id : null,
    contratista: contratista ? contratista.nombre : 'Sin contratista',
    fecha: fechaLocal(ahora),
    hora: horaLocal(ahora),
    timestamp: timestampLocal(ahora),
    timestampUTC: ahora.toISOString(),
    estado: 'PRESENTE',
    metodo,                          // MANUAL | CARNET | QR | KIOSCO | CREDENCIAL
    busId: busId || null,            // Modo Bus: llegada (bus) en que se registró
    registradoPorId: usuario.id,
    registradoPorNombre: usuario.nombre,
    registradoPorEmail: usuario.email || null,
    syncStatus: SYNC.PENDING,       // siempre PENDING al crear (aún no existe servidor)
    sincronizado: false,
    dispositivoId: dispositivoId || null,
    creadoSinConexion: !navigator.onLine,
    esquema: 2,
  });

  // Copia mutable para IndexedDB (structured clone no requiere objeto congelado)
  return insertarAsistenciaUnica({ ...registro });
}

/** Asistencias de una empresa en una fecha (lista). */
export async function asistenciasDelDia(fecha, empresaId) {
  return (await getAllByIndex(STORES.ASIS, 'empresa_fecha', [empresaId, fecha])).filter(a => !a.anulada);
}

/** Otras empresas donde la persona ya está presente ese día (para la alerta de doble empresa). */
export async function presenteEnOtrasEmpresas(rut, fecha, empresaId) {
  const l = await getAllByIndex(STORES.ASIS, 'rut_fecha', [compactar(rut), fecha]);
  return l.filter(a => a.empresaId !== empresaId && !a.anulada);
}

/** Asistencias de una fecha, como Map trabajadorId -> registro. */
export async function asistenciasPorFecha(fecha = fechaLocal()) {
  const lista = await getAllByIndex(STORES.ASIS, 'fecha', fecha);
  return new Map(lista.map(r => [r.trabajadorId, r]));
}

/** Historial completo, más reciente primero. */
export async function obtenerHistorial() {
  const lista = await getAll(STORES.ASIS);
  return lista.sort((a, b) => (b.timestampUTC || b.timestamp).localeCompare(a.timestampUTC || a.timestamp));
}

export function filtrarHistorial(lista, f = {}) {
  return lista.filter(r =>
    (!f.empresa || (r.empresaId || 'SANTA_ANA') === f.empresa) &&
    (!f.fecha || r.fecha === f.fecha) &&
    (!f.contratista || r.contratista === f.contratista) &&
    (!f.usuario || r.registradoPorNombre === f.usuario) &&
    (!f.sync || r.syncStatus === f.sync) &&
    (!f.texto || [r.nombre, r.rut, r.contratista, r.registradoPorNombre, r.id, r.trabajadorId]
      .some(v => coincide(v, f.texto)))
  );
}

/** CSV con separador ";" y BOM, para abrir directo en Excel (configuración Chile). */
export function generarCSV(lista) {
  const cols = [
    ['ID asistencia', 'id'], ['Empresa', r => r.empresaNombre || r.empresaId || 'SANTA_ANA'], ['Fecha', r => formatearFecha(r.fecha)], ['Hora', 'hora'],
    ['Timestamp', 'timestamp'], ['ID trabajador', 'trabajadorId'], ['RUT', 'rut'], ['Nombre', 'nombre'],
    ['ID contratista', 'contratistaId'], ['Contratista', 'contratista'], ['Estado', 'estado'], ['Método', r => r.metodo || 'MANUAL'],
    ['ID registrado por', 'registradoPorId'], ['Registrado por', 'registradoPorNombre'], ['Correo', 'registradoPorEmail'],
    ['Estado sincronización', 'syncStatus'], ['Dispositivo', 'dispositivoId'],
  ];
  const celda = v => `"${String(v ?? '').replace(/"/g, '""')}"`;
  const filas = lista.map(r => cols.map(([, k]) => celda(typeof k === 'function' ? k(r) : r[k])).join(';'));
  return '\uFEFF' + [cols.map(([t]) => celda(t)).join(';'), ...filas].join('\r\n');
}
