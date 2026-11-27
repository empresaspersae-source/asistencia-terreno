// GET  /api/v2/empresas         — empresas activas (nombre, color). Sin sesión: la app las necesita para arrancar.
// GET  /api/v2/yo               — perfil de quien llama: rol y empresas permitidas.
// POST /api/v2/admin/migrar     — migración Fase 0 → Fase 1. Solo ADMIN con sesión. ?simular=1 no escribe nada.
const { app } = require('@azure/functions');
const { listarEmpresas } = require('../lib/empresas');
const { obtenerPerfil, exigirAdmin } = require('../lib/perfil');
const { migrar } = require('../lib/migracion');

async function empresas() {
  return { jsonBody: await listarEmpresas(), headers: { 'Cache-Control': 'no-store' } };
}

async function yo(request) {
  const { perfil, error } = await obtenerPerfil(request);
  if (error) return error;
  return {
    jsonBody: { conSesion: perfil.conSesion, email: perfil.usuario.email || null, rol: perfil.rol, empresas: perfil.empresas },
    headers: { 'Cache-Control': 'no-store' },
  };
}

async function migrarHandler(request, context) {
  const { error } = await exigirAdmin(request);
  if (error) return error;
  const simular = new URL(request.url).searchParams.get('simular') !== '0';
  try {
    return { jsonBody: await migrar({ simular }) };
  } catch (err) {
    context.error('migracion', err.message);
    return { status: 500, jsonBody: { motivo: `Error en la migración: ${err.message}` } };
  }
}

app.http('v2Empresas', { route: 'v2/empresas', methods: ['GET'], authLevel: 'anonymous', handler: empresas });
app.http('v2Yo', { route: 'v2/yo', methods: ['GET'], authLevel: 'anonymous', handler: yo });
app.http('v2Migrar', { route: 'v2/admin/migrar', methods: ['POST'], authLevel: 'anonymous', handler: migrarHandler });
module.exports = { empresas, yo, migrarHandler };
