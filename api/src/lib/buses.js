// buses.js — Modo Bus: cada llegada de bus se registra en el teléfono (contratista, hora, quién registró) y al
// cerrarla se anota cuántas personas bajaron. El panel compara ese conteo con las marcas hechas en el bus.
//
//   Buses: PK = {empresa}_{AAAAMM}   RK = {AAAA-MM-DD}_{id}
//   Estados: ABIERTO (registrando) → CERRADO (con conteo). El teléfono manda siempre el estado completo:
//   gana el cambio más reciente (actualizadoEn), así un reenvío viejo nunca pisa un cierre.
const { NOMBRES, tabla, leer, listar, insertarSiNoExiste, odata } = require('./tablas');
const { UUID, FECHA, HORA, TS_LOCAL, texto, idValido } = require('./validar');
const { empresaExiste } = require('./empresas');
const { pkMes, meses } = require('./asistencias');
const { auditar, quien } = require('./auditoria');

const ESTADOS = new Set(['ABIERTO', 'CERRADO']);
const rk = (fecha, id) => `${fecha}_${id}`;
const puedeEmpresa = (perfil, emp) => perfil.rol === 'ADMIN' || perfil.empresas.includes(emp);
const entero = (v, max) => (Number.isInteger(v) && v >= 0 && v <= max) ? v : null;
const ISO = (v) => typeof v === 'string' && Number.isFinite(Date.parse(v));

function validarBus(b) {
  if (!UUID.test(b?.id || '')) return 'ID inválido';
  if (!/^[A-Z0-9_]{2,40}$/.test(b.empresaId || '')) return 'Falta la empresa';
  if (!FECHA.test(b.fecha || '') || !HORA.test(b.horaLlegada || '') || !TS_LOCAL.test(b.abiertoEn || '')) return 'Fecha u hora inválida';
  if (b.abiertoEn.slice(0, 10) !== b.fecha) return 'La fecha no coincide con la hora de llegada';
  if (!idValido(b.contratistaId)) return 'Falta el contratista';
  if (!idValido(b.registradoPorId) || !texto(b.registradoPorNombre, 200)) return 'Falta quién registró';
  if (!ESTADOS.has(b.estado)) return 'Estado inválido';
  if (b.conteo !== null && b.conteo !== undefined && entero(b.conteo, 500) === null) return 'Conteo inválido (0 a 500)';
  if (b.estado === 'CERRADO' && entero(b.conteo, 500) === null) return 'Para cerrar el bus falta el conteo';
  if (!ISO(b.actualizadoEn)) return 'Falta la fecha de actualización';
  const utc = new Date(b.abiertoEnUTC || b.abiertoEn).getTime();
  if (!Number.isFinite(utc) || utc > Date.now() + 10 * 60000) return 'Fecha futura: revisa la hora del teléfono';
  return null;
}

/** Lo que se puede cambiar de un bus ya recibido (el resto queda como llegó la primera vez). */
const cambiables = (b) => ({
  estado: b.estado, registradosTelefono: entero(b.registrados, 1000) ?? 0,
  ...(entero(b.conteo, 500) !== null ? { conteo: b.conteo } : {}), // Table Storage no guarda valores nulos
  contratistaId: b.contratistaId, contratista: texto(b.contratista, 200) || '', etiqueta: texto(b.etiqueta || '', 40) || '',
  nota: texto(b.nota || '', 300) || '', horaCierre: HORA.test(b.horaCierre || '') ? b.horaCierre : '',
  cerradoEn: TS_LOCAL.test(b.cerradoEn || '') ? b.cerradoEn : '', actualizadoEn: new Date(b.actualizadoEn).toISOString(),
});

const publico = (x) => ({
  id: x.busId, empresaId: x.empresaId, fecha: x.fecha, horaLlegada: x.horaLlegada, abiertoEn: x.abiertoEn,
  contratistaId: x.contratistaId, contratista: x.contratista, etiqueta: x.etiqueta || '', nota: x.nota || '',
  estado: x.estado, conteo: Number.isInteger(x.conteo) ? x.conteo : null, registradosTelefono: x.registradosTelefono || 0,
  horaCierre: x.horaCierre || '', cerradoEn: x.cerradoEn || '', registradoPorId: x.registradoPorId, registradoPorNombre: x.registradoPorNombre,
  dispositivoId: x.dispositivoId || '', creadoSinConexion: !!x.creadoSinConexion, actualizadoEn: x.actualizadoEn, recibidoEnUtc: x.recibidoEnUtc,
});

