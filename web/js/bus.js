// bus.js — Modo Bus en el teléfono (datos).
//   - Cada llegada de bus: contratista, patente, hora y quién registró. Al cerrarla se anota cuántas personas bajaron.
//   - "Los que vienen seguido": quiénes vinieron los últimos días y con qué contratista, para que la lista del bus
//     muestre arriba a su gente de siempre. Se descarga con señal y queda guardada para usarla sin señal.
//   - Credencial: el QR impreso dice "ASIS:<código>"; el código viaja con la lista de personas.
// Todo funciona sin señal; los buses se envían solos igual que las asistencias.
import { CONFIG } from './config.js';
import { STORES, get, put, getAllByIndex, getMeta, setMeta } from './db.js';
import { SYNC } from './attendance.js';
import { fechaLocal, horaLocal, timestampLocal, generarUUID, compactar } from './utils.js';

export const ESTADO_BUS = { ABIERTO: 'ABIERTO', CERRADO: 'CERRADO' };
export const DIAS_FRECUENTES = 14;
const api = (ruta, opciones = {}) => fetch(CONFIG.apiBase + ruta, { credentials: 'include', cache: 'no-store', ...opciones });

/** "ASIS:K7M2QX9P" → "K7M2QX9P" (o null si el código leído no es una credencial). */
export function codigoDeCredencial(texto) {
  const m = /^\s*ASIS:([0-9A-HJKMNP-TV-Z]{8})\s*$/i.exec(String(texto || ''));
  return m ? m[1].toUpperCase() : null;
}

/** Registra la llegada de un bus. Resuelve cuando quedó guardado en el teléfono. */
export async function abrirBus({ empresa, contratista, etiqueta = '', usuario, dispositivoId }) {
  if (!empresa?.id) throw new Error('Elige la empresa.');
  if (!contratista?.id) throw new Error('Elige el contratista del bus.');
  if (!usuario) throw new Error('No hay sesión iniciada.');
  const ahora = new Date();
  const b = {
    id: generarUUID(), empresaId: empresa.id, empresaNombre: empresa.nombre,
    fecha: fechaLocal(ahora), horaLlegada: horaLocal(ahora), abiertoEn: timestampLocal(ahora), abiertoEnUTC: ahora.toISOString(),
    contratistaId: contratista.id, contratista: contratista.nombre, etiqueta: String(etiqueta || '').trim().toUpperCase().slice(0, 20),
    estado: ESTADO_BUS.ABIERTO, conteo: null, registrados: 0,
    registradoPorId: usuario.id, registradoPorNombre: usuario.nombre, registradoPorEmail: usuario.email || null,
    dispositivoId: dispositivoId || null, creadoSinConexion: !navigator.onLine,
    actualizadoEn: ahora.toISOString(), syncStatus: SYNC.PENDING,
  };
  await put(STORES.BUS, b);
  return b;
}

async function modificar(id, cambios) {
  const b = await get(STORES.BUS, id);
  if (!b) throw new Error('No se encontró el bus.');
  const n = { ...b, ...cambios, id: b.id, actualizadoEn: new Date().toISOString(), syncStatus: SYNC.PENDING };
  await put(STORES.BUS, n);
  return n;
}

/** Cierra el bus con el conteo de personas que bajaron y cuántas quedaron registradas. */
export async function cerrarBus(id, { conteo, registrados }) {
  if (!Number.isInteger(conteo) || conteo < 0 || conteo > 500) throw new Error('Escribe cuántas personas bajaron (0 a 500).');
  const ahora = new Date();
  return modificar(id, { estado: ESTADO_BUS.CERRADO, conteo, registrados: Math.max(0, registrados | 0), horaCierre: horaLocal(ahora), cerradoEn: timestampLocal(ahora) });
}

/** Corrige el contratista del bus (las marcas ya hechas conservan el que tenían: se corrigen en el panel). */
export const cambiarContratistaBus = (id, contratista) => modificar(id, { contratistaId: contratista.id, contratista: contratista.nombre });
export const cambiarEtiquetaBus = (id, etiqueta) => modificar(id, { etiqueta: String(etiqueta || '').trim().toUpperCase().slice(0, 20) });

/** Buses de una empresa en un día (en este teléfono), por hora de llegada. */
export async function busesDelDia(empresaId, fecha = fechaLocal()) {
  const l = await getAllByIndex(STORES.BUS, 'empresa_fecha', [empresaId, fecha]);
  return l.sort((a, b) => a.horaLlegada.localeCompare(b.horaLlegada));
}

/** El bus que sigue abierto hoy en este teléfono (el más reciente), o null. */
export async function busAbierto(empresaId, fecha = fechaLocal()) {
  return (await busesDelDia(empresaId, fecha)).filter(b => b.estado === ESTADO_BUS.ABIERTO).at(-1) || null;
}

export const busPorId = (id) => get(STORES.BUS, id);

