// perfil.js — Quién llama y qué puede hacer. Las Functions NUNCA confían en lo que diga el teléfono.
//
// Roles: ADMIN (todo, ambas empresas), SUPERVISOR (pasa asistencia en sus empresas), CONSULTA (solo lectura).
// Fase 1: con MODO_ACCESO=abierto, quien no inicia sesión opera como SUPERVISOR de todas las empresas activas;
// lo de administrador (vista consolidada, migración) exige SIEMPRE sesión con cuenta de la empresa.
// El primer administrador se define con la variable ADMIN_EMAILS (ej: alvaro.perez@monfrut.cl).
const { exigirUsuario } = require('./auth');
const { NOMBRES, tabla, leer } = require('./tablas');
const { listarEmpresas, aLista } = require('./empresas');

const ROLES = ['ADMIN', 'SUPERVISOR', 'CONSULTA'];

/**
 * @returns {{perfil}|{error}} perfil = { usuario, rol, empresas: [ids], conSesion }
 */
async function obtenerPerfil(request, { estricto = false } = {}) {
  const { usuario, error } = exigirUsuario(request, { estricto });
  if (error) return { error };
  const activas = (await listarEmpresas()).map(e => e.id);
  const conSesion = usuario.id !== 'sin-sesion';
  if (!conSesion) return { perfil: { usuario, rol: 'SUPERVISOR', empresas: activas, conSesion } };

  const email = String(usuario.email || '').toLowerCase();
  const admins = (process.env.ADMIN_EMAILS || '').split(',').map(s => s.trim().toLowerCase()).filter(Boolean);
  if (admins.includes(email)) return { perfil: { usuario, rol: 'ADMIN', empresas: activas, conSesion } };

  const fila = email ? await leer(await tabla(NOMBRES.USR), 'USUARIO', email) : null;
  if (fila && fila.activo !== false && ROLES.includes(fila.rol)) {
    const empresas = fila.rol === 'ADMIN' ? activas : aLista(fila.empresas).filter(e => activas.includes(e));
    return { perfil: { usuario, rol: fila.rol, empresas, conSesion, nombre: fila.nombre } };
  }
  // Fase 1: cuenta de la empresa sin fila en Usuarios → supervisor de todas (en la Fase 5 se restringe)
  return { perfil: { usuario, rol: 'SUPERVISOR', empresas: activas, conSesion } };
}

const esAdmin = (p) => p?.rol === 'ADMIN';
const puedeEmpresa = (p, empresaId) => esAdmin(p) || (p?.empresas || []).includes(empresaId);
const puedeEscribir = (p) => p?.rol === 'ADMIN' || p?.rol === 'SUPERVISOR';

const prohibido = (motivo) => ({ status: 403, jsonBody: { motivo } });

/** Para endpoints de administrador: siempre con sesión y rol ADMIN. */
async function exigirAdmin(request) {
  const r = await obtenerPerfil(request, { estricto: true });
  if (r.error) return r;
  if (!esAdmin(r.perfil)) return { error: prohibido('Solo un administrador puede hacer esto') };
  return r;
}

module.exports = { ROLES, obtenerPerfil, esAdmin, puedeEmpresa, puedeEscribir, exigirAdmin, prohibido };
