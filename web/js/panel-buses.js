// panel-buses.js — Buses: cada llegada registrada con el Modo Bus del teléfono, su conteo al cerrar
// (cuántas personas bajaron) contra las marcas hechas en ese bus. Desde el detalle se corrige el contratista
// de todas las marcas de un bus de una vez (queda en la Auditoría, con motivo).
import {
  $, e, TODAS, fuente, asistencias, aviso, exigirEdicion, escapeHtml, num, fechaLocal, sumarDias, formatearFecha, diaSemana,
  nombreEmpresa, colorEmpresa, METODOS, SIN_SESION,
} from './panel-base.js';
import { descargarXlsx } from './xlsx.js';

const v = { dia: '', buses: [], marcas: [], rapidas: [], id: null };

export function iniciarBuses() {
  $('bDia').value = fechaLocal();
  $('bDia').max = fechaLocal();
  $('bDia').addEventListener('change', cargarBuses);
  document.querySelectorAll('[data-bdia]').forEach(b => b.addEventListener('click', () => {
    $('bDia').value = b.dataset.bdia === 'ayer' ? sumarDias(fechaLocal(), -1) : fechaLocal();
    cargarBuses();
  }));
  $('bTabla').addEventListener('click', (ev) => { const b = ev.target.closest('[data-bus]'); if (b) abrirDetalle(b.dataset.bus); });
  $('bXlsx').addEventListener('click', exportar);
  $('busDetalle').addEventListener('submit', onCorregir);
}

/** Resumen de un bus: marcas vigentes hechas en él + rápidas aún sin identificar. */
export function resumenBus(b, marcas, rapidas = []) {
  const m = marcas.filter(a => a.busId === b.id && !a.anulada);
  const r = rapidas.filter(x => x.busId === b.id && x.estado === 'PENDIENTE');
  const registrados = m.length + r.length;
  const dif = Number.isInteger(b.conteo) && b.estado === 'CERRADO' ? b.conteo - registrados : null;
  return { marcas: m, rapidas: r, registrados, dif };
}

export async function cargarBuses() {
  const dia = $('bDia').value || fechaLocal();
  document.querySelectorAll('[data-bdia]').forEach(b => b.setAttribute('aria-pressed',
    String(dia === (b.dataset.bdia === 'ayer' ? sumarDias(fechaLocal(), -1) : fechaLocal()))));
  $('bEstado').textContent = 'Cargando…';
  try {
    const [buses, marcas, rapidas] = await Promise.all([
      fuente.buses(e.empresa, dia, dia), asistencias(dia, dia, { incluirAnuladas: false }),
      fuente.rapidas(e.empresa, dia, dia, 'PENDIENTE').catch(() => []),
    ]);
    Object.assign(v, { dia, buses, marcas, rapidas });
  } catch (err) { $('bEstado').textContent = `No se pudo cargar: ${err.message}`; return; }
  $('bEstado').textContent = '';
  render();
}

const chipDif = (b, r) => b.estado !== 'CERRADO' ? '<span class="chip-bus abierto">Abierto · sin conteo</span>'
  : r.dif === 0 ? '<span class="chip-bus ok">✓ Cuadra</span>'
  : r.dif > 0 ? `<span class="chip-bus falta">Faltan ${num(r.dif)}</span>` : `<span class="chip-bus sobra">${num(-r.dif)} de más</span>`;

