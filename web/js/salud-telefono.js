// salud-telefono.js — Fase 3 en el teléfono:
//   - Eventos para la bitácora central (inicio/cierre de sesión, cambio de empresa, errores de envío), guardados
//     primero en el teléfono y enviados cuando hay señal.
//   - Marcas del día hechas en OTROS teléfonos: se descargan para no volver a marcar a la misma persona.
//   - Estado del teléfono (pendientes, almacenamiento, último envío) informado al panel.
//   - Uso del almacenamiento local y limpieza segura de fotos ya enviadas.
import { CONFIG } from './config.js';
import { STORES, getAll, put, get, getAllByIndex, eliminar, openDB, countByIndex, insertarAsistenciaUnica, marcarAsistenciaAnulada } from './db.js';
import { SYNC } from './attendance.js';
import { compactar, generarUUID, fechaLocal } from './utils.js';

const VERSION = CONFIG.version || '3.2.0';
const api = (ruta, opciones = {}) => fetch(CONFIG.apiBase + ruta, { credentials: 'include', cache: 'no-store', ...opciones });
const conServidor = () => Boolean(CONFIG.apiBase);

/* ---------------- Eventos para la bitácora ---------------- */
export async function registrarEvento(tipo, { detalle = '', datos, usuarioNombre = '', dispositivoId = '', empresaId = '' } = {}) {
  try {
    await put(STORES.EVT, { id: generarUUID(), tipo, fecha: new Date().toISOString(), detalle, datos, usuarioNombre, dispositivoId, empresaId, syncStatus: SYNC.PENDING });
  } catch (e) { console.warn('No se pudo registrar el evento', e); }
}

/** Envía los eventos pendientes. Los ya enviados se borran del teléfono a los 7 días (quedan en Azure). */
export async function enviarEventos() {
  if (!conServidor() || !navigator.onLine) return { enviados: 0 };
  const pendientes = await getAllByIndex(STORES.EVT, 'syncStatus', SYNC.PENDING);
  let enviados = 0;
  for (let i = 0; i < pendientes.length; i += 100) {
    const lote = pendientes.slice(i, i + 100);
    const r = await api('/v2/eventos/lote', { method: 'POST', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ eventos: lote.map(({ syncStatus, ...e }) => e) }) }).catch(() => null);
    if (!r?.ok) break;
    const { aceptados = [], rechazados = [] } = await r.json().catch(() => ({}));
    for (const id of [...aceptados, ...rechazados.map(x => x.id)]) { // un rechazado no se reintenta para siempre
      const e = lote.find(x => x.id === id); if (e) await put(STORES.EVT, { ...e, syncStatus: SYNC.SYNCED, enviadoEn: new Date().toISOString() });
    }
    enviados += aceptados.length;
  }
  const limite = Date.now() - 7 * 864e5;
  for (const e of await getAllByIndex(STORES.EVT, 'syncStatus', SYNC.SYNCED)) if (Date.parse(e.enviadoEn || e.fecha) < limite) await eliminar(STORES.EVT, e.id);
  return { enviados };
}

/* ---------------- Marcas del día de otros teléfonos ---------------- */
/**
 * Trae las marcas de HOY de la empresa activa y guarda en el teléfono las que no tenga (como ya enviadas, de solo
 * lectura). Así la lista muestra presentes a quienes marcó otro teléfono y no se puede marcar dos veces.
 * También aplica las anulaciones hechas en el panel. Nunca modifica una marca propia pendiente.
 */
