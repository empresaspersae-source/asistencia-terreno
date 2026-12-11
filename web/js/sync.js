// sync.js — Estado de conexión y sincronización con la base central (Azure).
// Mientras SYNC_CONFIG.apiBase sea null, NO se envía nada: todo queda PENDING
// y seguro en IndexedDB. Ver INTEGRACION_AZURE.md para el contrato del servidor.
import { STORES, getAllByIndex, countByIndex, actualizarEstadoSync } from './db.js';
import { SYNC } from './attendance.js';
import { obtenerToken } from './auth.js';
import { CONFIG } from './config.js';
import { liberarEspacio } from './documentos.js';
import { guardarTrabajadoresDescargados } from './trabajadores.js';
import { guardarContratistasDescargados } from './contratistas.js';
import { guardarEmpresasDescargadas } from './empresas.js';
import { enviarRapidas } from './rapidas.js';
import { enviarBuses } from './bus.js';

export const SYNC_CONFIG = {
  apiBase: CONFIG.apiBase, // se define en js/config.js
  rutas: {
    // Fase 1: rutas multiempresa (las anteriores siguen existiendo en el servidor para teléfonos sin actualizar)
    contratistas: '/v2/contratistas/lote',
    trabajadores: '/v2/personas/lote',
    asistencias: '/v2/asistencias/lote',
    documentos: '/documentos', // una foto por petición (multipart/form-data)
  },
  tamanoLote: 50,
  timeoutMs: 15000,
  timeoutFotoMs: 90000,
};

export const backendConfigurado = () => Boolean(SYNC_CONFIG.apiBase);

/** Registros aún no confirmados por el servidor: asistencias + trabajadores nuevos o modificados. */
export async function contarPendientes() {
  const c = (store, st) => countByIndex(store, 'syncStatus', st);
  const [a1, a2, t1, t2, c1, c2, d1, d2, r1, r2, f1, b1, b2] = await Promise.all([
    c(STORES.ASIS, SYNC.PENDING), c(STORES.ASIS, SYNC.ERROR),
    c(STORES.TRAB, SYNC.PENDING), c(STORES.TRAB, SYNC.ERROR),
    c(STORES.CONT, SYNC.PENDING), c(STORES.CONT, SYNC.ERROR),
    c(STORES.DOCS, SYNC.PENDING), c(STORES.DOCS, SYNC.ERROR),
    c(STORES.RAP, SYNC.PENDING), c(STORES.RAP, SYNC.ERROR), countByIndex(STORES.RAP, 'fotoSync', SYNC.PENDING),
    c(STORES.BUS, SYNC.PENDING), c(STORES.BUS, SYNC.ERROR),
  ]);
  // rapidas: asistencias rápidas (o su identificación) aún no enviadas; sus fotos cuentan como fotos · buses: llegadas del Modo Bus
  const r = { asistencias: a1 + a2, trabajadores: t1 + t2, contratistas: c1 + c2, documentos: d1 + d2 + f1, rapidas: r1 + r2, buses: b1 + b2 };
  // asistenciasConError: el servidor las rechazó (ej. "ya registrado ese día por otro dispositivo"); se reintentan igual
  return { ...r, asistenciasConError: a2, total: r.asistencias + r.trabajadores + r.contratistas + r.documentos + r.rapidas + r.buses };
}

export function iniciarMonitorConexion(callback) {
  window.addEventListener('online', () => callback(navigator.onLine, true));
  window.addEventListener('offline', () => callback(navigator.onLine, true));
  callback(navigator.onLine, false);
}

let sincronizando = false;

/**
 * 1. Hay conexión y servidor configurado.
 * 2. Primero contratistas, luego trabajadores nuevos/modificados (las asistencias los referencian).
 * 3. Luego las asistencias PENDING/ERROR, por lotes.
 * 4. El servidor hace INSERT idempotente por `id` (UUID): si ya existe, lo acepta sin duplicar.
 * 5. Responde { aceptados: [ids], rechazados: [{ id, motivo }] }. Solo los aceptados pasan a SYNCED.
 * Un fallo de red o sesión vencida deja todo PENDING; jamás se borra nada.
 */
