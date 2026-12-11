// panel-base.js — Estado compartido, fuente de datos y utilidades del panel web (Fase 2).
// Con servidor (CONFIG.apiBase) todo se lee y escribe en Azure. Sin servidor (vista previa) se usa lo
// guardado en este navegador, con las mismas reglas.
import { CONFIG } from './config.js';
import { STORES, EMPRESA_POR_DEFECTO, getAll, get, put, getAllByIndex, setMeta, getMeta, marcarAsistenciaAnulada } from './db.js';
import { listarEmpresas, empresasDe } from './empresas.js';
import { fechaLocal, formatearFecha, escapeHtml, normalizar, generarUUID, calcularDV } from './utils.js';
import { identificarRapida as identificarRapidaLocal } from './rapidas.js';
import { crearTrabajador } from './trabajadores.js';

export const $ = (id) => document.getElementById(id);
export const conServidor = Boolean(CONFIG.apiBase);
export const TODAS = 'TODAS';
export const PASO = 200;

/** Estado del panel. Las asistencias se guardan por rango consultado (caché de la sesión). */
export const e = {
  empresas: [], empresa: EMPRESA_POR_DEFECTO, esAdmin: false,
  usuario: null,            // correo con sesión @monfrut.cl (o null)
  puedeEditar: !conServidor, // con servidor: solo con sesión
  personas: [], porRutK: new Map(), contratistas: new Map(), docs: [],
  cacheAsis: new Map(),
};

/* ---------------- Utilidades ---------------- */
export const rutClave = (r) => String(r || '').replace(/[^0-9kK]/g, '').toUpperCase();
export const idsDe = (t) => [...new Set([t.id, `P-${rutClave(t.rut)}`, ...(t.idsLegacy || [])].filter(Boolean))];
export const nombreEmpresa = (id) => e.empresas.find(x => x.id === id)?.nombre || id || '—';
export const colorEmpresa = (id) => e.empresas.find(x => x.id === id)?.color || '#5b6470';
export const nombreContratista = (id, def = 'Sin contratista') => e.contratistas.get(id)?.nombre || def;
export const num = (n) => Number(n || 0).toLocaleString('es-CL');
export const pct = (n, d) => d ? Math.round((n / d) * 100) : 0;
export const fechaCorta = (f) => { const [, m, d] = f.split('-'); return `${d}/${m}`; };
export const MESES = ['enero', 'febrero', 'marzo', 'abril', 'mayo', 'junio', 'julio', 'agosto', 'septiembre', 'octubre', 'noviembre', 'diciembre'];
export const DIAS = ['dom', 'lun', 'mar', 'mié', 'jue', 'vie', 'sáb'];
export const nombreMes = (aaaamm) => { const [a, m] = aaaamm.split('-'); return `${MESES[Number(m) - 1]} ${a}`; };
export const diaSemana = (f) => DIAS[new Date(`${f}T12:00:00`).getDay()];
export { fechaLocal, formatearFecha, escapeHtml, normalizar, EMPRESA_POR_DEFECTO, empresasDe };

export function sumarDias(f, n) { const d = new Date(`${f}T12:00:00`); d.setDate(d.getDate() + n); return fechaLocal(d); }
export function diasEntre(desde, hasta) { const out = []; for (let f = desde; f <= hasta; f = sumarDias(f, 1)) out.push(f); return out; }
export function rango(tipo, hoy = fechaLocal()) {
  const d = new Date(`${hoy}T12:00:00`);
  if (tipo === 'hoy') return [hoy, hoy];
  if (tipo === 'ayer') return [sumarDias(hoy, -1), sumarDias(hoy, -1)];
  if (tipo === 'semana') return [sumarDias(hoy, -((d.getDay() + 6) % 7)), hoy];
  if (tipo === 'mesAnterior') {
    const ini = new Date(d.getFullYear(), d.getMonth() - 1, 1), fin = new Date(d.getFullYear(), d.getMonth(), 0);
    return [fechaLocal(ini), fechaLocal(fin)];
  }
  return [fechaLocal(new Date(d.getFullYear(), d.getMonth(), 1)), hoy]; // mes
}

/** RUT escrito de cualquier forma → { ok, rut, rutK } o { ok:false, error }. */
export function revisarRut(entrada) {
  const l = rutClave(entrada);
  if (l.length < 7 || l.length > 10) return { ok: false, error: 'RUT incompleto' };
  const cuerpo = l.slice(0, -1), dv = l.slice(-1);
  if (!/^\d+$/.test(cuerpo)) return { ok: false, error: 'RUT con caracteres inválidos' };
  if (calcularDV(cuerpo) !== dv) return { ok: false, error: 'Dígito verificador incorrecto' };
  return { ok: true, rut: `${Number(cuerpo).toLocaleString('es-CL')}-${dv}`, rutK: cuerpo + dv };
}

/** Nombre normalizado para detectar duplicados: sin tildes, sin mayúsculas y con las palabras ordenadas. */
export const claveNombre = (n) => normalizar(n).replace(/[^a-zñ ]/g, ' ').split(/\s+/).filter(Boolean).sort().join(' ');

