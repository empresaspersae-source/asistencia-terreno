// rapidas.js — Asistencia rápida: cuando llega mucha gente, en terreno se saca una FOTO (cédula, cara o lista),
// se elige el CONTRATISTA y la persona queda "sin identificar". Después, desde el teléfono o desde el panel,
// se completa el RUT y el nombre: recién ahí se crea la asistencia normal, con la fecha y hora ORIGINALES.
//
//   AsistenciasRapidas: PK = {empresa}_{AAAAMM}   RK = {AAAA-MM-DD}_{id}
//   Estados: PENDIENTE → IDENTIFICADA (con rut, nombre y asistenciaId) | DESCARTADA (con motivo)
//   Nunca se borra una fila: una rápida identificada o descartada queda como respaldo con quién y cuándo.
//   La foto queda en el contenedor privado de documentos: rapidas/{empresa}/{fecha}/{id}.jpg
const crypto = require('node:crypto');
const { NOMBRES, tabla, leer, listar, insertarSiNoExiste, blobs, odata } = require('./tablas');
const { UUID, FECHA, HORA, TS_LOCAL, normalizarRut, rutClave, texto, idValido } = require('./validar');
const { empresaExiste } = require('./empresas');
const { entidad, guardarUna, pkMes, meses } = require('./asistencias');
const { recibirPersonas } = require('./personas');
const { auditar, quien } = require('./auditoria');

const ESTADOS = new Set(['PENDIENTE', 'IDENTIFICADA', 'DESCARTADA']);
const TIPOS_DOC = new Set(['CARNET_FRENTE', 'CARNET_REVERSO', 'OTRO']);
const MAX_FOTO = 8 * 1024 * 1024;
const rk = (fecha, id) => `${fecha}_${id}`;
const puedeEmpresa = (perfil, emp) => perfil.rol === 'ADMIN' || perfil.empresas.includes(emp);

function validarRapida(r) {
  if (!UUID.test(r?.id || '')) return 'ID inválido';
  if (!/^[A-Z0-9_]{2,40}$/.test(r.empresaId || '')) return 'Falta la empresa';
  if (!FECHA.test(r.fecha || '') || !HORA.test(r.hora || '') || !TS_LOCAL.test(r.timestamp || '')) return 'Fecha u hora inválida';
  if (r.timestamp.slice(0, 10) !== r.fecha) return 'La fecha no coincide con el timestamp';
  if (!idValido(r.contratistaId)) return 'Falta el contratista';
  if (!idValido(r.registradoPorId) || !texto(r.registradoPorNombre, 200)) return 'Falta quién registró';
  const utc = new Date(r.timestampUTC || r.timestamp).getTime();
  if (!Number.isFinite(utc) || utc > Date.now() + 10 * 60000) return 'Fecha futura: revisa la hora del teléfono';
  if (r.estado && !ESTADOS.has(r.estado)) return 'Estado inválido';
  return null;
}

const publica = (x) => ({
  id: x.rapidaId, empresaId: x.empresaId, fecha: x.fecha, hora: x.hora, timestamp: x.timestampLocal, timestampUTC: x.timestampUtc,
  contratistaId: x.contratistaId, contratista: x.contratista, nota: x.nota || '', conFoto: !!x.fotoRuta, fotoBytes: x.fotoBytes || 0,
  registradoPorId: x.registradoPorId, registradoPorNombre: x.registradoPorNombre, dispositivoId: x.dispositivoId || '',
  creadoSinConexion: !!x.creadoSinConexion, estado: x.estado, rut: x.rut || '', rutK: x.rutK || '', nombre: x.nombre || '',
  asistenciaId: x.asistenciaId || '', resultado: x.resultado || '', resueltaPorNombre: x.resueltaPorNombre || '', resueltaEn: x.resueltaEn || '',
  resueltaDesde: x.resueltaDesde || '', motivoDescarte: x.motivoDescarte || '', recibidoEnUtc: x.recibidoEnUtc, busId: x.busId || '',
});

/**
 * Lote del teléfono. Una rápida nueva se inserta; una ya existente solo puede avanzar de PENDIENTE a
 * IDENTIFICADA (cuando se completó en el teléfono). Nunca retrocede ni se pisa una resolución del panel.
 */
