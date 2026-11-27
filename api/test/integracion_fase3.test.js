// Pruebas de integración de la Fase 3: auditoría, anulaciones, eventos del teléfono, dispositivos y salud.
const test = require('node:test');
const assert = require('node:assert');
const crypto = require('node:crypto');

const hay = !!process.env.STORAGE_CONNECTION_STRING;
const ctx = { error: () => {}, log: () => {} };
const sesion = (id, email) => Buffer.from(JSON.stringify({ userId: id, userDetails: email, userRoles: ['authenticated'] })).toString('base64');
const H_PEDRO = { 'x-ms-client-principal': sesion('u-pedro', 'pedro@monfrut.cl'), 'content-type': 'application/json' };
const H_NADIE = { 'content-type': 'application/json' };
const req = (metodo, ruta, { body, h = H_PEDRO, params = {} } = {}) =>
  Object.assign(new Request(`http://localhost/api/${ruta}`, { method: metodo, headers: h, body: body === undefined ? undefined : JSON.stringify(body) }), { params });
const uuid = () => crypto.randomUUID();
const { normalizarRut, rutClave } = require('../src/lib/validar');
function rutValido(n) { for (const dv of '0123456789K') { const r = normalizarRut(String(n) + dv); if (r) return r; } }
const hoy = new Intl.DateTimeFormat('en-CA', { timeZone: 'America/Santiago' }).format(new Date());

