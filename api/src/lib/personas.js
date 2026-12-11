// personas.js — Personas identificadas por RUT (llave natural: el duplicado es imposible por diseño).
// Una persona puede estar habilitada en una o varias empresas. Los teléfonos pueden conocerla con
// distintos ids (de antes de la Fase 1); todos quedan en idsLegacy y se respeta el idPrincipal.
const crypto = require('node:crypto');
const { NOMBRES, tabla, leer, listar } = require('./tablas');
const { normalizarRut, rutClave, texto, idValido } = require('./validar');
const { EMPRESA_POR_DEFECTO, aLista, aTexto, empresaExiste } = require('./empresas');
const { auditar, quien } = require('./auditoria');

const ahoraIso = () => new Date().toISOString();
const rkHistorial = () => `${ahoraIso().replace(/\D/g, '').slice(0, 17)}_${crypto.randomUUID().slice(0, 8)}`;

async function historial(rutK, tipo, antes, despues, por) {
  await (await tabla(NOMBRES.HPER)).createEntity({
    partitionKey: rutK, rowKey: rkHistorial(), tipo,
    antes: JSON.stringify(antes ?? null), despues: JSON.stringify(despues ?? null),
    porId: por?.id || '', porNombre: por?.nombre || '', fecha: ahoraIso(),
  });
}

/** Normaliza lo que manda el teléfono (formato "trabajador" de la app). */
function desdeTelefono(w, empresaDefecto = EMPRESA_POR_DEFECTO) {
  const rut = normalizarRut(w?.rut);
  const nombre = texto(w?.nombre, 200);
  if (!idValido(w?.id) || !rut || !nombre) return { error: 'Datos incompletos o RUT inválido' };
  let empresas = Array.isArray(w.empresas) ? w.empresas : (w.empresaId ? [w.empresaId] : [empresaDefecto]);
  empresas = empresas.filter(e => typeof e === 'string' && /^[A-Z0-9_]{2,40}$/.test(e));
  if (!empresas.length) empresas = [empresaDefecto];
  return {
    ok: {
      idTelefono: w.id, rut, rutK: rutClave(rut), nombre,
      nombres: texto(w.nombres, 100) || '', apellidos: texto(w.apellidos, 100) || '',
      contratistaId: texto(w.contratistaId, 64) || '', activo: w.activo !== false,
      origen: w.origen === 'TERRENO' ? 'TERRENO' : 'PLATAFORMA', empresas,
      creadoPorId: texto(w.creadoPorId, 64) || '', creadoPorNombre: texto(w.creadoPorNombre, 200) || '',
      creadoEn: w.creadoEn || '', actualizadoEn: new Date(w.actualizadoEn || Date.now()).toISOString(),
    },
  };
}

/**
 * Crea o actualiza personas por RUT. Reglas:
 *  - empresas: se UNEN (habilitar en otra empresa nunca quita la anterior).
 *  - nombre / contratista / estado: gana el cambio más reciente (actualizadoEn).
 *  - cambio de contratista → fila en HistorialPersona.
 * @returns {{aceptados: string[], rechazados: {id, motivo}[]}}
 */
