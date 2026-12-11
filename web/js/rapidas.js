// rapidas.js — Asistencia rápida en el teléfono.
// Cuando llega mucha gente: FOTO (cédula, cara o lista) + CONTRATISTA y listo; queda "sin identificar".
// Después, en el teléfono o en el panel, se completa RUT y nombre: recién ahí se crea la asistencia normal,
// con la fecha y hora ORIGINALES de la foto. Funciona sin señal; se envía sola como todo lo demás.
import { CONFIG } from './config.js';
import { STORES, get, put, getAllByIndex, insertarAsistenciaUnica } from './db.js';
import { SYNC } from './attendance.js';
import { fechaLocal, horaLocal, timestampLocal, generarUUID, compactar } from './utils.js';

export const ESTADO = { PENDIENTE: 'PENDIENTE', IDENTIFICADA: 'IDENTIFICADA', DESCARTADA: 'DESCARTADA' };
const api = (ruta, opciones = {}) => fetch(CONFIG.apiBase + ruta, { credentials: 'include', cache: 'no-store', ...opciones });

/** Guarda una asistencia rápida (sin RUT). Resuelve cuando quedó escrita en el teléfono. */
export async function crearRapida({ foto, contratista, nota = '', usuario, dispositivoId, empresa, busId = null }) {
  if (!empresa?.id) throw new Error('Elige la empresa.');
  if (!contratista?.id) throw new Error('Elige el contratista.');
  if (!usuario) throw new Error('No hay sesión iniciada.');
  const ahora = new Date();
  const r = {
    id: generarUUID(), empresaId: empresa.id, empresaNombre: empresa.nombre,
    fecha: fechaLocal(ahora), hora: horaLocal(ahora), timestamp: timestampLocal(ahora), timestampUTC: ahora.toISOString(),
    contratistaId: contratista.id, contratista: contratista.nombre, nota: String(nota || '').trim().slice(0, 300),
    registradoPorId: usuario.id, registradoPorNombre: usuario.nombre, registradoPorEmail: usuario.email || null,
    dispositivoId: dispositivoId || null, creadoSinConexion: !navigator.onLine, busId: busId || null,
    estado: ESTADO.PENDIENTE, syncStatus: SYNC.PENDING,
    // Foto (opcional): la completa se envía aparte; la miniatura se queda para la lista
    blob: foto?.blob || null, miniatura: foto?.miniatura || null, sha256: foto?.sha256 || null, fotoBytes: foto?.bytes || 0,
    ancho: foto?.ancho || 0, alto: foto?.alto || 0, fotoSync: foto ? SYNC.PENDING : 'SIN_FOTO',
  };
  await put(STORES.RAP, r);
  return r;
}

/** Rápidas de la empresa que siguen sin identificar (cualquier día), las más antiguas primero. */
export async function pendientesDeIdentificar(empresaId) {
  const l = await getAllByIndex(STORES.RAP, 'empresa_estado', [empresaId, ESTADO.PENDIENTE]);
  return l.sort((a, b) => (a.fecha + a.hora).localeCompare(b.fecha + b.hora));
}

export async function rapidasDelDia(empresaId, fecha = fechaLocal()) {
  return getAllByIndex(STORES.RAP, 'empresa_fecha', [empresaId, fecha]);
}

/**
 * Completa una rápida con la persona ya resuelta (existente o recién creada en el teléfono).
 * Crea la asistencia normal con la hora original (id = id de la rápida: si se repite, no duplica).
 * @returns {{ resultado: 'ASISTENCIA_CREADA'|'YA_TENIA_MARCA', existente? }}
 */
export async function identificarRapida(rapida, { trabajador, contratista }, usuario) {
  const actual = await get(STORES.RAP, rapida.id);
  if (!actual || actual.estado !== ESTADO.PENDIENTE) throw new Error(actual?.estado === ESTADO.DESCARTADA ? 'Fue descartada desde la oficina.' : 'Ya fue identificada.');
  const res = await insertarAsistenciaUnica({
    id: actual.id, empresaId: actual.empresaId, empresaNombre: actual.empresaNombre || '',
    trabajadorId: trabajador.id, rut: trabajador.rut, rutK: compactar(trabajador.rut),
    nombre: trabajador.nombre, contratistaId: contratista?.id || null, contratista: contratista?.nombre || 'Sin contratista',
    fecha: actual.fecha, hora: actual.hora, timestamp: actual.timestamp, timestampUTC: actual.timestampUTC,
    estado: 'PRESENTE', metodo: 'RAPIDA',
    registradoPorId: actual.registradoPorId, registradoPorNombre: actual.registradoPorNombre, registradoPorEmail: actual.registradoPorEmail || null,
    syncStatus: SYNC.PENDING, sincronizado: false, dispositivoId: actual.dispositivoId, creadoSinConexion: !!actual.creadoSinConexion, esquema: 2,
    busId: actual.busId || null,
  });
  const resultado = res?.ok ? 'ASISTENCIA_CREADA' : 'YA_TENIA_MARCA';
  await put(STORES.RAP, { ...actual, estado: ESTADO.IDENTIFICADA, rut: trabajador.rut, nombre: trabajador.nombre, trabajadorId: trabajador.id,
    asistenciaId: res?.ok ? actual.id : (res?.existente?.id || ''), resultado, contratistaIdFinal: contratista?.id || null,
    resueltaPorNombre: usuario?.nombre || '', resueltaEn: new Date().toISOString(), syncStatus: SYNC.PENDING });
  return { resultado, existente: res?.existente || null };
}

