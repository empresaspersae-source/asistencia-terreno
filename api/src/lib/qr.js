// qr.js — QR de autoservicio (Fase 4).
// El capataz muestra en su teléfono un QR que vale SOLO HOY (se genera uno nuevo cada día). El trabajador lo escanea
// con su celular, escribe su RUT y los últimos 4 caracteres del N° de documento de su cédula, y queda presente.
//   - El QR va firmado (HMAC): no se puede inventar ni cambiarle la fecha o la empresa.
//   - La primera vez que una persona usa el QR, sus 4 caracteres quedan registrados (solo una huella, nunca el dato);
//     desde ahí deben coincidir. Esa primera marca queda con alerta "primera vez" para revisarla en el panel.
//   - 5 intentos fallidos en el día bloquean el autoservicio de ese RUT hasta mañana.
//   - Si un mismo celular marca a más de una persona en el día, las marcas quedan con alerta "mismo celular".
const crypto = require('node:crypto');
const { NOMBRES, tabla, leer, listar, odata } = require('./tablas');
const { normalizarRut, rutClave, texto } = require('./validar');
const { empresaExiste, listarEmpresas } = require('./empresas');
const { entidad, guardarUna } = require('./asistencias');
const { auditar, diaChile } = require('./auditoria');

const MAX_FALLOS = 5;
const DOC4 = /^[0-9A-Z]{4}$/;
const b64 = (s) => Buffer.from(s).toString('base64url');
const deB64 = (s) => Buffer.from(s, 'base64url').toString('utf8');

/** Clave para firmar: QR_SECRETO si existe; si no, se deriva de la clave de la cuenta de almacenamiento (nunca sale del servidor). */
function secreto() {
  const s = process.env.QR_SECRETO || process.env.STORAGE_CONNECTION_STRING || '';
  if (!s) throw new Error('Falta la configuración del almacenamiento');
  return crypto.createHash('sha256').update(`qr-autoservicio|${s}`).digest();
}
const firma = (payload) => crypto.createHmac('sha256', secreto()).update(payload).digest('base64url').slice(0, 22);
const huellaDoc = (rutK, doc4) => crypto.createHmac('sha256', secreto()).update(`doc|${rutK}|${doc4}`).digest('base64url');
const hoyChile = () => diaChile(new Date());
const horaChile = (d) => new Intl.DateTimeFormat('en-GB', { timeZone: 'America/Santiago', hour: '2-digit', minute: '2-digit', second: '2-digit', hourCycle: 'h23' }).format(d);
const offsetChile = (d) => {
  const p = new Intl.DateTimeFormat('en-US', { timeZone: 'America/Santiago', timeZoneName: 'longOffset' }).formatToParts(d).find(x => x.type === 'timeZoneName')?.value || 'GMT-03:00';
  return p.replace('GMT', '') || '+00:00';
};

/** QR del día para un capataz y una empresa. */
async function tokenDelDia({ empresaId, capatazId, capatazNombre }) {
  if (!(await empresaExiste(empresaId || ''))) return { status: 400, motivo: 'Empresa no válida' };
  const c = texto(capatazNombre || '', 120), id = texto(capatazId || '', 100);
  if (!c || !id) return { status: 400, motivo: 'Falta el capataz' };
  const fecha = hoyChile();
  const payload = b64(JSON.stringify({ e: empresaId, f: fecha, c: id, n: c }));
  return { token: `${payload}.${firma(payload)}`, fecha, empresaId };
}

/** Revisa un QR: firma correcta y que sea de HOY. */
function leerToken(t) {
  const [payload, f] = String(t || '').split('.');
  if (!payload || !f) return { error: 'Código QR inválido' };
  const esperado = firma(payload);
  if (f.length !== esperado.length || !crypto.timingSafeEqual(Buffer.from(f), Buffer.from(esperado))) return { error: 'Código QR inválido' };
  let d; try { d = JSON.parse(deB64(payload)); } catch { return { error: 'Código QR inválido' }; }
  if (d.f !== hoyChile()) return { error: 'Este código QR es de otro día. Escanea el QR de hoy en el teléfono del capataz.', vencido: true };
  return { empresaId: d.e, fecha: d.f, capatazId: d.c, capatazNombre: d.n };
}

