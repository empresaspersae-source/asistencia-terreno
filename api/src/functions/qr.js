// QR de autoservicio (Fase 4).
//   POST /api/v2/qr/token      { empresaId, capatazId, capatazNombre } → QR de HOY (teléfono del capataz)
//   GET  /api/v2/qr/info?t=    → empresa, fecha y capataz del QR (página del trabajador)
//   POST /api/v2/qr/marcar     { t, rut, doc4, dispositivo } → marca de autoservicio (celular del trabajador, sin sesión)
//   POST /api/v2/qr/reiniciar  { rut } → borra la cédula registrada (panel, con sesión)
const { app } = require('@azure/functions');
const { obtenerPerfil, puedeEscribir, prohibido } = require('../lib/perfil');
const { tokenDelDia, infoToken, marcarConQr, reiniciarDocQr } = require('../lib/qr');
const { quien } = require('../lib/auditoria');

const SIN_CACHE = { 'Cache-Control': 'no-store' };
const responder = (r) => r.status ? { status: r.status, jsonBody: { motivo: r.motivo, vencido: !!r.vencido }, headers: SIN_CACHE } : { jsonBody: r, headers: SIN_CACHE };
const envolver = (fn) => async (request, context) => {
  try { return await fn(request, context); }
  catch (err) { context.error('qr', err.message); return { status: 500, jsonBody: { motivo: 'Error del servidor, intenta de nuevo.' } }; }
};

async function token(request) {
  const { perfil, error } = await obtenerPerfil(request); if (error) return error;
  if (!puedeEscribir(perfil)) return prohibido('Tu rol es solo de consulta');
  const b = await request.json().catch(() => ({}));
  if (perfil.rol !== 'ADMIN' && !perfil.empresas.includes(b.empresaId)) return prohibido('Sin permiso en esa empresa');
  return responder(await tokenDelDia(b));
}
const info = async (request) => responder(await infoToken(new URL(request.url).searchParams.get('t')));
const marcar = async (request, context) => responder(await marcarConQr(await request.json().catch(() => ({})), { contexto: context }));
async function reiniciar(request, context) {
  const { perfil, error } = await obtenerPerfil(request, { estricto: true }); if (error) return error;
  if (!puedeEscribir(perfil)) return prohibido('Tu rol es solo de consulta');
  const b = await request.json().catch(() => ({}));
  return responder(await reiniciarDocQr(b.rut, perfil, { contexto: context, quien: quien(perfil) }));
}

const h = (name, route, methods, fn) => app.http(name, { route, methods, authLevel: 'anonymous', handler: envolver(fn) });
h('v2QrToken', 'v2/qr/token', ['POST'], token);
h('v2QrInfo', 'v2/qr/info', ['GET'], info);
h('v2QrMarcar', 'v2/qr/marcar', ['POST'], marcar);
h('v2QrReiniciar', 'v2/qr/reiniciar', ['POST'], reiniciar);
module.exports = { token, info, marcar, reiniciar };