async function recibirRapidas(lista, perfil, { contexto } = {}) {
  const t = await tabla(NOMBRES.RAP);
  const aceptados = [], rechazados = [], estados = [], eventos = [];
  for (const r of lista) {
    const invalido = validarRapida(r);
    if (invalido) { rechazados.push({ id: r?.id, motivo: invalido }); continue; }
    if (!(await empresaExiste(r.empresaId))) { rechazados.push({ id: r.id, motivo: 'Empresa no válida' }); continue; }
    if (!puedeEmpresa(perfil, r.empresaId)) { rechazados.push({ id: r.id, motivo: 'Sin permiso en esa empresa' }); continue; }
    const pk = pkMes(r.empresaId, r.fecha), rowKey = rk(r.fecha, r.id);
    const identificada = r.estado === 'IDENTIFICADA' && normalizarRut(r.rut) && texto(r.nombre, 200);
    const resolucion = identificada ? {
      estado: 'IDENTIFICADA', rut: normalizarRut(r.rut), rutK: rutClave(normalizarRut(r.rut)), nombre: texto(r.nombre, 200),
      asistenciaId: UUID.test(r.asistenciaId || '') ? r.asistenciaId : r.id, resultado: texto(r.resultado || '', 40) || 'ASISTENCIA_CREADA',
      resueltaPorNombre: texto(r.resueltaPorNombre || '', 200) || r.registradoPorNombre, resueltaEn: r.resueltaEn || new Date().toISOString(), resueltaDesde: 'telefono',
    } : null;
    const nueva = {
      partitionKey: pk, rowKey, rapidaId: r.id, empresaId: r.empresaId, fecha: r.fecha, hora: r.hora, timestampLocal: r.timestamp,
      timestampUtc: new Date(r.timestampUTC || r.timestamp).toISOString(), contratistaId: r.contratistaId, contratista: texto(r.contratista, 200) || '',
      nota: texto(r.nota || '', 300) || '', registradoPorId: r.registradoPorId, registradoPorNombre: r.registradoPorNombre,
      registradoPorEmail: texto(r.registradoPorEmail || '', 256) || '', dispositivoId: texto(r.dispositivoId || '', 64) || '',
      creadoSinConexion: !!r.creadoSinConexion, busId: UUID.test(r.busId || '') ? r.busId : '', // Modo Bus: bus en que bajó
      estado: 'PENDIENTE', recibidoEnUtc: new Date().toISOString(), ...(resolucion || {}),
    };
    const quienTel = quien(perfil, r.registradoPorNombre);
    if (await insertarSiNoExiste(t, nueva)) {
      aceptados.push(r.id);
      eventos.push({ tipo: 'RAPIDA_REGISTRADA', usuario: quienTel, dispositivoId: nueva.dispositivoId, empresaId: r.empresaId, entidad: 'RAPIDA', entidadId: r.id,
        origen: 'telefono', resumen: `Asistencia rápida sin identificar ${r.fecha} ${r.hora.slice(0, 5)} · ${nueva.contratista || r.contratistaId}${nueva.nota ? ` · ${nueva.nota}` : ''}`,
        despues: { fecha: r.fecha, hora: r.hora, contratista: nueva.contratista } });
      if (resolucion) eventos.push(eventoIdentificada(nueva, quien(perfil, resolucion.resueltaPorNombre), 'telefono'));
      estados.push({ id: r.id, estado: nueva.estado });
      continue;
    }
    const ya = await leer(t, pk, rowKey);
    if (resolucion && ya.estado === 'PENDIENTE') {
      await t.updateEntity({ partitionKey: pk, rowKey, ...resolucion }, 'Merge', { etag: ya.etag }).catch(() => null);
      eventos.push(eventoIdentificada({ ...ya, ...resolucion }, quien(perfil, resolucion.resueltaPorNombre), 'telefono'));
    }
    aceptados.push(r.id);
    const final = await leer(t, pk, rowKey);
    estados.push({ id: r.id, estado: final.estado, rut: final.rut || '', nombre: final.nombre || '', motivoDescarte: final.motivoDescarte || '', resueltaPorNombre: final.resueltaPorNombre || '' });
  }
  await auditar(eventos, contexto);
  return { aceptados, rechazados, estados };
}

