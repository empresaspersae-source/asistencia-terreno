// fichas.js — Fase 2: ficha 360° de personas y contratistas.
//   - Ficha de persona: datos, historial (HistorialPersona), asistencias de TODA su vida laboral
//     (índice AsistenciaPersona: PK = RUT, una sola partición → rápido) y documentos.
//   - Estados con motivo: ACTIVO, INACTIVO, BLOQUEADO. FUSIONADA lo pone solo la fusión.
//   - Fusión REVERSIBLE: la persona duplicada queda FUSIONADA apuntando a la principal. No se borra
//     nada ni se toca ninguna asistencia histórica; "separar" la deja como estaba.
//   - Ficha de contratista: razón social, RUT, contacto, empresas; documentos con vencimiento.
const crypto = require('node:crypto');
const { NOMBRES, tabla, leer, listar, odata, blobs } = require('./tablas');
const { normalizarRut, rutClave, texto, idValido, FECHA, UUID } = require('./validar');
const { aLista, aTexto, empresaExiste, EMPRESA_POR_DEFECTO } = require('./empresas');
const { haciaTelefono } = require('./personas');
const { auditar } = require('./auditoria');
const TIPO_AUDITORIA = { ESTADO: 'PERSONA_ESTADO', FUSION: 'PERSONA_FUSION', SEPARACION: 'PERSONA_SEPARACION', DISTINTAS: 'PERSONA_DISTINTAS',
  FICHA: 'CONTRATISTA_MODIFICADO', DOCUMENTO: 'DOCUMENTO_SUBIDO', VENCIMIENTO: 'DOCUMENTO_VENCIMIENTO' };

const ESTADOS = ['ACTIVO', 'INACTIVO', 'BLOQUEADO'];
const ahoraIso = () => new Date().toISOString();
const rkHistorial = () => `${ahoraIso().replace(/\D/g, '').slice(0, 17)}_${crypto.randomUUID().slice(0, 8)}`;
const RUTK = /^[0-9]{1,9}[0-9K]$/;
const quien = (perfil) => ({ id: perfil.usuario.id, nombre: perfil.nombre || perfil.usuario.email || perfil.usuario.id });

async function anotar(pk, tipo, antes, despues, por, motivo = '') {
  await (await tabla(NOMBRES.HPER)).createEntity({
    partitionKey: pk, rowKey: rkHistorial(), tipo, motivo,
    antes: JSON.stringify(antes ?? null), despues: JSON.stringify(despues ?? null),
    porId: por?.id || '', porNombre: por?.nombre || '', fecha: ahoraIso(),
  });
  // La misma acción queda en la bitácora general (Auditoría)
  const esCont = pk.startsWith('CONT_');
  const desc = (v) => v && typeof v === 'object' ? Object.entries(v).map(([k, x]) => `${k}: ${Array.isArray(x) ? x.join('|') : x}`).join(', ') : '';
  await auditar({ tipo: TIPO_AUDITORIA[tipo] || tipo, usuario: { id: por?.id, nombre: por?.nombre, email: por?.nombre, conSesion: true }, origen: 'panel',
    entidad: esCont ? 'CONTRATISTA' : 'PERSONA', entidadId: esCont ? pk.slice(5) : pk, rut: esCont ? '' : pk,
    resumen: `${TIPO_AUDITORIA[tipo] ? '' : tipo + ': '}${desc(despues)}${motivo ? ` — motivo: ${motivo}` : ''}`.slice(0, 900), antes, despues });
}

const leerHistorial = async (pk) => (await listar(await tabla(NOMBRES.HPER), odata`PartitionKey eq ${pk}`)).map(h => {
  const j = (v) => { try { return JSON.parse(v); } catch { return v ?? null; } };
  return { tipo: h.tipo, antes: j(h.antes), despues: j(h.despues), motivo: h.motivo || '', porNombre: h.porNombre, fecha: h.fecha };
});

const docPublico = (d) => ({
  id: d.rowKey, trabajadorId: d.partitionKey, tipo: d.tipo, bytes: d.bytes, tomadoEn: d.tomadoEn,
  tomadoPorNombre: d.tomadoPorNombre, vence: d.vence || null, nombreArchivo: d.nombreArchivo || null,
  contentType: d.contentType || 'image/jpeg',
});

