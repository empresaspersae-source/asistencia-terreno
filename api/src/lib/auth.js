// auth.js — Identifica al usuario que llama a la API.
// En Azure Static Web Apps, la plataforma valida la sesión y entrega el usuario
// en la cabecera x-ms-client-principal (base64). Nadie puede falsificarla desde fuera.

function usuarioDe(request) {
  const h = request.headers.get('x-ms-client-principal');
  if (!h) return null;
  try {
    const cp = JSON.parse(Buffer.from(h, 'base64').toString('utf8'));
    if (!cp?.userId) return null;
    return { id: cp.userId, email: cp.userDetails, roles: cp.userRoles || [] };
  } catch { return null; }
}

/**
 * Devuelve el usuario o una respuesta 401/403 lista para retornar.
 * Con MODO_ACCESO=abierto (por ahora) se acepta sin sesión, EXCEPTO cuando se pide { estricto: true }
 * (ver fotos de cédula), que siempre exige una cuenta de la empresa.
 */
function exigirUsuario(request, { estricto = false } = {}) {
  const u = usuarioDe(request);
  if (!estricto && process.env.MODO_ACCESO === 'abierto') {
    return { usuario: u || { id: 'sin-sesion', email: '', roles: [] } };
  }
  if (!u) return { error: { status: 401, jsonBody: { motivo: 'Sesión no iniciada' } } };
  // Con el plan Gratis cualquier cuenta Microsoft puede iniciar sesión: aquí se deja pasar solo a la empresa
  const dominios = (process.env.DOMINIOS_PERMITIDOS ?? 'monfrut.cl').split(',').map(s => s.trim().toLowerCase()).filter(Boolean);
  const dominio = String(u.email || '').toLowerCase().split('@')[1] || '';
  if (dominios.length && !dominios.includes(dominio)) {
    return { error: { status: 403, jsonBody: { motivo: 'Solo pueden entrar cuentas de la empresa' } } };
  }
  const permitidos = (process.env.ROLES_PERMITIDOS || '').split(',').map(s => s.trim()).filter(Boolean);
  if (permitidos.length && !u.roles.some(r => permitidos.includes(r))) {
    return { error: { status: 403, jsonBody: { motivo: 'Usuario sin permiso para esta aplicación' } } };
  }
  return { usuario: u };
}

module.exports = { usuarioDe, exigirUsuario };
