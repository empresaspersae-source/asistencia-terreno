// auth.js — Sesión del usuario que pasa asistencia.
// El usuario viene de la PLATAFORMA EXISTENTE (no se elige en esta app).
// Para trabajar sin conexión, la última sesión válida se guarda en el dispositivo.
import { getMeta, setMeta } from './db.js';
import { CONFIG } from './config.js';

export const AUTH_CONFIG = {
  // 'demo'       → pantalla de inicio de sesión simulada (para pruebas)
  // 'plataforma' → el usuario lo entrega la plataforma de la empresa (endpoint urlSesion)
  // 'azure'      → inicio de sesión de Azure Static Web Apps con cuentas Microsoft de la empresa (/.auth/me)
  modo: CONFIG.modoSesion, // se define en js/config.js

  // Endpoint de la plataforma que devuelve el usuario con sesión iniciada.
  // Debe responder 200 con { id, nombre, email, roles: [], token?, tokenExpira? } o 401 si no hay sesión.
  urlSesion: '/api/me',

  // Si esta app se abre DENTRO de la plataforma (iframe), origen permitido para recibir la sesión por postMessage.
  origenPlataforma: null, // ej: 'https://plataforma.tuempresa.cl'

  urlLogin: '/login',
  urlLogout: '/logout',

  // Cuántos días se puede seguir usando la última sesión sin conexión.
  diasMaxSinConexion: 7,

  // Roles que pueden agregar trabajadores nuevos. Vacío = todos los usuarios.
  rolesAgregarTrabajadores: [],

  // Roles que pueden crear o editar contratistas. Vacío = todos los usuarios.
  rolesGestionarContratistas: [],
};

const CLAVE = 'sesion';

/**
 * @returns {Promise<{usuario: object|null, origen?: 'plataforma'|'dispositivo', motivo?: string}>}
 * motivos sin usuario: 'demo' | 'sin-sesion' | 'primera-vez-sin-conexion' | 'sesion-vencida'
 */
export async function obtenerSesion() {
  const guardada = await getMeta(CLAVE);
  if (AUTH_CONFIG.modo === 'abierto') {
    return guardada?.usuario ? { usuario: guardada.usuario, origen: 'dispositivo' } : { usuario: null, motivo: 'abierto' };
  }

  if (AUTH_CONFIG.modo !== 'demo' && AUTH_CONFIG.modo !== 'abierto' && navigator.onLine) {
    const r = await consultarPlataforma();
    if (r.usuario) {
      await setMeta(CLAVE, { usuario: r.usuario, obtenidaEn: new Date().toISOString() });
      return { usuario: r.usuario, origen: 'plataforma' };
    }
    if (r.estado === 'sin-sesion') return { usuario: null, motivo: 'sin-sesion' };
    if (r.estado === 'dominio') return { usuario: null, motivo: 'dominio' };
    // Error de red (señal débil): se continúa con la sesión guardada
  }

  if (!guardada || !guardada.usuario) {
    return { usuario: null, motivo: AUTH_CONFIG.modo === 'demo' ? 'demo' : (navigator.onLine ? 'sin-sesion' : 'primera-vez-sin-conexion') };
  }
  if (AUTH_CONFIG.modo !== 'demo') {
    const dias = (Date.now() - new Date(guardada.obtenidaEn).getTime()) / 86400000;
    if (dias > AUTH_CONFIG.diasMaxSinConexion) return { usuario: null, motivo: 'sesion-vencida' };
  }
  return { usuario: guardada.usuario, origen: 'dispositivo' };
}

async function consultarPlataforma() {
  if (AUTH_CONFIG.modo === 'azure') return consultarAzure();
  // 1) Dentro de la plataforma (iframe): pedir la sesión a la ventana padre
  if (AUTH_CONFIG.origenPlataforma && window.parent !== window) {
    const u = await new Promise((resolve) => {
      const t = setTimeout(() => { window.removeEventListener('message', oir); resolve(null); }, 3000);
      function oir(ev) {
        if (ev.origin !== AUTH_CONFIG.origenPlataforma || ev.data?.tipo !== 'sesion') return;
        clearTimeout(t);
        window.removeEventListener('message', oir);
        resolve(ev.data.usuario || null);
      }
      window.addEventListener('message', oir);
      window.parent.postMessage({ tipo: 'solicitar-sesion' }, AUTH_CONFIG.origenPlataforma);
    });
    if (u) return { usuario: normalizarUsuario(u) };
  }
  // 2) Mismo dominio: preguntar al endpoint de la plataforma (cookie de sesión)
  try {
    const ctrl = new AbortController();
    const t = setTimeout(() => ctrl.abort(), 6000);
    const resp = await fetch(AUTH_CONFIG.urlSesion, { credentials: 'include', headers: { Accept: 'application/json' }, signal: ctrl.signal });
    clearTimeout(t);
    if (resp.status === 401 || resp.status === 403) return { estado: 'sin-sesion' };
    if (!resp.ok) return { estado: 'error' };
    return { usuario: normalizarUsuario(await resp.json()) };
  } catch {
    return { estado: 'error' };
  }
}