export function aviso(texto, tipo = 'ok') {
  let t = $('pAviso');
  if (!t) { t = document.createElement('div'); t.id = 'pAviso'; t.setAttribute('role', 'status'); document.body.appendChild(t); }
  t.className = `p-aviso ${tipo}`; t.textContent = texto; t.hidden = false;
  clearTimeout(aviso._t); aviso._t = setTimeout(() => { t.hidden = true; }, tipo === 'error' ? 7000 : 3500);
}

export const SIN_SESION = 'Para modificar datos inicia sesión con tu cuenta @monfrut.cl.';
export function exigirEdicion() {
  if (e.puedeEditar) return true;
  aviso(SIN_SESION, 'error');
  return false;
}

/* ---------------- Fuente: servidor ---------------- */
async function api(ruta, opciones = {}) {
  const r = await fetch(CONFIG.apiBase + ruta, { credentials: 'include', cache: 'no-store', ...opciones });
  if (r.status === 401) throw new Error('Esta acción requiere iniciar sesión con tu cuenta @monfrut.cl');
  if (!r.ok) throw new Error((await r.json().catch(() => ({}))).motivo || `Error ${r.status}`);
  return r.status === 204 ? null : r.json();
}
const enviar = (ruta, body) => api(ruta, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) });
const deTabla = (t) => Array.isArray(t) ? t : t.filas.map(f => Object.fromEntries(t.columnas.map((c, i) => [c, f[i]])));

const servidor = {
  empresas: () => api('/v2/empresas'),
  yo: () => api('/v2/yo'),
  personas: (emp) => api(`/v2/personas?empresa=${emp}`),
  contratistas: (emp) => api(`/v2/contratistas?empresa=${emp}`),
  documentos: () => api('/documentos'),
  asistencias: async (emp, d, h) => deTabla(await api(`/v2/asistencias?empresa=${emp}&desde=${d}&hasta=${h}&formato=tabla`)),
  ficha: (rutK) => api(`/v2/personas/${encodeURIComponent(rutK)}/ficha`),
  cambiarEstado: (rutK, estado, motivo) => enviar(`/v2/personas/${encodeURIComponent(rutK)}/estado`, { estado, motivo }),
  reiniciarQr: (rut) => enviar('/v2/qr/reiniciar', { rut }),
  fusionar: (principal, duplicado, motivo) => enviar('/v2/personas/fusionar', { principal, duplicado, motivo }),
  separar: (duplicado) => enviar('/v2/personas/separar', { duplicado }),
  distintas: (ruts) => enviar('/v2/personas/distintas', { ruts }),
  fichaContratista: (id) => api(`/v2/contratistas/${encodeURIComponent(id)}/ficha`),
  guardarContratista: (id, datos) => enviar(`/v2/contratistas/${encodeURIComponent(id)}/ficha`, datos),
  subirDocContratista: async (id, meta, archivo) => {
    const fd = new FormData(); fd.append('metadatos', JSON.stringify(meta)); fd.append('archivo', archivo, meta.nombreArchivo || 'documento');
    return api(`/v2/contratistas/${encodeURIComponent(id)}/documentos`, { method: 'POST', body: fd });
  },
  vencimiento: (pk, id, vence) => enviar('/v2/documentos/vencimiento', { pk, id, vence }),
  urlArchivo: async (d) => `${CONFIG.apiBase}/v2/archivo/${encodeURIComponent(d.trabajadorId)}/${d.id}`,
  importarContratistas: (lista) => enviar('/v2/contratistas/lote', { contratistas: lista }),
  importarPersonas: (lista) => enviar('/v2/personas/lote', { personas: lista }),
  // Fase 3
  auditoria: (q) => api(`/v2/auditoria?${new URLSearchParams(q)}`),
  anular: (datos) => enviar('/v2/asistencias/anular', datos),
  corregirContratista: (datos) => enviar('/v2/asistencias/contratista', datos),
  dispositivos: () => api('/v2/dispositivos'),
  salud: (recalcular) => api(`/v2/salud${recalcular ? '?recalcular=1' : ''}`),
  eventoPanel: (ev) => enviar('/v2/eventos/lote', { eventos: [ev] }),
  // Asistencia rápida (foto + contratista, se identifica después)
  rapidas: (emp, d, h, estado = '') => api(`/v2/rapidas?empresa=${emp}&desde=${d}&hasta=${h}${estado ? `&estado=${estado}` : ''}`),
  identificarRapida: (datos) => enviar('/v2/rapidas/identificar', datos),
  descartarRapida: (datos) => enviar('/v2/rapidas/descartar', datos),
  urlFotoRapida: async (r) => `${CONFIG.apiBase}/v2/rapidas/foto/${encodeURIComponent(r.empresaId)}/${r.fecha}/${r.id}`,
  // Modo Bus y credenciales con QR
  buses: (emp, d, h) => api(`/v2/buses?empresa=${emp}&desde=${d}&hasta=${h}`),
  emitirCredenciales: (datos) => enviar('/v2/credenciales/emitir', datos),
};

