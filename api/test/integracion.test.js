// Pruebas de integración de la Fase 1 contra Azure Storage real o el emulador Azurite.
// Se ejecutan solo si existe STORAGE_CONNECTION_STRING:  STORAGE_CONNECTION_STRING=... npm test
const test = require('node:test');
const assert = require('node:assert');
const crypto = require('node:crypto');

const hay = !!process.env.STORAGE_CONNECTION_STRING;
const ctx = { error: () => {}, log: () => {} };
const sesion = (id, email) => Buffer.from(JSON.stringify({ userId: id, userDetails: email, userRoles: ['authenticated'] })).toString('base64');
const H_PEDRO = { 'x-ms-client-principal': sesion('u-pedro', 'pedro@monfrut.cl'), 'content-type': 'application/json' };
const H_MARIA = { 'x-ms-client-principal': sesion('u-maria', 'maria@monfrut.cl'), 'content-type': 'application/json' };
const H_ADMIN = { 'x-ms-client-principal': sesion('u-alvaro', 'alvaro.perez@monfrut.cl'), 'content-type': 'application/json' };
const H_NADIE = { 'content-type': 'application/json' };
const post = (ruta, body, h = H_PEDRO) => new Request(`http://localhost/api/${ruta}`, { method: 'POST', headers: h, body: JSON.stringify(body) });
const get = (ruta, h = H_PEDRO, params) => Object.assign(new Request(`http://localhost/api/${ruta}`, { headers: h }), { params: params || {} });
const uuid = () => crypto.randomUUID();

function rutValido(n) { const { normalizarRut } = require('../src/lib/validar'); for (const dv of '0123456789K') { const r = normalizarRut(String(n) + dv); if (r) return r; } }

function asistencia(p, quien, fecha, hora = '08:30:00', extra = {}) {
  return {
    id: uuid(), trabajadorId: p.id, rut: p.rut, nombre: p.nombre, contratistaId: p.contratistaId, contratista: 'Temporeros Unidos SpA',
    fecha, hora, timestamp: `${fecha}T${hora}-03:00`, timestampUTC: new Date(`${fecha}T${hora}-03:00`).toISOString(),
    estado: 'PRESENTE', registradoPorId: quien.id, registradoPorNombre: quien.nombre, registradoPorEmail: quien.email,
    dispositivoId: quien.disp, creadoSinConexion: true, ...extra,
  };
}