export async function descargarMarcasDelDia(empresaId, fecha = fechaLocal()) {
  if (!conServidor() || !navigator.onLine || !empresaId) return { nuevas: 0, anuladas: 0 };
  const r = await api(`/v2/asistencias?empresa=${encodeURIComponent(empresaId)}&desde=${fecha}&hasta=${fecha}&formato=tabla`).catch(() => null);
  if (!r?.ok) return { nuevas: 0, anuladas: 0, error: true };
  const t = await r.json();
  const filas = t.filas.map(f => Object.fromEntries(t.columnas.map((c, i) => [c, f[i]])));
  const locales = await getAllByIndex(STORES.ASIS, 'empresa_fecha', [empresaId, fecha]);
  const porId = new Map(locales.map(a => [a.id, a]));
  let nuevas = 0, anuladas = 0;
  for (const a of filas) {
    const local = porId.get(a.id);
    if (a.anulada) {
      if (local && !local.anulada) {
        await marcarAsistenciaAnulada(local.id, { motivo: a.anuladaMotivo || '', porNombre: a.anuladaPorNombre || '', en: a.anuladaEn || '' });
        anuladas++;
      }
      continue;
    }
    if (local) continue;
    const rutK = compactar(a.rut);
    if (locales.some(x => x.rutK === rutK && !x.anulada)) continue; // ya hay una marca de esa persona en este teléfono
    // Misma regla que una marca propia: una sola por persona, día y empresa (y nunca sobrescribe)
    const r = await insertarAsistenciaUnica({
      id: a.id, empresaId, rutK, rut: a.rut, nombre: a.nombre, trabajadorId: a.trabajadorId, contratistaId: a.contratistaId, contratista: a.contratista,
      fecha, hora: a.hora, timestamp: a.timestamp, estado: 'PRESENTE', metodo: a.metodo, registradoPorNombre: a.registradoPorNombre,
      registradoPorEmail: a.registradoPorEmail, dispositivoId: a.dispositivoId, creadoSinConexion: !!a.creadoSinConexion,
      syncStatus: SYNC.SYNCED, origenRemoto: true, esquema: 2, busId: a.busId || null,
    });
    if (r?.ok) nuevas++;
  }
  return { nuevas, anuladas };
}

/* ---------------- Almacenamiento del teléfono ---------------- */
export async function estadoAlmacenamiento() {
  const est = navigator.storage?.estimate ? await navigator.storage.estimate().catch(() => null) : null;
  const persistente = navigator.storage?.persisted ? await navigator.storage.persisted().catch(() => false) : false;
  const docs = await getAll(STORES.DOCS);
  let fotos = 0, fotosBytes = 0, fotosEnviadas = 0, fotosEnviadasBytes = 0;
  for (const d of docs) {
    if (!d.blob) continue;
    fotos++; fotosBytes += d.blob.size || 0;
    if (d.syncStatus === SYNC.SYNCED) { fotosEnviadas++; fotosEnviadasBytes += d.blob.size || 0; }
  }
  for (const r of await getAll(STORES.RAP)) { // fotos de asistencias rápidas
    if (!r.blob) continue;
    fotos++; fotosBytes += r.blob.size || 0;
    if (r.fotoSync === SYNC.SYNCED && r.estado !== 'PENDIENTE') { fotosEnviadas++; fotosEnviadasBytes += r.blob.size || 0; }
  }
  const db = await openDB();
  const contar = (s) => new Promise(res => { const q = db.transaction(s).objectStore(s).count(); q.onsuccess = () => res(q.result); q.onerror = () => res(0); });
  const [asistencias, personas, contratistas] = await Promise.all([contar(STORES.ASIS), contar(STORES.TRAB), contar(STORES.CONT)]);
  const usado = est?.usage || 0, cuota = est?.quota || 0;
  const pct = cuota ? usado / cuota : 0;
  return { usado, cuota, pct, nivel: pct >= 0.9 ? 'critico' : pct >= 0.7 ? 'alto' : 'ok', persistente, fotos, fotosBytes, fotosEnviadas, fotosEnviadasBytes,
    asistencias, personas, contratistas, registros: asistencias + personas + contratistas };
}