/* ---------------- Fuente: este navegador (vista previa) ---------------- */
const ahora = () => new Date().toISOString();
async function historialLocal(pk) { return (await getMeta(`historial_${pk}`)) || []; }
async function anotarLocal(pk, tipo, antes, despues, motivo = '') {
  const h = await historialLocal(pk);
  h.unshift({ tipo, antes, despues, motivo, porNombre: 'Vista previa', fecha: ahora() });
  await setMeta(`historial_${pk}`, h);
}
const personaLocal = (t) => ({
  ...t, rutK: rutClave(t.rut), estado: t.estado || (t.activo === false ? 'INACTIVO' : 'ACTIVO'), motivoEstado: t.motivoEstado || '',
  fusionadaEn: t.fusionadaEn || null, fusionadas: t.fusionadas || [], distintas: t.distintas || [], empresas: empresasDe(t), idsLegacy: t.idsLegacy || [],
});
async function trabajadorPorRutK(rutK) {
  return (await getAll(STORES.TRAB)).find(t => rutClave(t.rut) === rutK) || null;
}
const docSinBlob = ({ blob, miniatura, ...m }) => ({ ...m, vence: m.vence || null, contentType: m.contentType || 'image/jpeg' });

const local = {
  empresas: () => listarEmpresas(),
  yo: async () => ({ rol: 'ADMIN', conSesion: false }),
  personas: async (emp) => (await getAll(STORES.TRAB)).filter(t => emp === TODAS || empresasDe(t).includes(emp)).map(personaLocal),
  contratistas: async (emp) => (await getAll(STORES.CONT)).filter(c => emp === TODAS || empresasDe(c).includes(emp))
    .map(c => ({ ...c, empresas: empresasDe(c) })),
  documentos: async () => (await getAll(STORES.DOCS)).map(docSinBlob),
  asistencias: async (emp, d, h) => (await getAll(STORES.ASIS))
    .map(a => ({ ...a, empresaId: a.empresaId || EMPRESA_POR_DEFECTO }))
    .filter(a => a.fecha >= d && a.fecha <= h && (emp === TODAS || a.empresaId === emp)),
  ficha: async (rutK) => {
    const t = await trabajadorPorRutK(rutK);
    if (!t) throw new Error('Persona no encontrada');
    const p = personaLocal(t);
    const todas = [p];
    for (const k of p.fusionadas) { const f = await trabajadorPorRutK(k); if (f) todas.push(personaLocal(f)); }
    const asistencias = [], historial = [], documentos = [];
    for (const x of todas) {
      const asis = (await getAll(STORES.ASIS)).filter(a => rutClave(a.rut) === x.rutK);
      asistencias.push(...asis.map(a => ({ id: a.id, rutK: x.rutK, empresaId: a.empresaId || EMPRESA_POR_DEFECTO, fecha: a.fecha, hora: a.hora,
        contratista: a.contratista, registradoPorNombre: a.registradoPorNombre })));
      historial.push(...(await historialLocal(x.rutK)).map(h => ({ ...h, rutK: x.rutK })));
      for (const id of idsDe(x)) documentos.push(...(await getAllByIndex(STORES.DOCS, 'trabajadorId', id)).map(docSinBlob));
    }
    asistencias.sort((a, b) => (b.fecha + b.hora).localeCompare(a.fecha + a.hora));
    historial.sort((a, b) => String(b.fecha).localeCompare(String(a.fecha)));
    return { persona: p, fusionadas: todas.slice(1), asistencias, historial, documentos };
  },
  reiniciarQr: async () => { throw new Error('Solo disponible con el servidor'); },
  cambiarEstado: async (rutK, estado, motivo) => {
    const t = await trabajadorPorRutK(rutK);
    if (!t) throw new Error('Persona no encontrada');
    if (t.estado === 'FUSIONADA') throw new Error('Está fusionada con otra persona: primero sepárala');
    if (estado === 'BLOQUEADO' && !motivo) throw new Error('Para bloquear hay que indicar el motivo');
    await anotarLocal(rutK, 'ESTADO', { estado: t.estado || 'ACTIVO', motivo: t.motivoEstado || '' }, { estado, motivo: motivo || '' }, motivo);
    await put(STORES.TRAB, { ...t, estado, motivoEstado: motivo || '', activo: estado === 'ACTIVO', actualizadoEn: ahora() });
    return { ok: true };
  },
  fusionar: async (principal, duplicado, motivo) => {
    const P = await trabajadorPorRutK(principal), D = await trabajadorPorRutK(duplicado);
    if (!P || !D) throw new Error('Persona no encontrada');
    if (!motivo) throw new Error('Indica el motivo de la fusión');
    if (D.estado === 'FUSIONADA' || P.estado === 'FUSIONADA') throw new Error('Una de las dos ya está fusionada');
    await put(STORES.TRAB, { ...D, estado: 'FUSIONADA', estadoAntesFusion: D.estado || 'ACTIVO', motivoEstadoAntesFusion: D.motivoEstado || '',
      motivoEstado: motivo, fusionadaEn: principal, activo: false, actualizadoEn: ahora() });
    await put(STORES.TRAB, { ...P, fusionadas: [...new Set([...(P.fusionadas || []), duplicado])],
      empresas: [...new Set([...empresasDe(P), ...empresasDe(D)])], actualizadoEn: ahora() });
    await anotarLocal(duplicado, 'FUSION', { estado: D.estado || 'ACTIVO' }, { estado: 'FUSIONADA', en: principal, rut: P.rut, nombre: P.nombre }, motivo);
    await anotarLocal(principal, 'FUSION', null, { recibe: duplicado, rut: D.rut, nombre: D.nombre }, motivo);
    return { ok: true };
  },
  separar: async (duplicado) => {
    const D = await trabajadorPorRutK(duplicado);
    if (!D || D.estado !== 'FUSIONADA') throw new Error('Esa persona no está fusionada');
    const P = await trabajadorPorRutK(D.fusionadaEn);
    const est = D.estadoAntesFusion || 'ACTIVO';
    await put(STORES.TRAB, { ...D, estado: est, motivoEstado: D.motivoEstadoAntesFusion || '', fusionadaEn: null, activo: est === 'ACTIVO', actualizadoEn: ahora() });
    if (P) await put(STORES.TRAB, { ...P, fusionadas: (P.fusionadas || []).filter(k => k !== duplicado), actualizadoEn: ahora() });
    await anotarLocal(duplicado, 'SEPARACION', { estado: 'FUSIONADA', en: D.fusionadaEn }, { estado: est });
    if (P) await anotarLocal(D.fusionadaEn, 'SEPARACION', { tenia: duplicado }, null);
    return { ok: true };
  },
  distintas: async (ruts) => {
    for (const k of ruts) {
      const t = await trabajadorPorRutK(k); if (!t) continue;
      await put(STORES.TRAB, { ...t, distintas: [...new Set([...(t.distintas || []), ...ruts.filter(o => o !== k)])] });
    }
    return { ok: true };
  },
  fichaContratista: async (id) => ({
    historial: await historialLocal(`CONT_${id}`),
    documentos: (await getAllByIndex(STORES.DOCS, 'trabajadorId', `CONT_${id}`)).map(docSinBlob),
  }),
  guardarContratista: async (id, d) => {
    const c = await get(STORES.CONT, id);
    if (!c) throw new Error('Contratista no encontrado');
    if (!d.nombre) throw new Error('La razón social es obligatoria');
    if (d.rut && !revisarRut(d.rut).ok) throw new Error('RUT del contratista inválido');
    if (!d.empresas?.length) throw new Error('Debe operar en al menos una empresa');
    const antes = { nombre: c.nombre, rut: c.rut || '', contactoNombre: c.contactoNombre || '', contactoTelefono: c.contactoTelefono || '',
      contactoCorreo: c.contactoCorreo || '', empresas: empresasDe(c), activo: c.activo !== false };
    await put(STORES.CONT, { ...c, ...d, actualizadoEn: ahora() });
    await anotarLocal(`CONT_${id}`, 'FICHA', antes, d);
    return { ok: true };
  },
  subirDocContratista: async (id, meta, archivo) => {
    await put(STORES.DOCS, { ...meta, trabajadorId: `CONT_${id}`, blob: archivo, bytes: archivo.size, contentType: archivo.type || 'application/pdf',
      tomadoEn: ahora(), tomadoPorNombre: 'Vista previa', syncStatus: 'LOCAL' }); // LOCAL: nunca se intenta enviar
    await anotarLocal(`CONT_${id}`, 'DOCUMENTO', null, { id: meta.id, tipo: meta.tipo, vence: meta.vence || '' });
    return { ok: true };
  },
  vencimiento: async (pk, id, vence) => {
    const d = await get(STORES.DOCS, id);
    if (!d) throw new Error('Documento no encontrado');
    await put(STORES.DOCS, { ...d, vence: vence || '' });
    return { ok: true };
  },
  urlArchivo: async (d) => { const x = await get(STORES.DOCS, d.id); return x ? URL.createObjectURL(x.blob || x.miniatura) : ''; },
  importarContratistas: async (lista) => {
    for (const c of lista) { const ya = await get(STORES.CONT, c.id); await put(STORES.CONT, ya ? { ...ya, empresas: [...new Set([...empresasDe(ya), ...c.empresas])] } : { ...c, activo: true, syncStatus: 'SYNCED' }); }
    return { aceptados: lista.map(c => c.id), rechazados: [] };
  },
  importarPersonas: async (lista) => {
    const todos = await getAll(STORES.TRAB);
    for (const p of lista) {
      const ya = todos.find(t => rutClave(t.rut) === rutClave(p.rut));
      await put(STORES.TRAB, ya ? { ...ya, empresas: [...new Set([...empresasDe(ya), ...p.empresas])] }
        : { ...p, rutCompacto: rutClave(p.rut).toLowerCase(), creadoEn: ahora(), syncStatus: 'SYNCED' });
    }
    return { aceptados: lista.map(p => p.id), rechazados: [] };
  },
  // Fase 3 (vista previa): la bitácora se arma con lo guardado en este navegador
  auditoria: async (q) => {
    const enRango = (iso) => { const f = fechaLocal(new Date(iso)); return f >= q.desde && f <= q.hasta; };
    const ev = [];
    for (const a of await getAll(STORES.ASIS)) {
      if (!a.timestamp || !enRango(a.timestamp)) continue;
      ev.push({ id: `a-${a.id}`, fecha: new Date(a.timestamp).toISOString(), tipo: 'ASISTENCIA_REGISTRADA', usuarioNombre: a.registradoPorNombre, conSesion: false,
        dispositivoId: a.dispositivoId, empresaId: a.empresaId || EMPRESA_POR_DEFECTO, rut: rutClave(a.rut), entidad: 'ASISTENCIA', entidadId: a.id,
        resumen: `${a.nombre} (${a.rut}) presente ${a.fecha} ${String(a.hora).slice(0, 5)} · ${a.contratista || ''}${a.creadoSinConexion ? ' · marcada sin conexión' : ''}`,
        despues: { hora: a.hora, contratista: a.contratista, metodo: a.metodo || 'MANUAL' } });
      if (a.anulada && a.anuladaEn && enRango(a.anuladaEn)) ev.push({ id: `n-${a.id}`, fecha: a.anuladaEn, tipo: 'ASISTENCIA_ANULADA', usuarioNombre: a.anuladaPorNombre || 'Vista previa',
        empresaId: a.empresaId, rut: rutClave(a.rut), entidad: 'ASISTENCIA', entidadId: a.id, resumen: `${a.nombre} ${a.fecha} anulada: ${a.anuladaMotivo}`,
        antes: { estado: 'PRESENTE' }, despues: { estado: 'ANULADA', motivo: a.anuladaMotivo } });
    }
    try { for (const x of await getAll('eventos')) if (enRango(x.fecha)) ev.push({ ...x, conSesion: false, resumen: x.detalle }); } catch { /* sin eventos */ }
    const n = (v) => normalizar(v || '');
    const l = ev.filter(x => (!q.tipo || x.tipo === q.tipo) && (!q.usuario || n(x.usuarioNombre).includes(n(q.usuario))) &&
      (!q.texto || n(x.resumen).includes(n(q.texto)) || (x.rut || '').includes(rutClave(q.texto))) && (!q.empresa || !x.empresaId || x.empresaId === q.empresa))
      .sort((a, b) => String(b.fecha).localeCompare(String(a.fecha)));
    return { eventos: l.slice(0, 5000), total: l.length, truncado: l.length > 5000, tipos: TIPOS_AUDITORIA };
  },
  anular: async ({ empresaId, fecha, rutK, motivo }) => {
    if (!motivo) throw new Error('Indica el motivo de la anulación');
    const a = (await getAll(STORES.ASIS)).find(x => (x.empresaId || EMPRESA_POR_DEFECTO) === empresaId && x.fecha === fecha && rutClave(x.rut) === rutK && !x.anulada);
    if (!a) throw new Error('No hay asistencia activa de esa persona ese día');
    await marcarAsistenciaAnulada(a.id, { motivo, porNombre: 'Vista previa', en: ahora() });
    return { ok: true };
  },
  corregirContratista: async ({ marcas, contratistaId, motivo }) => {
    if (!motivo) throw new Error('Indica el motivo de la corrección');
    const c = await get(STORES.CONT, contratistaId);
    if (!c) throw new Error('El contratista no existe');
    const todas = await getAll(STORES.ASIS);
    const res = { corregidas: 0, sinCambio: 0, errores: [] };
    for (const m of marcas) {
      const a = todas.find(x => (x.empresaId || EMPRESA_POR_DEFECTO) === m.empresaId && x.fecha === m.fecha && rutClave(x.rut) === m.rutK && !x.anulada);
      if (!a) { res.errores.push({ ...m, motivo: 'No hay asistencia activa' }); continue; }
      if (a.contratistaId === contratistaId) { res.sinCambio++; continue; }
      if (!a.contratistaCorregidoEn) a.contratistaOriginal = a.contratista || '';
      Object.assign(a, { contratistaId, contratista: c.nombre, contratistaCorregidoEn: ahora(), contratistaCorregidoPorNombre: 'Vista previa', contratistaMotivo: motivo });
      await put(STORES.ASIS, a); res.corregidas++;
    }
    return res;
  },
  dispositivos: async () => {
    const est = await navigator.storage?.estimate?.().catch(() => null);
    const pend = (await getAll(STORES.ASIS)).filter(a => a.syncStatus !== 'SYNCED');
    return [{ dispositivoId: (await getMeta('dispositivoId')) || 'este-navegador', usuarioNombre: 'Este navegador (vista previa)', empresaId: (await getMeta('empresaActiva')) || '',
      version: CONFIG.version || '', pendientes: { asistencias: pend.filter(a => a.syncStatus === 'PENDING').length, personas: 0, contratistas: 0, documentos: 0 },
      errores: pend.filter(a => a.syncStatus === 'ERROR').length, ultimoEnvio: null, ultimoEnvioOk: null, ultimoMotivo: null,
      almacenamiento: { usado: est?.usage || 0, cuota: est?.quota || 0, persistente: await navigator.storage?.persisted?.().catch(() => false) },
      fotosLocales: (await getAll(STORES.DOCS)).filter(d => d.blob).length, vistoEn: ahora() }];
  },
  salud: async () => {
    const asis = await getAll(STORES.ASIS), docs = await getAll(STORES.DOCS);
    const porMes = {}; asis.forEach(a => { const m = a.fecha.slice(0, 7); porMes[m] = (porMes[m] || 0) + 1; });
    const fotosBytes = docs.reduce((s2, d) => s2 + (d.blob?.size || d.bytes || 0), 0);
    const tablas = { Asistencias: { filas: asis.length, bytesAprox: asis.length * 1100 }, Personas: { filas: (await getAll(STORES.TRAB)).length, bytesAprox: 0 },
      Contratistas: { filas: (await getAll(STORES.CONT)).length, bytesAprox: 0 }, Documentos: { filas: docs.length, bytesAprox: docs.length * 500 } };
    tablas.Personas.bytesAprox = tablas.Personas.filas * 600; tablas.Contratistas.bytesAprox = tablas.Contratistas.filas * 400;
    const tablasBytes = Object.values(tablas).reduce((s2, t) => s2 + t.bytesAprox, 0);
    const meses = Object.keys(porMes).sort().slice(-4, -1);
    const crec = meses.length ? meses.reduce((s2, m) => s2 + porMes[m] * 2250, 0) / meses.length : 0;
    const usado = fotosBytes + tablasBytes, cuota = 5 * 1024 ** 3;
    return { calculadoEn: ahora(), fotos: { cantidad: docs.length, bytes: fotosBytes, porMes: {} }, tablas, tablasBytes, usado, cuotaGB: 5, porcentaje: usado / cuota,
      asistenciasPorMes: porMes, crecimientoMensual: crec, mesesBase: meses, mesesRestantes: crec ? Math.floor((cuota - usado) / crec) : null, vistaPrevia: true };
  },
  eventoPanel: async () => ({ aceptados: [] }),
  rapidas: async (emp, d, h, estado = '') => (await getAll(STORES.RAP))
    .filter(r => r.fecha >= d && r.fecha <= h && (emp === TODAS || r.empresaId === emp) && (!estado || r.estado === estado))
    .map(({ blob, miniatura, ...r }) => ({ ...r, conFoto: !!(blob || miniatura) }))
    .sort((a, b) => (a.fecha + a.hora).localeCompare(b.fecha + b.hora)),
  identificarRapida: async ({ id, rut, nombres, apellidos, contratistaId }) => {
    const r = await get(STORES.RAP, id);
    if (!r) throw new Error('No se encontró la asistencia rápida');
    const v = revisarRut(rut); if (!v.ok) throw new Error(`RUT inválido: ${v.error}`);
    const yo = { id: 'PANEL', nombre: 'Vista previa' };
    let t = (await getAll(STORES.TRAB)).find(x => rutClave(x.rut) === v.rutK);
    const cont = (await get(STORES.CONT, contratistaId || r.contratistaId)) || { id: r.contratistaId, nombre: r.contratista };
    if (!t) {
      if (!nombres || !apellidos) throw new Error('Persona nueva: escribe nombres y apellidos');
      const c = await crearTrabajador({ rut: v.rut, nombres, apellidos, contratistaId: cont.id, empresas: [r.empresaId] }, yo);
      if (!c.ok) throw new Error(c.error); t = c.trabajador;
    }
    const res = await identificarRapidaLocal(r, { trabajador: t, contratista: cont }, yo);
    return { ok: true, resultado: res.resultado, nombre: t.nombre, rut: t.rut };
  },
  descartarRapida: async ({ id, motivo }) => {
    if (!motivo) throw new Error('Indica el motivo');
    const r = await get(STORES.RAP, id);
    if (!r || r.estado !== 'PENDIENTE') throw new Error('Ya no está pendiente');
    await put(STORES.RAP, { ...r, estado: 'DESCARTADA', motivoDescarte: motivo, resueltaPorNombre: 'Vista previa', resueltaEn: ahora() });
    return { ok: true };
  },
  urlFotoRapida: async (r) => { const x = await get(STORES.RAP, r.id); return x && (x.blob || x.miniatura) ? URL.createObjectURL(x.blob || x.miniatura) : ''; },
  buses: async (emp, d, h) => (await getAll(STORES.BUS))
    .filter(b => b.fecha >= d && b.fecha <= h && (emp === TODAS || b.empresaId === emp))
    .map(({ syncStatus, ...b }) => ({ ...b, registradosTelefono: b.registrados || 0 }))
    .sort((a, b) => (a.fecha + a.horaLlegada).localeCompare(b.fecha + b.horaLlegada)),
  emitirCredenciales: async ({ ruts, reemitir = false, motivo = '' }) => {
    if (reemitir && !motivo) throw new Error('Indica por qué se reemite (ej: la perdió)');
    const todos = await getAll(STORES.TRAB);
    const credenciales = [], errores = [];
    for (const k of ruts) {
      const t = todos.find(x => rutClave(x.rut) === k);
      if (!t) { errores.push({ rutK: k, motivo: 'La persona no existe' }); continue; }
      if (t.credencial && !reemitir) { credenciales.push({ rutK: k, credencial: t.credencial, version: t.credencialVersion || 1, nueva: false }); continue; }
      const version = (t.credencialVersion || 0) + 1, credencial = codigoCredencial();
      await put(STORES.TRAB, { ...t, credencial, credencialVersion: version, credencialEmitidaEn: ahora() });
      credenciales.push({ rutK: k, credencial, version, nueva: true });
    }
    return { credenciales, errores };
  },
};