export async function sincronizarPendientes() {
  if (!backendConfigurado()) return { enviados: 0, motivo: 'sin-servidor' };
  if (!navigator.onLine) return { enviados: 0, motivo: 'sin-conexion' };
  if (sincronizando) return { enviados: 0, motivo: 'en-curso' };
  sincronizando = true;

  const ejecutar = async () => {
    const token = await obtenerToken();
    // Orden obligatorio: contratistas → trabajadores → asistencias (cada uno referencia al anterior)
    const c = await enviarStore(STORES.CONT, SYNC_CONFIG.rutas.contratistas, 'contratistas', token);
    if (c.detenido) return { enviados: c.confirmados, motivo: c.detenido };
    const t = await enviarStore(STORES.TRAB, SYNC_CONFIG.rutas.trabajadores, 'personas', token);
    if (t.detenido) return { enviados: c.confirmados + t.confirmados, motivo: t.detenido };
    const a = await enviarStore(STORES.ASIS, SYNC_CONFIG.rutas.asistencias, 'registros', token);
    if (a.detenido) return { enviados: c.confirmados + t.confirmados + a.confirmados, motivo: a.detenido };
    // Asistencias rápidas (foto + contratista) y su identificación; su foto va junto a ellas
    const r = await enviarRapidas();
    if (r.detenido && r.detenido !== 'sin-conexion') return { enviados: c.confirmados + t.confirmados + a.confirmados + r.confirmados, motivo: r.detenido };
    // Modo Bus: llegadas de bus y su conteo (después de las marcas, que son lo más importante)
    const b = await enviarBuses();
    const base = c.confirmados + t.confirmados + a.confirmados + r.confirmados + b.confirmados;
    if (b.detenido && b.detenido !== 'sin-conexion') return { enviados: base, motivo: b.detenido };
    // Las fotos van al final: son lo más pesado y no deben atrasar las asistencias
    const d = await enviarDocumentos(token);
    await liberarEspacio();
    return { enviados: base + d.confirmados, motivo: d.detenido || null };
  };

  try {
    if (navigator.locks) return await navigator.locks.request('sync-asistencias', ejecutar);
    return await ejecutar();
  } finally { sincronizando = false; }
}

async function enviarStore(store, ruta, clave, token) {
  const pendientes = [
    ...(await getAllByIndex(store, 'syncStatus', SYNC.PENDING)),
    ...(await getAllByIndex(store, 'syncStatus', SYNC.ERROR)),
  ];
  let confirmados = 0;
  for (let i = 0; i < pendientes.length; i += SYNC_CONFIG.tamanoLote) {
    const lote = pendientes.slice(i, i + SYNC_CONFIG.tamanoLote);
    const ctrl = new AbortController();
    const timer = setTimeout(() => ctrl.abort(), SYNC_CONFIG.timeoutMs);
    let resp;
    try {
      resp = await fetch(SYNC_CONFIG.apiBase + ruta, {
        method: 'POST',
        credentials: 'include',
        headers: { 'Content-Type': 'application/json', ...(token ? { Authorization: `Bearer ${token}` } : {}) },
        body: JSON.stringify({ [clave]: lote }),
        signal: ctrl.signal,
      });
    } catch {
      return { confirmados, detenido: 'red' };
    } finally { clearTimeout(timer); }
    if (resp.status === 401 || resp.status === 403) return { confirmados, detenido: 'sesion' };
    if (!resp.ok) return { confirmados, detenido: 'servidor' };
    const data = await resp.json().catch(() => ({}));
    const alertas = new Map((data.alertas || []).map(a => [a.id, a.motivo]));
    for (const id of data.aceptados || []) {
      await actualizarEstadoSync(id, SYNC.SYNCED, { syncError: null, ...(alertas.has(id) ? { syncAlerta: alertas.get(id) } : {}) }, store);
      confirmados++;
    }
    for (const r of data.rechazados || []) await actualizarEstadoSync(r.id, SYNC.ERROR, { syncError: r.motivo || 'Rechazado por el servidor' }, store);
  }
  return { confirmados, detenido: null };
}