const eventoIdentificada = (x, usuario, origen) => ({
  tipo: 'RAPIDA_IDENTIFICADA', usuario, empresaId: x.empresaId, entidad: 'RAPIDA', entidadId: x.rapidaId, rut: x.rutK || '', origen,
  resumen: `Asistencia rápida del ${x.fecha} ${String(x.hora).slice(0, 5)} identificada: ${x.nombre} (${x.rut})${x.resultado === 'YA_TENIA_MARCA' ? ' · ya tenía marca ese día (no se duplicó)' : ''}`,
  antes: { estado: 'PENDIENTE' }, despues: { estado: 'IDENTIFICADA', rut: x.rut, nombre: x.nombre, resultado: x.resultado },
});

/** Foto de una rápida (multipart: "metadatos" {id, empresaId, fecha, sha256} + "archivo" JPEG). */
async function subirFoto(m, datos, perfil) {
  if (!UUID.test(m?.id || '') || !FECHA.test(m.fecha || '') || !/^[A-Z0-9_]{2,40}$/.test(m.empresaId || '')) return { status: 400, motivo: 'Datos de la foto inválidos' };
  if (!puedeEmpresa(perfil, m.empresaId)) return { status: 403, motivo: 'Sin permiso en esa empresa' };
  if (!datos?.length || datos.length > MAX_FOTO) return { status: 400, motivo: 'Imagen vacía o demasiado grande' };
  if (!(datos[0] === 0xFF && datos[1] === 0xD8)) return { status: 400, motivo: 'La imagen debe ser JPEG' };
  const hash = crypto.createHash('sha256').update(datos).digest('hex');
  if (m.sha256 && m.sha256 !== hash) return { status: 400, motivo: 'La imagen llegó alterada (huella distinta)' };
  const t = await tabla(NOMBRES.RAP);
  const pk = pkMes(m.empresaId, m.fecha), rowKey = rk(m.fecha, m.id);
  const r = await leer(t, pk, rowKey);
  if (!r) return { status: 404, motivo: 'Primero debe llegar la asistencia rápida' }; // el teléfono reintenta después
  if (r.fotoRuta) return { status: 409, motivo: 'Ya recibida' };
  const ruta = `rapidas/${m.empresaId}/${m.fecha}/${m.id}.jpg`;
  const c = blobs(); await c.createIfNotExists();
  await c.getBlockBlobClient(ruta).uploadData(datos, { blobHTTPHeaders: { blobContentType: 'image/jpeg' }, metadata: { sha256: hash } });
  await t.updateEntity({ partitionKey: pk, rowKey, fotoRuta: ruta, fotoBytes: datos.length, fotoSha256: hash }, 'Merge');
  return { ok: true, id: m.id };
}

async function leerFoto(empresaId, fecha, id) {
  if (!UUID.test(id || '') || !FECHA.test(fecha || '') || !/^[A-Z0-9_]{2,40}$/.test(empresaId || '')) return null;
  const r = await leer(await tabla(NOMBRES.RAP), pkMes(empresaId, fecha), rk(fecha, id));
  if (!r?.fotoRuta) return null;
  return blobs().getBlockBlobClient(r.fotoRuta).downloadToBuffer();
}

