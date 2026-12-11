// Modo Bus y credenciales.
//   POST /api/v2/buses/lote               { buses: [...] }                                   teléfono (como las asistencias)
//   GET  /api/v2/buses?empresa&desde&hasta                                                  panel
//   GET  /api/v2/frecuentes?empresa&dias=14&hasta=AAAA-MM-DD                                teléfono: quiénes vienen seguido y con qué contratista
//   POST /api/v2/credenciales/emitir      { empresaId, ruts: [rutK], reemitir?, motivo? }   panel (siempre con sesión @monfrut.cl)
const { app } = require('@azure/functions');
const { obtenerPerfil, puedeEscribir, prohibido } = require('../lib/perfil');
const { recibirBuses, consultarBuses } = require('../lib/buses');
const { frecuentes, hoyChile } = require('../lib/asistencias');
const { emitirCredenciales } = require('../lib/credenciales');
const { lote, FECHA } = require('../lib/validar');
const { listarEmpresas } = require('../lib/empresas');
const { empresasConsulta } = require('./personas');

const SIN_CACHE = { 'Cache-Control': 'no-store' };
const envolver = (fn) => async (request, context) => {
  try { return await fn(request, context); }
  catch (err) { context.error('buses', err.message); return { status: 500, jsonBody: { motivo: 'Error del servidor' } }; }
};

async function recibir(request, context) {
  const { perfil, error } = await obtenerPerfil(request); if (error) return error;
  if (!puedeEscribir(perfil)) return prohibido('Tu rol es solo de consulta');
  const { lista, error: e } = lote(await request.json().catch(() => null), 'buses'); if (e) return { status: 400, jsonBody: { motivo: e } };
  return { jsonBody: await recibirBuses(lista, perfil, { contexto: context }) };
}

async function listarB(request) {
  const q = new URL(request.url).searchParams;
  const desde = q.get('desde'), hasta = q.get('hasta') || desde;
  if (!FECHA.test(desde || '') || !FECHA.test(hasta || '') || desde > hasta) return { status: 400, jsonBody: { motivo: 'Indica desde y hasta (AAAA-MM-DD)' } };
  if ((new Date(hasta) - new Date(desde)) / 864e5 > 92) return { status: 400, jsonBody: { motivo: 'Máximo 3 meses por consulta' } };
  const { empresas, error } = await empresasConsulta(request); if (error) return error;
  const ids = empresas || (await listarEmpresas()).map(x => x.id);
  return { jsonBody: await consultarBuses(ids, desde, hasta), headers: SIN_CACHE };
}

async function listarFrecuentes(request) {
  const q = new URL(request.url).searchParams;
  if (q.get('empresa') === 'TODAS') return { status: 400, jsonBody: { motivo: 'Indica una empresa' } };
  const { empresas, error } = await empresasConsulta(request); if (error) return error;
  const hasta = FECHA.test(q.get('hasta') || '') ? q.get('hasta') : hoyChile();
  return { jsonBody: await frecuentes(empresas[0], { dias: q.get('dias') || 14, hasta }), headers: SIN_CACHE };
}

async function emitir(request, context) {
  const { perfil, error } = await obtenerPerfil(request, { estricto: true }); if (error) return error;
  if (!puedeEscribir(perfil)) return prohibido('Tu rol es solo de consulta');
  const r = await emitirCredenciales(await request.json().catch(() => ({})), perfil, { contexto: context });
  return r.status ? { status: r.status, jsonBody: { motivo: r.motivo } } : { jsonBody: r, headers: SIN_CACHE };
}

const h = (name, route, methods, fn) => app.http(name, { route, methods, authLevel: 'anonymous', handler: envolver(fn) });
h('v2BusesLote', 'v2/buses/lote', ['POST'], recibir);
h('v2BusesListar', 'v2/buses', ['GET'], listarB);
h('v2Frecuentes', 'v2/frecuentes', ['GET'], listarFrecuentes);
h('v2CredencialesEmitir', 'v2/credenciales/emitir', ['POST'], emitir);
module.exports = { recibir, listarB, listarFrecuentes, emitir };