/* ------------------------------------------------------------------ Personas */

/**
 * Ficha 360° de una persona. empresas = lista de empresas que puede ver quien consulta (null = todas).
 * Incluye lo de las personas fusionadas en ella (sus asistencias quedan con su RUT original).
 */
async function fichaPersona(rutK, empresas) {
  if (!RUTK.test(rutK || '')) return null;
  const tP = await tabla(NOMBRES.PER);
  const p = await leer(tP, 'P', rutK);
  if (!p) return null;
  const fusionadas = [];
  for (const k of aLista(p.fusionadas)) { const f = await leer(tP, 'P', k); if (f) fusionadas.push(f); }
  const todas = [p, ...fusionadas];

  const tA = await tabla(NOMBRES.APER);
  const asistencias = [];
  for (const x of todas) {
    for (const a of await listar(tA, odata`PartitionKey eq ${x.rowKey}`)) {
      if (a.anulada) continue; // anuladas no cuentan como días trabajados
      if (empresas && !empresas.includes(a.empresaId)) continue;
      asistencias.push({ id: a.asistenciaId, rutK: x.rowKey, empresaId: a.empresaId, fecha: a.fecha, hora: a.hora,
        contratista: a.contratista || '', registradoPorNombre: a.registradoPorNombre || '' });
    }
  }
  asistencias.sort((a, b) => (b.fecha + b.hora).localeCompare(a.fecha + a.hora));

  const historial = [];
  for (const x of todas) historial.push(...(await leerHistorial(x.rowKey)).map(h => ({ ...h, rutK: x.rowKey })));
  historial.sort((a, b) => String(b.fecha).localeCompare(String(a.fecha)));

  // Las fotos quedaron con el id que tenía la persona en el teléfono al sacarlas
  const ids = new Set();
  for (const x of todas) { ids.add(`P-${x.rowKey}`); if (x.idPrincipal) ids.add(x.idPrincipal); aLista(x.idsLegacy).forEach(i => ids.add(i)); }
  const tD = await tabla(NOMBRES.DOCS);
  const documentos = [];
  for (const id of ids) if (idValido(id)) documentos.push(...(await listar(tD, odata`PartitionKey eq ${id}`)).map(docPublico));

  return {
    persona: { ...haciaTelefono(p), creadoEn: p.creadoEn || null },
    // QR de autoservicio: si ya registró su cédula (solo la fecha; el dato nunca se guarda ni se muestra)
    qr: { cedulaRegistrada: !!p.qrDocHuella, desde: p.qrDocDesde || null, fallosHoy: p.qrFallosDia === new Intl.DateTimeFormat('en-CA', { timeZone: 'America/Santiago' }).format(new Date()) ? (p.qrFallos || 0) : 0 },
    fusionadas: fusionadas.map(f => haciaTelefono(f)),
    asistencias, historial, documentos,
  };
}

async function cambiarEstado(rutK, { estado, motivo } = {}, perfil) {
  if (!RUTK.test(rutK || '')) return { status: 400, motivo: 'RUT inválido' };
  if (!ESTADOS.includes(estado)) return { status: 400, motivo: 'Estado inválido' };
  const m = motivo ? texto(motivo, 300) : '';
  if (motivo && m === null) return { status: 400, motivo: 'Motivo demasiado largo' };
  if (estado === 'BLOQUEADO' && !m) return { status: 400, motivo: 'Para bloquear hay que indicar el motivo' };
  const t = await tabla(NOMBRES.PER);
  const p = await leer(t, 'P', rutK);
  if (!p) return { status: 404, motivo: 'Persona no encontrada' };
  if (p.estado === 'FUSIONADA') return { status: 409, motivo: 'Está fusionada con otra persona: primero sepárala' };
  if ((p.estado || 'ACTIVO') === estado && (p.motivoEstado || '') === (m || '')) return { ok: true, sinCambios: true };
  await t.updateEntity({ partitionKey: 'P', rowKey: rutK, estado, motivoEstado: m || '', actualizadoEn: ahoraIso() }, 'Merge');
  await anotar(rutK, 'ESTADO', { estado: p.estado || 'ACTIVO', motivo: p.motivoEstado || '' }, { estado, motivo: m || '' }, quien(perfil), m || '');
  return { ok: true };
}

