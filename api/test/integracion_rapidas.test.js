// Pruebas de la asistencia rápida: foto + contratista ahora, RUT y nombre después (teléfono o panel).
const test = require('node:test');
const assert = require('node:assert');
const crypto = require('node:crypto');

const hay = !!process.env.STORAGE_CONNECTION_STRING;
const ctx = { error: (...a) => console.error(...a), log: () => {} };
const sesion = (id, email) => Buffer.from(JSON.stringify({ userId: id, userDetails: email, userRoles: ['authenticated'] })).toString('base64');
const H_ALVARO = { 'x-ms-client-principal': sesion('u-alvaro', 'alvaro.perez@monfrut.cl'), 'content-type': 'application/json' };
const H_NADIE = { 'content-type': 'application/json' };
const req = (metodo, ruta, { body, h = H_ALVARO, params = {} } = {}) =>
  Object.assign(new Request(`http://localhost/api/${ruta}`, { method: metodo, headers: h, body: body === undefined ? undefined : JSON.stringify(body) }), { params });
const uuid = () => crypto.randomUUID();
const { normalizarRut, rutClave } = require('../src/lib/validar');
function rutValido(n) { for (const dv of '0123456789K') { const r = normalizarRut(String(n) + dv); if (r) return r; } }
const hoy = new Intl.DateTimeFormat('en-CA', { timeZone: 'America/Santiago' }).format(new Date());
// JPEG mínimo válido (basta con la cabecera FFD8 para el servidor)
const JPEG = Buffer.concat([Buffer.from([0xFF, 0xD8, 0xFF, 0xE0]), crypto.randomBytes(400), Buffer.from([0xFF, 0xD9])]);