/** Envía los buses pendientes. Un bus que cambió mientras se enviaba queda pendiente (va en el próximo envío). */
export async function enviarBuses() {
  if (!CONFIG.apiBase || !navigator.onLine) return { confirmados: 0, detenido: 'sin-conexion' };
  const pend = [...(await getAllByIndex(STORES.BUS, 'syncStatus', SYNC.PENDING)), ...(await getAllByIndex(STORES.BUS, 'syncStatus', SYNC.ERROR))];
  let confirmados = 0;
  for (let i = 0; i < pend.length; i += 50) {
    const lote = pend.slice(i, i + 50);
    let r;
    try {
      r = await api('/v2/buses/lote', { method: 'POST', headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ buses: lote.map(({ syncStatus, syncError, syncActualizadoEn, ...x }) => x) }) });
    } catch { return { confirmados, detenido: 'red' }; }
    if (r.status === 401 || r.status === 403) return { confirmados, detenido: 'sesion' };
    if (!r.ok) return { confirmados, detenido: 'servidor' };
    const d = await r.json().catch(() => ({}));
    const enviados = new Map(lote.map(x => [x.id, x.actualizadoEn]));
    for (const id of d.aceptados || []) {
      const x = await get(STORES.BUS, id);
      if (!x || x.actualizadoEn !== enviados.get(id)) continue; // cambió mientras se enviaba
      await put(STORES.BUS, { ...x, syncStatus: SYNC.SYNCED, syncError: null, syncActualizadoEn: new Date().toISOString() });
      confirmados++;
    }
    for (const rr of d.rechazados || []) {
      const x = await get(STORES.BUS, rr.id);
      if (x && x.actualizadoEn === enviados.get(rr.id)) await put(STORES.BUS, { ...x, syncStatus: SYNC.ERROR, syncError: rr.motivo || 'Rechazado' });
    }
  }
  return { confirmados, detenido: null };
}

/* ---------------- Los que vienen seguido ---------------- */
const claveFrecuentes = (empresaId) => `frecuentes.${empresaId}`;

/**
 * Descarga quiénes vinieron los últimos 14 días (con su último contratista). Con señal se actualiza como máximo
 * cada 20 minutos; sin señal se usa lo último descargado.
 */
export async function descargarFrecuentes(empresaId, { forzar = false } = {}) {
  const actual = await getMeta(claveFrecuentes(empresaId)).catch(() => null);
  if (!CONFIG.apiBase || !navigator.onLine || !empresaId) return actual || null;
  const hoy = fechaLocal();
  if (!forzar && actual?.hasta === hoy && Date.now() - (actual.descargadoEn || 0) < 20 * 60e3) return actual;
  const r = await api(`/v2/frecuentes?empresa=${encodeURIComponent(empresaId)}&dias=${DIAS_FRECUENTES}&hasta=${hoy}`).catch(() => null);
  if (!r?.ok) return actual || null;
  const d = await r.json().catch(() => null);
  if (!d?.personas) return actual || null;
  const v = { ...d, descargadoEn: Date.now() };
  await setMeta(claveFrecuentes(empresaId), v);
  return v;
}

/**
 * Mapa rutK (minúsculas, como en el teléfono) → { dias, ultimo, contratistaId }.
 * Une lo descargado con las marcas guardadas en este teléfono (así sirve aunque nunca haya habido señal).
 */
export async function leerFrecuentes(empresaId, hoy = fechaLocal()) {
  const mapa = new Map();
  const d = new Date(`${hoy}T12:00:00`); d.setDate(d.getDate() - (DIAS_FRECUENTES - 1));
  const desde = fechaLocal(d);
  const srv = await getMeta(claveFrecuentes(empresaId)).catch(() => null);
  const usarServidor = srv?.personas && srv.hasta >= desde;
  if (usarServidor) {
    for (const [k, dias, ultimo, contratistaId] of srv.personas) {
      if (ultimo < desde) continue;
      mapa.set(String(k).toLowerCase(), { dias, ultimo, contratistaId: contratistaId || '', vistos: new Set() });
    }
  }
  // Marcas locales: completan lo que el servidor aún no tiene (días posteriores a su descarga, o todo si no hay descarga)
  const locales = await getAllByIndex(STORES.ASIS, 'empresa_fecha', IDBKeyRange.bound([empresaId, desde], [empresaId, hoy])).catch(() => []);
  for (const a of locales) {
    if (a.anulada || !a.fecha) continue;
    if (usarServidor && a.fecha <= srv.hasta) continue; // el servidor ya las contó
    const k = a.rutK || compactar(a.rut);
    const x = mapa.get(k) || { dias: 0, ultimo: '', contratistaId: '', vistos: new Set() };
    if (!x.vistos.has(a.fecha)) { x.vistos.add(a.fecha); x.dias++; }
    if (a.fecha >= x.ultimo) { x.ultimo = a.fecha; x.contratistaId = a.contratistaId || x.contratistaId; }
    mapa.set(k, x);
  }
  for (const x of mapa.values()) delete x.vistos;
  return mapa;
}