/** Código de credencial (vista previa): 8 caracteres sin I, L, O ni U, igual que el servidor. */
function codigoCredencial() {
  const A = '0123456789ABCDEFGHJKMNPQRSTVWXYZ', b = new Uint8Array(8);
  crypto.getRandomValues(b);
  return [...b].map(x => A[x & 31]).join('');
}

/** Etiquetas de la bitácora (las mismas que entrega el servidor). */
export const TIPOS_AUDITORIA = {
  ASISTENCIA_REGISTRADA: 'Asistencia registrada', ASISTENCIA_RECHAZADA: 'Asistencia rechazada', ASISTENCIA_ANULADA: 'Asistencia anulada',
  ASISTENCIA_CONTRATISTA: 'Contratista de marca corregido', SINCRONIZACION: 'Sincronización', ERROR_SINCRONIZACION: 'Error de sincronización', PERSONA_CREADA: 'Persona creada', PERSONA_MODIFICADA: 'Persona modificada',
  PERSONA_ESTADO: 'Cambio de estado', PERSONA_FUSION: 'Fusión de personas', PERSONA_SEPARACION: 'Fusión deshecha', PERSONA_DISTINTAS: 'Marcadas como distintas',
  CONTRATISTA_CREADO: 'Contratista creado', CONTRATISTA_MODIFICADO: 'Contratista modificado', DOCUMENTO_SUBIDO: 'Documento subido',
  DOCUMENTO_VENCIMIENTO: 'Vencimiento de documento', INICIO_SESION: 'Inicio de sesión (teléfono)', CIERRE_SESION: 'Cierre de sesión (teléfono)',
  INICIO_SESION_PANEL: 'Inicio de sesión (panel)', CAMBIO_EMPRESA: 'Cambio de empresa', IMPORTACION: 'Importación', MIGRACION: 'Migración',
  RAPIDA_REGISTRADA: 'Asistencia rápida (sin identificar)', RAPIDA_IDENTIFICADA: 'Asistencia rápida identificada', RAPIDA_DESCARTADA: 'Asistencia rápida descartada',
  BUS_CERRADO: 'Bus cerrado (conteo)', CREDENCIALES_EMITIDAS: 'Credenciales emitidas', CREDENCIAL_REEMITIDA: 'Credencial reemitida',
};

