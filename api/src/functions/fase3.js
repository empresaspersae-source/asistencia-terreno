// Fase 3 — Auditoría, anulaciones, estado de teléfonos y salud del almacenamiento.
//   GET  /api/v2/auditoria?desde&hasta&tipo&usuario&texto&empresa   bitácora (sesión @monfrut.cl)
//   POST /api/v2/eventos/lote          { eventos: [...] }   eventos del teléfono (inicio/cierre de sesión, cambio de empresa, errores)
//   POST /api/v2/asistencias/anular    { empresaId, fecha, rutK, motivo }   (sesión; nunca borra: archiva con motivo)
//   POST /api/v2/asistencias/contratista { marcas: [{empresaId, fecha, rutK}], contratistaId, motivo }   corrige el contratista (sesión)
//   POST /api/v2/dispositivos/estado   estado de un teléfono (pendientes, almacenamiento, último envío)
//   GET  /api/v2/dispositivos          teléfonos y su último estado (sesión)
//   GET  /api/v2/salud                 uso del almacenamiento y proyección (sesión)
const { app } = require('@azure/functions');
const { obtenerPerfil, puedeEscribir, prohibido, esAdmin } = require('../lib/perfil');
const { auditar, consultar, quien, TIPOS, TIPOS_TELEFONO } = require('../lib/auditoria');
const { anularAsistencia, corregirContratista } = require('../lib/asistencias');
const { reportarDispositivo, listarDispositivos, calcularSalud } = require('../lib/salud');
const { FECHA, UUID, texto, idValido } = require('../lib/validar');

const SIN_CACHE = { 'Cache-Control': 'no-store' };
const responder = (r) => r.status ? { status: r.status, jsonBody: { motivo: r.motivo } } : { jsonBody: r };
const envolver = (fn) => async (request, context) => {
  try { return await fn(request, context); }
  catch (err) { context.error('fase3', err.message); return { status: 500, jsonBody: { motivo: 'Error del servidor' } }; }
};

async function verAuditoria(request) {
  const { perfil, error } = await obtenerPerfil(request, { estricto: true }); if (error) return error;
  const q = new URL(request.url).searchParams;
  const desde = q.get('desde'), hasta = q.get('hasta') || desde;
  if (!FECHA.test(desde || '') || !FECHA.test(hasta || '') || desde > hasta) return { status: 400, jsonBody: { motivo: 'Indica desde y hasta (AAAA-MM-DD)' } };
  if ((new Date(hasta) - new Date(desde)) / 864e5 > 92) return { status: 400, jsonBody: { motivo: 'Máximo 3 meses por consulta' } };
  let empresa = q.get('empresa') || '';
  if (empresa === 'TODAS') empresa = '';
  if (!esAdmin(perfil) && empresa && !perfil.empresas.includes(empresa)) return prohibido('Sin acceso a esa empresa');
  const r = await consultar({ desde, hasta, tipo: q.get('tipo') || '', usuario: q.get('usuario') || '', texto: q.get('texto') || '', empresa });
  if (!esAdmin(perfil)) r.eventos = r.eventos.filter(e => !e.empresaId || perfil.empresas.includes(e.empresaId));
  return { jsonBody: { ...r, tipos: TIPOS }, headers: SIN_CACHE };
}

async function recibirEventos(request, context) {
  const { perfil, error } = await obtenerPerfil(request); if (error) return error;
  const body = await request.json().catch(() => null);
  const lista = Array.isArray(body?.eventos) ? body.eventos.slice(0, 200) : null;
  if (!lista) return { status: 400, jsonBody: { motivo: 'Falta la lista de eventos' } };
  const aceptados = [], rechazados = [], eventos = [];
  const ahora = Date.now();
  for (const e of lista) {
    const t = Date.parse(e?.fecha);
    const panel = e?.tipo === 'INICIO_SESION_PANEL';
    if (!UUID.test(e?.id || '') || !(TIPOS_TELEFONO.has(e.tipo) || panel) || !Number.isFinite(t) || t > ahora + 10 * 60000 || t < ahora - 60 * 864e5) {
      rechazados.push({ id: e?.id, motivo: 'Evento inválido' }); continue;
    }
    if (panel && !perfil.conSesion) { rechazados.push({ id: e.id, motivo: 'Requiere sesión' }); continue; }
    if (e.dispositivoId && !idValido(e.dispositivoId)) { rechazados.push({ id: e.id, motivo: 'Dispositivo inválido' }); continue; }
    eventos.push({ id: e.id, fecha: new Date(t).toISOString(), tipo: e.tipo, usuario: quien(perfil, texto(e.usuarioNombre || '', 200) || undefined),
      dispositivoId: e.dispositivoId || '', empresaId: texto(e.empresaId || '', 40) || '', entidad: panel ? 'PANEL' : 'TELEFONO',
      origen: panel ? 'panel' : 'telefono', resumen: texto(e.detalle || '', 500) || TIPOS[e.tipo], despues: e.datos && typeof e.datos === 'object' ? e.datos : undefined });
    aceptados.push(e.id);
  }
  await auditar(eventos, context);
  return { jsonBody: { aceptados, rechazados } };
}

async function anular(request) {
  const r = await obtenerPerfil(request, { estricto: true }); if (r.error) return r.error;
  if (!puedeEscribir(r.perfil)) return prohibido('Tu rol es solo de consulta');
  const body = await request.json().catch(() => ({}));
  if (!esAdmin(r.perfil) && !r.perfil.empresas.includes(body.empresaId)) return prohibido('Sin acceso a esa empresa');
  return responder(await anularAsistencia(body, r.perfil));
}

async function corregirContratistaMarcas(request) {
  const r = await obtenerPerfil(request, { estricto: true }); if (r.error) return r.error;
  if (!puedeEscribir(r.perfil)) return prohibido('Tu rol es solo de consulta');
  const body = await request.json().catch(() => ({}));
  return responder(await corregirContratista(body, r.perfil, (emp) => esAdmin(r.perfil) || r.perfil.empresas.includes(emp)));
}

async function estadoDispositivo(request) {
  const { perfil, error } = await obtenerPerfil(request); if (error) return error;
  return responder(await reportarDispositivo(await request.json().catch(() => ({})), perfil));
}

async function verDispositivos(request) {
  const { error } = await obtenerPerfil(request, { estricto: true }); if (error) return error;
  return { jsonBody: await listarDispositivos(), headers: SIN_CACHE };
}

async function verSalud(request) {
  const { error } = await obtenerPerfil(request, { estricto: true }); if (error) return error;
  const forzar = new URL(request.url).searchParams.get('recalcular') === '1';
  return { jsonBody: await calcularSalud({ forzar }), headers: SIN_CACHE };
}

const h = (name, route, methods, fn) => app.http(name, { route, methods, authLevel: 'anonymous', handler: envolver(fn) });
h('v2Auditoria', 'v2/auditoria', ['GET'], verAuditoria);
h('v2EventosLote', 'v2/eventos/lote', ['POST'], recibirEventos);
h('v2AsistenciaAnular', 'v2/asistencias/anular', ['POST'], anular);
h('v2AsistenciaContratista', 'v2/asistencias/contratista', ['POST'], corregirContratistaMarcas);
h('v2DispositivoEstado', 'v2/dispositivos/estado', ['POST'], estadoDispositivo);
h('v2Dispositivos', 'v2/dispositivos', ['GET'], verDispositivos);
h('v2Salud', 'v2/salud', ['GET'], verSalud);

module.exports = { verAuditoria, recibirEventos, anular, corregirContratistaMarcas, estadoDispositivo, verDispositivos, verSalud };
