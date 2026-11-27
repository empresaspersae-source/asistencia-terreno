// Asistencias.
//   v2: POST /api/v2/asistencias/lote   GET /api/v2/asistencias?empresa=SANTA_ANA|TODAS&desde=AAAA-MM-DD&hasta=AAAA-MM-DD
//   v1: POST /api/asistencias/lote      GET /api/asistencias?desde&hasta   (versión anterior de la app → SANTA ANA)
const { app } = require('@azure/functions');
const { obtenerPerfil, puedeEscribir, prohibido } = require('../lib/perfil');
const { recibirAsistencias, consultarAsistencias, validarAsistencia, aTabla } = require('../lib/asistencias');
const { lote, FECHA } = require('../lib/validar');
const { EMPRESA_POR_DEFECTO, listarEmpresas } = require('../lib/empresas');
const { empresasConsulta } = require('./personas');

async function recibir(request, context) {
  const { perfil, error } = await obtenerPerfil(request); if (error) return error;
  if (!puedeEscribir(perfil)) return prohibido('Tu rol es solo de consulta');
  const { lista, error: e } = lote(await request.json().catch(() => null), 'registros'); if (e) return { status: 400, jsonBody: { motivo: e } };
  try { return { jsonBody: await recibirAsistencias(lista, perfil, { contexto: context }) }; }
  catch (err) { context.error('asistencias', err.message); return { status: 500, jsonBody: { motivo: 'Error del servidor' } }; }
}

function rango(request) {
  const q = new URL(request.url).searchParams;
  const desde = q.get('desde'), hasta = q.get('hasta') || desde;
  if (!FECHA.test(desde || '') || !FECHA.test(hasta || '') || desde > hasta) return { error: { status: 400, jsonBody: { motivo: 'Indica desde y hasta (AAAA-MM-DD)' } } };
  if ((new Date(hasta) - new Date(desde)) / 864e5 > 92) return { error: { status: 400, jsonBody: { motivo: 'Máximo 3 meses por consulta' } } };
  return { desde, hasta };
}

async function listarV2(request) {
  const r = rango(request); if (r.error) return r.error;
  const { empresas, error } = await empresasConsulta(request); if (error) return error;
  const ids = empresas || (await listarEmpresas()).map(e => e.id);
  const lista = await consultarAsistencias(ids, r.desde, r.hasta);
  const tablaCompacta = new URL(request.url).searchParams.get('formato') === 'tabla';
  return { jsonBody: tablaCompacta ? aTabla(lista) : lista, headers: { 'Cache-Control': 'no-store' } };
}

async function listarV1(request) {
  const r = rango(request); if (r.error) return r.error;
  const { error } = await obtenerPerfil(request); if (error) return error;
  return { jsonBody: await consultarAsistencias([EMPRESA_POR_DEFECTO], r.desde, r.hasta), headers: { 'Cache-Control': 'no-store' } };
}

app.http('v2AsistenciasLote', { route: 'v2/asistencias/lote', methods: ['POST'], authLevel: 'anonymous', handler: recibir });
app.http('v2AsistenciasListar', { route: 'v2/asistencias', methods: ['GET'], authLevel: 'anonymous', handler: listarV2 });
app.http('v1AsistenciasLote', { route: 'asistencias/lote', methods: ['POST'], authLevel: 'anonymous', handler: recibir });
app.http('v1AsistenciasListar', { route: 'asistencias', methods: ['GET'], authLevel: 'anonymous', handler: listarV1 });
module.exports = { recibir, listarV2, listarV1, validarAsistencia };