function render() {
  const filas = v.buses.map(b => ({ b, r: resumenBus(b, v.marcas, v.rapidas) }));
  const cerrados = filas.filter(x => x.b.estado === 'CERRADO');
  const contados = cerrados.reduce((s, x) => s + (x.b.conteo || 0), 0);
  const enBuses = filas.reduce((s, x) => s + x.r.registrados, 0);
  const faltan = cerrados.reduce((s, x) => s + Math.max(0, x.r.dif || 0), 0);
  const cuadran = cerrados.filter(x => x.r.dif === 0).length;
  const presentes = new Set(v.marcas.map(a => a.rutK)).size;
  const fuera = new Set(v.marcas.filter(a => !a.busId).map(a => a.rutK)).size;
  const esHoy = v.dia === fechaLocal();
  $('bKpis').innerHTML = [
    tile('Buses', num(filas.length), `${esHoy ? 'hoy' : `${diaSemana(v.dia)} ${formatearFecha(v.dia)}`}${filas.length - cerrados.length ? ` · ${num(filas.length - cerrados.length)} sin cerrar` : ''}`, 'principal'),
    tile('Cuadran', `${num(cuadran)} de ${num(cerrados.length)}`, cerrados.length ? 'buses cerrados con conteo = registrados' : 'aún no se cierra ningún bus', cerrados.length && cuadran < cerrados.length ? 'atencion' : ''),
    tile('Bajaron', num(contados), 'según el conteo al cerrar cada bus'),
    tile('Registrados en buses', num(enBuses), faltan ? `faltan ${num(faltan)} en buses que no cuadran` : 'credencial, cédula, lista o foto', faltan ? 'atencion' : ''),
    tile('Marcados fuera de bus', num(fuera), `de ${num(presentes)} presentes del día`),
  ].join('');
  $('bThEmpresa').hidden = e.empresa !== TODAS;
  $('bTabla').innerHTML = filas.length ? filas.map(({ b, r }) => `<tr class="${b.estado !== 'CERRADO' ? '' : r.dif ? 'fila-alerta' : ''}">
      <td class="num">${escapeHtml(String(b.horaLlegada).slice(0, 5))}${b.horaCierre ? `<br><span class="tenue">cerró ${escapeHtml(b.horaCierre.slice(0, 5))}</span>` : ''}</td>
      ${e.empresa === TODAS ? `<td><span class="badge-empresa" style="--c:${escapeHtml(colorEmpresa(b.empresaId))}">${escapeHtml(nombreEmpresa(b.empresaId))}</span></td>` : ''}
      <td><button type="button" class="link" data-cficha="${escapeHtml(b.contratistaId)}">${escapeHtml(b.contratista || b.contratistaId)}</button></td>
      <td>${escapeHtml(b.etiqueta || '—')}</td>
      <td>${escapeHtml(b.registradoPorNombre || '')}</td>
      <td class="num"><strong>${num(r.registrados)}</strong>${r.rapidas.length ? `<br><span class="tenue">${num(r.rapidas.length)} sin identificar</span>` : ''}</td>
      <td class="num">${b.estado === 'CERRADO' ? `<strong>${num(b.conteo)}</strong>` : '—'}</td>
      <td>${chipDif(b, r)}</td>
      <td><button type="button" class="btn-sec" data-bus="${escapeHtml(b.id)}">Ver</button></td></tr>`).join('')
    : `<tr><td colspan="9" class="p-vacio">No hay buses registrados este día. En el teléfono: botón <strong>🚌 Modo Bus</strong>, se elige el contratista y se escanean las credenciales.</td></tr>`;
}

function tile(titulo, valor, detalle, clase = '') {
  return `<div class="kpi ${clase}"><span class="kpi-t">${titulo}</span><strong class="kpi-v">${valor}</strong><span class="kpi-d">${detalle}</span></div>`;
}

/* ---------------- Detalle de un bus ---------------- */
function abrirDetalle(id) {
  v.id = id;
  renderDetalle();
  if (!$('dlgBusP').open) $('dlgBusP').showModal();
}

function renderDetalle() {
  const b = v.buses.find(x => x.id === v.id);
  if (!b) { $('busDetalle').innerHTML = '<p class="p-error">Bus no encontrado.</p><button class="btn-sec" type="button" data-cerrar>Cerrar</button>'; return; }
  const r = resumenBus(b, v.marcas, v.rapidas);
  const otros = [...e.contratistas.values()].filter(c => c.activo !== false && c.id !== b.contratistaId).sort((x, y) => x.nombre.localeCompare(y.nombre, 'es'));
  const marcasOtroCont = r.marcas.filter(a => a.contratistaId && a.contratistaId !== b.contratistaId).length;
  $('busDetalle').innerHTML = `
    <div class="p-dlg-cab"><h2>Bus de ${escapeHtml(b.contratista)}${b.etiqueta ? ` · ${escapeHtml(b.etiqueta)}` : ''}</h2><button class="btn-sec" type="button" data-cerrar>Cerrar</button></div>
    <p class="nota">${diaSemana(b.fecha)} ${formatearFecha(b.fecha)} · llegó ${escapeHtml(b.horaLlegada.slice(0, 5))}${b.horaCierre ? ` · cerrado ${escapeHtml(b.horaCierre.slice(0, 5))}` : ' · aún abierto'}
      · registró ${escapeHtml(b.registradoPorNombre || '')}${b.dispositivoId ? ` (${escapeHtml(b.dispositivoId)})` : ''}${b.creadoSinConexion ? ' · sin señal' : ''}</p>
    <div class="kpis kpis-4">
      ${tile('Registrados', num(r.registrados), `${num(r.marcas.filter(a => a.metodo === 'CREDENCIAL').length)} con credencial · ${num(r.marcas.filter(a => a.metodo === 'CARNET').length)} con cédula`)}
      ${tile('Bajaron', b.estado === 'CERRADO' ? num(b.conteo) : '—', b.estado === 'CERRADO' ? 'conteo al cerrar el bus' : 'el bus no se ha cerrado')}
      ${tile('Diferencia', r.dif === null ? '—' : r.dif === 0 ? '✓ 0' : r.dif > 0 ? `faltan ${num(r.dif)}` : `${num(-r.dif)} de más`, r.dif ? 'personas sin registrar o conteo errado' : r.dif === 0 ? 'cuadra' : '', r.dif ? 'atencion' : '')}
      ${tile('Sin identificar', num(r.rapidas.length), r.rapidas.length ? 'foto: identificar en Asistencia' : 'ninguna')}
    </div>
    ${r.marcas.length ? `<div class="p-tabla-wrap f-scroll"><table class="p-tabla"><thead><tr><th>Hora</th><th>Nombre</th><th>RUT</th><th>Cómo</th><th>Contratista (marca)</th><th>Registrado por</th></tr></thead><tbody>
      ${[...r.marcas].sort((x, y) => x.hora.localeCompare(y.hora)).map(a => `<tr><td class="num">${escapeHtml(a.hora.slice(0, 5))}</td>
        <td><button type="button" class="link" data-ficha="${escapeHtml(a.rutK)}">${escapeHtml(a.nombre)}</button></td><td class="num">${escapeHtml(a.rut)}</td>
        <td>${escapeHtml(METODOS[a.metodo] || a.metodo)}</td><td>${escapeHtml(a.contratista || '—')}${a.contratistaOriginal != null ? ' <span class="tenue">(corregido)</span>' : ''}</td>
        <td>${escapeHtml(a.registradoPorNombre || '')}</td></tr>`).join('')}</tbody></table></div>` : '<p class="nota">No hay marcas en este bus.</p>'}
    ${r.marcas.length ? `<form id="fBusCorregir" class="f-form f-bus-corregir">
      <h3>Corregir el contratista de las ${num(r.marcas.length)} marcas de este bus</h3>
      <p class="nota">Úsalo si se eligió mal el contratista del bus en el teléfono. Solo cambia el contratista: hora, método y quién marcó se mantienen,
        el original queda guardado y el cambio queda en la Auditoría.${marcasOtroCont ? ` Hoy ${num(marcasOtroCont)} ya ${marcasOtroCont === 1 ? 'tiene' : 'tienen'} otro contratista.` : ''}</p>
      <label>Contratista correcto <select name="contratista" required><option value="">Elegir…</option>${otros.map(c => `<option value="${escapeHtml(c.id)}">${escapeHtml(c.nombre)}</option>`).join('')}</select></label>
      <label>Motivo <input name="motivo" maxlength="300" required placeholder="Ej: el bus era de otro contratista"></label>
      <button class="btn-sec btn-ok" type="submit" ${e.puedeEditar ? '' : 'disabled'}>Corregir las ${num(r.marcas.length)} marcas</button>
      ${e.puedeEditar ? '' : `<p class="nota">${SIN_SESION}</p>`}
    </form>` : ''}`;
}

