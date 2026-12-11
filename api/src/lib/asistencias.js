// asistencias.js — Asistencias multiempresa.
//   AsistenciasV2:     PK = {empresa}_{AAAAMM}   RK = {AAAA-MM-DD}_{RUT}
//   AsistenciaPersona: PK = {RUT}                RK = {AAAA-MM-DD}_{empresa}   (índice inverso)
// La clave hace que la base RECHACE de forma atómica una segunda marca de la misma persona,
// el mismo día, en la misma empresa (aunque dos teléfonos sincronicen a la vez).
const { NOMBRES, tabla, insertarSiNoExiste, leer, listar, odata } = require('./tablas');
const { UUID, FECHA, HORA, TS_LOCAL, normalizarRut, rutClave, texto, idValido } = require('./validar');
const { EMPRESA_POR_DEFECTO, empresaExiste, listarEmpresas } = require('./empresas');
const { auditar, quien } = require('./auditoria');

// IMPORTADO: sistema anterior · RAPIDA: foto + contratista, identificada después · CREDENCIAL: QR de la credencial personal (Modo Bus)
const METODOS = new Set(['MANUAL', 'CARNET', 'QR', 'KIOSCO', 'IMPORTADO', 'RAPIDA', 'CREDENCIAL']);
const pkMes = (empresa, fecha) => `${empresa}_${fecha.slice(0, 4)}${fecha.slice(5, 7)}`;
const rkDia = (fecha, rutK) => `${fecha}_${rutK}`;

/** Reglas de una asistencia (también la usan las pruebas). */
function validarAsistencia(a) {
  if (!UUID.test(a?.id || '')) return 'ID de asistencia inválido';
  if (!idValido(a.trabajadorId)) return 'Falta el trabajador';
  if (!normalizarRut(a.rut)) return 'RUT inválido';
  if (!texto(a.nombre, 200)) return 'Falta el nombre';
  if (!FECHA.test(a.fecha || '') || !HORA.test(a.hora || '') || !TS_LOCAL.test(a.timestamp || '')) return 'Fecha u hora inválida';
  if (a.timestamp.slice(0, 10) !== a.fecha) return 'La fecha no coincide con el timestamp';
  if (a.estado !== 'PRESENTE') return 'Estado no permitido';
  if (!idValido(a.registradoPorId) || !texto(a.registradoPorNombre, 200)) return 'Falta quién registró';
  const utc = new Date(a.timestampUTC || a.timestamp).getTime();
  if (!Number.isFinite(utc) || utc > Date.now() + 10 * 60000) return 'Fecha futura: revisa la hora del teléfono';
  return null;
}

function entidad(a, empresa, enviadoPorId) {
  const rut = normalizarRut(a.rut), rutK = rutClave(rut);
  return {
    partitionKey: pkMes(empresa, a.fecha), rowKey: rkDia(a.fecha, rutK),
    asistenciaId: a.id, empresaId: empresa, empresaNombre: texto(a.empresaNombre, 100) || '',
    rut, rutK, trabajadorId: a.trabajadorId, nombre: a.nombre,
    contratistaId: a.contratistaId || '', contratista: texto(a.contratista, 200) || '',
    fecha: a.fecha, hora: a.hora, timestampLocal: a.timestamp, timestampUtc: new Date(a.timestampUTC || a.timestamp).toISOString(),
    estado: a.estado, metodo: METODOS.has(a.metodo) ? a.metodo : 'MANUAL', validacion: 'VALIDADA',
    registradoPorId: a.registradoPorId, registradoPorNombre: a.registradoPorNombre, registradoPorEmail: texto(a.registradoPorEmail, 256) || '',
    enviadoPorId: enviadoPorId || '', dispositivoId: texto(a.dispositivoId, 64) || '', creadoSinConexion: !!a.creadoSinConexion,
    busId: UUID.test(a.busId || '') ? a.busId : '', // Modo Bus: llegada (bus) en que se registró
    anulada: false, recibidoEnUtc: new Date().toISOString(),
  };
}

/** Guarda una asistencia ya validada. Devuelve 'ACEPTADA' | 'YA_ESTABA' | { duplicado: motivo }. */
async function guardarUna(ent) {
  const t = await tabla(NOMBRES.ASIS2);
  // Si esta misma asistencia fue anulada, un reenvío del teléfono no la revive
  if (await leer(t, ent.partitionKey, `${ent.rowKey}_ANULADA_${String(ent.asistenciaId).slice(0, 8)}`)) return 'YA_ESTABA';
  if (await insertarSiNoExiste(t, ent)) {
    await indexarPersona(ent);
    return 'ACEPTADA';
  }
  const ya = await leer(t, ent.partitionKey, ent.rowKey);
  if (ya?.asistenciaId === ent.asistenciaId) { await indexarPersona(ent); return 'YA_ESTABA'; } // reenvío: no duplica
  return { duplicado: `Ya registrado ese día en ${ya?.empresaId || ent.empresaId} por ${ya?.registradoPorNombre || 'otro usuario'} (otro dispositivo)` };
}