export const fuente = conServidor ? servidor : local;
export const nuevoId = () => generarUUID();

/* ---------------- Carga ---------------- */
export async function cargarMaestros() {
  const [p, c, d] = await Promise.all([fuente.personas(e.empresa), fuente.contratistas(e.empresa), fuente.documentos()]);
  e.personas = p.map(x => ({ ...x, rutK: x.rutK || rutClave(x.rut), estado: x.estado || (x.activo === false ? 'INACTIVO' : 'ACTIVO') }))
    .sort((a, b) => a.nombre.localeCompare(b.nombre, 'es'));
  e.porRutK = new Map(e.personas.map(x => [x.rutK, x]));
  e.contratistas = new Map(c.map(x => [x.id, x]));
  e.docs = d;
  // Fotos por persona: quedaron con el id que tenía en el teléfono al sacarlas
  const porId = new Map();
  for (const doc of d) { if (!porId.has(doc.trabajadorId)) porId.set(doc.trabajadorId, []); porId.get(doc.trabajadorId).push(doc); }
  e.docsPorId = porId;
  e.cacheAsis.clear();
}
export const docsDePersona = (t) => idsDe(t).flatMap(id => e.docsPorId?.get(id) || []);
export const docsDeContratista = (id) => e.docsPorId?.get(`CONT_${id}`) || [];

