// Asistencia rápida (foto + contratista, se identifica después).
//   POST /api/v2/rapidas/lote        { rapidas: [...] }                       teléfono (como las asistencias)
//   POST /api/v2/rapidas/foto        multipart: "metadatos" + "archivo"       teléfono
//   GET  /api/v2/rapidas?empresa&desde&hasta[&estado=PENDIENTE]             teléfono y panel
//   GET  /api/v2/rapidas/foto/{empresa}/{fecha}/{id}                         la foto (siempre con sesión @monfrut.cl)
//   POST /api/v2/rapidas/identificar { empresaId, fecha, id, rut, nombres?, apellidos?, contratistaId?, guardarFotoComo? }  panel
//   POST /api/v2/rapidas/descartar   { empresaId, fecha, id, motivo }         panel
const { app } = require('@azure/functions');
const { obtenerPerfil, puedeEscribir, prohibido } = require('../lib/perfil');
const { recibirRapidas, subirFoto, leerFoto, consultarRapidas, identificarRapida, descartarRapida } = require('../lib/rapidas');
const { lote, FECHA } = require('../lib/validar');
const { listarEmpresas } = require('../lib/empresas');
const { empresasConsulta } = require('./personas');

const SIN_CACHE = { 'Cache-Control': 'no-store' };
const responder = (r) => r.status ? { status: r.status, jsonBody: { motivo: r.motivo, ...(r.personaNueva ? { personaNueva: true } : {}) } } : { jsonBody: r };
const envolver = (fn) => async (request, context) => {
  try { return await fn(request, context); }
  catch (err) { context.error('rapidas', err.message); return { status: 500, jsonBody: { motivo: 'Error del servidor' } }; }
};

async function recibir(request, context) {
  const { perfil, error } = await obtenerPerfil(request); if (error) return error;
  if (!puedeEscribir(perfil)) return prohibido('Tu rol es solo de consulta');
  const { lista, error: e } = lote(await request.json().catch(() => null), 'rapidas'); if (e) return { status: 400, jsonBody: { motivo: e } };
  return { jsonBody: await recibirRapidas(lista, perfil, { contexto: context }) };
}

async function foto(request) {
  const { perfil, error } = await obtenerPerfil(request); if (error) return error;
  if (!puedeEscribir(perfil)) return prohibido('Tu rol es solo de consulta');
  let form, m;
  try { form = await request.formData(); m = JSON.parse(form.get('metadatos')); } catch { return { status: 400, jsonBody: { motivo: 'Formato inválido' } }; }
  const archivo = form.get('archivo');
  if (!archivo || typeof archivo.arrayBuffer !== 'function') return { status: 400, jsonBody: { motivo: 'Falta la imagen' } };
  const r = await subirFoto(m, Buffer.from(await archivo.arrayBuffer()), perfil);
  return r.status ? { status: r.status, jsonBody: { motivo: r.motivo } } : { status: 201, jsonBody: r };
}

async function listarR(request) {
  const q = new URL(request.url).searchParams;
  const desde = q.get('desde'), hasta = q.get('hasta') || desde;
  if (!FECHA.test(desde || '') || !FECHA.test(hasta || '') || desde > hasta) return { status: 400, jsonBody: { motivo: 'Indica desde y hasta (AAAA-MM-DD)' } };
  if ((new Date(hasta) - new Date(desde)) / 864e5 > 92) return { status: 400, jsonBody: { motivo: 'Máximo 3 meses por consulta' } };
  const { empresas, error } = await empresasConsulta(request); if (error) return error;
  const ids = empresas || (await listarEmpresas()).map(e => e.id);
  return { jsonBody: await consultarRapidas(ids, desde, hasta, { estado: q.get('estado') || '' }), headers: SIN_CACHE };
}

async function verFoto(request) {
  const { perfil, error } = await obtenerPerfil(request, { estricto: true }); if (error) return error; // puede ser una cédula
  const { empresa, fecha, id } = request.params;
  if (perfil.rol !== 'ADMIN' && !perfil.empresas.includes(empresa)) return prohibido('Sin acceso a esa empresa');
  const buf = await leerFoto(empresa, fecha, id);
  return buf ? { body: buf, headers: { 'Content-Type': 'image/jpeg', 'Cache-Control': 'private, max-age=300' } } : { status: 404 };
}

async function identificar(request, context) {
  const { perfil, error } = await obtenerPerfil(request, { estricto: true }); if (error) return error;
  if (!puedeEscribir(perfil)) return prohibido('Tu rol es solo de consulta');
  return responder(await identificarRapida(await request.json().catch(() => ({})), perfil, { contexto: context }));
}

async function descartar(request, context) {
  const { perfil, error } = await obtenerPerfil(request, { estricto: true }); if (error) return error;
  if (!puedeEscribir(perfil)) return prohibido('Tu rol es solo de consulta');
  return responder(await descartarRapida(await request.json().catch(() => ({})), perfil, { contexto: context }));
}

const h = (name, route, methods, fn) => app.http(name, { route, methods, authLevel: 'anonymous', handler: envolver(fn) });
h('v2RapidasLote', 'v2/rapidas/lote', ['POST'], recibir);
h('v2RapidasFoto', 'v2/rapidas/foto', ['POST'], foto);
h('v2RapidasListar', 'v2/rapidas', ['GET'], listarR);
h('v2RapidasVerFoto', 'v2/rapidas/foto/{empresa}/{fecha}/{id}', ['GET'], verFoto);
h('v2RapidasIdentificar', 'v2/rapidas/identificar', ['POST'], identificar);
h('v2RapidasDescartar', 'v2/rapidas/descartar', ['POST'], descartar);
module.exports = { recibir, foto, listarR, verFoto, identificar, descartar };
