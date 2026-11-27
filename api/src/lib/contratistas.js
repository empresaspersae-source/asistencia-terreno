// contratistas.js — Contratistas (tabla Contratistas). Pueden operar en una o varias empresas.
const { NOMBRES, tabla, leer, listar } = require('./tablas');
const { normalizarRut, texto, idValido } = require('./validar');
const { EMPRESA_POR_DEFECTO, aLista, aTexto, empresaExiste } = require('./empresas');
const { auditar, quien } = require('./auditoria');

const normalizar = (s) => String(s || '').normalize('NFD').replace(/[̀-ͯ]/g, '').toLowerCase().replace(/\s+/g, ' ').trim();

async function recibirContratistas(lista, perfil, { empresaDefecto = EMPRESA_POR_DEFECTO, auditar: conAuditoria = true, contexto } = {}) {
  const t = await tabla(NOMBRES.CONT);
  const existentes = await listar(t);
  const aceptados = [], rechazados = [], eventos = [];
  const ev = (c, tipo, resumen, antes, despues) => eventos.push({ tipo, usuario: quien(perfil, c.creadoPorNombre), dispositivoId: c.dispositivoId || '',
    empresaId: (c.empresas || [c.empresaId || empresaDefecto])[0], entidad: 'CONTRATISTA', entidadId: c.id, resumen, antes, despues, origen: perfil.conSesion ? 'panel' : 'telefono' });
  for (const c of lista) {
    const nombre = texto(c?.nombre, 200);
    const rut = c?.rut ? normalizarRut(c.rut) : null;
    if (!idValido(c?.id) || !nombre || (c.rut && !rut)) { rechazados.push({ id: c?.id, motivo: 'Datos incompletos o RUT inválido' }); continue; }
    let empresas = Array.isArray(c.empresas) ? c.empresas : (c.empresaId ? [c.empresaId] : [empresaDefecto]);
    const validas = [];
    for (const e of empresas) if (await empresaExiste(e)) validas.push(e);
    if (!validas.length) { rechazados.push({ id: c.id, motivo: 'Empresa no válida' }); continue; }
    if (!validas.every(e => perfil.empresas.includes(e) || perfil.rol === 'ADMIN')) { rechazados.push({ id: c.id, motivo: 'Sin permiso para esa empresa' }); continue; }
    const act = new Date(c.actualizadoEn || Date.now()).toISOString();
    const actual = await leer(t, 'C', c.id);
    if (actual) {
      const emp = new Set(aLista(actual.empresas || EMPRESA_POR_DEFECTO)); validas.forEach(e => emp.add(e));
      const cambios = { partitionKey: 'C', rowKey: c.id, empresas: aTexto([...emp]) };
      if (!actual.actualizadoEn || actual.actualizadoEn <= act) Object.assign(cambios, { nombre, activo: c.activo !== false, actualizadoEn: act });
      await t.updateEntity(cambios, 'Merge');
      const antes = {}, despues = {};
      for (const k of ['nombre', 'activo', 'empresas']) if (cambios[k] !== undefined && String(cambios[k]) !== String(actual[k] ?? (k === 'activo' ? true : ''))) { antes[k] = actual[k] ?? null; despues[k] = cambios[k]; }
      if (Object.keys(despues).length) ev(c, 'CONTRATISTA_MODIFICADO', `${nombre}: cambió ${Object.keys(despues).join(', ')}`, antes, despues);
    } else {
      // Mismo contratista creado en otro teléfono (mismo RUT, o mismo nombre si no trae RUT) → se fusiona
      const dup = existentes.find(x => !x.fusionadoConId && (rut ? x.rut === rut : normalizar(x.nombre) === normalizar(nombre)));
      if (dup) { // habilitar el existente en estas empresas
        const emp = new Set(aLista(dup.empresas || EMPRESA_POR_DEFECTO)); validas.forEach(e => emp.add(e));
        await t.updateEntity({ partitionKey: 'C', rowKey: dup.rowKey, empresas: aTexto([...emp]) }, 'Merge');
      }
      const ent = {
        partitionKey: 'C', rowKey: c.id, nombre, rut: rut || '', activo: c.activo !== false,
        origen: c.origen === 'TERRENO' ? 'TERRENO' : 'PLATAFORMA', empresas: aTexto(validas),
        creadoPorId: texto(c.creadoPorId, 64) || perfil.usuario.id, creadoPorNombre: texto(c.creadoPorNombre, 200) || '',
        creadoEn: c.creadoEn || '', actualizadoEn: act, fusionadoConId: dup?.rowKey || '',
      };
      await t.upsertEntity(ent, 'Replace');
      existentes.push(ent);
      ev(c, 'CONTRATISTA_CREADO', dup ? `${nombre}: ya existía (${dup.nombre}); se habilitó en ${validas.join(', ')}` : `${nombre}${rut ? ` (${rut})` : ''} creado`, null,
        { nombre, rut: rut || '', empresas: validas, fusionadoCon: dup?.rowKey || null });
    }
    aceptados.push(c.id);
  }
  if (conAuditoria) await auditar(eventos, contexto);
  return { aceptados, rechazados };
}

async function listarContratistas(empresas) {
  return (await listar(await tabla(NOMBRES.CONT)))
    .filter(c => !c.fusionadoConId)
    .map(c => ({ id: c.rowKey, nombre: c.nombre, rut: c.rut || null, activo: c.activo !== false, origen: c.origen,
      empresas: aLista(c.empresas || EMPRESA_POR_DEFECTO), contactoNombre: c.contactoNombre || '', contactoTelefono: c.contactoTelefono || '',
      contactoCorreo: c.contactoCorreo || '', actualizadoEn: c.actualizadoEn || null }))
    .filter(c => !empresas || c.empresas.some(e => empresas.includes(e)))
    .sort((a, b) => a.nombre.localeCompare(b.nombre, 'es'));
}

module.exports = { recibirContratistas, listarContratistas };
