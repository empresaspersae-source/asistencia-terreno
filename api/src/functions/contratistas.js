// Contratistas.
//   v2: POST /api/v2/contratistas/lote    GET /api/v2/contratistas?empresa=SANTA_ANA|TODAS
//   v1: POST /api/contratistas/lote       GET /api/contratistas   (versión anterior de la app → SANTA ANA)
const { app } = require('@azure/functions');
const { obtenerPerfil, puedeEmpresa, puedeEscribir, prohibido } = require('../lib/perfil');
const { recibirContratistas, listarContratistas } = require('../lib/contratistas');
const { lote } = require('../lib/validar');
const { EMPRESA_POR_DEFECTO } = require('../lib/empresas');
const { empresasConsulta } = require('./personas');

async function recibir(request, context) {
  const { perfil, error } = await obtenerPerfil(request); if (error) return error;
  if (!puedeEscribir(perfil)) return prohibido('Tu rol es solo de consulta');
  const { lista, error: e } = lote(await request.json().catch(() => null), 'contratistas'); if (e) return { status: 400, jsonBody: { motivo: e } };
  try { return { jsonBody: await recibirContratistas(lista, perfil) }; }
  catch (err) { context.error('contratistas', err.message); return { status: 500, jsonBody: { motivo: 'Error del servidor' } }; }
}

async function listarV2(request) {
  const { empresas, error } = await empresasConsulta(request); if (error) return error;
  return { jsonBody: await listarContratistas(empresas), headers: { 'Cache-Control': 'no-store' } };
}

async function listarV1(request) {
  const { perfil, error } = await obtenerPerfil(request); if (error) return error;
  if (!puedeEmpresa(perfil, EMPRESA_POR_DEFECTO)) return prohibido('Sin permiso');
  return { jsonBody: await listarContratistas([EMPRESA_POR_DEFECTO]), headers: { 'Cache-Control': 'no-store' } };
}

app.http('v2ContratistasLote', { route: 'v2/contratistas/lote', methods: ['POST'], authLevel: 'anonymous', handler: recibir });
app.http('v2ContratistasListar', { route: 'v2/contratistas', methods: ['GET'], authLevel: 'anonymous', handler: listarV2 });
app.http('v1ContratistasLote', { route: 'contratistas/lote', methods: ['POST'], authLevel: 'anonymous', handler: recibir });
app.http('v1ContratistasListar', { route: 'contratistas', methods: ['GET'], authLevel: 'anonymous', handler: listarV1 });
module.exports = { recibir, listarV2, listarV1 };