/** Azure Static Web Apps: /.auth/me devuelve { clientPrincipal } o { clientPrincipal: null }. */
async function consultarAzure() {
  try {
    const resp = await fetch('/.auth/me', { credentials: 'include', cache: 'no-store' });
    if (!resp.ok) return { estado: 'error' };
    const cp = (await resp.json())?.clientPrincipal;
    if (!cp) return { estado: 'sin-sesion' };
    const claim = (t) => cp.claims?.find(c => c.typ === t)?.val;
    const dominio = String(cp.userDetails || '').toLowerCase().split('@')[1] || '';
    if (CONFIG.dominiosPermitidos?.length && !CONFIG.dominiosPermitidos.includes(dominio)) return { estado: 'dominio' };
    return { usuario: normalizarUsuario({
      id: cp.userId,
      nombre: claim('name') || cp.userDetails,
      email: cp.userDetails,
      roles: (cp.userRoles || []).filter(r => r !== 'anonymous' && r !== 'authenticated'),
    }) };
  } catch { return { estado: 'error' }; }
}

function normalizarUsuario(u) {
  if (!u || !u.id || !u.nombre) throw new Error('La plataforma no entregó id y nombre del usuario.');
  return {
    id: String(u.id),
    nombre: String(u.nombre),
    email: u.email || null,
    roles: Array.isArray(u.roles) ? u.roles : [],
    token: u.token || null,
    tokenExpira: u.tokenExpira || null,
  };
}

/** Modo abierto: la persona escribe su nombre una vez y queda guardado en este teléfono. */
export async function iniciarSesionAbierta(nombre) {
  const limpio = String(nombre || '').trim().replace(/\s+/g, ' ');
  if (limpio.length < 3) throw new Error('Escribe tu nombre y apellido.');
  const previo = (await getMeta(CLAVE))?.usuario;
  const u = normalizarUsuario({
    id: previo?.id || `LOCAL-${crypto.getRandomValues(new Uint32Array(1))[0].toString(16).toUpperCase()}`,
    nombre: limpio.replace(/(^|\s)(\p{L})/gu, (m, e, l) => e + l.toUpperCase()),
    roles: [],
  });
  await setMeta(CLAVE, { usuario: u, obtenidaEn: new Date().toISOString() });
  return u;
}

/** Solo modo demo: simula el inicio de sesión de la plataforma. */
export async function iniciarSesionDemo(usuario) {
  const u = normalizarUsuario({ ...usuario, email: usuario.email || `${usuario.nombre.normalize('NFD').replace(/[\u0300-\u036f]/g, '').toLowerCase().replace(/\s+/g, '.')}@agricola.cl`, roles: [usuario.rol] });
  await setMeta(CLAVE, { usuario: u, obtenidaEn: new Date().toISOString() });
  return u;
}

/** Cierra la sesión del dispositivo. NUNCA borra asistencias ni registros pendientes. */
export async function cerrarSesion() {
  await setMeta(CLAVE, null);
  if (AUTH_CONFIG.modo === 'plataforma') location.href = AUTH_CONFIG.urlLogout;
  if (AUTH_CONFIG.modo === 'azure') location.href = '/.auth/logout?post_logout_redirect_uri=/';
}

export function irALogin() {
  location.href = AUTH_CONFIG.modo === 'azure' ? '/.auth/login/aad?post_login_redirect_uri=/' : AUTH_CONFIG.urlLogin;
}

/** Token para enviar datos a Azure. null si no hay token vigente (se usa cookie o se reintenta después). */
export async function obtenerToken() {
  const s = await getMeta(CLAVE);
  const u = s?.usuario;
  if (!u?.token) return null;
  if (u.tokenExpira && new Date(u.tokenExpira).getTime() < Date.now() + 60000) {
    const r = await obtenerSesion(); // intenta renovar con la plataforma
    return r.usuario?.token || null;
  }
  return u.token;
}

export function puedeAgregarTrabajadores(usuario) {
  const req = AUTH_CONFIG.rolesAgregarTrabajadores;
  return !!usuario && (!req.length || (usuario.roles || []).some(r => req.includes(r)));
}

export function puedeGestionarContratistas(usuario) {
  const req = AUTH_CONFIG.rolesGestionarContratistas;
  return !!usuario && (!req.length || (usuario.roles || []).some(r => req.includes(r)));
}
