// Fase 2 — Fichas 360° (panel web).
//   GET  /api/v2/personas/{rutK}/ficha            datos, asistencias de toda su historia, historial y documentos
//   POST /api/v2/personas/{rutK}/estado           { estado: ACTIVO|INACTIVO|BLOQUEADO, motivo }      (sesión)
//   POST /api/v2/personas/fusionar                { principal, duplicado, motivo }  reversible       (sesión ADMIN)
//   POST /api/v2/personas/separar                 { duplicado }                                      (sesión ADMIN)
//   POST /api/v2/personas/distintas               { ruts: [...] } "no son la misma persona"             (sesión)
//   GET  /api/v2/contratistas/{id}/ficha          historial y documentos del contratista
//   POST /api/v2/contratistas/{id}/ficha          { nombre, rut, contactoNombre, contactoTelefono, contactoCorreo, empresas, activo } (sesión)
//   POST /api/v2/contratistas/{id}/documentos     multipart: metadatos { id, tipo, vence, nombreArchivo } + archivo PDF/JPEG (sesión)
//   POST /api/v2/documentos/vencimiento           { pk, id, vence }                                  (sesión)
//   GET  /api/v2/archivo/{pk}/{id}                el archivo (sesión: datos personales)
// Todo lo que modifica exige sesión @monfrut.cl aunque la app esté en modo abierto, y queda anotado.
const { app } = require('@azure/functions');
const { obtenerPerfil, exigirAdmin, puedeEscribir, prohibido } = require('../lib/perfil');
const f = require('../lib/fichas');

const responder = (r) => r.status ? { status: r.status, jsonBody: { motivo: r.motivo } } : { jsonBody: r };
const SIN_CACHE = { 'Cache-Control': 'no-store' };

async function editor(request) {
  const r = await obtenerPerfil(request, { estricto: true });
  if (r.error) return r;
  if (!puedeEscribir(r.perfil)) return { error: prohibido('Tu rol es solo de consulta') };
  return r;
}

const envolver = (fn) => async (request, context) => {
  try { return await fn(request, context); }
  catch (err) { context.error('fichas', err.message); return { status: 500, jsonBody: { motivo: 'Error del servidor' } }; }
};

async function fichaPersona(request) {
  const { perfil, error } = await obtenerPerfil(request); if (error) return error;
  const ficha = await f.fichaPersona(request.params.rutK, perfil.rol === 'ADMIN' ? null : perfil.empresas);
  if (!ficha) return { status: 404, jsonBody: { motivo: 'Persona no encontrada' } };
  return { jsonBody: ficha, headers: SIN_CACHE };
}

async function estado(request) {
  const { perfil, error } = await editor(request); if (error) return error;
  return responder(await f.cambiarEstado(request.params.rutK, await request.json().catch(() => ({})), perfil));
}

async function fusionar(request) {
  const { perfil, error } = await exigirAdmin(request); if (error) return error;
  return responder(await f.fusionar(await request.json().catch(() => ({})), perfil));
}

async function separar(request) {
  const { perfil, error } = await exigirAdmin(request); if (error) return error;
  return responder(await f.separar(await request.json().catch(() => ({})), perfil));
}

async function distintas(request) {
  const { perfil, error } = await editor(request); if (error) return error;
  return responder(await f.marcarDistintas(await request.json().catch(() => ({})), perfil));
}

async function fichaContratista(request) {
  const { error } = await obtenerPerfil(request); if (error) return error;
  const id = request.params.id;
  return { jsonBody: { historial: await f.historialContratista(id), documentos: await f.documentosContratista(id) }, headers: SIN_CACHE };
}

async function guardarContratista(request) {
  const { perfil, error } = await editor(request); if (error) return error;
  return responder(await f.actualizarContratista(request.params.id, await request.json().catch(() => ({})), perfil));
}

async function subirDocContratista(request) {
  const { perfil, error } = await editor(request); if (error) return error;
  let form, m;
  try { form = await request.formData(); m = JSON.parse(form.get('metadatos')); } catch { return { status: 400, jsonBody: { motivo: 'Formato inválido' } }; }
  const a = form.get('archivo');
  if (!a || typeof a.arrayBuffer !== 'function') return { status: 400, jsonBody: { motivo: 'Falta el archivo' } };
  const r = await f.subirDocContratista(request.params.id, m, Buffer.from(await a.arrayBuffer()), perfil);
  return r.status ? responder(r) : { status: 201, jsonBody: r };
}

async function vencimiento(request) {
  const { perfil, error } = await editor(request); if (error) return error;
  return responder(await f.fijarVencimiento(await request.json().catch(() => ({})), perfil));
}

async function verArchivo(request) {
  const { error } = await obtenerPerfil(request, { estricto: true }); if (error) return error;
  const r = await f.archivo(request.params.pk, request.params.id);
  if (!r) return { status: 404 };
  return { body: r.buf, headers: { 'Content-Type': r.contentType, 'Cache-Control': 'private, max-age=300',
    'Content-Disposition': `inline; filename="${r.nombre.replace(/[^\w.\- ]/g, '_')}"` } };
}

const h = (name, route, methods, fn) => app.http(name, { route, methods, authLevel: 'anonymous', handler: envolver(fn) });
h('v2PersonaFicha', 'v2/personas/{rutK}/ficha', ['GET'], fichaPersona);
h('v2PersonaEstado', 'v2/personas/{rutK}/estado', ['POST'], estado);
h('v2PersonasFusionar', 'v2/personas/fusionar', ['POST'], fusionar);
h('v2PersonasSeparar', 'v2/personas/separar', ['POST'], separar);
h('v2PersonasDistintas', 'v2/personas/distintas', ['POST'], distintas);
h('v2ContratistaFichaVer', 'v2/contratistas/{id}/ficha', ['GET'], fichaContratista);
h('v2ContratistaFichaGuardar', 'v2/contratistas/{id}/ficha', ['POST'], guardarContratista);
h('v2ContratistaDocumentos', 'v2/contratistas/{id}/documentos', ['POST'], subirDocContratista);
h('v2DocumentoVencimiento', 'v2/documentos/vencimiento', ['POST'], vencimiento);
h('v2Archivo', 'v2/archivo/{pk}/{id}', ['GET'], verArchivo);

module.exports = { fichaPersona, estado, fusionar, separar, distintas, fichaContratista, guardarContratista, subirDocContratista, vencimiento, verArchivo };