/** Asistencias de un rango (con caché). El servidor admite hasta 92 días por consulta: se parte en tramos. */
/** Asistencias vigentes del rango. Con { incluirAnuladas: true } trae también las anuladas (marcadas con anulada: true). */
export async function asistencias(desde, hasta, { incluirAnuladas = false } = {}) {
  const todas = await asistenciasTodas(desde, hasta);
  return incluirAnuladas ? todas : todas.filter(a => !a.anulada);
}
async function asistenciasTodas(desde, hasta) {
  const k = `${e.empresa}|${desde}|${hasta}`;
  if (e.cacheAsis.has(k)) return e.cacheAsis.get(k);
  const tramos = [];
  for (let d = desde; d <= hasta; d = sumarDias(d, 92)) tramos.push([d, [sumarDias(d, 91), hasta].sort()[0]]);
  const l = (await Promise.all(tramos.map(([d, h]) => fuente.asistencias(e.empresa, d, h)))).flat()
    .map(a => ({ ...a, rutK: rutClave(a.rut), metodo: a.metodo || 'MANUAL', empresaId: a.empresaId || EMPRESA_POR_DEFECTO }));
  e.cacheAsis.set(k, l);
  return l;
}

/**
 * Llena un <select> de contratistas SOLO con los que tienen asistencia en la lista dada (con su cantidad de personas).
 * Si el elegido no tiene datos en el nuevo rango, se conserva marcado "(sin datos)" para que el filtro no cambie sin aviso.
 */