function eventoCierre(b, perfil) {
  const dif = (b.conteo ?? 0) - (b.registradosTelefono ?? 0);
  return {
    tipo: 'BUS_CERRADO', usuario: quien(perfil, b.registradoPorNombre), dispositivoId: b.dispositivoId || '', empresaId: b.empresaId,
    entidad: 'BUS', entidadId: b.busId, origen: 'telefono',
    resumen: `Bus de ${b.contratista || b.contratistaId}${b.etiqueta ? ` (${b.etiqueta})` : ''} llegó ${b.fecha} ${String(b.horaLlegada).slice(0, 5)}: ` +
      `bajaron ${b.conteo}, ${b.registradosTelefono} registrados en el teléfono${dif > 0 ? ` · faltan ${dif}` : dif < 0 ? ` · ${-dif} de más` : ' · cuadra'}`,
    despues: { conteo: b.conteo, registrados: b.registradosTelefono, contratista: b.contratista, etiqueta: b.etiqueta || '' },
  };
}

/** Lote del teléfono: inserta los buses nuevos y aplica los cambios más recientes de los ya recibidos. */
async function recibirBuses(lista, perfil, { contexto } = {}) {
  const t = await tabla(NOMBRES.BUS);
  const aceptados = [], rechazados = [], eventos = [];
  for (const b of lista) {
    const invalido = validarBus(b);
    if (invalido) { rechazados.push({ id: b?.id, motivo: invalido }); continue; }
    if (!(await empresaExiste(b.empresaId))) { rechazados.push({ id: b.id, motivo: 'Empresa no válida' }); continue; }
    if (!puedeEmpresa(perfil, b.empresaId)) { rechazados.push({ id: b.id, motivo: 'Sin permiso en esa empresa' }); continue; }
    const pk = pkMes(b.empresaId, b.fecha), rowKey = rk(b.fecha, b.id);
    const nuevo = {
      partitionKey: pk, rowKey, busId: b.id, empresaId: b.empresaId, fecha: b.fecha, horaLlegada: b.horaLlegada, abiertoEn: b.abiertoEn,
      abiertoEnUtc: new Date(b.abiertoEnUTC || b.abiertoEn).toISOString(), registradoPorId: b.registradoPorId, registradoPorNombre: b.registradoPorNombre,
      registradoPorEmail: texto(b.registradoPorEmail || '', 256) || '', dispositivoId: texto(b.dispositivoId || '', 64) || '',
      creadoSinConexion: !!b.creadoSinConexion, recibidoEnUtc: new Date().toISOString(), ...cambiables(b),
    };
    if (await insertarSiNoExiste(t, nuevo)) {
      aceptados.push(b.id);
      if (nuevo.estado === 'CERRADO') eventos.push(eventoCierre(nuevo, perfil));
      continue;
    }
    const ya = await leer(t, pk, rowKey);
    const c = cambiables(b);
    if (ya && (!ya.actualizadoEn || ya.actualizadoEn < c.actualizadoEn)) {
      try {
        await t.updateEntity({ partitionKey: pk, rowKey, ...c }, 'Merge', { etag: ya.etag });
        const cerro = c.estado === 'CERRADO' && (ya.estado !== 'CERRADO' || ya.conteo !== c.conteo || ya.registradosTelefono !== c.registradosTelefono);
        if (cerro) eventos.push(eventoCierre({ ...ya, ...c }, perfil));
      } catch (e) {
        if (e.statusCode !== 412) throw e; // otro envío lo cambió justo ahora: el teléfono lo reenviará si hace falta
      }
    }
    aceptados.push(b.id); // un reenvío igual o más antiguo se acepta sin cambiar nada
  }
  await auditar(eventos, contexto);
  return { aceptados, rechazados };
}

/** Buses de un rango (una consulta por empresa y mes, acotada por RowKey). */
async function consultarBuses(empresas, desde, hasta) {
  const t = await tabla(NOMBRES.BUS);
  const tareas = [];
  for (const e of empresas) for (const mes of meses(desde, hasta)) {
    tareas.push(listar(t, odata`PartitionKey eq ${pkMes(e, mes + '-01')} and RowKey ge ${desde + '_'} and RowKey lt ${hasta + '`'}`));
  }
  return (await Promise.all(tareas)).flat().map(publico)
    .sort((a, b) => (a.fecha + a.horaLlegada).localeCompare(b.fecha + b.horaLlegada));
}

module.exports = { validarBus, recibirBuses, consultarBuses };