async function infoToken(t) {
  const d = leerToken(t);
  if (d.error) return { status: 410, motivo: d.error, vencido: !!d.vencido };
  const emp = (await listarEmpresas()).find(x => x.id === d.empresaId);
  return { ok: true, empresaId: d.empresaId, empresaNombre: emp?.nombre || d.empresaId, color: emp?.color || '', fecha: d.fecha, capatazNombre: d.capatazNombre };
}

/** Marca de autoservicio. */
async function marcarConQr({ t, rut, doc4, dispositivo }, { contexto } = {}) {
  const d = leerToken(t);
  if (d.error) return { status: 410, motivo: d.error, vencido: !!d.vencido };
  const rutN = normalizarRut(rut);
  if (!rutN) return { status: 400, motivo: 'RUT inválido: revisa el número y el dígito verificador.' };
  const doc = String(doc4 || '').toUpperCase().replace(/[^0-9A-Z]/g, '');
  if (!DOC4.test(doc)) return { status: 400, motivo: 'Escribe los últimos 4 caracteres del número de documento de tu cédula.' };
  const disp = texto(dispositivo || '', 64) || 'desconocido';
  const rutK = rutClave(rutN), hoy = d.fecha;
  const tPer = await tabla(NOMBRES.PER);
  const p = await leer(tPer, 'P', rutK);
  const usuario = { id: `QR-${rutK}`, nombre: p?.nombre || rutN, conSesion: false };
  const base = { usuario, dispositivoId: disp, empresaId: d.empresaId, entidad: 'PERSONA', entidadId: `P-${rutK}`, rut: rutK, origen: 'qr' };
  if (!p) return { status: 404, motivo: 'No encontramos tu RUT en la lista. Pide al capataz que te registre.' };
  if (p.estado === 'BLOQUEADO') return { status: 403, motivo: 'No puedes marcar asistencia. Habla con el capataz.' };
  if (p.estado === 'FUSIONADA') return { status: 409, motivo: 'Ese RUT tiene un problema en la ficha. Habla con el capataz.' };
  const fallosHoy = p.qrFallosDia === hoy ? (p.qrFallos || 0) : 0;
  if (fallosHoy >= MAX_FALLOS) return { status: 429, motivo: 'Demasiados intentos hoy. Pide al capataz que te marque.' };

  // Cédula: primera vez se registra; después debe coincidir
  const huella = huellaDoc(rutK, doc);
  const alertas = [];
  if (!p.qrDocHuella) {
    await tPer.updateEntity({ partitionKey: 'P', rowKey: rutK, qrDocHuella: huella, qrDocDesde: new Date().toISOString(), qrDocDispositivo: disp }, 'Merge');
    alertas.push('PRIMERA_VEZ');
  } else if (p.qrDocHuella !== huella) {
    const n = fallosHoy + 1;
    await tPer.updateEntity({ partitionKey: 'P', rowKey: rutK, qrFallos: n, qrFallosDia: hoy }, 'Merge');
    await auditar({ ...base, tipo: 'QR_RECHAZADO', resumen: `QR: ${p.nombre} (${rutN}) — los 4 caracteres de la cédula no coinciden (intento ${n} de ${MAX_FALLOS})` }, contexto);
    return { status: 401, motivo: n >= MAX_FALLOS ? 'Los datos no coinciden. Se bloqueó el autoservicio por hoy: pide al capataz que te marque.'
      : `Los últimos 4 caracteres del documento no coinciden (te quedan ${MAX_FALLOS - n} ${MAX_FALLOS - n === 1 ? 'intento' : 'intentos'}).` };
  }

  // Mismo celular marcando a varias personas el mismo día
  const tCel = await tabla(NOMBRES.QRC);
  const otros = (await listar(tCel, odata`PartitionKey eq ${hoy} and RowKey ge ${disp + '_'} and RowKey lt ${disp + '`'}`)).filter(x => x.rutK !== rutK);
  if (otros.length) alertas.push('MISMO_CELULAR');

  const ahora = new Date(), hora = horaChile(ahora);
  const cont = p.contratistaId ? await leer(await tabla(NOMBRES.CONT), 'C', p.contratistaId) : null;
  const ent = entidad({
    id: crypto.randomUUID(), trabajadorId: p.idPrincipal || `P-${rutK}`, rut: rutN, nombre: p.nombre,
    contratistaId: p.contratistaId || '', contratista: cont?.nombre || 'Sin contratista',
    fecha: hoy, hora, timestamp: `${hoy}T${hora}${offsetChile(ahora)}`, timestampUTC: ahora.toISOString(), estado: 'PRESENTE', metodo: 'QR',
    registradoPorId: d.capatazId, registradoPorNombre: `QR de ${d.capatazNombre}`, dispositivoId: disp, creadoSinConexion: false,
  }, d.empresaId, d.capatazId);
  if (alertas.length) ent.alertaQr = alertas.join('|');
  const g = await guardarUna(ent);
  if (g !== 'ACEPTADA') {
    const ya = await leer(await tabla(NOMBRES.ASIS2), ent.partitionKey, ent.rowKey);
    return { ok: true, yaEstaba: true, nombre: p.nombre, hora: String(ya?.hora || '').slice(0, 5), empresaId: d.empresaId };
  }
  await tCel.upsertEntity({ partitionKey: hoy, rowKey: `${disp}_${rutK}`, rutK, nombre: p.nombre, hora }, 'Replace');
  if (p.qrFallosDia === hoy && p.qrFallos) await tPer.updateEntity({ partitionKey: 'P', rowKey: rutK, qrFallos: 0 }, 'Merge');
  const txtAlerta = { PRIMERA_VEZ: 'primera vez con QR (cédula registrada hoy)', MISMO_CELULAR: `mismo celular que ${otros.map(o => o.nombre).join(', ')}` };
  await auditar({ ...base, tipo: 'ASISTENCIA_REGISTRADA', entidad: 'ASISTENCIA', entidadId: ent.asistenciaId,
    resumen: `QR autoservicio: ${p.nombre} (${rutN}) presente ${hoy} ${hora.slice(0, 5)} · QR de ${d.capatazNombre}${alertas.length ? ` · ⚠ ${alertas.map(a => txtAlerta[a]).join('; ')}` : ''}`,
    despues: { fecha: hoy, hora, metodo: 'QR', alertas } }, contexto);
  return { ok: true, nombre: p.nombre, hora: hora.slice(0, 5), empresaId: d.empresaId, alertas };
}

/** Borra la cédula registrada para el QR (si la primera vez se escribió mal). La próxima marca la vuelve a registrar. */
async function reiniciarDocQr(rut, perfil, { contexto, quien } = {}) {
  const rutN = normalizarRut(rut); if (!rutN) return { status: 400, motivo: 'RUT inválido' };
  const rutK = rutClave(rutN);
  const t = await tabla(NOMBRES.PER), p = await leer(t, 'P', rutK);
  if (!p) return { status: 404, motivo: 'Persona no encontrada' };
  await t.updateEntity({ partitionKey: 'P', rowKey: rutK, qrDocHuella: '', qrDocDesde: '', qrFallos: 0, qrFallosDia: '' }, 'Merge');
  await auditar({ tipo: 'QR_REINICIADO', usuario: quien, entidad: 'PERSONA', entidadId: `P-${rutK}`, rut: rutK, origen: 'panel',
    resumen: `QR: se borró la cédula registrada de ${p.nombre} (${rutN}); la próxima marca la vuelve a registrar` }, contexto);
  return { ok: true };
}

module.exports = { tokenDelDia, leerToken, infoToken, marcarConQr, reiniciarDocQr, MAX_FALLOS };