async function indexarPersona(ent) {
  await (await tabla(NOMBRES.APER)).upsertEntity({
    partitionKey: ent.rutK, rowKey: `${ent.fecha}_${ent.empresaId}`, asistenciaId: ent.asistenciaId,
    empresaId: ent.empresaId, fecha: ent.fecha, hora: ent.hora, contratista: ent.contratista, registradoPorNombre: ent.registradoPorNombre,
  }, 'Replace');
}

/** Otras empresas donde la persona ya está presente ese día (para la alerta). */
async function otrasEmpresasDelDia(rutK, fecha, empresa) {
  const l = await listar(await tabla(NOMBRES.APER), odata`PartitionKey eq ${rutK} and RowKey ge ${fecha + '_'} and RowKey lt ${fecha + '`'}`);
  return l.filter(x => x.empresaId !== empresa && !x.anulada).map(x => ({ empresaId: x.empresaId, hora: x.hora, registradoPorNombre: x.registradoPorNombre }));
}

/**
 * Recibe un lote del teléfono.
 * @returns {{aceptados, rechazados, alertas}}  alertas: [{id, motivo}] (aceptadas, pero con aviso)
 */
async function recibirAsistencias(lista, perfil, { empresaDefecto = EMPRESA_POR_DEFECTO, contexto } = {}) {
  const aceptados = [], rechazados = [], alertas = [], eventos = [];
  const nombreTel = lista.find(a => a?.registradoPorNombre)?.registradoPorNombre;
  const disp = lista.find(a => a?.dispositivoId)?.dispositivoId || '';
  const evento = (a, tipo, resumen, extra = {}) => eventos.push({
    tipo, usuario: quien(perfil, a?.registradoPorNombre || nombreTel), dispositivoId: a?.dispositivoId || disp, empresaId: a?.empresaId || empresaDefecto,
    entidad: 'ASISTENCIA', entidadId: a?.id, rut: rutClave(normalizarRut(a?.rut) || '') || '', resumen, origen: 'telefono', ...extra,
  });
  for (const a of lista) {
    const invalido = validarAsistencia(a);
    if (invalido) { rechazados.push({ id: a?.id, motivo: invalido }); evento(a, 'ASISTENCIA_RECHAZADA', `${a?.nombre || '¿?'} (${a?.rut || 'sin RUT'}) ${a?.fecha || ''}: ${invalido}`); continue; }
    const empresa = a.empresaId || empresaDefecto;
    if (!(await empresaExiste(empresa))) { rechazados.push({ id: a.id, motivo: 'Empresa no válida' }); evento(a, 'ASISTENCIA_RECHAZADA', `${a.nombre} ${a.fecha}: empresa no válida`); continue; }
    if (!(perfil.rol === 'ADMIN' || (perfil.rol === 'SUPERVISOR' && perfil.empresas.includes(empresa)))) {
      rechazados.push({ id: a.id, motivo: 'Sin permiso para pasar asistencia en esa empresa' });
      evento(a, 'ASISTENCIA_RECHAZADA', `${a.nombre} ${a.fecha}: sin permiso en ${empresa}`); continue;
    }
    const ent = entidad(a, empresa, perfil.usuario.id);
    const r = await guardarUna(ent);
    if (r.duplicado) { rechazados.push({ id: a.id, motivo: r.duplicado }); evento(a, 'ASISTENCIA_RECHAZADA', `${a.nombre} (${a.rut}) ${a.fecha} ${a.hora.slice(0, 5)}: ${r.duplicado}`); continue; }
    aceptados.push(a.id);
    if (r === 'ACEPTADA') {
      evento(a, 'ASISTENCIA_REGISTRADA', `${a.nombre} (${a.rut}) presente ${a.fecha} ${a.hora.slice(0, 5)} · ${a.contratista || 'sin contratista'} · ${ent.metodo}${a.creadoSinConexion ? ' · marcada sin conexión' : ''}`,
        { despues: { fecha: a.fecha, hora: a.hora, contratista: a.contratista, metodo: ent.metodo, sinConexion: !!a.creadoSinConexion } });
    }
    const otras = await otrasEmpresasDelDia(ent.rutK, ent.fecha, empresa);
    if (otras.length) {
      const nombres = new Map((await listarEmpresas()).map(x => [x.id, x.nombre]));
      alertas.push({ id: a.id, motivo: `También presente ese día en ${otras.map(o => `${nombres.get(o.empresaId) || o.empresaId} (${o.hora.slice(0, 5)}, ${o.registradoPorNombre})`).join(', ')}` });
    }
  }
  if (lista.length) {
    eventos.push({ tipo: 'SINCRONIZACION', usuario: quien(perfil, nombreTel), dispositivoId: disp, empresaId: lista[0]?.empresaId || empresaDefecto, origen: 'telefono',
      entidad: 'LOTE', resumen: `Lote de ${lista.length} ${lista.length === 1 ? 'asistencia' : 'asistencias'}: ${aceptados.length} aceptadas, ${rechazados.length} rechazadas`,
      despues: { aceptados: aceptados.length, rechazados: rechazados.length } });
  }
  await auditar(eventos, contexto);
  return { aceptados, rechazados, alertas };
}

/**
 * Anula una asistencia (nunca se borra). La fila queda ARCHIVADA con su motivo, quién y cuándo, en la misma
 * partición con la clave "fecha_RUT_ANULADA_id": así sigue apareciendo en consultas e historial (marcada como
 * anulada) y la persona puede volver a marcarse ese día si fue un error.
 */
async function anularAsistencia({ empresaId, fecha, rutK, motivo } = {}, perfil) {
  const m = texto(motivo || '', 300);
  if (!m) return { status: 400, motivo: 'Indica el motivo de la anulación' };
  if (!(await empresaExiste(empresaId || ''))) return { status: 400, motivo: 'Empresa no válida' };
  if (!FECHA.test(fecha || '') || !/^[0-9]{1,9}[0-9K]$/.test(rutK || '')) return { status: 400, motivo: 'Datos inválidos' };
  const t = await tabla(NOMBRES.ASIS2);
  const pk = pkMes(empresaId, fecha), rk = rkDia(fecha, rutK);
  const a = await leer(t, pk, rk);
  if (!a) return { status: 404, motivo: 'No hay asistencia activa de esa persona ese día' };
  const ahora = new Date().toISOString();
  const por = quien(perfil);
  const { etag, timestamp, ...datos } = a; // metadatos de Azure: no se copian
  const archivada = { ...datos, partitionKey: pk, rowKey: `${rk}_ANULADA_${String(a.asistenciaId).slice(0, 8)}`,
    anulada: true, anuladaMotivo: m, anuladaPorId: por.id, anuladaPorNombre: por.nombre, anuladaEn: ahora };
  await t.upsertEntity(archivada, 'Replace');       // 1) primero se guarda la copia archivada
  await t.deleteEntity(pk, rk);                      // 2) recién entonces se libera el lugar del día
  await (await tabla(NOMBRES.APER)).upsertEntity({ partitionKey: rutK, rowKey: `${fecha}_${empresaId}`, asistenciaId: a.asistenciaId,
    empresaId, fecha, hora: a.hora, contratista: a.contratista, registradoPorNombre: a.registradoPorNombre, anulada: true }, 'Replace');
  await auditar({ tipo: 'ASISTENCIA_ANULADA', usuario: por, empresaId, entidad: 'ASISTENCIA', entidadId: a.asistenciaId, rut: rutK, origen: 'panel',
    resumen: `${a.nombre} (${a.rut}) ${fecha} ${String(a.hora).slice(0, 5)} anulada: ${m}`,
    antes: { estado: 'PRESENTE', hora: a.hora, registradoPor: a.registradoPorNombre, contratista: a.contratista }, despues: { estado: 'ANULADA', motivo: m } });
  return { ok: true };
}

/**
 * Corrige el contratista de marcas ya hechas (solo panel, con sesión y motivo).
 * La marca conserva hora, método y quién la registró; solo cambia el contratista. La PRIMERA vez se guarda el contratista
 * original en la propia fila (contratistaOriginal*) y cada corrección queda en la Auditoría con el valor anterior y el nuevo.
 * @param {{ marcas: [{empresaId, fecha, rutK}], contratistaId, motivo }} datos
 * @param {(empresaId) => boolean} permitido  ¿el usuario puede modificar esa empresa?
 * @returns {{ corregidas, sinCambio, errores: [{empresaId, fecha, rutK, motivo}] }}
 */
async function corregirContratista({ marcas, contratistaId, motivo } = {}, perfil, permitido = () => true) {
  const m = texto(motivo || '', 300);
  if (!m) return { status: 400, motivo: 'Indica el motivo de la corrección' };
  if (!Array.isArray(marcas) || !marcas.length) return { status: 400, motivo: 'Elige al menos una marca' };
  if (marcas.length > 500) return { status: 400, motivo: 'Máximo 500 marcas por corrección' };
  if (!idValido(contratistaId || '')) return { status: 400, motivo: 'Elige el contratista correcto' };
  const c = await leer(await tabla(NOMBRES.CONT), 'C', contratistaId);
  if (!c) return { status: 400, motivo: 'El contratista no existe' };
  const nuevo = texto(c.nombre, 200) || contratistaId;
  const t = await tabla(NOMBRES.ASIS2), ti = await tabla(NOMBRES.APER);
  const por = quien(perfil), ahora = new Date().toISOString();
  const res = { corregidas: 0, sinCambio: 0, errores: [] }, eventos = [];
  const vistas = new Set();
  for (const x of marcas) {
    const { empresaId, fecha, rutK } = x || {};
    const err = (motivoErr) => res.errores.push({ empresaId, fecha, rutK, motivo: motivoErr });
    if (!FECHA.test(fecha || '') || !/^[0-9]{1,9}[0-9K]$/.test(rutK || '') || typeof empresaId !== 'string') { err('Datos inválidos'); continue; }
    const clave = `${empresaId}|${fecha}|${rutK}`;
    if (vistas.has(clave)) continue; vistas.add(clave);
    if (!permitido(empresaId)) { err('Sin acceso a esa empresa'); continue; }
    const pk = pkMes(empresaId, fecha), rk = rkDia(fecha, rutK);
    const a = await leer(t, pk, rk);
    if (!a) { err('No hay asistencia activa de esa persona ese día (¿anulada?)'); continue; }
    if ((a.contratistaId || '') === contratistaId) { res.sinCambio++; continue; }
    const cambios = { partitionKey: pk, rowKey: rk, contratistaId, contratista: nuevo,
      contratistaCorregidoEn: ahora, contratistaCorregidoPorId: por.id, contratistaCorregidoPorNombre: por.nombre, contratistaMotivo: m };
    if (!a.contratistaCorregidoEn) Object.assign(cambios, { contratistaOriginalId: a.contratistaId || '', contratistaOriginal: a.contratista || '' });
    try { await t.updateEntity(cambios, 'Merge', { etag: a.etag }); }
    catch (e) { if (e.statusCode === 412 || e.statusCode === 404) { err('La marca cambió mientras se corregía; vuelve a intentarlo'); continue; } throw e; }
    await ti.updateEntity({ partitionKey: rutK, rowKey: `${fecha}_${empresaId}`, contratista: nuevo }, 'Merge').catch(e => { if (e.statusCode !== 404) throw e; });
    res.corregidas++;
    eventos.push({ tipo: 'ASISTENCIA_CONTRATISTA', usuario: por, empresaId, entidad: 'ASISTENCIA', entidadId: a.asistenciaId, rut: rutK, origen: 'panel',
      resumen: `${a.nombre} (${a.rut}) ${fecha} ${String(a.hora).slice(0, 5)}: contratista ${a.contratista || 'sin contratista'} → ${nuevo}. Motivo: ${m}`,
      antes: { contratistaId: a.contratistaId || '', contratista: a.contratista || '' }, despues: { contratistaId, contratista: nuevo, motivo: m } });
  }
  await auditar(eventos);
  return res;
}

/** Meses (AAAA-MM) entre dos fechas. */
function meses(desde, hasta) {
  const out = [];
  let y = +desde.slice(0, 4), m = +desde.slice(5, 7);
  const yf = +hasta.slice(0, 4), mf = +hasta.slice(5, 7);
  while (y < yf || (y === yf && m <= mf)) { out.push(`${y}-${String(m).padStart(2, '0')}`); m++; if (m > 12) { m = 1; y++; } }
  return out;
}

/** Consulta por rango: una consulta por empresa y mes, acotada por RowKey (nunca recorre la tabla completa). */
async function consultarAsistencias(empresas, desde, hasta) {
  const t = await tabla(NOMBRES.ASIS2);
  const tareas = [];
  for (const e of empresas) for (const mes of meses(desde, hasta)) {
    tareas.push(listar(t, odata`PartitionKey eq ${pkMes(e, mes + '-01')} and RowKey ge ${desde + '_'} and RowKey lt ${hasta + '`'}`));
  }
  const filas = (await Promise.all(tareas)).flat();
  return filas.map(a => ({
    id: a.asistenciaId, empresaId: a.empresaId, fecha: a.fecha, hora: a.hora, timestamp: a.timestampLocal,
    trabajadorId: a.trabajadorId, rut: a.rut, nombre: a.nombre, contratistaId: a.contratistaId || null, contratista: a.contratista,
    estado: a.estado, metodo: a.metodo, validacion: a.validacion, anulada: !!a.anulada,
    anuladaMotivo: a.anuladaMotivo || null, anuladaPorNombre: a.anuladaPorNombre || null, anuladaEn: a.anuladaEn || null,
    registradoPorId: a.registradoPorId, registradoPorNombre: a.registradoPorNombre, registradoPorEmail: a.registradoPorEmail || null,
    dispositivoId: a.dispositivoId || null, creadoSinConexion: !!a.creadoSinConexion, recibidoEnUtc: a.recibidoEnUtc, alertaQr: a.alertaQr || null,
    busId: a.busId || null,
    contratistaOriginal: a.contratistaCorregidoEn ? (a.contratistaOriginal || '') : null, contratistaCorregidoEn: a.contratistaCorregidoEn || null,
    contratistaCorregidoPorNombre: a.contratistaCorregidoPorNombre || null, contratistaMotivo: a.contratistaMotivo || null,
  })).sort((x, y) => (y.fecha + y.hora).localeCompare(x.fecha + x.hora));
}

/** Formato compacto para rangos largos (dashboard, consultas): columnas + filas, ~60% menos datos. */
const COLUMNAS = ['id', 'empresaId', 'fecha', 'hora', 'timestamp', 'trabajadorId', 'rut', 'nombre', 'contratistaId', 'contratista',
  'metodo', 'registradoPorNombre', 'registradoPorEmail', 'dispositivoId', 'creadoSinConexion', 'recibidoEnUtc',
  'anulada', 'anuladaMotivo', 'anuladaPorNombre', 'anuladaEn', 'alertaQr',
  'contratistaOriginal', 'contratistaCorregidoEn', 'contratistaCorregidoPorNombre', 'contratistaMotivo', 'busId'];
const aTabla = (lista) => ({ columnas: COLUMNAS, filas: lista.map(a => COLUMNAS.map(c => a[c] ?? null)) });

/** Fecha de hoy en Chile (AAAA-MM-DD). */
const hoyChile = () => new Intl.DateTimeFormat('en-CA', { timeZone: 'America/Santiago' }).format(new Date());
function sumarDias(f, n) { const d = new Date(`${f}T12:00:00Z`); d.setUTCDate(d.getUTCDate() + n); return d.toISOString().slice(0, 10); }

/**
 * Modo Bus: quiénes vinieron en los últimos días y con qué contratista (el de su última marca).
 * Sirve para ordenar la lista de cada bus: arriba los que vienen siempre. Lee solo 4 columnas de 1 o 2 meses.
 * @returns {{desde, hasta, dias, personas: [rutK, diasPresente, ultimaFecha, contratistaIdUltimo][]}}
 */
async function frecuentes(empresa, { dias = 14, hasta = hoyChile() } = {}) {
  const n = Math.min(31, Math.max(1, Math.floor(Number(dias)) || 14));
  const desde = sumarDias(hasta, -(n - 1));
  const t = await tabla(NOMBRES.ASIS2);
  const filas = (await Promise.all(meses(desde, hasta).map(mes => listar(t,
    odata`PartitionKey eq ${pkMes(empresa, mes + '-01')} and RowKey ge ${desde + '_'} and RowKey lt ${hasta + '`'}`,
    ['rutK', 'fecha', 'contratistaId', 'anulada'])))).flat();
  const m = new Map();
  for (const a of filas) {
    if (a.anulada || !a.rutK) continue;
    const x = m.get(a.rutK) || { dias: new Set(), ultimo: '', contratistaId: '' };
    x.dias.add(a.fecha);
    if (a.fecha >= x.ultimo) { x.ultimo = a.fecha; x.contratistaId = a.contratistaId || ''; }
    m.set(a.rutK, x);
  }
  return { desde, hasta, dias: n, personas: [...m].map(([k, x]) => [k, x.dias.size, x.ultimo, x.contratistaId]) };
}

module.exports = { frecuentes, hoyChile, sumarDias, aTabla, COLUMNAS, validarAsistencia, recibirAsistencias, anularAsistencia, corregirContratista, consultarAsistencias, entidad, guardarUna, pkMes, rkDia, meses, METODOS };