/** Rápidas de un rango (una consulta por empresa y mes, acotada por RowKey). */
async function consultarRapidas(empresas, desde, hasta, { estado = '' } = {}) {
  const t = await tabla(NOMBRES.RAP);
  const tareas = [];
  for (const e of empresas) for (const mes of meses(desde, hasta)) {
    tareas.push(listar(t, odata`PartitionKey eq ${pkMes(e, mes + '-01')} and RowKey ge ${desde + '_'} and RowKey lt ${hasta + '`'}`));
  }
  return (await Promise.all(tareas)).flat().map(publica)
    .filter(x => !estado || x.estado === estado)
    .sort((a, b) => (a.fecha + a.hora).localeCompare(b.fecha + b.hora));
}

/**
 * Identificación desde el panel. Crea (si falta) la persona con el contratista elegido, crea la asistencia
 * normal con la fecha y hora ORIGINALES de la rápida (id = id de la rápida: repetir no duplica) y deja la rápida
 * IDENTIFICADA. Si esa persona ya tenía marca ese día en esa empresa, no se duplica: queda "YA_TENIA_MARCA".
 */
async function identificarRapida(d, perfil, { contexto } = {}) {
  if (!UUID.test(d?.id || '') || !FECHA.test(d.fecha || '') || !(await empresaExiste(d.empresaId || ''))) return { status: 400, motivo: 'Datos inválidos' };
  if (!puedeEmpresa(perfil, d.empresaId)) return { status: 403, motivo: 'Sin acceso a esa empresa' };
  const rut = normalizarRut(d.rut);
  if (!rut) return { status: 400, motivo: 'RUT inválido: revisa el dígito verificador' };
  const rutK = rutClave(rut);
  const t = await tabla(NOMBRES.RAP);
  const pk = pkMes(d.empresaId, d.fecha), rowKey = rk(d.fecha, d.id);
  const r = await leer(t, pk, rowKey);
  if (!r) return { status: 404, motivo: 'No se encontró la asistencia rápida' };
  if (r.estado !== 'PENDIENTE') return { status: 409, motivo: r.estado === 'IDENTIFICADA' ? `Ya fue identificada como ${r.nombre} (${r.rut})` : 'Fue descartada' };
  const contratistaId = idValido(d.contratistaId) ? d.contratistaId : r.contratistaId;
  const cont = await leer(await tabla(NOMBRES.CONT), 'C', contratistaId);
  const contratista = cont?.nombre || (contratistaId === r.contratistaId ? r.contratista : '');
  const por = quien(perfil);

  // 1) Persona: si no existe se crea (con nombres y apellidos); si existe se habilita en la empresa (las empresas se unen)
  const per = await leer(await tabla(NOMBRES.PER), 'P', rutK);
  let nombre = per?.nombre;
  if (per?.estado === 'BLOQUEADO') return { status: 409, motivo: `${per.nombre} está bloqueado: ${per.motivoEstado || 'por administración'}` };
  if (per?.estado === 'FUSIONADA') return { status: 409, motivo: `Ese RUT fue fusionado con ${per.fusionadaEn}: usa el RUT correcto` };
  if (!per) {
    const nombres = texto(d.nombres || '', 100), apellidos = texto(d.apellidos || '', 100);
    if (!nombres || !apellidos) return { status: 422, motivo: 'Persona nueva: escribe nombres y apellidos', personaNueva: true };
    nombre = `${nombres} ${apellidos}`;
    const p = await recibirPersonas([{ id: `P-${rutK}`, rut, nombre, nombres, apellidos, contratistaId, empresas: [d.empresaId], origen: 'TERRENO',
      creadoPorId: por.id, creadoPorNombre: por.nombre, creadoEn: r.timestampUtc, actualizadoEn: new Date().toISOString() }], perfil, { contexto });
    if (!p.aceptados.length) return { status: 400, motivo: p.rechazados[0]?.motivo || 'No se pudo crear la persona' };
  } else if (!String(per.empresas || '').split('|').includes(d.empresaId)) {
    // Se habilita en la empresa; se manda su fecha de actualización para no cambiar nombre ni contratista
    await recibirPersonas([{ id: per.idPrincipal || `P-${rutK}`, rut, nombre: per.nombre, contratistaId: per.contratistaId, empresas: [d.empresaId],
      actualizadoEn: per.actualizadoEn || '2000-01-01T00:00:00Z' }], perfil, { contexto });
  }

  // 2) Asistencia normal con la hora original de la rápida
  const asis = { id: r.rapidaId, trabajadorId: per?.idPrincipal || `P-${rutK}`, rut, nombre, contratistaId, contratista: contratista || 'Sin contratista',
    fecha: r.fecha, hora: r.hora, timestamp: r.timestampLocal, timestampUTC: r.timestampUtc, estado: 'PRESENTE', metodo: 'RAPIDA',
    registradoPorId: r.registradoPorId, registradoPorNombre: r.registradoPorNombre, registradoPorEmail: r.registradoPorEmail || '',
    dispositivoId: r.dispositivoId, creadoSinConexion: r.creadoSinConexion, empresaNombre: '', busId: r.busId || '' };
  const g = await guardarUna(entidad(asis, d.empresaId, por.id));
  const resultado = g.duplicado ? 'YA_TENIA_MARCA' : 'ASISTENCIA_CREADA';

  // 3) Foto como documento de la persona (opcional, si era la cédula)
  let documento = null;
  if (TIPOS_DOC.has(d.guardarFotoComo) && r.fotoRuta) {
    const docId = crypto.randomUUID(), trabajadorId = `P-${rutK}`, ruta = `${trabajadorId}/${docId}.jpg`;
    const buf = await blobs().getBlockBlobClient(r.fotoRuta).downloadToBuffer();
    await blobs().getBlockBlobClient(ruta).uploadData(buf, { blobHTTPHeaders: { blobContentType: 'image/jpeg' }, metadata: { tipo: d.guardarFotoComo, sha256: r.fotoSha256 || '' } });
    await (await tabla(NOMBRES.DOCS)).upsertEntity({ partitionKey: trabajadorId, rowKey: docId, tipo: d.guardarFotoComo, blobRuta: ruta, bytes: buf.length, ancho: 0, alto: 0,
      sha256: r.fotoSha256 || '', tomadoEn: r.timestampUtc, tomadoPorId: r.registradoPorId, tomadoPorNombre: r.registradoPorNombre, dispositivoId: r.dispositivoId || '',
      recibidoEnUtc: new Date().toISOString(), origen: 'RAPIDA' }, 'Replace');
    documento = docId;
  }

  const resolucion = { estado: 'IDENTIFICADA', rut, rutK, nombre, asistenciaId: r.rapidaId, resultado, contratistaIdFinal: contratistaId,
    resueltaPorNombre: por.nombre, resueltaPorId: por.id, resueltaEn: new Date().toISOString(), resueltaDesde: 'panel' };
  await t.updateEntity({ partitionKey: pk, rowKey, ...resolucion }, 'Merge', { etag: r.etag });
  await auditar(eventoIdentificada({ ...r, ...resolucion }, por, 'panel'), contexto);
  return { ok: true, resultado, nombre, rut, documento, detalle: g.duplicado || '' };
}

async function descartarRapida({ empresaId, fecha, id, motivo } = {}, perfil, { contexto } = {}) {
  const m = texto(motivo || '', 300);
  if (!m) return { status: 400, motivo: 'Indica el motivo' };
  if (!UUID.test(id || '') || !FECHA.test(fecha || '') || !(await empresaExiste(empresaId || ''))) return { status: 400, motivo: 'Datos inválidos' };
  if (!puedeEmpresa(perfil, empresaId)) return { status: 403, motivo: 'Sin acceso a esa empresa' };
  const t = await tabla(NOMBRES.RAP);
  const pk = pkMes(empresaId, fecha), rowKey = rk(fecha, id);
  const r = await leer(t, pk, rowKey);
  if (!r) return { status: 404, motivo: 'No se encontró la asistencia rápida' };
  if (r.estado !== 'PENDIENTE') return { status: 409, motivo: r.estado === 'IDENTIFICADA' ? 'Ya fue identificada: si fue un error, anula la asistencia' : 'Ya estaba descartada' };
  const por = quien(perfil);
  await t.updateEntity({ partitionKey: pk, rowKey, estado: 'DESCARTADA', motivoDescarte: m, resueltaPorNombre: por.nombre, resueltaPorId: por.id,
    resueltaEn: new Date().toISOString(), resueltaDesde: 'panel' }, 'Merge', { etag: r.etag });
  await auditar({ tipo: 'RAPIDA_DESCARTADA', usuario: por, empresaId, entidad: 'RAPIDA', entidadId: id, origen: 'panel',
    resumen: `Asistencia rápida del ${fecha} ${String(r.hora).slice(0, 5)} (${r.contratista}) descartada: ${m}`,
    antes: { estado: 'PENDIENTE' }, despues: { estado: 'DESCARTADA', motivo: m } }, contexto);
  return { ok: true };
}

module.exports = { validarRapida, recibirRapidas, subirFoto, leerFoto, consultarRapidas, identificarRapida, descartarRapida, publica };
