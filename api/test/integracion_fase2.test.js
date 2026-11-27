// Pruebas de integración de la Fase 2 (fichas 360°, estados, fusión, contratistas, documentos, formato tabla).
// Se ejecutan solo si existe STORAGE_CONNECTION_STRING (Azure Storage real o Azurite).
const test = require('node:test');
const assert = require('node:assert');
const crypto = require('node:crypto');

const hay = !!process.env.STORAGE_CONNECTION_STRING;
const ctx = { error: () => {}, log: () => {} };
const sesion = (id, email) => Buffer.from(JSON.stringify({ userId: id, userDetails: email, userRoles: ['authenticated'] })).toString('base64');
const H_PEDRO = { 'x-ms-client-principal': sesion('u-pedro', 'pedro@monfrut.cl'), 'content-type': 'application/json' };
const H_ADMIN = { 'x-ms-client-principal': sesion('u-alvaro', 'alvaro.perez@monfrut.cl'), 'content-type': 'application/json' };
const H_NADIE = { 'content-type': 'application/json' };
const req = (metodo, ruta, { body, h = H_PEDRO, params = {} } = {}) =>
  Object.assign(new Request(`http://localhost/api/${ruta}`, { method: metodo, headers: h, body: body === undefined ? undefined : JSON.stringify(body) }), { params });
const uuid = () => crypto.randomUUID();
const { normalizarRut, rutClave } = require('../src/lib/validar');
function rutValido(n) { for (const dv of '0123456789K') { const r = normalizarRut(String(n) + dv); if (r) return r; } }
const base = 20000000 + Math.floor(Math.random() * 5000000);