async function fusionar({ principal, duplicado, motivo } = {}, perfil) {
  if (!RUTK.test(principal || '') || !RUTK.test(duplicado || '')) return { status: 400, motivo: 'RUT inválido' };
  if (principal === duplicado) return { status: 400, motivo: 'Es la misma persona' };
  const m = texto(motivo || '', 300);
  if (!m) return { status: 400, motivo: 'Indica el motivo de la fusión' };
  const t = await tabla(NOMBRES.PER);
  const [P, D] = [await leer(t, 'P', principal), await leer(t, 'P', duplicado)];
  if (!P || !D) return { status: 404, motivo: 'Persona no encontrada' };
  if (P.estado === 'FUSIONADA') return { status: 409, motivo: 'La persona principal ya está fusionada en otra' };
  if (D.estado === 'FUSIONADA') return { status: 409, motivo: 'Esa persona ya está fusionada' };
  if (aLista(D.fusionadas).length) return { status: 409, motivo: 'La persona a fusionar tiene otras fusionadas: sepáralas primero' };
  const ahora = ahoraIso();
  await t.updateEntity({ partitionKey: 'P', rowKey: duplicado, estado: 'FUSIONADA', estadoAntesFusion: D.estado || 'ACTIVO',
    motivoEstadoAntesFusion: D.motivoEstado || '', motivoEstado: m, fusionadaEn: principal, actualizadoEn: ahora }, 'Merge');
  const fus = new Set(aLista(P.fusionadas)); fus.add(duplicado);
  const emp = new Set(aLista(P.empresas)); aLista(D.empresas).forEach(e => emp.add(e));
  await t.updateEntity({ partitionKey: 'P', rowKey: principal, fusionadas: [...fus].join('|'), empresas: aTexto([...emp]), actualizadoEn: ahora }, 'Merge');
  const por = quien(perfil);
  await anotar(duplicado, 'FUSION', { estado: D.estado || 'ACTIVO' }, { estado: 'FUSIONADA', en: principal, rut: P.rut, nombre: P.nombre }, por, m);
  await anotar(principal, 'FUSION', null, { recibe: duplicado, rut: D.rut, nombre: D.nombre }, por, m);
  return { ok: true };
}

async function separar({ duplicado } = {}, perfil) {
  if (!RUTK.test(duplicado || '')) return { status: 400, motivo: 'RUT inválido' };
  const t = await tabla(NOMBRES.PER);
  const D = await leer(t, 'P', duplicado);
  if (!D) return { status: 404, motivo: 'Persona no encontrada' };
  if (D.estado !== 'FUSIONADA' || !D.fusionadaEn) return { status: 409, motivo: 'Esa persona no está fusionada' };
  const ahora = ahoraIso();
  await t.updateEntity({ partitionKey: 'P', rowKey: duplicado, estado: D.estadoAntesFusion || 'ACTIVO',
    motivoEstado: D.motivoEstadoAntesFusion || '', fusionadaEn: '', estadoAntesFusion: '', motivoEstadoAntesFusion: '', actualizadoEn: ahora }, 'Merge');
  const P = await leer(t, 'P', D.fusionadaEn);
  if (P) {
    const fus = aLista(P.fusionadas).filter(k => k !== duplicado);
    await t.updateEntity({ partitionKey: 'P', rowKey: P.rowKey, fusionadas: fus.join('|'), actualizadoEn: ahora }, 'Merge');
  }
  const por = quien(perfil);
  await anotar(duplicado, 'SEPARACION', { estado: 'FUSIONADA', en: D.fusionadaEn }, { estado: D.estadoAntesFusion || 'ACTIVO' }, por);
  if (P) await anotar(P.rowKey, 'SEPARACION', { tenia: duplicado }, null, por);
  return { ok: true };
}

/**
 * "No son la misma persona": quita a un grupo de la lista de posibles duplicados (mismo nombre, distinto RUT).
 * Solo agrega una marca; se puede deshacer fusionando después si correspondía.
 */