async function recibirPersonas(lista, perfil, { empresaDefecto = EMPRESA_POR_DEFECTO, auditar: conAuditoria = true, contexto } = {}) {
  const t = await tabla(NOMBRES.PER);
  const aceptados = [], rechazados = [], eventos = [];
  const ev = (w, tipo, p, resumen, antes, despues) => eventos.push({ tipo, usuario: quien(perfil, w.creadoPorNombre), dispositivoId: w.dispositivoId || '',
    empresaId: (p.empresas || [])[0] || '', entidad: 'PERSONA', entidadId: p.rutK, rut: p.rutK, resumen, antes, despues, origen: perfil.conSesion ? 'panel' : 'telefono' });
  for (const w of lista) {
    const { ok: p, error } = desdeTelefono(w, empresaDefecto);
    if (error) { rechazados.push({ id: w?.id, motivo: error }); continue; }
    const validas = [];
    for (const e of p.empresas) if (await empresaExiste(e)) validas.push(e);
    if (!validas.length) { rechazados.push({ id: w.id, motivo: 'Empresa no válida' }); continue; }
    if (!validas.every(e => perfil.empresas.includes(e) || perfil.rol === 'ADMIN')) {
      rechazados.push({ id: w.id, motivo: 'Sin permiso para esa empresa' }); continue;
    }
    const actual = await leer(t, 'P', p.rutK);
    if (!actual) {
      await t.upsertEntity({
        partitionKey: 'P', rowKey: p.rutK, rut: p.rut, nombre: p.nombre, nombres: p.nombres, apellidos: p.apellidos,
        contratistaId: p.contratistaId, empresas: aTexto(validas), estado: p.activo ? 'ACTIVO' : 'INACTIVO', motivoEstado: '',
        idPrincipal: p.idTelefono, idsLegacy: p.idTelefono, origen: p.origen,
        creadoPorId: p.creadoPorId || perfil.usuario.id, creadoPorNombre: p.creadoPorNombre, creadoEn: p.creadoEn || ahoraIso(),
        actualizadoEn: p.actualizadoEn,
      }, 'Replace');
      aceptados.push(w.id);
      ev(w, 'PERSONA_CREADA', p, `${p.nombre} (${p.rut}) creada · ${p.origen === 'TERRENO' ? 'ingresada en terreno' : 'desde la plataforma'}`, null,
        { nombre: p.nombre, rut: p.rut, contratistaId: p.contratistaId, empresas: validas, origen: p.origen });
      continue;
    }
    const cambios = { partitionKey: 'P', rowKey: p.rutK };
    const ids = new Set(aLista(actual.idsLegacy)); ids.add(p.idTelefono);
    cambios.idsLegacy = [...ids].join('|');
    const empresas = new Set(aLista(actual.empresas)); validas.forEach(e => empresas.add(e));
    cambios.empresas = aTexto([...empresas]);
    if (!actual.actualizadoEn || actual.actualizadoEn <= p.actualizadoEn) {
      // Un bloqueo o una fusión solo se cambian desde el panel (con sesión); el teléfono no los pisa
      if (!['BLOQUEADO', 'FUSIONADA'].includes(actual.estado)) cambios.estado = p.activo ? 'ACTIVO' : 'INACTIVO';
      cambios.nombre = p.nombre;
      if (p.nombres) cambios.nombres = p.nombres;
      if (p.apellidos) cambios.apellidos = p.apellidos;
      cambios.actualizadoEn = p.actualizadoEn;
      if (p.contratistaId && p.contratistaId !== actual.contratistaId) {
        cambios.contratistaId = p.contratistaId;
        await historial(p.rutK, 'CONTRATISTA', actual.contratistaId || null, p.contratistaId, { id: perfil.usuario.id, nombre: p.creadoPorNombre });
      }
    }
    await t.updateEntity(cambios, 'Merge');
    aceptados.push(w.id);
    // Bitácora: solo si cambió algo visible (nombre, contratista, empresas o estado)
    const antes = {}, despues = {};
    for (const k of ['nombre', 'contratistaId', 'empresas', 'estado']) {
      if (cambios[k] !== undefined && String(cambios[k]) !== String(actual[k] ?? '')) { antes[k] = actual[k] ?? null; despues[k] = cambios[k]; }
    }
    if (Object.keys(despues).length) ev(w, 'PERSONA_MODIFICADA', { ...p, empresas: aLista(cambios.empresas) }, `${p.nombre} (${p.rut}): cambió ${Object.keys(despues).join(', ')}`, antes, despues);
  }
  if (conAuditoria) await auditar(eventos, contexto);
  return { aceptados, rechazados };
}

/** Persona → formato que entiende la app del teléfono. */
function haciaTelefono(p) {
  return {
    id: p.idPrincipal || `P-${p.rowKey}`, rut: p.rut, rutK: p.rowKey, nombre: p.nombre,
    nombres: p.nombres || null, apellidos: p.apellidos || null, contratistaId: p.contratistaId || null,
    activo: p.estado === 'ACTIVO', estado: p.estado || 'ACTIVO', motivoEstado: p.motivoEstado || '',
    fusionadaEn: p.fusionadaEn || null, fusionadas: aLista(p.fusionadas), distintas: aLista(p.distintas), empresas: aLista(p.empresas), origen: p.origen,
    idsLegacy: aLista(p.idsLegacy), actualizadoEn: p.actualizadoEn, creadoPorNombre: p.creadoPorNombre || null, creadoEn: p.creadoEn || null,
    // Credencial con QR (Modo Bus): el teléfono la reconoce sin señal con este código
    credencial: p.credencial || null, credencialVersion: p.credencialVersion || 0, credencialEmitidaEn: p.credencialEmitidaEn || null,
  };
}

/** Personas habilitadas en una empresa (o en todas si empresas = null). */
async function listarPersonas(empresas) {
  const l = await listar(await tabla(NOMBRES.PER));
  return l.filter(p => !empresas || aLista(p.empresas).some(e => empresas.includes(e))).map(haciaTelefono);
}

module.exports = { recibirPersonas, listarPersonas, haciaTelefono, desdeTelefono, historial };