/** Libera las fotos COMPLETAS que ya están en Azure (se conserva la miniatura). Nunca toca una foto sin enviar. */
export async function liberarFotosEnviadas() {
  let liberadas = 0, bytes = 0;
  for (const d of await getAllByIndex(STORES.DOCS, 'syncStatus', SYNC.SYNCED)) {
    if (!d.blob) continue;
    bytes += d.blob.size || 0;
    await put(STORES.DOCS, { ...d, blob: null, archivoEnDispositivo: false });
    liberadas++;
  }
  // Asistencias rápidas: solo las ya resueltas y con la foto en Azure (una sin identificar conserva su foto)
  for (const r of await getAllByIndex(STORES.RAP, 'fotoSync', SYNC.SYNCED)) {
    if (!r.blob || r.estado === 'PENDIENTE') continue;
    bytes += r.blob.size || 0;
    await put(STORES.RAP, { ...r, blob: null });
    liberadas++;
  }
  return { liberadas, bytes };
}

/** Lista de lo que espera envío (cola visible). */
export async function colaPendiente() {
  const de = async (store, tipo, nombre) => [
    ...(await getAllByIndex(store, 'syncStatus', SYNC.PENDING)), ...(await getAllByIndex(store, 'syncStatus', SYNC.ERROR)),
  ].map(x => ({ tipo, id: x.id, nombre: nombre(x), estado: x.syncStatus, error: x.syncError || '', fecha: x.timestamp || x.creadoEn || x.tomadoEn || '' }));
  return [
    ...(await de(STORES.ASIS, 'Asistencia', a => `${a.nombre} · ${a.fecha} ${String(a.hora || '').slice(0, 5)}`)),
    ...(await de(STORES.TRAB, 'Persona', p => `${p.nombre} (${p.rut})`)),
    ...(await de(STORES.CONT, 'Contratista', c => c.nombre)),
    ...(await de(STORES.DOCS, 'Foto', d => `${d.tipo} de ${d.trabajadorId}`)),
    ...(await de(STORES.RAP, 'Asistencia rápida', r => `${r.estado === 'IDENTIFICADA' ? `${r.nombre} (identificada)` : 'Sin identificar'} · ${r.contratista} · ${r.fecha} ${String(r.hora || '').slice(0, 5)}`)),
    ...(await getAllByIndex(STORES.RAP, 'fotoSync', SYNC.PENDING)).map(r => ({ tipo: 'Foto rápida', id: r.id + '-f', nombre: `${r.contratista} · ${r.fecha} ${String(r.hora || '').slice(0, 5)}`, estado: SYNC.PENDING, error: '', fecha: r.timestamp })),
  ].sort((a, b) => String(a.fecha).localeCompare(String(b.fecha)));
}

/** Informa al servidor el estado de este teléfono (como máximo una vez por minuto). */
let ultimoReporte = 0;
export async function reportarEstado({ dispositivoId, usuarioNombre, empresaId, pendientes, ultimoEnvio }, { forzar = false } = {}) {
  if (!conServidor() || !navigator.onLine || !dispositivoId) return;
  if (!forzar && Date.now() - ultimoReporte < 60000) return;
  ultimoReporte = Date.now();
  const a = await estadoAlmacenamiento().catch(() => null);
  await api('/v2/dispositivos/estado', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({
    dispositivoId, usuarioNombre, empresaId, version: VERSION, pendientes,
    ultimoEnvio: ultimoEnvio?.cuando ? new Date(ultimoEnvio.cuando).toISOString() : '',
    ultimoEnvioOk: ultimoEnvio?.ok ? new Date(ultimoEnvio.ok).toISOString() : '', ultimoMotivo: ultimoEnvio?.motivo || '',
    almacenamiento: a ? { usado: a.usado, cuota: a.cuota, persistente: a.persistente } : {},
    fotosLocales: a?.fotos || 0, fotosLocalesBytes: a?.fotosBytes || 0, registrosLocales: a?.registros || 0,
    navegador: navigator.userAgent,
  }) }).catch(() => {});
}

export const formatoBytes = (b) => b >= 1e9 ? `${(b / 1e9).toFixed(1).replace('.', ',')} GB` : b >= 1e6 ? `${(b / 1e6).toFixed(1).replace('.', ',')} MB` : `${Math.round(b / 1e3)} KB`;
export { VERSION, countByIndex, get };