export function llenarSelectContratistasConDatos(sel, lista, { todos = 'Todos' } = {}) {
  const actual = sel.value;
  const m = new Map();
  for (const a of lista) {
    if (a.anulada || !a.contratistaId) continue;
    if (!m.has(a.contratistaId)) m.set(a.contratistaId, { nombre: e.contratistas.get(a.contratistaId)?.nombre || a.contratista || a.contratistaId, ruts: new Set() });
    m.get(a.contratistaId).ruts.add(a.rutK);
  }
  const ops = [...m.entries()].sort((x, y) => x[1].nombre.localeCompare(y[1].nombre, 'es'));
  if (actual && !m.has(actual)) ops.unshift([actual, { nombre: `${e.contratistas.get(actual)?.nombre || actual} (sin datos en estas fechas)`, ruts: null }]);
  sel.innerHTML = `<option value="">${todos} (${ops.filter(o => o[1].ruts).length})</option>` +
    ops.map(([id, c]) => `<option value="${escapeHtml(id)}">${escapeHtml(c.nombre)}${c.ruts ? ` · ${c.ruts.size}` : ''}</option>`).join('');
  sel.value = actual && ops.some(o => o[0] === actual) ? actual : '';
}

/* ---------------- Documentos: vencimientos ---------------- */
export function estadoVencimiento(vence, hoy = fechaLocal()) {
  if (!vence) return null;
  if (vence < hoy) return 'vencido';
  if (vence <= sumarDias(hoy, 30)) return 'porVencer';
  return 'vigente';
}