async function onCorregir(ev) {
  if (ev.target.id !== 'fBusCorregir') return;
  ev.preventDefault();
  if (!exigirEdicion()) return;
  const f = ev.target, b = v.buses.find(x => x.id === v.id);
  const contratistaId = f.contratista.value, motivo = f.motivo.value.trim();
  if (!contratistaId || !motivo) { aviso('Elige el contratista y escribe el motivo.', 'error'); return; }
  const marcas = resumenBus(b, v.marcas, v.rapidas).marcas.map(a => ({ empresaId: a.empresaId, fecha: a.fecha, rutK: a.rutK }));
  const btn = f.querySelector('button[type="submit"]'); btn.disabled = true;
  try {
    const r = await fuente.corregirContratista({ marcas, contratistaId, motivo });
    aviso(`${num(r.corregidas)} ${r.corregidas === 1 ? 'marca corregida' : 'marcas corregidas'}${r.sinCambio ? ` · ${num(r.sinCambio)} ya estaban bien` : ''}${r.errores?.length ? ` · ${r.errores.length} con error` : ''}.`, r.errores?.length ? 'error' : 'ok');
    e.cacheAsis.clear();
    await cargarBuses();
    renderDetalle();
  } catch (err) { aviso(err.message, 'error'); btn.disabled = false; }
}

function exportar() {
  const filas = v.buses.map(b => ({ b, r: resumenBus(b, v.marcas, v.rapidas) }));
  if (!filas.length) { aviso('No hay buses para exportar.', 'error'); return; }
  descargarXlsx(`buses_${e.empresa.toLowerCase()}_${v.dia}.xlsx`, [
    { nombre: 'Buses', filas: [['Fecha', 'Llegada', 'Cierre', 'Empresa', 'Contratista', 'Bus', 'Registró', 'Registrados', 'Bajaron (conteo)', 'Diferencia', 'Estado'],
      ...filas.map(({ b, r }) => [formatearFecha(b.fecha), b.horaLlegada, b.horaCierre || '', nombreEmpresa(b.empresaId), b.contratista, b.etiqueta || '', b.registradoPorNombre || '',
        r.registrados, b.estado === 'CERRADO' ? b.conteo : '', r.dif ?? '', b.estado === 'CERRADO' ? (r.dif === 0 ? 'Cuadra' : r.dif > 0 ? `Faltan ${r.dif}` : `${-r.dif} de más`) : 'Abierto'])] },
    { nombre: 'Marcas por bus', filas: [['Bus (llegada)', 'Contratista del bus', 'Hora', 'Nombre', 'RUT', 'Método', 'Contratista de la marca', 'Registrado por'],
      ...filas.flatMap(({ b, r }) => r.marcas.sort((x, y) => x.hora.localeCompare(y.hora)).map(a => [`${b.horaLlegada.slice(0, 5)}${b.etiqueta ? ` ${b.etiqueta}` : ''}`, b.contratista, a.hora,
        a.nombre, a.rut, METODOS[a.metodo] || a.metodo, a.contratista || '', a.registradoPorNombre || '']))] },
  ]);
}