async function marcarDistintas({ ruts } = {}, perfil) {
  if (!Array.isArray(ruts) || ruts.length < 2 || ruts.length > 20 || !ruts.every(k => RUTK.test(k || ''))) return { status: 400, motivo: 'Indica al menos dos personas' };
  const t = await tabla(NOMBRES.PER);
  const filas = [];
  for (const k of new Set(ruts)) { const p = await leer(t, 'P', k); if (!p) return { status: 404, motivo: 'Persona no encontrada' }; filas.push(p); }
  for (const p of filas) {
    const set = new Set(aLista(p.distintas)); filas.forEach(o => { if (o.rowKey !== p.rowKey) set.add(o.rowKey); });
    await t.updateEntity({ partitionKey: 'P', rowKey: p.rowKey, distintas: [...set].join('|') }, 'Merge');
    await anotar(p.rowKey, 'DISTINTAS', null, { de: filas.filter(o => o.rowKey !== p.rowKey).map(o => o.rowKey) }, quien(perfil));
  }
  return { ok: true };
}

/* -------------------------------------------------------------- Contratistas */

const CONT_TIPOS_DOC = new Set(['CONTRATO', 'F30', 'F30_1', 'SEGURO', 'OTRO']);
const pkContratista = (id) => `CONT_${id}`;

async function actualizarContratista(id, d = {}, perfil) {
  if (!idValido(id)) return { status: 400, motivo: 'Contratista inválido' };
  const t = await tabla(NOMBRES.CONT);
  const c = await leer(t, 'C', id);
  if (!c || c.fusionadoConId) return { status: 404, motivo: 'Contratista no encontrado' };
  const nombre = texto(d.nombre, 200);
  if (!nombre) return { status: 400, motivo: 'La razón social es obligatoria' };
  let rut = '';
  if (d.rut) { rut = normalizarRut(d.rut); if (!rut) return { status: 400, motivo: 'RUT del contratista inválido' }; }
  const campo = (v, max) => (v === undefined || v === null || v === '') ? '' : texto(String(v), max);
  const contactoNombre = campo(d.contactoNombre, 120), contactoTelefono = campo(d.contactoTelefono, 40), contactoCorreo = campo(d.contactoCorreo, 120);
  if ([contactoNombre, contactoTelefono, contactoCorreo].some(v => v === null)) return { status: 400, motivo: 'Datos de contacto demasiado largos' };
  if (contactoCorreo && !/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(contactoCorreo)) return { status: 400, motivo: 'Correo de contacto inválido' };
  let empresas = aLista(c.empresas || EMPRESA_POR_DEFECTO);
  if (Array.isArray(d.empresas)) {
    const validas = [];
    for (const e of d.empresas) if (typeof e === 'string' && await empresaExiste(e)) validas.push(e);
    if (!validas.length) return { status: 400, motivo: 'Debe operar en al menos una empresa' };
    empresas = validas;
  }
  const antes = { nombre: c.nombre, rut: c.rut || '', contactoNombre: c.contactoNombre || '', contactoTelefono: c.contactoTelefono || '',
    contactoCorreo: c.contactoCorreo || '', empresas: aLista(c.empresas || EMPRESA_POR_DEFECTO), activo: c.activo !== false };
  const despues = { nombre, rut, contactoNombre, contactoTelefono, contactoCorreo, empresas, activo: d.activo === undefined ? antes.activo : d.activo !== false };
  if (JSON.stringify(antes) === JSON.stringify(despues)) return { ok: true, sinCambios: true };
  await t.updateEntity({ partitionKey: 'C', rowKey: id, ...despues, empresas: aTexto(empresas), actualizadoEn: ahoraIso() }, 'Merge');
  await anotar(pkContratista(id), 'FICHA', antes, despues, quien(perfil));
  return { ok: true };
}

async function documentosContratista(id) {
  if (!idValido(id)) return [];
  return (await listar(await tabla(NOMBRES.DOCS), odata`PartitionKey eq ${pkContratista(id)}`)).map(docPublico);
}