/** Envía los datos (lote) y después las fotos. Nunca borra nada del teléfono. */
export async function enviarRapidas() {
  if (!CONFIG.apiBase || !navigator.onLine) return { confirmados: 0, detenido: 'sin-conexion' };
  let confirmados = 0;
  const pend = [...(await getAllByIndex(STORES.RAP, 'syncStatus', SYNC.PENDING)), ...(await getAllByIndex(STORES.RAP, 'syncStatus', SYNC.ERROR))];
  for (let i = 0; i < pend.length; i += 50) {
    const lote = pend.slice(i, i + 50);
    let r;
    try {
      r = await api('/v2/rapidas/lote', { method: 'POST', headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ rapidas: lote.map(({ blob, miniatura, ...x }) => x) }) });
    } catch { return { confirmados, detenido: 'red' }; }
    if (r.status === 401 || r.status === 403) return { confirmados, detenido: 'sesion' };
    if (!r.ok) return { confirmados, detenido: 'servidor' };
    const d = await r.json().catch(() => ({}));
    const estados = new Map((d.estados || []).map(x => [x.id, x]));
    for (const id of d.aceptados || []) {
      const x = await get(STORES.RAP, id); if (!x) continue;
      const srv = estados.get(id);
      await put(STORES.RAP, { ...x, syncStatus: SYNC.SYNCED, syncError: null, syncActualizadoEn: new Date().toISOString(), ...resolucionRemota(x, srv) });
      confirmados++;
    }
    for (const rr of d.rechazados || []) {
      const x = await get(STORES.RAP, rr.id); if (x) await put(STORES.RAP, { ...x, syncStatus: SYNC.ERROR, syncError: rr.motivo || 'Rechazada' });
    }
  }
  // Fotos: solo de rápidas que el servidor ya tiene
  for (const x of await getAllByIndex(STORES.RAP, 'fotoSync', SYNC.PENDING)) {
    if (x.syncStatus !== SYNC.SYNCED || !x.blob) continue;
    const fd = new FormData();
    fd.append('metadatos', JSON.stringify({ id: x.id, empresaId: x.empresaId, fecha: x.fecha, sha256: x.sha256 }));
    fd.append('archivo', x.blob, `${x.id}.jpg`);
    let r;
    try { r = await api('/v2/rapidas/foto', { method: 'POST', body: fd }); } catch { return { confirmados, detenido: 'red' }; }
    if (r.ok || r.status === 409) { await put(STORES.RAP, { ...(await get(STORES.RAP, x.id)), fotoSync: SYNC.SYNCED, fotoEnviadaEn: new Date().toISOString() }); confirmados++; }
    else if (r.status >= 500) return { confirmados, detenido: 'servidor' };
    else if (r.status !== 404) await put(STORES.RAP, { ...(await get(STORES.RAP, x.id)), fotoSync: SYNC.ERROR, fotoError: (await r.json().catch(() => ({}))).motivo || `Error ${r.status}` });
  }
  return { confirmados, detenido: null };
}

/** Si en la oficina la identificaron o la descartaron, el teléfono lo refleja (solo si aquí sigue pendiente). */
function resolucionRemota(local, srv) {
  if (!srv || local.estado !== ESTADO.PENDIENTE || srv.estado === ESTADO.PENDIENTE) return {};
  return { estado: srv.estado, rut: srv.rut || '', nombre: srv.nombre || '', motivoDescarte: srv.motivoDescarte || '', resueltaPorNombre: srv.resueltaPorNombre || '', resueltaDesde: srv.resueltaDesde || 'panel' };
}

/** Trae las rápidas de los últimos días de la empresa: las de otros teléfonos y lo resuelto en la oficina. */
export async function descargarRapidas(empresaId, dias = 7) {
  if (!CONFIG.apiBase || !navigator.onLine || !empresaId) return { cambios: 0 };
  const hasta = fechaLocal(), d = new Date(); d.setDate(d.getDate() - dias);
  const r = await api(`/v2/rapidas?empresa=${encodeURIComponent(empresaId)}&desde=${fechaLocal(d)}&hasta=${hasta}`).catch(() => null);
  if (!r?.ok) return { cambios: 0, error: true };
  let cambios = 0;
  for (const s of await r.json()) {
    const local = await get(STORES.RAP, s.id);
    if (!local) {
      if (s.estado !== ESTADO.PENDIENTE) continue; // solo interesan las que faltan por identificar
      await put(STORES.RAP, { ...s, blob: null, miniatura: null, fotoSync: s.conFoto ? 'EN_SERVIDOR' : 'SIN_FOTO', syncStatus: SYNC.SYNCED, origenRemoto: true });
      cambios++; continue;
    }
    if (local.syncStatus === SYNC.SYNCED && local.estado === ESTADO.PENDIENTE && s.estado !== ESTADO.PENDIENTE) {
      await put(STORES.RAP, { ...local, ...resolucionRemota(local, s) }); cambios++;
    }
  }
  return { cambios };
}
