// Corregir el contratista de marcas ya hechas (solo panel, con sesión y motivo; queda en la Auditoría).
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
const diaChile = (d) => new Intl.DateTimeFormat('en-CA', { timeZone: 'America/Santiago' }).format(d);
const ayer = diaChile(new Date(Date.now() - 864e5));

test('Corregir contratista de marcas ya hechas', { skip: !hay && 'sin STORAGE_CONNECTION_STRING' }, async (t) => {
  process.env.ADMIN_EMAILS = 'alvaro.perez@monfrut.cl';
  process.env.MODO_ACCESO = 'abierto';
  const A = require('../src/functions/asistencias');
  const C = require('../src/functions/contratistas');
  const F3 = require('../src/functions/fase3');
  const F = require('../src/functions/fichas');
  const P = require('../src/functions/personas');
  const sufijo = crypto.randomUUID().slice(0, 6);
  const malo = { id: `CONT-MAL-${sufijo}`, nombre: `Equivocado ${sufijo} SpA`, empresas: ['SANTA_ANA'] };
  const bueno = { id: `CONT-BUE-${sufijo}`, nombre: `Correcto ${sufijo} Ltda`, empresas: ['SANTA_ANA'] };
  await C.recibir(req('POST', 'x', { h: H_NADIE, body: { contratistas: [malo, bueno] } }), ctx);

  const base = 40000000 + Math.floor(Math.random() * 3000000);
  const personas = [0, 1].map(i => ({ id: uuid(), rut: rutValido(base + i * 7), nombre: `Persona Corrección ${i}` }));
  await P.recibirV2(req('POST', 'x', { h: H_NADIE, body: { personas: personas.map(p => ({ ...p, contratistaId: malo.id, empresas: ['SANTA_ANA'], actualizadoEn: '2026-11-01T10:00:00Z', creadoPorNombre: 'Capataz Uno' })) } }), ctx);
  const marca = (p) => ({ id: uuid(), trabajadorId: p.id, rut: p.rut, nombre: p.nombre, contratistaId: malo.id, contratista: malo.nombre, empresaId: 'SANTA_ANA',
    fecha: ayer, hora: '08:15:00', timestamp: `${ayer}T08:15:00-03:00`, timestampUTC: new Date(`${ayer}T11:15:00Z`).toISOString(), estado: 'PRESENTE',
    registradoPorId: 'USR-7', registradoPorNombre: 'Capataz Uno', dispositivoId: 'DEV-CC', metodo: 'MANUAL' });
  const marcas = personas.map(marca);
  assert.strictEqual((await A.recibir(req('POST', 'x', { h: H_NADIE, body: { registros: marcas } }), ctx)).jsonBody.aceptados.length, 2);
  const claves = personas.map(p => ({ empresaId: 'SANTA_ANA', fecha: ayer, rutK: rutClave(p.rut) }));
  const listar = async () => (await A.listarV2(req('GET', `v2/asistencias?empresa=SANTA_ANA&desde=${ayer}&hasta=${ayer}`))).jsonBody
    .filter(a => personas.some(p => p.rut === a.rut));
  const corregir = (body, h) => F3.corregirContratistaMarcas(req('POST', 'x', { body, h }), ctx);

  await t.test('exige sesión, motivo, contratista válido y marcas', async () => {
    const cuerpo = { marcas: claves, contratistaId: bueno.id, motivo: 'Pasaron con el contratista equivocado' };
    assert.strictEqual((await corregir(cuerpo, H_NADIE)).status, 401);
    assert.strictEqual((await corregir({ ...cuerpo, motivo: ' ' })).status, 400);
    assert.strictEqual((await corregir({ ...cuerpo, marcas: [] })).status, 400);
    assert.strictEqual((await corregir({ ...cuerpo, contratistaId: 'NO-EXISTE-XYZ' })).status, 400);
    assert.ok((await listar()).every(a => a.contratistaId === malo.id));
  });

  await t.test('corrige varias marcas: cambia solo el contratista y guarda el original', async () => {
    const r = (await corregir({ marcas: [...claves, claves[0]], contratistaId: bueno.id, motivo: 'Pasaron con el contratista equivocado' })).jsonBody;
    assert.deepStrictEqual(r, { corregidas: 2, sinCambio: 0, errores: [] });
    const l = await listar();
    assert.strictEqual(l.length, 2);
    for (const a of l) {
      assert.strictEqual(a.contratistaId, bueno.id); assert.strictEqual(a.contratista, bueno.nombre);
      assert.strictEqual(a.contratistaOriginal, malo.nombre); assert.strictEqual(a.contratistaCorregidoPorNombre, 'pedro@monfrut.cl');
      assert.strictEqual(a.contratistaMotivo, 'Pasaron con el contratista equivocado');
      assert.strictEqual(a.hora, '08:15:00'); assert.strictEqual(a.registradoPorNombre, 'Capataz Uno'); assert.strictEqual(a.metodo, 'MANUAL');
    }
    // formato compacto (el que usa el panel) también trae los campos nuevos
    const tabla = (await A.listarV2(req('GET', `v2/asistencias?empresa=SANTA_ANA&desde=${ayer}&hasta=${ayer}&formato=tabla`))).jsonBody;
    assert.ok(tabla.columnas.includes('contratistaOriginal'));
    // la ficha (índice por persona) muestra el contratista corregido
    const ficha = (await F.fichaPersona(req('GET', 'x', { params: { rutK: claves[0].rutK } }), ctx)).jsonBody;
    assert.strictEqual(ficha.asistencias.find(a => a.fecha === ayer).contratista, bueno.nombre);
  });

  await t.test('queda en la Auditoría con antes y después', async () => {
    const dia = diaChile(new Date());
    const a = (await F3.verAuditoria(req('GET', `v2/auditoria?desde=${dia}&hasta=${dia}&tipo=ASISTENCIA_CONTRATISTA`), ctx)).jsonBody;
    const mios = a.eventos.filter(e => claves.some(c => c.rutK === e.rut));
    assert.strictEqual(mios.length, 2);
    assert.strictEqual(mios[0].antes.contratistaId, malo.id); assert.strictEqual(mios[0].despues.contratistaId, bueno.id);
    assert.strictEqual(a.tipos.ASISTENCIA_CONTRATISTA, 'Contratista de marca corregido');
  });

  await t.test('una segunda corrección conserva el original de la primera; repetir no cambia nada', async () => {
    const otro = { id: `CONT-OTR-${sufijo}`, nombre: `Otro ${sufijo}`, empresas: ['SANTA_ANA'] };
    await C.recibir(req('POST', 'x', { h: H_NADIE, body: { contratistas: [otro] } }), ctx);
    assert.strictEqual((await corregir({ marcas: [claves[0]], contratistaId: otro.id, motivo: 'Era otro' })).jsonBody.corregidas, 1);
    const a = (await listar()).find(x => rutClave(x.rut) === claves[0].rutK);
    assert.strictEqual(a.contratista, otro.nombre); assert.strictEqual(a.contratistaOriginal, malo.nombre);
    assert.deepStrictEqual((await corregir({ marcas: [claves[0]], contratistaId: otro.id, motivo: 'Era otro' })).jsonBody, { corregidas: 0, sinCambio: 1, errores: [] });
  });

  await t.test('un reenvío del teléfono no deshace la corrección; una marca anulada no se corrige', async () => {
    await A.recibir(req('POST', 'x', { h: H_NADIE, body: { registros: [marcas[1]] } }), ctx);
    assert.strictEqual((await listar()).find(x => x.rut === personas[1].rut).contratistaId, bueno.id);
    await F3.anular(req('POST', 'x', { body: { ...claves[1], motivo: 'Prueba' } }), ctx);
    const r = (await corregir({ marcas: [claves[1]], contratistaId: malo.id, motivo: 'x' })).jsonBody;
    assert.strictEqual(r.corregidas, 0); assert.strictEqual(r.errores.length, 1);
  });
});