export const ALERTAS_QR = { PRIMERA_VEZ: 'Primera vez con QR (cédula registrada ese día)', MISMO_CELULAR: 'Mismo celular que marcó a otra persona' };
export const METODOS = { MANUAL: 'Manual', CARNET: 'Carnet', QR: 'QR autoservicio', KIOSCO: 'Kiosco', IMPORTADO: 'Sistema anterior', RAPIDA: 'Asistencia rápida (foto)', CREDENCIAL: 'Credencial (Modo Bus)' };
export const ESTADOS = { ACTIVO: 'Activo', INACTIVO: 'Inactivo', BLOQUEADO: 'Bloqueado', FUSIONADA: 'Fusionada' };
export const TIPOS_DOC_CONT = { CONTRATO: 'Contrato', F30: 'Certificado F30', F30_1: 'Certificado F30-1', SEGURO: 'Seguro / mutual', OTRO: 'Otro' };

/* ---------------- Tooltip compartido ---------------- */
export function activarTooltips() {
  const tip = document.createElement('div');
  tip.className = 'p-tip'; tip.hidden = true; tip.setAttribute('role', 'tooltip');
  document.body.appendChild(tip);
  const mostrar = (el, x, y) => {
    tip.innerHTML = el.dataset.tip; tip.hidden = false;
    const r = tip.getBoundingClientRect();
    tip.style.left = `${Math.min(window.innerWidth - r.width - 8, Math.max(8, x - r.width / 2))}px`;
    tip.style.top = `${Math.max(8, y - r.height - 14)}px`;
  };
  document.addEventListener('pointermove', (ev) => {
    const el = ev.target.closest?.('[data-tip]');
    if (!el) { tip.hidden = true; return; }
    mostrar(el, ev.clientX, ev.clientY);
  });
  document.addEventListener('focusin', (ev) => {
    const el = ev.target.closest?.('[data-tip]');
    if (!el) return;
    const r = el.getBoundingClientRect(); mostrar(el, r.left + r.width / 2, r.top);
  });
  document.addEventListener('focusout', () => { tip.hidden = true; });
  document.addEventListener('scroll', () => { tip.hidden = true; }, true);
}

/* ---------------- Navegación entre secciones (la completa panel.js) ---------------- */
export const nav = {
  ir: (vista, opciones) => {},            // cambia de sección
  abrirPersona: (rutK) => {},             // abre la ficha 360° de una persona
  abrirContratista: (id) => {},           // abre la ficha de un contratista
};

/** Posibles duplicados: mismo nombre (sin importar tildes ni orden), distinto RUT, sin fusionar
 *  y sin haber sido marcados como "personas distintas". */
export function gruposDuplicados() {
  const grupos = new Map();
  for (const p of e.personas) {
    if (p.estado === 'FUSIONADA') continue;
    const k = claveNombre(p.nombre); if (!k) continue;
    if (!grupos.has(k)) grupos.set(k, []);
    grupos.get(k).push(p);
  }
  const revisados = (g) => g.every(p => g.every(o => o === p || (p.distintas || []).includes(o.rutK)));
  return [...grupos.values()].filter(g => g.length > 1 && !revisados(g));
}