/** Sube un documento de contratista (JPEG o PDF) con vencimiento opcional. */
async function subirDocContratista(id, m, datos, perfil) {
  if (!idValido(id)) return { status: 400, motivo: 'Contratista inválido' };
  const c = await leer(await tabla(NOMBRES.CONT), 'C', id);
  if (!c) return { status: 404, motivo: 'Contratista no encontrado' };
  if (!UUID.test(m?.id || '') || !CONT_TIPOS_DOC.has(m.tipo)) return { status: 400, motivo: 'Datos del documento inválidos' };
  if (m.vence && !FECHA.test(m.vence)) return { status: 400, motivo: 'Fecha de vencimiento inválida' };
  if (!datos?.length || datos.length > 10 * 1024 * 1024) return { status: 400, motivo: 'Archivo vacío o de más de 10 MB' };
  const esPdf = datos.slice(0, 4).toString('latin1') === '%PDF';
  const esJpg = datos[0] === 0xFF && datos[1] === 0xD8;
  if (!esPdf && !esJpg) return { status: 400, motivo: 'El archivo debe ser PDF o JPEG' };
  const t = await tabla(NOMBRES.DOCS);
  const pk = pkContratista(id);
  if (await leer(t, pk, m.id)) return { status: 409, motivo: 'Ya recibido' };
  const ruta = `contratistas/${id}/${m.id}.${esPdf ? 'pdf' : 'jpg'}`;
  const contentType = esPdf ? 'application/pdf' : 'image/jpeg';
  const hash = crypto.createHash('sha256').update(datos).digest('hex');
  const cont = blobs(); await cont.createIfNotExists();
  await cont.getBlockBlobClient(ruta).uploadData(datos, { blobHTTPHeaders: { blobContentType: contentType }, metadata: { tipo: m.tipo, sha256: hash } });
  const por = quien(perfil);
  await t.upsertEntity({ partitionKey: pk, rowKey: m.id, tipo: m.tipo, blobRuta: ruta, bytes: datos.length, sha256: hash, contentType,
    nombreArchivo: texto(m.nombreArchivo || '', 200) || '', vence: m.vence || '', tomadoEn: ahoraIso(),
    tomadoPorId: por.id, tomadoPorNombre: por.nombre, recibidoEnUtc: ahoraIso() }, 'Replace');
  await anotar(pk, 'DOCUMENTO', null, { id: m.id, tipo: m.tipo, vence: m.vence || '' }, por);
  return { ok: true, id: m.id };
}

/** Fija o quita la fecha de vencimiento de cualquier documento (persona o contratista). No toca el archivo. */
async function fijarVencimiento({ pk, id, vence } = {}, perfil) {
  if (!idValido(pk) || !UUID.test(id || '')) return { status: 400, motivo: 'Documento inválido' };
  if (vence && !FECHA.test(vence)) return { status: 400, motivo: 'Fecha inválida' };
  const t = await tabla(NOMBRES.DOCS);
  const d = await leer(t, pk, id);
  if (!d) return { status: 404, motivo: 'Documento no encontrado' };
  if ((d.vence || '') === (vence || '')) return { ok: true, sinCambios: true };
  await t.updateEntity({ partitionKey: pk, rowKey: id, vence: vence || '' }, 'Merge');
  const hpk = pk.startsWith('CONT_') ? pk : (pk.startsWith('P-') ? pk.slice(2) : pk);
  await anotar(hpk, 'VENCIMIENTO', { id, vence: d.vence || '' }, { id, vence: vence || '' }, quien(perfil));
  return { ok: true };
}

/** Descarga el archivo de un documento (siempre con sesión: datos personales). */
async function archivo(pk, id) {
  if (!idValido(pk) || !UUID.test(id || '')) return null;
  const d = await leer(await tabla(NOMBRES.DOCS), pk, id);
  if (!d) return null;
  const buf = await blobs().getBlockBlobClient(d.blobRuta).downloadToBuffer();
  return { buf, contentType: d.contentType || 'image/jpeg', nombre: d.nombreArchivo || `${d.tipo}.${(d.contentType || '').includes('pdf') ? 'pdf' : 'jpg'}` };
}

const historialContratista = (id) => idValido(id) ? leerHistorial(pkContratista(id)) : [];

module.exports = {
  ESTADOS, CONT_TIPOS_DOC, fichaPersona, cambiarEstado, fusionar, separar, marcarDistintas,
  actualizarContratista, documentosContratista, subirDocContratista, fijarVencimiento, archivo, historialContratista, docPublico,
};