/** Envía cada foto por separado (multipart): datos en "metadatos" (JSON) y la imagen en "archivo". */
async function enviarDocumentos(token) {
  const pendientes = [
    ...(await getAllByIndex(STORES.DOCS, 'syncStatus', SYNC.PENDING)),
    ...(await getAllByIndex(STORES.DOCS, 'syncStatus', SYNC.ERROR)),
  ];
  let confirmados = 0;
  for (const doc of pendientes) {
    if (!doc.blob) { await actualizarEstadoSync(doc.id, SYNC.ERROR, { syncError: 'La imagen no está en el dispositivo' }, STORES.DOCS); continue; }
    const { blob, miniatura, ...metadatos } = doc;
    const form = new FormData();
    form.append('metadatos', JSON.stringify(metadatos));
    form.append('archivo', blob, `${doc.id}.jpg`);
    const ctrl = new AbortController();
    const timer = setTimeout(() => ctrl.abort(), SYNC_CONFIG.timeoutFotoMs);
    let resp;
    try {
      resp = await fetch(SYNC_CONFIG.apiBase + SYNC_CONFIG.rutas.documentos, {
        method: 'POST', credentials: 'include', body: form, signal: ctrl.signal,
        headers: token ? { Authorization: `Bearer ${token}` } : {},
      });
    } catch {
      return { confirmados, detenido: 'red' };
    } finally { clearTimeout(timer); }
    if (resp.status === 401 || resp.status === 403) return { confirmados, detenido: 'sesion' };
    if (resp.ok || resp.status === 409) { // 409 = ya existía con ese id: se considera recibido
      await actualizarEstadoSync(doc.id, SYNC.SYNCED, { syncError: null }, STORES.DOCS);
      confirmados++;
    } else if (resp.status >= 400 && resp.status < 500) {
      const motivo = (await resp.json().catch(() => ({}))).motivo || `Rechazado (${resp.status})`;
      await actualizarEstadoSync(doc.id, SYNC.ERROR, { syncError: motivo }, STORES.DOCS);
    } else {
      return { confirmados, detenido: 'servidor' };
    }
  }
  return { confirmados, detenido: null };
}

/** Descarga la lista vigente de contratistas y trabajadores (no pisa cambios locales pendientes). */
export async function descargarMaestros() {
  if (!backendConfigurado() || !navigator.onLine) return { ok: false };
  const token = await obtenerToken();
  const traer = async (ruta) => {
    const r = await fetch(SYNC_CONFIG.apiBase + ruta, {
      credentials: 'include', cache: 'no-store',
      headers: token ? { Authorization: `Bearer ${token}` } : {},
    });
    if (!r.ok) throw new Error(`HTTP ${r.status}`);
    return r.json();
  };
  try {
    // 1) Empresas (configurables en el servidor). 2) Personas y contratistas de CADA empresa permitida,
    // para poder cambiar de empresa en terreno sin señal.
    const empresas = await traer('/v2/empresas');
    await guardarEmpresasDescargadas(empresas);
    const yo = await traer('/v2/yo').catch(() => null);
    const ids = (yo?.empresas || empresas.map(e => e.id));
    const porEmpresa = await Promise.all(ids.map(async (e) => ({
      personas: await traer(`/v2/personas?empresa=${encodeURIComponent(e)}`),
      contratistas: await traer(`/v2/contratistas?empresa=${encodeURIComponent(e)}`),
    })));
    const unir = (l) => [...new Map(l.flat().map(x => [x.id, x])).values()];
    const personas = unir(porEmpresa.map(p => p.personas));
    const contratistas = unir(porEmpresa.map(p => p.contratistas));
    await guardarContratistasDescargados(contratistas);
    await guardarTrabajadoresDescargados(personas);
    return { ok: true, trabajadores: personas.length, contratistas: contratistas.length, empresas: empresas.length, perfil: yo };
  } catch (e) {
    console.warn('No se pudieron descargar los datos maestros:', e.message);
    return { ok: false };
  }
}
