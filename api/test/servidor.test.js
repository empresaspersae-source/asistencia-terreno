const test = require('node:test');
const assert = require('node:assert');
const { normalizarRut } = require('../src/lib/validar');
const { usuarioDe, exigirUsuario } = require('../src/lib/auth');
const { validarAsistencia } = require('../src/lib/asistencias');

const principal = (u) => ({ headers: new Map([['x-ms-client-principal', Buffer.from(JSON.stringify(u)).toString('base64')]]) });

test('RUT: normaliza y valida dígito verificador', () => {
  assert.strictEqual(normalizarRut('123456785'), '12.345.678-5');
  assert.strictEqual(normalizarRut('12.345.678-5'), '12.345.678-5');
  assert.strictEqual(normalizarRut('12345678-4'), null);
  assert.strictEqual(normalizarRut('abc'), null);
});

test('Sesión: lee el usuario que entrega Azure y rechaza llamadas sin sesión', () => {
  const r = { headers: { get: (k) => principal({ userId: 'u1', userDetails: 'maria@monfrut.cl', userRoles: ['authenticated', 'supervisor'] }).headers.get(k) } };
  assert.deepStrictEqual(usuarioDe(r), { id: 'u1', email: 'maria@monfrut.cl', roles: ['authenticated', 'supervisor'] });
  assert.strictEqual(exigirUsuario({ headers: { get: () => null } }).error.status, 401);
  process.env.ROLES_PERMITIDOS = 'capataz';
  assert.strictEqual(exigirUsuario(r).error.status, 403);
  process.env.ROLES_PERMITIDOS = '';
  assert.ok(exigirUsuario(r).usuario);
});

test('Asistencia: rechaza datos inválidos', () => {
  const base = {
    id: '3f2b8c1e-9a4d-4e2b-8f1a-1c2d3e4f5a6b', trabajadorId: 'TRAB-1', rut: '12.345.678-5', nombre: 'Juan',
    fecha: '2026-11-26', hora: '08:32:15', timestamp: '2026-11-26T08:32:15-03:00', timestampUTC: '2026-11-26T11:32:15.000Z',
    estado: 'PRESENTE', registradoPorId: 'u1', registradoPorNombre: 'Pedro',
  };
  assert.strictEqual(validarAsistencia(base), null);
  assert.match(validarAsistencia({ ...base, id: 'x' }), /ID/);
  assert.match(validarAsistencia({ ...base, rut: '12345678-4' }), /RUT/);
  assert.match(validarAsistencia({ ...base, fecha: '2026-11-25' }), /no coincide/);
  assert.match(validarAsistencia({ ...base, estado: 'AUSENTE' }), /Estado/);
  const futuro = new Date(Date.now() + 864e5);
  assert.match(validarAsistencia({ ...base, timestampUTC: futuro.toISOString() }), /futura/);
});

test('Solo cuentas @monfrut.cl (plan Gratis: cualquier cuenta Microsoft podría iniciar sesión)', () => {
  const req = (email) => ({ headers: { get: () => Buffer.from(JSON.stringify({ userId: 'x', userDetails: email, userRoles: ['authenticated'] })).toString('base64') } });
  delete process.env.DOMINIOS_PERMITIDOS;
  assert.ok(exigirUsuario(req('maria.soto@monfrut.cl')).usuario);
  assert.ok(exigirUsuario(req('Maria.Soto@MONFRUT.CL')).usuario);
  assert.strictEqual(exigirUsuario(req('alguien@gmail.com')).error.status, 403);
  assert.strictEqual(exigirUsuario(req('x@monfrut.cl.falso.com')).error.status, 403);
  assert.strictEqual(exigirUsuario(req('sin-correo')).error.status, 403);
});

test('Modo abierto: se puede usar sin sesión, pero ver fotos de cédula siempre exige cuenta @monfrut.cl', () => {
  const sin = { headers: { get: () => null } };
  const conGmail = { headers: { get: () => Buffer.from(JSON.stringify({ userId: 'g', userDetails: 'x@gmail.com', userRoles: ['authenticated'] })).toString('base64') } };
  const conMonfrut = { headers: { get: () => Buffer.from(JSON.stringify({ userId: 'm', userDetails: 'ana@monfrut.cl', userRoles: ['authenticated'] })).toString('base64') } };
  process.env.MODO_ACCESO = 'abierto';
  assert.ok(exigirUsuario(sin).usuario, 'sin sesión se acepta');
  assert.strictEqual(exigirUsuario(sin, { estricto: true }).error.status, 401, 'fotos sin sesión → 401');
  assert.strictEqual(exigirUsuario(conGmail, { estricto: true }).error.status, 403, 'fotos con cuenta ajena → 403');
  assert.ok(exigirUsuario(conMonfrut, { estricto: true }).usuario, 'fotos con cuenta Monfrut → OK');
  delete process.env.MODO_ACCESO;
  assert.strictEqual(exigirUsuario(sin).error.status, 401, 'modo cerrado: sin sesión → 401');
});
