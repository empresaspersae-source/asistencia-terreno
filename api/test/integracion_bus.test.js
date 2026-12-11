// Pruebas del Modo Bus: llegadas de bus con conteo, marcas con credencial y bus, "quiénes vienen seguido"
// y credenciales con QR (únicas, reemitibles y revocables).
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
const hoyCl = () => new Intl.DateTimeFormat('en-CA', { timeZone: 'America/Santiago' }).format(new Date());
const horaDe = (d) => new Intl.DateTimeFormat('en-GB', { timeZone: 'America/Santiago', hour: '2-digit', minute: '2-digit', second: '2-digit', hourCycle: 'h23' }).format(d);
const fechaDe = (d) => new Intl.DateTimeFormat('en-CA', { timeZone: 'America/Santiago' }).format(d);
// Desfase de Chile para una fecha (ej: "-03:00"), para armar timestamps locales válidos
function offsetDe(d) {
  const p = new Intl.DateTimeFormat('en-US', { timeZone: 'America/Santiago', timeZoneName: 'longOffset' }).formatToParts(d).find(x => x.type === 'timeZoneName').value;
  return p === 'GMT' ? '+00:00' : p.replace('GMT', '');
}

test('Modo Bus y credenciales', { skip: !hay && 'sin STORAGE_CONNECTION_STRING' }, async (t) => {
  process.env.ADMIN_EMAILS = 'alvaro.perez@monfrut.cl';
  process.env.MODO_ACCESO = 'abierto';
  const B = require('../src/functions/buses');
  const A = require('../src/functions/asistencias');
  const P = require('../src/functions/personas');
  const C = require('../src/functions/contratistas');
  const R = require('../src/functions/rapidas');
  const F3 = require('../src/functions/fase3');

  const sufijo = Date.now();
  const contA = { id: `CONT-BUS-A-${sufijo}`, nombre: 'Buses Soto SpA', empresas: ['SANTA_ANA'], activo: true, actualizadoEn: new Date().toISOString() };
  const contB = { id: `CONT-BUS-B-${sufijo}`, nombre: 'Transportes Pérez Ltda', empresas: ['SANTA_ANA'], activo: true, actualizadoEn: new Date().toISOString() };
  await C.recibir(req('POST', 'x', { h: H_NADIE, body: { contratistas: [contA, contB] } }), ctx);

  const base = 45000000 + Math.floor(Math.random() * 3000000);
  const ruts = [0, 1, 2, 3].map(i => rutValido(base + i));
  const personas = ruts.map((rut, i) => ({ id: `P-${rutClave(rut)}`, rut, nombre: `Persona Bus ${i}`, contratistaId: i < 3 ? contA.id : contB.id,
    empresas: ['SANTA_ANA'], activo: true, origen: 'PLATAFORMA', actualizadoEn: new Date().toISOString() }));
  await P.recibirV2(req('POST', 'x', { h: H_NADIE, body: { personas } }), ctx);

  const ahora = new Date(Date.now() - 20 * 60000);
  const hoy = fechaDe(ahora), hora = horaDe(ahora), off = offsetDe(ahora);
  const bus = (extra = {}) => ({ id: uuid(), empresaId: 'SANTA_ANA', fecha: hoy, horaLlegada: hora, abiertoEn: `${hoy}T${hora}${off}`, abiertoEnUTC: ahora.toISOString(),
    contratistaId: contA.id, contratista: contA.nombre, etiqueta: 'ABCD12', registradoPorId: 'USR-BUS', registradoPorNombre: 'Capataz Bus',
    dispositivoId: 'DEV-BUS', estado: 'ABIERTO', registrados: 0, actualizadoEn: new Date(Date.now() - 60000).toISOString(), ...extra });
  const listarBuses = async () => (await B.listarB(req('GET', `v2/buses?empresa=SANTA_ANA&desde=${hoy}&hasta=${hoy}`, { h: H_NADIE }), ctx)).jsonBody;
  const b1 = bus();

  await t.test('el teléfono abre un bus sin sesión; reenviarlo no duplica', async () => {
    const r = (await B.recibir(req('POST', 'x', { h: H_NADIE, body: { buses: [b1] } }), ctx)).jsonBody;
    assert.deepStrictEqual(r.aceptados, [b1.id]);
    const r2 = (await B.recibir(req('POST', 'x', { h: H_NADIE, body: { buses: [b1] } }), ctx)).jsonBody;
    assert.deepStrictEqual(r2.aceptados, [b1.id]);
    const l = (await listarBuses()).filter(x => x.id === b1.id);
    assert.strictEqual(l.length, 1);
    assert.strictEqual(l[0].estado, 'ABIERTO');
    assert.strictEqual(l[0].conteo, null);
    assert.strictEqual(l[0].etiqueta, 'ABCD12');
  });

  await t.test('cerrar con conteo: gana el cambio más reciente y queda en la auditoría', async () => {
    const cierre = { ...b1, estado: 'CERRADO', conteo: 44, registrados: 42, horaCierre: hora, cerradoEn: `${hoy}T${hora}${off}`, actualizadoEn: new Date().toISOString() };
    assert.deepStrictEqual((await B.recibir(req('POST', 'x', { h: H_NADIE, body: { buses: [cierre] } }), ctx)).jsonBody.aceptados, [b1.id]);
    // Un reenvío viejo (todavía ABIERTO) no deshace el cierre
    await B.recibir(req('POST', 'x', { h: H_NADIE, body: { buses: [b1] } }), ctx);
    const x = (await listarBuses()).find(y => y.id === b1.id);
    assert.strictEqual(x.estado, 'CERRADO');
    assert.strictEqual(x.conteo, 44);
    assert.strictEqual(x.registradosTelefono, 42);
    const au = (await F3.verAuditoria(req('GET', `v2/auditoria?desde=${hoyCl()}&hasta=${hoyCl()}&tipo=BUS_CERRADO`), ctx)).jsonBody;
    assert.ok(au.eventos.some(ev => ev.entidadId === b1.id && /bajaron 44/.test(ev.resumen) && /faltan 2/.test(ev.resumen)), 'evento BUS_CERRADO');
  });

  await t.test('rechaza buses inválidos (sin contratista, cerrado sin conteo, conteo absurdo, fecha futura)', async () => {
    const fut = new Date(Date.now() + 3 * 3600e3);
    const malos = [bus({ contratistaId: '' }), bus({ estado: 'CERRADO' }), bus({ estado: 'CERRADO', conteo: 9999 }),
      bus({ abiertoEnUTC: fut.toISOString() }), bus({ fecha: '2026-01-01' })];
    const r = (await B.recibir(req('POST', 'x', { h: H_NADIE, body: { buses: malos } }), ctx)).jsonBody;
    assert.strictEqual(r.rechazados.length, malos.length, JSON.stringify(r.rechazados));
    assert.strictEqual(r.aceptados.length, 0);
  });

  await t.test('marcas con credencial y bus: se guardan el método CREDENCIAL y el bus', async () => {
    const marca = (i, metodo) => ({ id: uuid(), trabajadorId: personas[i].id, rut: ruts[i], rutK: rutClave(ruts[i]), nombre: personas[i].nombre,
      contratistaId: contA.id, contratista: contA.nombre, fecha: hoy, hora, timestamp: `${hoy}T${hora}${off}`, timestampUTC: ahora.toISOString(),
      estado: 'PRESENTE', metodo, busId: b1.id, empresaId: 'SANTA_ANA', registradoPorId: 'USR-BUS', registradoPorNombre: 'Capataz Bus', dispositivoId: 'DEV-BUS' });
    const lote = [marca(0, 'CREDENCIAL'), marca(1, 'MANUAL'), { ...marca(2, 'CARNET'), busId: 'no-es-uuid' }];
    const r = (await A.recibir(req('POST', 'x', { h: H_NADIE, body: { registros: lote } }), ctx)).jsonBody;
    assert.strictEqual(r.aceptados.length, 3);
    const tab = (await A.listarV2(req('GET', `v2/asistencias?empresa=SANTA_ANA&desde=${hoy}&hasta=${hoy}&formato=tabla`, { h: H_NADIE }), ctx)).jsonBody;
    assert.ok(tab.columnas.includes('busId'));
    const filas = tab.filas.map(f => Object.fromEntries(tab.columnas.map((c, i) => [c, f[i]])));
    const de = (i) => filas.find(f => f.rut === ruts[i]);
    assert.strictEqual(de(0).metodo, 'CREDENCIAL'); assert.strictEqual(de(0).busId, b1.id);
    assert.strictEqual(de(1).busId, b1.id);
    assert.strictEqual(de(2).busId, null, 'un bus inválido no se guarda');
  });

  await t.test('asistencia rápida hecha en un bus conserva el bus', async () => {
    const rap = { id: uuid(), empresaId: 'SANTA_ANA', fecha: hoy, hora, timestamp: `${hoy}T${hora}${off}`, timestampUTC: ahora.toISOString(),
      contratistaId: contA.id, contratista: contA.nombre, registradoPorId: 'USR-BUS', registradoPorNombre: 'Capataz Bus', estado: 'PENDIENTE', busId: b1.id };
    assert.deepStrictEqual((await R.recibir(req('POST', 'x', { h: H_NADIE, body: { rapidas: [rap] } }), ctx)).jsonBody.aceptados, [rap.id]);
    const l = (await R.listarR(req('GET', `v2/rapidas?empresa=SANTA_ANA&desde=${hoy}&hasta=${hoy}`, { h: H_NADIE }), ctx)).jsonBody;
    assert.strictEqual(l.find(x => x.id === rap.id).busId, b1.id);
  });

  await t.test('frecuentes: días presente y contratista de la última marca (sin anuladas)', async () => {
    // Persona 3: ayer con contratista B y hoy con A → su último contratista es A
    const ayerD = new Date(ahora.getTime() - 864e5), ayer = fechaDe(ayerD), horaAyer = horaDe(ayerD), offAyer = offsetDe(ayerD);
    const m = (fecha, h, o, d, cont) => ({ id: uuid(), trabajadorId: personas[3].id, rut: ruts[3], nombre: personas[3].nombre, contratistaId: cont.id, contratista: cont.nombre,
      fecha, hora: h, timestamp: `${fecha}T${h}${o}`, timestampUTC: d.toISOString(), estado: 'PRESENTE', empresaId: 'SANTA_ANA', registradoPorId: 'USR-BUS', registradoPorNombre: 'Capataz Bus' });
    await A.recibir(req('POST', 'x', { h: H_NADIE, body: { registros: [m(ayer, horaAyer, offAyer, ayerD, contB), m(hoy, hora, off, ahora, contA)] } }), ctx);
    const f = (await B.listarFrecuentes(req('GET', `v2/frecuentes?empresa=SANTA_ANA&dias=14&hasta=${hoy}`, { h: H_NADIE }), ctx)).jsonBody;
    assert.strictEqual(f.hasta, hoy); assert.strictEqual(f.dias, 14);
    const mapa = new Map(f.personas.map(([k, dias, ultimo, cont]) => [k, { dias, ultimo, cont }]));
    assert.deepStrictEqual(mapa.get(rutClave(ruts[3])), { dias: 2, ultimo: hoy, cont: contA.id });
    assert.deepStrictEqual(mapa.get(rutClave(ruts[0])), { dias: 1, ultimo: hoy, cont: contA.id });
    // Anular la marca de hoy de la persona 0: deja de contar
    const an = await A.listarV2(req('GET', `v2/asistencias?empresa=SANTA_ANA&desde=${hoy}&hasta=${hoy}`, { h: H_NADIE }), ctx);
    assert.ok(an.jsonBody.length);
    const F3an = require('../src/functions/fase3');
    const res = await F3an.anular(req('POST', 'x', { body: { empresaId: 'SANTA_ANA', fecha: hoy, rutK: rutClave(ruts[0]), motivo: 'prueba de frecuentes' } }), ctx);
    assert.ok(!res.status || res.status === 200, JSON.stringify(res.jsonBody));
    const f2 = (await B.listarFrecuentes(req('GET', `v2/frecuentes?empresa=SANTA_ANA&dias=14&hasta=${hoy}`, { h: H_NADIE }), ctx)).jsonBody;
    assert.ok(!f2.personas.some(([k]) => k === rutClave(ruts[0])), 'la anulada no cuenta');
    assert.strictEqual((await B.listarFrecuentes(req('GET', 'v2/frecuentes?empresa=TODAS', { h: H_NADIE }), ctx)).status, 400);
  });

  await t.test('credenciales: exigen sesión, son únicas y se reutilizan al reimprimir', async () => {
    const pedir = (body, h = H_ALVARO) => B.emitir(req('POST', 'x', { h, body }), ctx);
    assert.strictEqual((await pedir({ empresaId: 'SANTA_ANA', ruts: [rutClave(ruts[0])] }, H_NADIE)).status, 401);
    const r = (await pedir({ empresaId: 'SANTA_ANA', ruts: ruts.map(rutClave).concat(['123', '99999999X']) })).jsonBody;
    assert.strictEqual(r.credenciales.length, 4);
    assert.ok(r.credenciales.every(c => /^[0-9A-HJKMNP-TV-Z]{8}$/.test(c.credencial) && c.nueva && c.version === 1));
    assert.strictEqual(new Set(r.credenciales.map(c => c.credencial)).size, 4, 'códigos distintos');
    assert.strictEqual(r.errores.length, 2);
    // Reimprimir: mismo código
    const r2 = (await pedir({ empresaId: 'SANTA_ANA', ruts: [rutClave(ruts[0])] })).jsonBody;
    assert.strictEqual(r2.credenciales[0].credencial, r.credenciales.find(c => c.rutK === rutClave(ruts[0])).credencial);
    assert.strictEqual(r2.credenciales[0].nueva, false);
    // El teléfono recibe el código con la lista de personas
    const lista = (await P.listarV2(req('GET', 'v2/personas?empresa=SANTA_ANA', { h: H_NADIE }), ctx)).jsonBody;
    assert.strictEqual(lista.find(p => p.rutK === rutClave(ruts[1])).credencial, r.credenciales.find(c => c.rutK === rutClave(ruts[1])).credencial);
  });

  await t.test('reemitir (perdida): pide motivo, cambia el código y revoca el anterior', async () => {
    const k = rutClave(ruts[2]);
    const antes = (await P.listarV2(req('GET', 'v2/personas?empresa=SANTA_ANA', { h: H_NADIE }), ctx)).jsonBody.find(p => p.rutK === k).credencial;
    assert.strictEqual((await B.emitir(req('POST', 'x', { body: { empresaId: 'SANTA_ANA', ruts: [k], reemitir: true } }), ctx)).status, 400);
    const r = (await B.emitir(req('POST', 'x', { body: { empresaId: 'SANTA_ANA', ruts: [k], reemitir: true, motivo: 'la perdió en el bus' } }), ctx)).jsonBody;
    assert.strictEqual(r.credenciales.length, 1);
    assert.notStrictEqual(r.credenciales[0].credencial, antes);
    assert.strictEqual(r.credenciales[0].version, 2);
    const p = (await P.listarV2(req('GET', 'v2/personas?empresa=SANTA_ANA', { h: H_NADIE }), ctx)).jsonBody.find(x => x.rutK === k);
    assert.strictEqual(p.credencial, r.credenciales[0].credencial);
    const { tabla, leer, NOMBRES } = require('../src/lib/tablas');
    const vieja = await leer(await tabla(NOMBRES.CRED), 'K', antes);
    assert.strictEqual(vieja.revocada, true);
    assert.match(vieja.motivoRevocacion, /perdió/);
    const au = (await F3.verAuditoria(req('GET', `v2/auditoria?desde=${hoyCl()}&hasta=${hoyCl()}&tipo=CREDENCIAL_REEMITIDA`), ctx)).jsonBody;
    assert.ok(au.eventos.some(ev => ev.rut === k));
  });

  await t.test('credenciales: empresa inválida y lotes vacíos', async () => {
    assert.strictEqual((await B.emitir(req('POST', 'x', { body: { empresaId: 'NO_EXISTE', ruts: ['1'] } }), ctx)).status, 400);
    assert.strictEqual((await B.emitir(req('POST', 'x', { body: { empresaId: 'SANTA_ANA', ruts: [] } }), ctx)).status, 400);
  });
});