test('Asistencia rápida', { skip: !hay && 'sin STORAGE_CONNECTION_STRING' }, async (t) => {
  process.env.ADMIN_EMAILS = 'alvaro.perez@monfrut.cl';
  process.env.MODO_ACCESO = 'abierto';
  const R = require('../src/functions/rapidas');
  const A = require('../src/functions/asistencias');
  const P = require('../src/functions/personas');
  const C = require('../src/functions/contratistas');
  const F3 = require('../src/functions/fase3');
  const D = require('../src/functions/documentos');

  const cont = { id: `CONT-RAP-${Date.now()}`, nombre: 'Cuadrilla Rápida SpA', empresas: ['SANTA_ANA'], activo: true, actualizadoEn: new Date().toISOString() };
  await C.recibir(req('POST', 'x', { h: H_NADIE, body: { contratistas: [cont] } }), ctx);
  const hace = (min) => new Date(Date.now() - min * 60000);
  const horaDe = (d) => new Intl.DateTimeFormat('en-GB', { timeZone: 'America/Santiago', hour: '2-digit', minute: '2-digit', second: '2-digit', hourCycle: 'h23' }).format(d);
  const rapida = (min, extra = {}) => {
    const d = hace(min), h = horaDe(d);
    return { id: uuid(), empresaId: 'SANTA_ANA', fecha: hoy, hora: h, timestamp: `${hoy}T${h}-03:00`, timestampUTC: d.toISOString(),
      contratistaId: cont.id, contratista: cont.nombre, nota: 'polera roja', registradoPorId: 'USR-7', registradoPorNombre: 'Capataz Rápido',
      dispositivoId: 'DEV-RAP', creadoSinConexion: true, estado: 'PENDIENTE', ...extra };
  };
  const r1 = rapida(120), r2 = rapida(110), r3 = rapida(100), r4 = rapida(90);
  const base = 40000000 + Math.floor(Math.random() * 3000000);
  const rutNuevo = rutValido(base), rutExistente = rutValido(base + 1), rutTel = rutValido(base + 2);
  const lista = async (estado = '') => (await R.listarR(req('GET', `v2/rapidas?empresa=SANTA_ANA&desde=${hoy}&hasta=${hoy}${estado ? `&estado=${estado}` : ''}`, { h: H_NADIE }), ctx)).jsonBody;
  const subirFoto = async (m) => {
    const fd = new FormData();
    fd.append('metadatos', JSON.stringify(m));
    fd.append('archivo', new Blob([JPEG], { type: 'image/jpeg' }), 'f.jpg');
    return R.foto(Object.assign(new Request('http://localhost/api/v2/rapidas/foto', { method: 'POST', body: fd }), { params: {} }), ctx);
  };

  await t.test('el teléfono envía rápidas sin sesión; reenviar no duplica', async () => {
    const a = (await R.recibir(req('POST', 'x', { h: H_NADIE, body: { rapidas: [r1, r2, r3, r4] } }), ctx)).jsonBody;
    assert.deepStrictEqual(a.aceptados.sort(), [r1.id, r2.id, r3.id, r4.id].sort());
    const b = (await R.recibir(req('POST', 'x', { h: H_NADIE, body: { rapidas: [r1] } }), ctx)).jsonBody;
    assert.deepStrictEqual(b.aceptados, [r1.id]);
    const mias = (await lista('PENDIENTE')).filter(x => x.dispositivoId === 'DEV-RAP' && [r1.id, r2.id, r3.id, r4.id].includes(x.id));
    assert.strictEqual(mias.length, 4);
    assert.strictEqual(mias[0].contratista, cont.nombre); assert.strictEqual(mias[0].nota, 'polera roja');
  });

  await t.test('rechaza datos inválidos (sin contratista, fecha futura)', async () => {
    const malo = rapida(5, { contratistaId: '' });
    const fut = rapida(-60);
    const r = (await R.recibir(req('POST', 'x', { h: H_NADIE, body: { rapidas: [malo, fut] } }), ctx)).jsonBody;
    assert.strictEqual(r.rechazados.length, 2);
  });

  await t.test('foto: espera a la rápida, se guarda una vez y verla exige sesión', async () => {
    assert.strictEqual((await subirFoto({ id: uuid(), empresaId: 'SANTA_ANA', fecha: hoy })).status, 404);
    assert.strictEqual((await subirFoto({ id: r1.id, empresaId: 'SANTA_ANA', fecha: hoy })).status, 201);
    assert.strictEqual((await subirFoto({ id: r1.id, empresaId: 'SANTA_ANA', fecha: hoy })).status, 409);
    const p = { empresa: 'SANTA_ANA', fecha: hoy, id: r1.id };
    assert.strictEqual((await R.verFoto(req('GET', 'x', { h: H_NADIE, params: p }), ctx)).status, 401);
    const v = await R.verFoto(req('GET', 'x', { params: p }), ctx);
    assert.ok(Buffer.isBuffer(v.body) && v.body.length === JPEG.length);
    assert.strictEqual((await lista()).find(x => x.id === r1.id).conFoto, true);
  });

  await t.test('identificar exige sesión; persona nueva pide nombre', async () => {
    assert.strictEqual((await R.identificar(req('POST', 'x', { h: H_NADIE, body: { empresaId: 'SANTA_ANA', fecha: hoy, id: r1.id, rut: rutNuevo } }), ctx)).status, 401);
    const r = await R.identificar(req('POST', 'x', { body: { empresaId: 'SANTA_ANA', fecha: hoy, id: r1.id, rut: rutNuevo } }), ctx);
    assert.strictEqual(r.status, 422); assert.strictEqual(r.jsonBody.personaNueva, true);
    assert.strictEqual((await R.identificar(req('POST', 'x', { body: { empresaId: 'SANTA_ANA', fecha: hoy, id: r1.id, rut: '12.345.678-0' } }), ctx)).status, 400);
  });

  await t.test('identificar crea persona, asistencia con la hora ORIGINAL y guarda la foto como cédula', async () => {
    const r = (await R.identificar(req('POST', 'x', { body: { empresaId: 'SANTA_ANA', fecha: hoy, id: r1.id, rut: rutNuevo,
      nombres: 'Rosa Elena', apellidos: 'Rápida Soto', guardarFotoComo: 'CARNET_FRENTE' } }), ctx)).jsonBody;
    assert.strictEqual(r.resultado, 'ASISTENCIA_CREADA'); assert.ok(r.documento);
    const asis = (await A.listarV2(req('GET', `v2/asistencias?empresa=SANTA_ANA&desde=${hoy}&hasta=${hoy}`, { h: H_NADIE }), ctx)).jsonBody
      .find(a => a.rut === rutNuevo);
    assert.ok(asis); assert.strictEqual(asis.id, r1.id); assert.strictEqual(asis.hora, r1.hora); assert.strictEqual(asis.metodo, 'RAPIDA');
    assert.strictEqual(asis.contratistaId, cont.id); assert.strictEqual(asis.registradoPorNombre, 'Capataz Rápido');
    const per = (await P.listarV2(req('GET', 'v2/personas?empresa=SANTA_ANA', { h: H_NADIE }), ctx)).jsonBody.find(x => x.rut === rutNuevo);
    assert.strictEqual(per.nombre, 'Rosa Elena Rápida Soto'); assert.strictEqual(per.contratistaId, cont.id);
    const docs = (await D.listarDocs(req('GET', `documentos?trabajadorId=P-${rutClave(rutNuevo)}`), ctx)).jsonBody;
    assert.strictEqual(docs.length, 1); assert.strictEqual(docs[0].tipo, 'CARNET_FRENTE');
    const x = (await lista()).find(y => y.id === r1.id);
    assert.strictEqual(x.estado, 'IDENTIFICADA'); assert.strictEqual(x.resueltaDesde, 'panel');
    assert.strictEqual((await R.identificar(req('POST', 'x', { body: { empresaId: 'SANTA_ANA', fecha: hoy, id: r1.id, rut: rutNuevo } }), ctx)).status, 409);
  });

  await t.test('si la persona ya tenía marca ese día no se duplica', async () => {
    // r2 es la misma persona de r1 (dos fotos de la misma persona)
    const r = (await R.identificar(req('POST', 'x', { body: { empresaId: 'SANTA_ANA', fecha: hoy, id: r2.id, rut: rutNuevo } }), ctx)).jsonBody;
    assert.strictEqual(r.resultado, 'YA_TENIA_MARCA');
    const n = (await A.listarV2(req('GET', `v2/asistencias?empresa=SANTA_ANA&desde=${hoy}&hasta=${hoy}`, { h: H_NADIE }), ctx)).jsonBody.filter(a => a.rut === rutNuevo).length;
    assert.strictEqual(n, 1);
  });

  await t.test('persona existente en la base: solo pide el RUT y respeta su ficha', async () => {
    await P.recibirV2(req('POST', 'x', { h: H_NADIE, body: { personas: [{ id: uuid(), rut: rutExistente, nombre: 'Pedro Ya Existe', contratistaId: '', empresas: ['SANTA_ANA'], actualizadoEn: '2026-01-01T00:00:00Z' }] } }), ctx);
    const r = (await R.identificar(req('POST', 'x', { body: { empresaId: 'SANTA_ANA', fecha: hoy, id: r3.id, rut: rutExistente } }), ctx)).jsonBody;
    assert.strictEqual(r.resultado, 'ASISTENCIA_CREADA'); assert.strictEqual(r.nombre, 'Pedro Ya Existe');
  });

  await t.test('identificada en el teléfono: el lote la actualiza y un reenvío viejo no la devuelve a pendiente', async () => {
    const idAsis = r4.id;
    const ok = (await R.recibir(req('POST', 'x', { h: H_NADIE, body: { rapidas: [{ ...r4, estado: 'IDENTIFICADA', rut: rutTel, nombre: 'Juana Teléfono', asistenciaId: idAsis, resueltaPorNombre: 'Capataz Rápido' }] } }), ctx)).jsonBody;
    assert.strictEqual(ok.estados[0].estado, 'IDENTIFICADA');
    await R.recibir(req('POST', 'x', { h: H_NADIE, body: { rapidas: [r4] } }), ctx);
    const x = (await lista()).find(y => y.id === r4.id);
    assert.strictEqual(x.estado, 'IDENTIFICADA'); assert.strictEqual(x.nombre, 'Juana Teléfono'); assert.strictEqual(x.resueltaDesde, 'telefono');
  });

  await t.test('descartar: con motivo y con sesión; no se descarta una identificada', async () => {
    const r5 = rapida(80);
    await R.recibir(req('POST', 'x', { h: H_NADIE, body: { rapidas: [r5] } }), ctx);
    assert.strictEqual((await R.descartar(req('POST', 'x', { body: { empresaId: 'SANTA_ANA', fecha: hoy, id: r5.id } }), ctx)).status, 400);
    assert.strictEqual((await R.descartar(req('POST', 'x', { h: H_NADIE, body: { empresaId: 'SANTA_ANA', fecha: hoy, id: r5.id, motivo: 'foto repetida' } }), ctx)).status, 401);
    assert.ok((await R.descartar(req('POST', 'x', { body: { empresaId: 'SANTA_ANA', fecha: hoy, id: r5.id, motivo: 'foto repetida' } }), ctx)).jsonBody.ok);
    assert.strictEqual((await lista()).find(y => y.id === r5.id).estado, 'DESCARTADA');
    assert.strictEqual((await R.descartar(req('POST', 'x', { body: { empresaId: 'SANTA_ANA', fecha: hoy, id: r1.id, motivo: 'x' } }), ctx)).status, 409);
    // una rápida descartada que el teléfono reenvía como identificada no revive
    await R.recibir(req('POST', 'x', { h: H_NADIE, body: { rapidas: [{ ...r5, estado: 'IDENTIFICADA', rut: rutTel, nombre: 'Otra' }] } }), ctx);
    assert.strictEqual((await lista()).find(y => y.id === r5.id).estado, 'DESCARTADA');
  });

  await t.test('todo queda en la bitácora', async () => {
    const ev = (await F3.verAuditoria(req('GET', `v2/auditoria?desde=${hoy}&hasta=${hoy}&texto=${encodeURIComponent('rápida')}`), ctx)).jsonBody.eventos;
    const tipos = new Set(ev.map(e => e.tipo));
    for (const tp of ['RAPIDA_REGISTRADA', 'RAPIDA_IDENTIFICADA', 'RAPIDA_DESCARTADA']) assert.ok(tipos.has(tp), tp);
  });
});