test('Fase 1 — multiempresa contra Azure Storage', { skip: !hay && 'sin STORAGE_CONNECTION_STRING' }, async (t) => {
  process.env.ADMIN_EMAILS = 'alvaro.perez@monfrut.cl';
  delete process.env.MODO_ACCESO;
  const E = require('../src/functions/empresas');
  const C = require('../src/functions/contratistas');
  const P = require('../src/functions/personas');
  const A = require('../src/functions/asistencias');
  const D = require('../src/functions/documentos');
  const { NOMBRES, tabla, listar, leer } = require('../src/lib/tablas');
  const pedro = { id: 'u-pedro', nombre: 'Pedro González', email: 'pedro@monfrut.cl', disp: 'DEV-1' };
  const maria = { id: 'u-maria', nombre: 'María Soto', email: 'maria@monfrut.cl', disp: 'DEV-2' };

  await t.test('empresas iniciales: SANTA_ANA (verde) y BONATERRA (azul)', async () => {
    const l = (await E.empresas()).jsonBody;
    assert.deepStrictEqual(l.map(e => e.id), ['SANTA_ANA', 'BONATERRA']);
    assert.ok(l[0].color && l[1].color && l[0].color !== l[1].color);
  });

  await t.test('perfil: sin sesión 401 (modo cerrado); admin por ADMIN_EMAILS; supervisor por defecto', async () => {
    assert.strictEqual((await E.yo(get('v2/yo', H_NADIE))).status, 401);
    assert.strictEqual((await E.yo(get('v2/yo', H_ADMIN))).jsonBody.rol, 'ADMIN');
    const y = (await E.yo(get('v2/yo', H_PEDRO))).jsonBody;
    assert.strictEqual(y.rol, 'SUPERVISOR'); assert.deepStrictEqual(y.empresas, ['SANTA_ANA', 'BONATERRA']);
  });

  // ---------- Migración: se siembran las tablas ANTIGUAS como estaban antes de la Fase 1 ----------
  const viejoJuan = { id: uuid(), rut: '12.345.678-5', nombre: 'Juan Pérez González' };
  const viejoJuan2 = { id: uuid() }; // la misma persona ingresada en otro teléfono (fusionada en la Fase 0)
  const viejaAsis = [uuid(), uuid()];
  await t.test('sembrar datos de la versión anterior', async () => {
    const tT = await tabla(NOMBRES.TRAB), tR = await tabla(NOMBRES.RUT), tA = await tabla(NOMBRES.ASIS), tC = await tabla(NOMBRES.CONT);
    await tC.upsertEntity({ partitionKey: 'C', rowKey: 'CONT-VIEJO', nombre: 'Bernabe Soto Melo', rut: '', activo: true, origen: 'PLATAFORMA', fusionadoConId: '' });
    await tT.upsertEntity({ partitionKey: 'T', rowKey: viejoJuan.id, rut: viejoJuan.rut, nombre: viejoJuan.nombre, contratistaId: 'CONT-VIEJO', activo: true, origen: 'TERRENO', fusionadoConId: '', actualizadoEn: '2026-11-10T12:00:00Z' });
    await tT.upsertEntity({ partitionKey: 'T', rowKey: viejoJuan2.id, rut: viejoJuan.rut, nombre: viejoJuan.nombre, contratistaId: 'CONT-VIEJO', activo: true, origen: 'TERRENO', fusionadoConId: viejoJuan.id, actualizadoEn: '2026-11-10T12:00:00Z' });
    await tR.upsertEntity({ partitionKey: 'R', rowKey: '123456785', trabajadorId: viejoJuan.id });
    for (const [i, f] of ['2026-11-10', '2026-11-11'].entries()) {
      await tA.upsertEntity({ partitionKey: f, rowKey: viejoJuan.id, asistenciaId: viejaAsis[i], trabajadorId: viejoJuan.id, trabajadorIdOrigen: i ? viejoJuan2.id : viejoJuan.id,
        rut: viejoJuan.rut, nombre: viejoJuan.nombre, contratistaId: 'CONT-VIEJO', contratista: 'Bernabe Soto Melo', fecha: f, hora: '08:00:00',
        timestampLocal: `${f}T08:00:00-03:00`, timestampUtc: new Date(`${f}T08:00:00-03:00`).toISOString(), estado: 'PRESENTE',
        registradoPorId: 'u-pedro', registradoPorNombre: 'Pedro González', registradoPorEmail: '', enviadoPorId: '', dispositivoId: 'DEV-1', creadoSinConexion: false, recibidoEnUtc: '2026-11-11T12:00:00Z' });
    }
  });

  await t.test('migración: solo un administrador con sesión', async () => {
    assert.strictEqual((await E.migrarHandler(post('v2/admin/migrar?simular=1', {}, H_NADIE), ctx)).status, 401);
    assert.strictEqual((await E.migrarHandler(post('v2/admin/migrar?simular=1', {}, H_PEDRO), ctx)).status, 403);
  });

  await t.test('migración: la simulación informa y NO escribe', async () => {
    const r = (await E.migrarHandler(post('v2/admin/migrar?simular=1', {}, H_ADMIN), ctx)).jsonBody;
    assert.strictEqual(r.simulacion, true);
    assert.strictEqual(r.personas.crear, 1);
    assert.strictEqual(r.personas.fusionadosOrigen, 1);
    assert.strictEqual(r.asistencias.origen, 2);
    assert.strictEqual(r.asistencias.copiar, 2);
    assert.strictEqual((await listar(await tabla(NOMBRES.PER))).length, 0, 'no creó personas');
    assert.strictEqual((await listar(await tabla(NOMBRES.ASIS2))).length, 0, 'no copió asistencias');
  });

  await t.test('migración real: copia a SANTA ANA conservando UUID; tablas antiguas intactas', async () => {
    const r = (await E.migrarHandler(post('v2/admin/migrar?simular=0', {}, H_ADMIN), ctx)).jsonBody;
    assert.strictEqual(r.asistencias.copiar, 2); assert.ok(r.asistencias.cuadra);
    const per = await leer(await tabla(NOMBRES.PER), 'P', '123456785');
    assert.strictEqual(per.empresas, 'SANTA_ANA');
    assert.strictEqual(per.idPrincipal, viejoJuan.id);
    assert.ok(per.idsLegacy.includes(viejoJuan2.id), 'los dos ids antiguos quedan asociados');
    const a2 = await listar(await tabla(NOMBRES.ASIS2));
    assert.deepStrictEqual(a2.map(x => x.asistenciaId).sort(), [...viejaAsis].sort());
    assert.ok(a2.every(x => x.partitionKey === 'SANTA_ANA_202611' && x.contratista === 'Bernabe Soto Melo'));
    assert.strictEqual((await listar(await tabla(NOMBRES.ASIS))).length, 2, 'la tabla antigua sigue igual');
    assert.strictEqual((await listar(await tabla(NOMBRES.TRAB))).length, 2);
    const c = await leer(await tabla(NOMBRES.CONT), 'C', 'CONT-VIEJO');
    assert.strictEqual(c.empresas, 'SANTA_ANA');
  });

  await t.test('migración repetida: idempotente, no duplica nada', async () => {
    const r = (await E.migrarHandler(post('v2/admin/migrar?simular=0', {}, H_ADMIN), ctx)).jsonBody;
    assert.strictEqual(r.asistencias.copiar, 0); assert.strictEqual(r.asistencias.yaEstaban, 2); assert.strictEqual(r.personas.crear, 0);
    assert.strictEqual((await listar(await tabla(NOMBRES.ASIS2))).length, 2);
  });

  await t.test('un teléfono con la versión ANTERIOR sigue sincronizando (rutas v1 → SANTA ANA)', async () => {
    const a = asistencia({ id: viejoJuan.id, rut: viejoJuan.rut, nombre: viejoJuan.nombre }, pedro, '2026-11-12');
    const r = await A.recibir(post('asistencias/lote', { registros: [a] }), ctx);
    assert.deepStrictEqual(r.jsonBody.aceptados, [a.id]);
    const l = (await A.listarV1(get('asistencias?desde=2026-11-12&hasta=2026-11-12'))).jsonBody;
    assert.strictEqual(l[0].empresaId, 'SANTA_ANA');
    assert.ok((await P.listarV1(get('trabajadores'))).jsonBody.some(w => w.rut === '12.345.678-5'));
  });

  // ---------- Multiempresa ----------
  const cont = { id: uuid(), nombre: 'Temporeros Unidos SpA', origen: 'TERRENO', empresas: ['BONATERRA'] };
  const ana = { id: `P-${'15876543'}`, rut: rutValido(15876543), nombre: 'Ana Rojas', nombres: 'Ana', apellidos: 'Rojas', contratistaId: cont.id, empresas: ['BONATERRA'], origen: 'TERRENO', actualizadoEn: '2026-11-20T10:00:00Z' };

  await t.test('contratista y persona en BONATERRA; la misma persona habilitada después en SANTA ANA (se unen)', async () => {
    assert.deepStrictEqual((await C.recibir(post('v2/contratistas/lote', { contratistas: [cont] }), ctx)).jsonBody.aceptados, [cont.id]);
    assert.deepStrictEqual((await P.recibirV2(post('v2/personas/lote', { personas: [ana] }), ctx)).jsonBody.aceptados, [ana.id]);
    const otroTel = { ...ana, id: uuid(), empresas: ['SANTA_ANA'], actualizadoEn: '2026-11-20T11:00:00Z' };
    await P.recibirV2(post('v2/personas/lote', { personas: [otroTel] }, H_MARIA), ctx);
    const bon = (await P.listarV2(get('v2/personas?empresa=BONATERRA'))).jsonBody.filter(p => p.rutK === ana.rut.replace(/\./g, '').replace('-', ''));
    assert.strictEqual(bon.length, 1);
    assert.deepStrictEqual(bon[0].empresas, ['BONATERRA', 'SANTA_ANA']);
    assert.strictEqual(bon[0].id, ana.id, 'conserva el id principal');
    assert.strictEqual(bon[0].idsLegacy.length, 2);
    assert.ok((await P.listarV2(get('v2/personas?empresa=SANTA_ANA'))).jsonBody.some(p => p.rut === ana.rut));
    const cb = (await C.listarV2(get('v2/contratistas?empresa=BONATERRA'))).jsonBody;
    assert.ok(cb.some(c => c.id === cont.id)); assert.ok(!(await C.listarV2(get('v2/contratistas?empresa=SANTA_ANA'))).jsonBody.some(c => c.id === cont.id));
  });

  await t.test('cambio de contratista queda en el historial de la persona', async () => {
    await P.recibirV2(post('v2/personas/lote', { personas: [{ ...ana, contratistaId: 'CONT-VIEJO', actualizadoEn: '2026-11-21T10:00:00Z' }] }), ctx);
    const h = await listar(await tabla(NOMBRES.HPER));
    assert.ok(h.some(x => x.tipo === 'CONTRATISTA' && JSON.parse(x.despues) === 'CONT-VIEJO'));
  });

  await t.test('misma persona, mismo día: una vez por empresa; en la otra empresa se acepta CON ALERTA', async () => {
    const a1 = asistencia(ana, pedro, '2026-11-20', '07:58:00', { empresaId: 'BONATERRA', metodo: 'CARNET' });
    let r = (await A.recibir(post('v2/asistencias/lote', { registros: [a1] }), ctx)).jsonBody;
    assert.deepStrictEqual(r.aceptados, [a1.id]); assert.strictEqual(r.alertas.length, 0);
    r = (await A.recibir(post('v2/asistencias/lote', { registros: [a1] }), ctx)).jsonBody; // reenvío
    assert.deepStrictEqual(r.aceptados, [a1.id]);
    const a2 = asistencia(ana, maria, '2026-11-20', '08:10:00', { empresaId: 'BONATERRA' });
    r = (await A.recibir(post('v2/asistencias/lote', { registros: [a2] }, H_MARIA), ctx)).jsonBody;
    assert.match(r.rechazados[0].motivo, /BONATERRA por Pedro González/);
    const a3 = asistencia(ana, maria, '2026-11-20', '08:15:00', { empresaId: 'SANTA_ANA' });
    r = (await A.recibir(post('v2/asistencias/lote', { registros: [a3] }, H_MARIA), ctx)).jsonBody;
    assert.deepStrictEqual(r.aceptados, [a3.id]);
    assert.match(r.alertas[0].motivo, /También presente ese día en Bonaterra \(07:58, Pedro González\)/);
  });

  await t.test('dos teléfonos sincronizando a la vez la misma persona y empresa: solo uno gana', async () => {
    const p = { id: 'P-X', rut: rutValido(9123456), nombre: 'Luis Vera', contratistaId: cont.id };
    const res = await Promise.all(Array.from({ length: 5 }, (_, i) =>
      A.recibir(post('v2/asistencias/lote', { registros: [asistencia(p, i % 2 ? maria : pedro, '2026-11-19', '09:00:00', { empresaId: 'BONATERRA' })] }), ctx)));
    assert.strictEqual(res.reduce((n, r) => n + r.jsonBody.aceptados.length, 0), 1);
  });

  await t.test('200 asistencias en un lote; consulta del día lee solo esa partición', async () => {
    const regs = Array.from({ length: 200 }, (_, i) => asistencia({ id: `P-${20000000 + i}`, rut: rutValido(20000000 + i), nombre: `Persona ${i}` }, pedro, '2026-11-18', '08:00:00', { empresaId: 'SANTA_ANA' }));
    const t0 = Date.now();
    const r = (await A.recibir(post('v2/asistencias/lote', { registros: regs }), ctx)).jsonBody;
    assert.strictEqual(r.aceptados.length, 200);
    const l = (await A.listarV2(get('v2/asistencias?empresa=SANTA_ANA&desde=2026-11-18&hasta=2026-11-18'))).jsonBody;
    assert.strictEqual(l.length, 200);
    console.log(`   200 asistencias recibidas y consultadas en ${Date.now() - t0} ms`);
  });

  await t.test('rango que cruza meses (octubre-noviembre)', async () => {
    const p = { id: 'P-OCT', rut: rutValido(17000001), nombre: 'Rosa Díaz' };
    await A.recibir(post('v2/asistencias/lote', { registros: [asistencia(p, pedro, '2026-10-31', '08:00:00', { empresaId: 'SANTA_ANA' }), asistencia(p, pedro, '2026-11-02', '08:00:00', { empresaId: 'SANTA_ANA' })] }), ctx);
    const l = (await A.listarV2(get('v2/asistencias?empresa=SANTA_ANA&desde=2026-10-30&hasta=2026-11-03'))).jsonBody.filter(x => x.rut === p.rut);
    assert.deepStrictEqual(l.map(x => x.fecha).sort(), ['2026-10-31', '2026-11-02']);
  });

  await t.test('vista consolidada (TODAS): solo administrador con sesión', async () => {
    assert.strictEqual((await A.listarV2(get('v2/asistencias?empresa=TODAS&desde=2026-11-20&hasta=2026-11-20', H_PEDRO))).status, 403);
    assert.strictEqual((await A.listarV2(get('v2/asistencias?empresa=TODAS&desde=2026-11-20&hasta=2026-11-20', H_NADIE))).status, 401);
    const l = (await A.listarV2(get('v2/asistencias?empresa=TODAS&desde=2026-11-20&hasta=2026-11-20', H_ADMIN))).jsonBody;
    assert.deepStrictEqual([...new Set(l.map(x => x.empresaId))].sort(), ['BONATERRA', 'SANTA_ANA']);
  });

  await t.test('modo abierto: sin sesión se opera como supervisor, pero TODAS y la migración exigen admin', async () => {
    process.env.MODO_ACCESO = 'abierto';
    const p = { id: 'P-AB', rut: rutValido(18000002), nombre: 'Sin Sesión' };
    const r = (await A.recibir(post('v2/asistencias/lote', { registros: [asistencia(p, { id: 'LOCAL-1', nombre: 'Capataz Uno', email: '', disp: 'D9' }, '2026-11-17', '08:00:00', { empresaId: 'BONATERRA' })] }, H_NADIE), ctx)).jsonBody;
    assert.strictEqual(r.aceptados.length, 1);
    assert.strictEqual((await A.listarV2(get('v2/asistencias?empresa=TODAS&desde=2026-11-17&hasta=2026-11-17', H_NADIE))).status, 401);
    assert.strictEqual((await E.migrarHandler(post('v2/admin/migrar?simular=1', {}, H_NADIE), ctx)).status, 401);
    delete process.env.MODO_ACCESO;
  });

  await t.test('empresa inexistente o sin permiso: rechazado', async () => {
    const p = { id: 'P-Z', rut: rutValido(16000003), nombre: 'Zeta' };
    const r = (await A.recibir(post('v2/asistencias/lote', { registros: [asistencia(p, pedro, '2026-11-16', '08:00:00', { empresaId: 'OTRA' })] }), ctx)).jsonBody;
    assert.match(r.rechazados[0].motivo, /Empresa no válida/);
    const { NOMBRES: N, tabla: tb } = require('../src/lib/tablas');
    await (await tb(N.USR)).upsertEntity({ partitionKey: 'USUARIO', rowKey: 'maria@monfrut.cl', rol: 'SUPERVISOR', empresas: 'SANTA_ANA', activo: true });
    const r2 = (await A.recibir(post('v2/asistencias/lote', { registros: [asistencia(p, maria, '2026-11-16', '08:00:00', { empresaId: 'BONATERRA' })] }, H_MARIA), ctx)).jsonBody;
    assert.match(r2.rechazados[0].motivo, /Sin permiso/);
    assert.strictEqual((await A.listarV2(get('v2/asistencias?empresa=BONATERRA&desde=2026-11-16&hasta=2026-11-16', H_MARIA))).status, 403);
  });

  await t.test('fotos: subida, idempotencia, huella y visualización (sin cambios)', async () => {
    const jpeg = Buffer.concat([Buffer.from([0xFF, 0xD8, 0xFF, 0xE0]), crypto.randomBytes(5000)]);
    const meta = { id: uuid(), trabajadorId: ana.id, tipo: 'CARNET_FRENTE', sha256: crypto.createHash('sha256').update(jpeg).digest('hex'), tomadoPorNombre: 'Pedro González' };
    const form = () => { const f = new FormData(); f.append('metadatos', JSON.stringify(meta)); f.append('archivo', new Blob([jpeg], { type: 'image/jpeg' }), 'a.jpg'); return f; };
    const req = () => new Request('http://localhost/api/documentos', { method: 'POST', headers: { 'x-ms-client-principal': H_PEDRO['x-ms-client-principal'] }, body: form() });
    assert.strictEqual((await D.subir(req(), ctx)).status, 201);
    assert.strictEqual((await D.subir(req(), ctx)).status, 409);
    const img = await D.verImagen(get(`documentos/${ana.id}/${meta.id}`, H_PEDRO, { trabajadorId: ana.id, id: meta.id }));
    assert.ok(Buffer.compare(img.body, jpeg) === 0);
  });
});