test('Fase 2 — fichas 360°', { skip: !hay && 'sin STORAGE_CONNECTION_STRING' }, async (t) => {
  process.env.ADMIN_EMAILS = 'alvaro.perez@monfrut.cl';
  delete process.env.MODO_ACCESO;
  const P = require('../src/functions/personas');
  const C = require('../src/functions/contratistas');
  const A = require('../src/functions/asistencias');
  const F = require('../src/functions/fichas');
  const D = require('../src/functions/documentos');
  const { NOMBRES, tabla, listar } = require('../src/lib/tablas');
  const pedro = { id: 'u-pedro', nombre: 'Pedro González', email: 'pedro@monfrut.cl', disp: 'DEV-1' };

  const contId = `CONT-F2-${uuid().slice(0, 6)}`;
  const juan = { id: uuid(), rut: rutValido(base), nombre: 'Juan Carlos Rojas', contratistaId: contId, empresas: ['SANTA_ANA', 'BONATERRA'], actualizadoEn: '2026-11-01T10:00:00Z' };
  const juanTypo = { id: uuid(), rut: rutValido(base + 1), nombre: 'Juan Carlos Rojas', contratistaId: contId, empresas: ['SANTA_ANA'], actualizadoEn: '2026-11-01T10:00:00Z' };
  const kJ = rutClave(juan.rut), kT = rutClave(juanTypo.rut);
  const marca = (p, fecha, empresaId, hora = '08:10:00') => ({
    id: uuid(), trabajadorId: p.id, rut: p.rut, nombre: p.nombre, contratistaId: contId, contratista: 'Servicios F2 SpA', empresaId,
    fecha, hora, timestamp: `${fecha}T${hora}-03:00`, timestampUTC: new Date(`${fecha}T${hora}-03:00`).toISOString(), estado: 'PRESENTE',
    registradoPorId: pedro.id, registradoPorNombre: pedro.nombre, registradoPorEmail: pedro.email, dispositivoId: pedro.disp, creadoSinConexion: false, metodo: 'MANUAL',
  });

  await t.test('preparar: contratista, dos personas (una con RUT mal digitado) y 3 asistencias', async () => {
    const rc = (await C.recibir(req('POST', 'v2/contratistas/lote', { body: { contratistas: [{ id: contId, nombre: 'Servicios F2 SpA', empresas: ['SANTA_ANA', 'BONATERRA'] }] } }), ctx)).jsonBody;
    assert.deepStrictEqual(rc.rechazados, []);
    const rp = (await P.recibirV2(req('POST', 'v2/personas/lote', { body: { personas: [juan, juanTypo] } }), ctx)).jsonBody;
    assert.deepStrictEqual(rp.rechazados, []);
    const ra = (await A.recibir(req('POST', 'v2/asistencias/lote', { body: { registros: [
      marca(juan, '2026-11-20', 'SANTA_ANA'), marca(juan, '2026-11-21', 'BONATERRA', '07:55:00'), marca(juanTypo, '2026-11-19', 'SANTA_ANA'),
    ] } }), ctx)).jsonBody;
    assert.strictEqual(ra.aceptados.length, 3);
  });

  await t.test('ficha 360°: asistencias de todas las empresas, primera y última, documentos', async () => {
    const r = await F.fichaPersona(req('GET', `v2/personas/${kJ}/ficha`, { params: { rutK: kJ } }), ctx);
    assert.strictEqual(r.status, undefined);
    const f = r.jsonBody;
    assert.strictEqual(f.persona.rut, juan.rut);
    assert.deepStrictEqual(f.asistencias.map(a => a.fecha), ['2026-11-21', '2026-11-20']);
    assert.deepStrictEqual(f.asistencias.map(a => a.empresaId), ['BONATERRA', 'SANTA_ANA']);
    assert.ok(Array.isArray(f.documentos) && Array.isArray(f.historial));
    assert.strictEqual((await F.fichaPersona(req('GET', 'x', { params: { rutK: '999' } }), ctx)).status, 404);
    assert.strictEqual((await F.fichaPersona(req('GET', 'x', { params: { rutK: '../P' } }), ctx)).status, 404);
  });

  await t.test('estado: exige sesión; bloquear exige motivo; queda en el historial', async () => {
    process.env.MODO_ACCESO = 'abierto';
    assert.strictEqual((await F.estado(req('POST', 'x', { h: H_NADIE, body: { estado: 'BLOQUEADO', motivo: 'x' }, params: { rutK: kJ } }), ctx)).status, 401);
    delete process.env.MODO_ACCESO;
    assert.strictEqual((await F.estado(req('POST', 'x', { body: { estado: 'BLOQUEADO' }, params: { rutK: kJ } }), ctx)).status, 400);
    assert.strictEqual((await F.estado(req('POST', 'x', { body: { estado: 'OTRO' }, params: { rutK: kJ } }), ctx)).status, 400);
    const ok = await F.estado(req('POST', 'x', { body: { estado: 'BLOQUEADO', motivo: 'Documentación vencida' }, params: { rutK: kJ } }), ctx);
    assert.strictEqual(ok.jsonBody.ok, true);
    const f = (await F.fichaPersona(req('GET', 'x', { params: { rutK: kJ } }), ctx)).jsonBody;
    assert.strictEqual(f.persona.estado, 'BLOQUEADO'); assert.strictEqual(f.persona.activo, false);
    assert.strictEqual(f.persona.motivoEstado, 'Documentación vencida');
    const h = f.historial.find(x => x.tipo === 'ESTADO');
    assert.strictEqual(h.despues.estado, 'BLOQUEADO'); assert.strictEqual(h.porNombre, 'pedro@monfrut.cl');
  });

  await t.test('un teléfono con datos más nuevos NO desbloquea a la persona', async () => {
    await P.recibirV2(req('POST', 'x', { body: { personas: [{ ...juan, activo: true, actualizadoEn: new Date(Date.now() + 60000).toISOString() }] } }), ctx);
    const l = (await P.listarV2(req('GET', 'v2/personas?empresa=SANTA_ANA'))).jsonBody;
    const j = l.find(p => p.rut === juan.rut);
    assert.strictEqual(j.estado, 'BLOQUEADO'); assert.strictEqual(j.activo, false); assert.strictEqual(j.motivoEstado, 'Documentación vencida');
    await F.estado(req('POST', 'x', { body: { estado: 'ACTIVO' }, params: { rutK: kJ } }), ctx);
  });

  const asistenciasAntes = async () => (await listar(await tabla(NOMBRES.ASIS2))).length;
  let totalAsis;
  await t.test('fusión: solo administrador; junta asistencias SIN tocar el historial', async () => {
    totalAsis = await asistenciasAntes();
    const cuerpo = { principal: kJ, duplicado: kT, motivo: 'RUT mal digitado en terreno' };
    assert.strictEqual((await F.fusionar(req('POST', 'x', { body: cuerpo }), ctx)).status, 403);
    assert.strictEqual((await F.fusionar(req('POST', 'x', { h: H_ADMIN, body: { ...cuerpo, motivo: '' } }), ctx)).status, 400);
    assert.strictEqual((await F.fusionar(req('POST', 'x', { h: H_ADMIN, body: cuerpo }), ctx)).jsonBody.ok, true);
    const f = (await F.fichaPersona(req('GET', 'x', { params: { rutK: kJ } }), ctx)).jsonBody;
    assert.strictEqual(f.asistencias.length, 3);
    assert.deepStrictEqual(f.fusionadas.map(x => x.rut), [juanTypo.rut]);
    assert.strictEqual(await asistenciasAntes(), totalAsis, 'no se crean ni borran asistencias');
    const l = (await P.listarV2(req('GET', 'v2/personas?empresa=SANTA_ANA'))).jsonBody;
    const d = l.find(p => p.rut === juanTypo.rut);
    assert.strictEqual(d.estado, 'FUSIONADA'); assert.strictEqual(d.activo, false); assert.strictEqual(d.fusionadaEn, kJ);
    // un teléfono que aún la tiene activa no la revive
    await P.recibirV2(req('POST', 'x', { body: { personas: [{ ...juanTypo, activo: true, actualizadoEn: new Date(Date.now() + 60000).toISOString() }] } }), ctx);
    assert.strictEqual((await P.listarV2(req('GET', 'v2/personas?empresa=SANTA_ANA'))).jsonBody.find(p => p.rut === juanTypo.rut).estado, 'FUSIONADA');
    // no se puede cambiar el estado de una fusionada ni fusionarla dos veces
    assert.strictEqual((await F.estado(req('POST', 'x', { body: { estado: 'ACTIVO' }, params: { rutK: kT } }), ctx)).status, 409);
    assert.strictEqual((await F.fusionar(req('POST', 'x', { h: H_ADMIN, body: cuerpo }), ctx)).status, 409);
  });

  await t.test('separar: deja todo como estaba', async () => {
    assert.strictEqual((await F.separar(req('POST', 'x', { body: { duplicado: kT } }), ctx)).status, 403);
    assert.strictEqual((await F.separar(req('POST', 'x', { h: H_ADMIN, body: { duplicado: kT } }), ctx)).jsonBody.ok, true);
    const f = (await F.fichaPersona(req('GET', 'x', { params: { rutK: kJ } }), ctx)).jsonBody;
    assert.strictEqual(f.asistencias.length, 2); assert.deepStrictEqual(f.fusionadas, []);
    const t2 = (await F.fichaPersona(req('GET', 'x', { params: { rutK: kT } }), ctx)).jsonBody;
    assert.strictEqual(t2.persona.estado, 'ACTIVO'); assert.strictEqual(t2.persona.fusionadaEn, null);
    assert.ok(t2.historial.some(h => h.tipo === 'FUSION') && t2.historial.some(h => h.tipo === 'SEPARACION'));
    assert.strictEqual(await asistenciasAntes(), totalAsis);
  });

  await t.test('"no son la misma persona": marca en ambas, exige sesión', async () => {
    assert.strictEqual((await F.distintas(req('POST', 'x', { h: H_NADIE, body: { ruts: [kJ, kT] } }), ctx)).status, 401);
    assert.strictEqual((await F.distintas(req('POST', 'x', { body: { ruts: [kJ] } }), ctx)).status, 400);
    assert.strictEqual((await F.distintas(req('POST', 'x', { body: { ruts: [kJ, kT] } }), ctx)).jsonBody.ok, true);
    const l = (await P.listarV2(req('GET', 'v2/personas?empresa=SANTA_ANA'))).jsonBody;
    assert.deepStrictEqual(l.find(p => p.rut === juan.rut).distintas, [kT]);
    assert.deepStrictEqual(l.find(p => p.rut === juanTypo.rut).distintas, [kJ]);
  });

  await t.test('contratista: ficha con contacto y empresas; validaciones; historial', async () => {
    const g = (body, h = H_PEDRO) => F.guardarContratista(req('POST', 'x', { h, body, params: { id: contId } }), ctx);
    assert.strictEqual((await g({ nombre: '' })).status, 400);
    assert.strictEqual((await g({ nombre: 'Servicios F2 SpA', contactoCorreo: 'malo' })).status, 400);
    assert.strictEqual((await g({ nombre: 'Servicios F2 SpA', rut: '11.111.111-2' })).status, 400);
    assert.strictEqual((await g({ nombre: 'Servicios F2 SpA', empresas: ['NINGUNA'] })).status, 400);
    const ok = await g({ nombre: 'Servicios Agrícolas F2 SpA', rut: '76.086.428-5', contactoNombre: 'Rosa Díaz', contactoTelefono: '+56 9 1234 5678', contactoCorreo: 'rosa@f2.cl', empresas: ['BONATERRA'] });
    assert.strictEqual(ok.jsonBody.ok, true, JSON.stringify(ok.jsonBody));
    const l = (await C.listarV2(req('GET', 'v2/contratistas?empresa=BONATERRA'))).jsonBody.find(c => c.id === contId);
    assert.strictEqual(l.nombre, 'Servicios Agrícolas F2 SpA'); assert.strictEqual(l.contactoCorreo, 'rosa@f2.cl'); assert.deepStrictEqual(l.empresas, ['BONATERRA']);
    const fi = (await F.fichaContratista(req('GET', 'x', { params: { id: contId } }), ctx)).jsonBody;
    assert.strictEqual(fi.historial[0].tipo, 'FICHA'); assert.strictEqual(fi.historial[0].antes.nombre, 'Servicios F2 SpA');
    // un teléfono con datos más antiguos no pisa la razón social
    await C.recibir(req('POST', 'x', { body: { contratistas: [{ id: contId, nombre: 'Servicios F2 SpA', empresas: ['SANTA_ANA'], actualizadoEn: '2026-11-01T00:00:00Z' }] } }), ctx);
    const l2 = (await C.listarV2(req('GET', 'v2/contratistas?empresa=BONATERRA'))).jsonBody.find(c => c.id === contId);
    assert.strictEqual(l2.nombre, 'Servicios Agrícolas F2 SpA');
  });

  await t.test('documentos de contratista (PDF) con vencimiento; ver archivo exige sesión', async () => {
    const pdf = Buffer.from('%PDF-1.4\n1 0 obj<<>>endobj\ntrailer<<>>\n%%EOF');
    const meta = { id: uuid(), tipo: 'F30', vence: '2026-12-31', nombreArchivo: 'F30 noviembre.pdf' };
    const subir = (m, datos, h = H_PEDRO) => {
      const fd = new FormData(); fd.append('metadatos', JSON.stringify(m)); fd.append('archivo', new Blob([datos]), 'x');
      return F.subirDocContratista(Object.assign(new Request('http://localhost/api/x', { method: 'POST', headers: { 'x-ms-client-principal': h['x-ms-client-principal'] }, body: fd }), { params: { id: contId } }), ctx);
    };
    assert.strictEqual((await subir({ ...meta, tipo: 'NADA' }, pdf)).status, 400);
    assert.strictEqual((await subir({ ...meta, id: uuid() }, Buffer.from('texto plano'))).status, 400);
    assert.strictEqual((await subir(meta, pdf)).status, 201);
    assert.strictEqual((await subir(meta, pdf)).status, 409);
    const fi = (await F.fichaContratista(req('GET', 'x', { params: { id: contId } }), ctx)).jsonBody;
    assert.strictEqual(fi.documentos.length, 1);
    assert.strictEqual(fi.documentos[0].vence, '2026-12-31'); assert.strictEqual(fi.documentos[0].contentType, 'application/pdf');
    const pk = `CONT_${contId}`;
    assert.strictEqual((await F.verArchivo(req('GET', 'x', { h: H_NADIE, params: { pk, id: meta.id } }), ctx)).status, 401);
    const a = await F.verArchivo(req('GET', 'x', { params: { pk, id: meta.id } }), ctx);
    assert.strictEqual(a.headers['Content-Type'], 'application/pdf'); assert.ok(Buffer.from(a.body).toString('latin1').startsWith('%PDF'));
    // cambiar el vencimiento no toca el archivo
    assert.strictEqual((await F.vencimiento(req('POST', 'x', { body: { pk, id: meta.id, vence: '31-12-2026' } }), ctx)).status, 400);
    assert.strictEqual((await F.vencimiento(req('POST', 'x', { body: { pk, id: meta.id, vence: '2027-01-31' } }), ctx)).jsonBody.ok, true);
    const todos = (await D.listarDocs(req('GET', 'documentos'))).jsonBody;
    const d = todos.find(x => x.id === meta.id);
    assert.strictEqual(d.vence, '2027-01-31'); assert.strictEqual(d.trabajadorId, pk);
  });

  await t.test('consulta en formato tabla: mismas filas, menos datos', async () => {
    const normal = (await A.listarV2(req('GET', 'v2/asistencias?empresa=SANTA_ANA&desde=2026-11-19&hasta=2026-11-21'))).jsonBody;
    const tab = (await A.listarV2(req('GET', 'v2/asistencias?empresa=SANTA_ANA&desde=2026-11-19&hasta=2026-11-21&formato=tabla'))).jsonBody;
    assert.strictEqual(tab.filas.length, normal.length);
    const iRut = tab.columnas.indexOf('rut');
    assert.deepStrictEqual(tab.filas.map(f => f[iRut]).sort(), normal.map(a => a.rut).sort());
    assert.ok(JSON.stringify(tab).length < JSON.stringify(normal).length);
  });
});
