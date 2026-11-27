// Personas (antes "trabajadores").
//   v2: POST /api/v2/personas/lote        GET /api/v2/personas?empresa=SANTA_ANA|TODAS
//   v1: POST /api/trabajadores/lote       GET /api/trabajadores   (versión anterior de la app → SANTA ANA)
const { app } = require('@azure/functions');
const { obtenerPerfil, esAdmin, puedeEmpresa, puedeEscribir, prohibido } = require('../lib/perfil');
const { recibirPersonas, listarPersonas } = require('../lib/personas');
const { lote } = require('../lib/validar');
const { EMPRESA_POR_DEFECTO } = require('../lib/empresas');

async function recibir(request, context, clave) {
  const { perfil, error } = await obtenerPerfil(request); if (error) return error;
  if (!puedeEscribir(perfil)) return prohibido('Tu rol es solo de consulta');
  const { lista, error: e } = lote(await request.json().catch(() => null), clave); if (e) return { status: 400, jsonBody: { motivo: e } };
  try { return { jsonBody: await recibirPersonas(lista, perfil) }; }
  catch (err) { context.error('personas', err.message); return { status: 500, jsonBody: { motivo: 'Error del servidor' } }; }
}

/** empresa=TODAS (vista consolidada) solo para ADMIN con sesión. */
async function empresasConsulta(request) {
  const emp = new URL(request.url).searchParams.get('empresa') || EMPRESA_POR_DEFECTO;
  if (emp === 'TODAS') {
    const r = await obtenerPerfil(request, { estricto: true });
    if (r.error) return r;
    if (!esAdmin(r.perfil)) return { error: prohibido('La vista de todas las empresas es solo para administradores') };
    return { empresas: null };
  }
  const r = await obtenerPerfil(request);
  if (r.error) return r;
  if (!puedeEmpresa(r.perfil, emp)) return { error: prohibido('Sin permiso para esa empresa') };
  return { empresas: [emp] };
}

async function listarV2(request) {
  const { empresas, error } = await empresasConsulta(request); if (error) return error;
  return { jsonBody: await listarPersonas(empresas), headers: { 'Cache-Control': 'no-store' } };
}

async function listarV1(request) {
  const { perfil, error } = await obtenerPerfil(request); if (error) return error;
  if (!puedeEmpresa(perfil, EMPRESA_POR_DEFECTO)) return prohibido('Sin permiso');
  return { jsonBody: await listarPersonas([EMPRESA_POR_DEFECTO]), headers: { 'Cache-Control': 'no-store' } };
}

app.http('v2PersonasLote', { route: 'v2/personas/lote', methods: ['POST'], authLevel: 'anonymous', handler: (r, c) => recibir(r, c, 'personas') });
app.http('v2PersonasListar', { route: 'v2/personas', methods: ['GET'], authLevel: 'anonymous', handler: listarV2 });
app.http('v1TrabajadoresLote', { route: 'trabajadores/lote', methods: ['POST'], authLevel: 'anonymous', handler: (r, c) => recibir(r, c, 'trabajadores') });
app.http('v1TrabajadoresListar', { route: 'trabajadores', methods: ['GET'], authLevel: 'anonymous', handler: listarV1 });
module.exports = { recibirV2: (r, c) => recibir(r, c, 'personas'), recibirV1: (r, c) => recibir(r, c, 'trabajadores'), listarV2, listarV1, empresasConsulta };
