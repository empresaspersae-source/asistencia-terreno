// POST /api/documentos                     — una foto por petición (multipart: "metadatos" JSON + "archivo" JPEG).
// GET  /api/documentos?trabajadorId=...     — lista de documentos de una persona (panel web).
// GET  /api/documentos/{trabajadorId}/{id}  — la imagen (solo usuarios con sesión; el contenedor es privado).
const { app } = require('@azure/functions');
const crypto = require('node:crypto');
const { NOMBRES, tabla, leer, listar, blobs, odata } = require('../lib/tablas');
const { exigirUsuario } = require('../lib/auth');
const { UUID, idValido, texto } = require('../lib/validar');
const { docPublico } = require('../lib/fichas');
const { auditar } = require('../lib/auditoria');

const TIPOS = new Set(['CARNET_FRENTE', 'CARNET_REVERSO', 'CONTRATO', 'OTRO']);
const MAX_BYTES = 8 * 1024 * 1024;

async function subir(request, context) {
  const { usuario, error } = exigirUsuario(request); if (error) return error;
  let form;
  try { form = await request.formData(); } catch { return { status: 400, jsonBody: { motivo: 'Formato inválido' } }; }
  let m;
  try { m = JSON.parse(form.get('metadatos')); } catch { return { status: 400, jsonBody: { motivo: 'Metadatos inválidos' } }; }
  const archivo = form.get('archivo');
  if (!UUID.test(m?.id || '') || !idValido(m.trabajadorId) || !TIPOS.has(m.tipo)) return { status: 400, jsonBody: { motivo: 'Datos del documento inválidos' } };
  if (!archivo || typeof archivo.arrayBuffer !== 'function') return { status: 400, jsonBody: { motivo: 'Falta la imagen' } };

  const datos = Buffer.from(await archivo.arrayBuffer());
  if (!datos.length || datos.length > MAX_BYTES) return { status: 400, jsonBody: { motivo: 'Imagen vacía o demasiado grande' } };
  if (!(datos[0] === 0xFF && datos[1] === 0xD8)) return { status: 400, jsonBody: { motivo: 'La imagen debe ser JPEG' } };
  const hash = crypto.createHash('sha256').update(datos).digest('hex');
  if (m.sha256 && m.sha256 !== hash) return { status: 400, jsonBody: { motivo: 'La imagen llegó alterada (huella distinta)' } };

  const t = await tabla(NOMBRES.DOCS);
  if (await leer(t, m.trabajadorId, m.id)) return { status: 409, jsonBody: { motivo: 'Ya recibido' } }; // la app lo marca como enviado

  const ruta = `${m.trabajadorId}/${m.id}.jpg`;
  try {
    const c = blobs();
    await c.createIfNotExists();
    await c.getBlockBlobClient(ruta).uploadData(datos, {
      blobHTTPHeaders: { blobContentType: 'image/jpeg' },
      metadata: { tipo: m.tipo, sha256: hash },
    });
    await t.upsertEntity({
      partitionKey: m.trabajadorId, rowKey: m.id, tipo: m.tipo, blobRuta: ruta, bytes: datos.length,
      ancho: Number.isInteger(m.ancho) ? m.ancho : 0, alto: Number.isInteger(m.alto) ? m.alto : 0, sha256: hash,
      tomadoEn: m.tomadoEn || new Date().toISOString(), tomadoPorId: texto(m.tomadoPorId, 64) || usuario.id,
      tomadoPorNombre: texto(m.tomadoPorNombre, 200) || usuario.email || '', dispositivoId: texto(m.dispositivoId, 64) || '',
      recibidoEnUtc: new Date().toISOString(),
    }, 'Replace');
    const rutK = m.trabajadorId.startsWith('P-') ? m.trabajadorId.slice(2) : '';
    await auditar({ tipo: 'DOCUMENTO_SUBIDO', usuario: { id: usuario.id, nombre: texto(m.tomadoPorNombre, 200) || usuario.email || 'Sin sesión', email: usuario.email || '', conSesion: usuario.id !== 'sin-sesion' },
      dispositivoId: texto(m.dispositivoId, 64) || '', entidad: 'DOCUMENTO', entidadId: m.id, rut: rutK, origen: 'telefono',
      resumen: `Foto ${m.tipo} de ${m.trabajadorId} (${Math.round(datos.length / 1024)} KB)`, despues: { tipo: m.tipo, bytes: datos.length, trabajadorId: m.trabajadorId } }, context);
  } catch (err) {
    context.error('documento', m.id, err.message);
    return { status: 500, jsonBody: { motivo: 'Error del servidor' } };
  }
  return { status: 201, jsonBody: { id: m.id } };
}

async function listarDocs(request) {
  const { error } = exigirUsuario(request); if (error) return error;
  const tid = new URL(request.url).searchParams.get('trabajadorId');
  const t = await tabla(NOMBRES.DOCS);
  const l = tid
    ? (idValido(tid) ? await listar(t, odata`PartitionKey eq ${tid}`) : [])
    : await listar(t); // resumen general (panel: quién tiene documentos)
  return {
    jsonBody: l.map(docPublico),
    headers: { 'Cache-Control': 'no-store' },
  };
}

async function verImagen(request) {
  const { error } = exigirUsuario(request, { estricto: true }); if (error) return error; // fotos de cédula: siempre con sesión
  const { trabajadorId, id } = request.params;
  if (!idValido(trabajadorId) || !UUID.test(id || '')) return { status: 400 };
  const d = await leer(await tabla(NOMBRES.DOCS), trabajadorId, id);
  if (!d) return { status: 404 };
  const buf = await blobs().getBlockBlobClient(d.blobRuta).downloadToBuffer();
  return { body: buf, headers: { 'Content-Type': 'image/jpeg', 'Cache-Control': 'private, max-age=300' } };
}

app.http('documentosSubir', { route: 'documentos', methods: ['POST'], authLevel: 'anonymous', handler: subir });
app.http('documentosListar', { route: 'documentos', methods: ['GET'], authLevel: 'anonymous', handler: listarDocs });
app.http('documentosVer', { route: 'documentos/{trabajadorId}/{id}', methods: ['GET'], authLevel: 'anonymous', handler: verImagen });
module.exports = { subir, listarDocs, verImagen };
