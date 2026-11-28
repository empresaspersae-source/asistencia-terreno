// Pruebas del QR de autoservicio (Fase 4).
const test = require('node:test');
const assert = require('node:assert');
const crypto = require('node:crypto');
const hay = !!process.env.STORAGE_CONNECTION_STRING;
const ctx = { error: (...a) => console.error(...a), log: () => {} };
const sesion = (id, email) => Buffer.from(JSON.stringify({ userId: id, userDetails: email, userRoles: ['authenticated'] })).toString('base64');
const H_ALVARO = { 'x-ms-client-principal': sesion('u-alvaro', 'alvaro.perez@monfrut.cl'), 'content-type': 'application/json' };
const H_NADIE = { 'content-type': 'application/json' };
const req = (metodo, ruta, { body, h = H_NADIE } = {}) => Object.assign(new Request(`http://localhost/api/${ruta}`, { method: metodo, headers: h, body: body === undefined ? undefined : JSON.stringify(body) }), { params: {} });
const { normalizarRut, rutClave } = require('../src/lib/validar');
const rutValido = (n) => { for (const dv of '0123456789K') { const r = normalizarRut(String(n) + dv); if (r) return r; } };
const hoy = new Intl.DateTimeFormat('en-CA', { timeZone: 'America/Santiago' }).format(new Date());