test('Fase 3 — auditoría, anulación, teléfonos y salud', { skip: !hay && 'sin STORAGE_CONNECTION_STRING' }, async (t) => {
  process.env.ADMIN_EMAILS = 'alvaro.perez@monfrut.cl';
  process.env.MODO_ACCESO = 'abierto';
  const A = require('../src/functions/asistencias');
  const P = require('../src/functions/personas');
  const F3 = require('../src/functions/fase3');
  const F = require('../src/functions/fichas');
  const base = 30000000 + Math.floor(Math.random() * 3000000);
  const per = { id: uuid(), rut: rutValido(base), nombre: 'Luisa Fase Tres', contratistaId: '', empresas: ['SANTA_ANA'], actualizadoEn: '2026-11-01T10:00:00Z', creadoPorNombre: 'María (teléfono)' };
  const k = rutClave(per.rut);
  const hora = new Intl.DateTimeFormat('en-GB', { timeZone: 'America/Santiago', hour: '2-digit', minute: '2-digit', second: '2-digit', hourCycle: 'h23' }).format(new Date(Date.now() - 3600e3));
  const marca = (id = uuid(), h = hora) => ({ id, trabajadorId: per.id, rut: per.rut, nombre: per.nombre, contratistaId: '', contratista: 'Uno SpA', empresaId: 'SANTA_ANA',
    fecha: hoy, hora: h, timestamp: `${hoy}T${h}-03:00`, timestampUTC: new Date(Date.now() - 3600e3).toISOString(), estado: 'PRESENTE',
    registradoPorId: 'USR-9', registradoPorNombre: 'María (teléfono)', dispositivoId: 'DEV-F3', creadoSinConexion: true, metodo: 'MANUAL' });
  const audit = async (params = '') => (await F3.verAuditoria(req('GET', `v2/auditoria?desde=${hoy}&hasta=${hoy}${params}`), ctx)).jsonBody;
  const id1 = uuid();

  await t.test('una marca y su duplicado quedan en la bitácora (sin sesión: con el nombre del teléfono)', async () => {
    await P.recibirV2(req('POST', 'x', { h: H_NADIE, body: { personas: [per] } }), ctx);
    assert.deepStrictEqual((await A.recibir(req('POST', 'x', { h: H_NADIE, body: { registros: [marca(id1)] } }), ctx)).jsonBody.aceptados, [id1]);
    const r2 = (await A.recibir(req('POST', 'x', { h: H_NADIE, body: { registros: [marca()] } }), ctx)).jsonBody;
    assert.strictEqual(r2.rechazados.length, 1);
    const a = await audit(`&texto=${encodeURIComponent(per.rut)}`);
    const tipos = a.eventos.map(e => e.tipo);
    assert.ok(tipos.includes('ASISTENCIA_REGISTRADA') && tipos.includes('ASISTENCIA_RECHAZADA') && tipos.includes('PERSONA_CREADA'), tipos.join());
    const reg = a.eventos.find(e => e.tipo === 'ASISTENCIA_REGISTRADA');
    assert.strictEqual(reg.usuarioNombre, 'María (teléfono)'); assert.strictEqual(reg.dispositivoId, 'DEV-F3'); assert.strictEqual(reg.conSesion, false);
    assert.match(reg.resumen, /sin conexión/);
    assert.ok((await audit('&tipo=SINCRONIZACION&usuario=maria')).eventos.length >= 2);
  });

  await t.test('la bitácora exige sesión', async () => {
    assert.strictEqual((await F3.verAuditoria(req('GET', `v2/auditoria?desde=${hoy}&hasta=${hoy}`, { h: H_NADIE }), ctx)).status, 401);
  });

  await t.test('un cambio de persona guarda antes y después', async () => {
    await P.recibirV2(req('POST', 'x', { h: H_NADIE, body: { personas: [{ ...per, nombre: 'Luisa Fase Tres Rojas', actualizadoEn: new Date().toISOString() }] } }), ctx);
    const e = (await audit(`&tipo=PERSONA_MODIFICADA&texto=${k}`)).eventos[0];
    assert.strictEqual(e.antes.nombre, 'Luisa Fase Tres'); assert.strictEqual(e.despues.nombre, 'Luisa Fase Tres Rojas');
    await F.estado(req('POST', 'x', { body: { estado: 'INACTIVO', motivo: 'Terminó temporada' }, params: { rutK: k } }), ctx);
    const es = (await audit('&tipo=PERSONA_ESTADO')).eventos.find(x => x.rut === k);
    assert.strictEqual(es.despues.estado, 'INACTIVO'); assert.strictEqual(es.usuarioNombre, 'pedro@monfrut.cl');
  });

  await t.test('anular: exige sesión y motivo; se archiva y se puede volver a marcar', async () => {
    const cuerpo = { empresaId: 'SANTA_ANA', fecha: hoy, rutK: k, motivo: 'Se marcó por error' };
    assert.strictEqual((await F3.anular(req('POST', 'x', { h: H_NADIE, body: cuerpo }), ctx)).status, 401);
    assert.strictEqual((await F3.anular(req('POST', 'x', { body: { ...cuerpo, motivo: '' } }), ctx)).status, 400);
    assert.strictEqual((await F3.anular(req('POST', 'x', { body: cuerpo }), ctx)).jsonBody.ok, true);
    assert.strictEqual((await F3.anular(req('POST', 'x', { body: cuerpo }), ctx)).status, 404);
    const l = (await A.listarV2(req('GET', `v2/asistencias?empresa=SANTA_ANA&desde=${hoy}&hasta=${hoy}`))).jsonBody.filter(a => a.rut === per.rut);
    assert.strictEqual(l.length, 1); assert.strictEqual(l[0].anulada, true); assert.strictEqual(l[0].anuladaMotivo, 'Se marcó por error');
    assert.strictEqual(l[0].anuladaPorNombre, 'pedro@monfrut.cl');
    // un reenvío de la misma marca NO la revive
    assert.deepStrictEqual((await A.recibir(req('POST', 'x', { h: H_NADIE, body: { registros: [marca(id1)] } }), ctx)).jsonBody.aceptados, [id1]);
    assert.strictEqual((await A.listarV2(req('GET', `v2/asistencias?empresa=SANTA_ANA&desde=${hoy}&hasta=${hoy}`))).jsonBody.filter(a => a.rut === per.rut && !a.anulada).length, 0);
    // la ficha no la cuenta
    assert.strictEqual((await F.fichaPersona(req('GET', 'x', { params: { rutK: k } }), ctx)).jsonBody.asistencias.length, 0);
    // una marca nueva ese día sí entra
    const id2 = uuid();
    assert.deepStrictEqual((await A.recibir(req('POST', 'x', { h: H_NADIE, body: { registros: [marca(id2)] } }), ctx)).jsonBody.aceptados, [id2]);
    const l2 = (await A.listarV2(req('GET', `v2/asistencias?empresa=SANTA_ANA&desde=${hoy}&hasta=${hoy}`))).jsonBody.filter(a => a.rut === per.rut);
    assert.strictEqual(l2.length, 2); assert.strictEqual(l2.filter(a => !a.anulada).length, 1);
    assert.strictEqual((await F.fichaPersona(req('GET', 'x', { params: { rutK: k } }), ctx)).jsonBody.asistencias.length, 1);
    const an = (await audit('&tipo=ASISTENCIA_ANULADA')).eventos.find(e => e.rut === k);
    assert.strictEqual(an.despues.motivo, 'Se marcó por error'); assert.strictEqual(an.antes.registradoPor, 'María (teléfono)');
  });

  await t.test('eventos del teléfono: válidos, inválidos e idempotentes', async () => {
    const ev = { id: uuid(), tipo: 'CAMBIO_EMPRESA', fecha: new Date().toISOString(), dispositivoId: 'DEV-F3', usuarioNombre: 'María (teléfono)', empresaId: 'BONATERRA', detalle: 'Cambió de Santa Ana a Bonaterra' };
    const r = (await F3.recibirEventos(req('POST', 'x', { h: H_NADIE, body: { eventos: [ev, ev, { ...ev, id: uuid(), tipo: 'BORRAR_TODO' }, { ...ev, id: uuid(), tipo: 'INICIO_SESION_PANEL' }] } }), ctx)).jsonBody;
    assert.strictEqual(r.aceptados.length, 2); assert.strictEqual(r.rechazados.length, 2);
    const l = (await audit('&tipo=CAMBIO_EMPRESA')).eventos.filter(e => e.dispositivoId === 'DEV-F3');
    assert.strictEqual(l.length, 1, 'mismo id → una sola fila');
    assert.strictEqual(l[0].empresaId, 'BONATERRA');
  });

  await t.test('estado de teléfonos: el teléfono informa, el panel lo ve con sesión', async () => {
    const r = await F3.estadoDispositivo(req('POST', 'x', { h: H_NADIE, body: { dispositivoId: 'DEV-F3', usuarioNombre: 'María', empresaId: 'SANTA_ANA', version: '3.2.0',
      pendientes: { asistencias: 3, asistenciasConError: 1 }, almacenamiento: { usado: 800e6, cuota: 1000e6, persistente: true }, ultimoEnvio: new Date().toISOString(), ultimoMotivo: 'red' } }), ctx);
    assert.strictEqual(r.jsonBody.ok, true);
    assert.strictEqual((await F3.estadoDispositivo(req('POST', 'x', { h: H_NADIE, body: { dispositivoId: '' } }), ctx)).status, 400);
    assert.strictEqual((await F3.verDispositivos(req('GET', 'x', { h: H_NADIE }), ctx)).status, 401);
    const d = (await F3.verDispositivos(req('GET', 'x'), ctx)).jsonBody.find(x => x.dispositivoId === 'DEV-F3');
    assert.strictEqual(d.pendientes.asistencias, 3); assert.strictEqual(d.errores, 1); assert.strictEqual(d.almacenamiento.persistente, true); assert.strictEqual(d.ultimoMotivo, 'red');
  });

  await t.test('salud: tablas, fotos y proyección', async () => {
    assert.strictEqual((await F3.verSalud(req('GET', 'x', { h: H_NADIE }), ctx)).status, 401);
    const s = (await F3.verSalud(req('GET', 'v2/salud?recalcular=1'), ctx)).jsonBody;
    assert.ok(s.tablas.AsistenciasV2.filas >= 2); assert.ok(s.tablas.Auditoria.filas >= 5);
    assert.ok(s.usado > 0); assert.strictEqual(s.cuotaGB, 5);
    assert.ok(s.asistenciasPorMes[hoy.slice(0, 7)] >= 2);
    assert.ok(s.mesesRestantes === null || Number.isInteger(s.mesesRestantes));
  });
});