test('QR de autoservicio', { skip: !hay && 'sin STORAGE_CONNECTION_STRING' }, async (t) => {
  process.env.ADMIN_EMAILS = 'alvaro.perez@monfrut.cl';
  process.env.MODO_ACCESO = 'abierto';
  const Q = require('../src/functions/qr');
  const P = require('../src/functions/personas');
  const A = require('../src/functions/asistencias');
  const F = require('../src/functions/fichas');
  const F3 = require('../src/functions/fase3');
  const base = 45000000 + Math.floor(Math.random() * 2000000);
  const rutJuan = rutValido(base), rutPedro = rutValido(base + 1), rutBloq = rutValido(base + 2), rutNadie = rutValido(base + 3);
  await P.recibirV2(req('POST', 'x', { body: { personas: [
    { id: crypto.randomUUID(), rut: rutJuan, nombre: 'Juan QR Pérez', contratistaId: '', empresas: ['SANTA_ANA'], actualizadoEn: '2026-01-01T00:00:00Z' },
    { id: crypto.randomUUID(), rut: rutPedro, nombre: 'Pedro QR Soto', contratistaId: '', empresas: ['SANTA_ANA'], actualizadoEn: '2026-01-01T00:00:00Z' },
    { id: crypto.randomUUID(), rut: rutBloq, nombre: 'Bloqueado QR', contratistaId: '', empresas: ['SANTA_ANA'], actualizadoEn: '2026-01-01T00:00:00Z' },
  ] } }), ctx);
  await F.estado(Object.assign(req('POST', 'x', { h: H_ALVARO, body: { estado: 'BLOQUEADO', motivo: 'prueba' } }), { params: { rutK: rutClave(rutBloq) } }), ctx);
  let tok;
  const marcar = async (rut, doc4, dispositivo = 'CEL-1', tt = tok) => Q.marcar(req('POST', 'x', { body: { t: tt, rut, doc4, dispositivo } }), ctx);

  await t.test('el capataz obtiene el QR de hoy', async () => {
    assert.ok([400, 403].includes((await Q.token(req('POST', 'x', { body: { empresaId: 'NO_EXISTE', capatazId: 'U1', capatazNombre: 'Capataz' } }), ctx)).status));
    const r = (await Q.token(req('POST', 'x', { body: { empresaId: 'SANTA_ANA', capatazId: 'USR-9', capatazNombre: 'Capataz Mario' } }), ctx)).jsonBody;
    assert.strictEqual(r.fecha, hoy); assert.ok(r.token.includes('.'));
    tok = r.token;
    const i = (await Q.info(req('GET', `v2/qr/info?t=${encodeURIComponent(tok)}`), ctx)).jsonBody;
    assert.strictEqual(i.capatazNombre, 'Capataz Mario'); assert.strictEqual(i.empresaId, 'SANTA_ANA');
  });

  await t.test('QR alterado o de otro día no sirve', async () => {
    const [p] = tok.split('.');
    const falso = Buffer.from(JSON.stringify({ e: 'SANTA_ANA', f: hoy, c: 'X', n: 'Falso' })).toString('base64url') + '.' + tok.split('.')[1];
    assert.strictEqual((await Q.info(req('GET', `v2/qr/info?t=${encodeURIComponent(falso)}`), ctx)).status, 410);
    // QR de ayer firmado correctamente
    const sec = crypto.createHash('sha256').update(`qr-autoservicio|${process.env.STORAGE_CONNECTION_STRING}`).digest();
    const ayerP = Buffer.from(JSON.stringify({ ...JSON.parse(Buffer.from(p, 'base64url').toString()), f: '2020-01-01' })).toString('base64url');
    const ayer = `${ayerP}.${crypto.createHmac('sha256', sec).update(ayerP).digest('base64url').slice(0, 22)}`;
    const r = await marcar(rutJuan, '1234', 'CEL-1', ayer);
    assert.strictEqual(r.status, 410); assert.strictEqual(r.jsonBody.vencido, true);
  });

  await t.test('validaciones: RUT, cédula, no registrado, bloqueado', async () => {
    assert.strictEqual((await marcar('12.345.678-0', '1234')).status, 400);
    assert.strictEqual((await marcar(rutJuan, '12')).status, 400);
    assert.strictEqual((await marcar(rutNadie, '1234')).status, 404);
    assert.strictEqual((await marcar(rutBloq, '1234')).status, 403);
  });

  await t.test('primera vez: queda presente y registra la cédula; repetir no duplica', async () => {
    const r = (await marcar(rutJuan, '6789')).jsonBody;
    assert.ok(r.ok); assert.deepStrictEqual(r.alertas, ['PRIMERA_VEZ']); assert.strictEqual(r.nombre, 'Juan QR Pérez');
    const r2 = (await marcar(rutJuan, '6789')).jsonBody;
    assert.ok(r2.yaEstaba); assert.strictEqual(r2.hora, r.hora);
    const a = (await A.listarV2(req('GET', `v2/asistencias?empresa=SANTA_ANA&desde=${hoy}&hasta=${hoy}`), ctx)).jsonBody.filter(x => x.rut === rutJuan);
    assert.strictEqual(a.length, 1); assert.strictEqual(a[0].metodo, 'QR'); assert.strictEqual(a[0].registradoPorNombre, 'QR de Capataz Mario');
    assert.strictEqual(a[0].alertaQr, 'PRIMERA_VEZ');
    const f = (await F.fichaPersona(Object.assign(req('GET', 'x', { h: H_ALVARO }), { params: { rutK: rutClave(rutJuan) } }), ctx)).jsonBody;
    assert.strictEqual(f.qr.cedulaRegistrada, true);
    assert.ok(!JSON.stringify(f).includes('6789'), 'la cédula nunca se devuelve');
  });

  await t.test('mismo celular marcando a otra persona queda con alerta', async () => {
    const r = (await marcar(rutPedro, '1111', 'CEL-1')).jsonBody;
    assert.deepStrictEqual(r.alertas, ['PRIMERA_VEZ', 'MISMO_CELULAR']);
  });

  await t.test('cédula incorrecta: avisa intentos y bloquea al 5º', async () => {
    // Juan ya registró 6789. Su segunda marca del día (ya presente) igual debe validar la cédula antes.
    for (let i = 1; i <= 4; i++) {
      const r = await marcar(rutJuan, '0000', 'CEL-2');
      assert.strictEqual(r.status, 401); assert.match(r.jsonBody.motivo, new RegExp(`te quedan ${5 - i}`));
    }
    const r5 = await marcar(rutJuan, '0000', 'CEL-2');
    assert.strictEqual(r5.status, 401); assert.match(r5.jsonBody.motivo, /bloqueó/);
    assert.strictEqual((await marcar(rutJuan, '6789', 'CEL-2')).status, 429);
  });

  await t.test('reiniciar la cédula exige sesión y permite registrarla de nuevo', async () => {
    assert.strictEqual((await Q.reiniciar(req('POST', 'x', { body: { rut: rutPedro } }), ctx)).status, 401);
    assert.ok((await Q.reiniciar(req('POST', 'x', { h: H_ALVARO, body: { rut: rutPedro } }), ctx)).jsonBody.ok);
    const f = (await F.fichaPersona(Object.assign(req('GET', 'x', { h: H_ALVARO }), { params: { rutK: rutClave(rutPedro) } }), ctx)).jsonBody;
    assert.strictEqual(f.qr.cedulaRegistrada, false);
    const r = (await marcar(rutPedro, '2222', 'CEL-3')).jsonBody; // ya estaba presente: no duplica, pero registra la nueva
    assert.ok(r.yaEstaba);
    assert.strictEqual((await marcar(rutPedro, '1111', 'CEL-3')).status, 401);
  });

  await t.test('bitácora', async () => {
    const ev = (await F3.verAuditoria(req('GET', `v2/auditoria?desde=${hoy}&hasta=${hoy}&texto=QR`, { h: H_ALVARO }), ctx)).jsonBody.eventos;
    const tipos = new Set(ev.map(e => e.tipo));
    for (const tp of ['QR_RECHAZADO', 'QR_REINICIADO', 'ASISTENCIA_REGISTRADA']) assert.ok(tipos.has(tp), tp);
  });
});
