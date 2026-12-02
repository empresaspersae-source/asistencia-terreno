// panel-asistencia.js — Consultas de asistencia por fecha: lista, por contratista, por persona y matriz mensual.
import {
  $, e, TODAS, PASO, asistencias, rango, diasEntre, fechaLocal, formatearFecha, fechaCorta, diaSemana, escapeHtml, num,
  normalizar, nombreEmpresa, colorEmpresa, nombreContratista, METODOS, nav, aviso, fuente, exigirEdicion, SIN_SESION,
  llenarSelectContratistasConDatos, ALERTAS_QR,
} from './panel-base.js';
import { descargarXlsx, descargarCsv } from './xlsx.js';
import { renderAvisoRapidas, abrirRapidas } from './panel-rapidas.js';

const v = { vista: 'lista', lista: [], filtradas: [], limite: PASO, limiteP: PASO, soloDobles: false, sel: new Set(), corregir: [] };
const claveMarca = (a) => `${a.empresaId}|${a.fecha}|${a.rutK}`;
const MAX_MATRIZ = 31;

export function iniciarAsistencia() {
  const [d, h] = rango('hoy');
  $('aDesde').value = d; $('aHasta').value = h; $('aDesde').max = $('aHasta').max = fechaLocal();
  marcarAtajo('hoy');
  document.querySelectorAll('[data-arango]').forEach(b => b.addEventListener('click', () => {
    const [x, y] = rango(b.dataset.arango);
    $('aDesde').value = x; $('aHasta').value = y; marcarAtajo(b.dataset.arango); cargar();
  }));
  ['aDesde', 'aHasta'].forEach(id => $(id).addEventListener('change', () => { marcarAtajo(null); cargar(); }));
  ['aCont', 'aUsuario', 'aMetodo'].forEach(id => $(id).addEventListener('change', () => { reiniciarLimites(); render(); }));
  $('aPersona').addEventListener('input', () => { reiniciarLimites(); render(); });
  $('aAnuladas').addEventListener('change', () => { reiniciarLimites(); render(); });
  $('dlgDetalle').addEventListener('submit', onAnular);
  $('fCorregir').addEventListener('submit', onCorregir);
  $('aSelCorregir').addEventListener('click', () => abrirCorregir(v.lista.filter(a => !a.anulada && v.sel.has(claveMarca(a)))));
  $('aSelLimpiar').addEventListener('click', () => { v.sel.clear(); renderLista(); });
  $('aSelTodas').addEventListener('change', (ev) => {
    v.filtradas.slice(0, v.limite).filter(a => !a.anulada).forEach(a => ev.target.checked ? v.sel.add(claveMarca(a)) : v.sel.delete(claveMarca(a)));
    renderLista();
  });
  $('aTabla').addEventListener('change', (ev) => {
    const c = ev.target.closest('[data-asel]'); if (!c) return;
    const a = v.filtradas[Number(c.dataset.asel)]; if (!a) return;
    c.checked ? v.sel.add(claveMarca(a)) : v.sel.delete(claveMarca(a));
    renderSeleccion();
  });
  $('aQuitarDobles').addEventListener('click', () => { v.soloDobles = false; render(); });
  document.querySelectorAll('[data-avista]').forEach(b => b.addEventListener('click', () => {
    v.vista = b.dataset.avista;
    document.querySelectorAll('[data-avista]').forEach(o => o.setAttribute('aria-selected', String(o === b)));
    document.querySelectorAll('.a-vista').forEach(s => { s.hidden = s.id !== `av-${v.vista}`; });
    render();
  }));
  $('aMas').addEventListener('click', () => { v.limite += PASO; renderLista(); });
  $('aMasP').addEventListener('click', () => { v.limiteP += PASO; renderPersonas(); });
  $('aXlsx').addEventListener('click', () => exportar('xlsx'));
  $('aCsv').addEventListener('click', () => exportar('csv'));
  document.addEventListener('click', (ev) => {
    const d = ev.target.closest('[data-adet]'); if (d) verDetalle(Number(d.dataset.adet));
    const c = ev.target.closest('[data-acont]'); if (c) nav.abrirContratista(c.dataset.acont);
    const k = ev.target.closest('[data-acorregir]');
    if (k) { const a = v.filtradas[Number(k.dataset.acorregir)]; $('dlgDetalle').close(); if (a) abrirCorregir([a]); }
  });
}

const reiniciarLimites = () => { v.limite = PASO; v.limiteP = PASO; };
function marcarAtajo(tipo) { document.querySelectorAll('[data-arango]').forEach(b => b.setAttribute('aria-pressed', String(b.dataset.arango === tipo))); }

/** Llamado desde otras secciones (alertas, fichas). */
export async function filtrarAsistencia({ filtro, contratistaId, persona } = {}) {
  if (filtro === 'rapidas') { await cargar(); return abrirRapidas(); }
  if (filtro === 'qr-revisar') { $('aMetodo').value = 'QR'; const [d, h] = rango('hoy'); $('aDesde').value = d; $('aHasta').value = h; marcarAtajo('hoy'); }
  if (filtro === 'dobles') { v.soloDobles = true; const [d, h] = rango('hoy'); $('aDesde').value = d; $('aHasta').value = h; marcarAtajo('hoy'); }
  if (contratistaId !== undefined) $('aCont').value = contratistaId;
  if (persona !== undefined) $('aPersona').value = persona;
  return cargar();
}

export function llenarFiltrosAsistencia() {
  // Contratistas: se llenan al cargar cada rango, solo con los que tienen asistencia en esas fechas
  llenarSelectContratistasConDatos($('aCont'), v.lista);
  $('aMetodo').innerHTML = '<option value="">Todos</option>' + Object.entries(METODOS).map(([k, n]) => `<option value="${k}">${n}</option>`).join('');
}

export async function cargar() {
  const d = $('aDesde').value, h = $('aHasta').value;
  if (!d || !h || d > h) { $('aResumen').textContent = 'Revisa el rango de fechas.'; return; }
  $('aResumen').textContent = 'Cargando…';
  try { v.lista = await asistencias(d, h, { incluirAnuladas: true }); }
  catch (err) { $('aResumen').textContent = `No se pudo cargar la asistencia: ${err.message}`; v.lista = []; }
  const vigentes = new Set(v.lista.filter(a => !a.anulada).map(claveMarca));
  for (const k of v.sel) if (!vigentes.has(k)) v.sel.delete(k);
  llenarSelectContratistasConDatos($('aCont'), v.lista); // solo los que tienen datos en estas fechas
  // usuarios que marcaron en el rango
  const sel = $('aUsuario'), actual = sel.value;
  const usuarios = [...new Set(v.lista.map(a => a.registradoPorNombre).filter(Boolean))].sort((a, b) => a.localeCompare(b, 'es'));
  sel.innerHTML = '<option value="">Todos</option>' + usuarios.map(u => `<option>${escapeHtml(u)}</option>`).join('');
  sel.value = usuarios.includes(actual) ? actual : '';
  reiniciarLimites();
  render();
  renderAvisoRapidas();
}

function filtrar() {
  const cont = $('aCont').value, q = $('aPersona').value.trim(), usr = $('aUsuario').value, met = $('aMetodo').value;
  const qn = normalizar(q), qr = q.replace(/[^0-9kK]/g, '').toUpperCase();
  let l = v.lista.filter(a => (!cont || a.contratistaId === cont) && (!usr || a.registradoPorNombre === usr) && (!met || a.metodo === met) &&
    (!q || normalizar(a.nombre).includes(qn) || (qr.length >= 3 && a.rutK.includes(qr))));
  // Las anuladas solo se ven en la lista detallada y si se pide; nunca cuentan en resúmenes ni días-hombre
  if (!($('aAnuladas').checked && v.vista === 'lista')) l = l.filter(a => !a.anulada);
  if (v.soloDobles) {
    const emp = new Map();
    for (const a of l) emp.set(`${a.fecha}|${a.rutK}`, (emp.get(`${a.fecha}|${a.rutK}`) || new Set()).add(a.empresaId));
    l = l.filter(a => emp.get(`${a.fecha}|${a.rutK}`).size > 1);
  }
  v.filtradas = l.sort((x, y) => (y.fecha + y.hora).localeCompare(x.fecha + x.hora));
}

function render() {
  filtrar();
  const d = $('aDesde').value, h = $('aHasta').value;
  const personas = new Set(v.filtradas.map(a => a.rutK)).size, dias = new Set(v.filtradas.map(a => a.fecha)).size;
  $('aDobles').hidden = !v.soloDobles;
  $('aResumen').innerHTML = v.filtradas.length
    ? `<strong>${num(v.filtradas.length)}</strong> marcas · <strong>${num(personas)}</strong> ${personas === 1 ? 'persona' : 'personas'} · <strong>${num(dias)}</strong> ${dias === 1 ? 'día' : 'días'} con asistencia (${formatearFecha(d)}${d !== h ? ` al ${formatearFecha(h)}` : ''}). Días-hombre: <strong>${num(diasHombre(v.filtradas))}</strong>.`
    : `Sin asistencia entre el ${formatearFecha(d)} y el ${formatearFecha(h)} con estos filtros.`;
  ({ lista: renderLista, contratista: renderContratistas, persona: renderPersonas, matriz: renderMatriz })[v.vista]();
}

/** Días-hombre = una persona presente un día cuenta 1 (aunque tenga marca en dos empresas cuenta 1 por empresa). */
const diasHombre = (l) => new Set(l.filter(a => !a.anulada).map(a => `${a.empresaId}|${a.fecha}|${a.rutK}`)).size;

function renderLista() {
  const todas = e.empresa === TODAS, sel = !!e.puedeEditar;
  const l = v.filtradas.slice(0, v.limite);
  $('aThEmpresa').hidden = !todas; $('aThSel').hidden = !sel;
  $('aTabla').innerHTML = l.length ? l.map((a, i) => `<tr class="${a.anulada ? 'anulada-fila' : ''}">
    ${sel ? `<td class="p-sel">${a.anulada ? '' : `<input type="checkbox" data-asel="${i}" ${v.sel.has(claveMarca(a)) ? 'checked' : ''} aria-label="Seleccionar ${escapeHtml(a.nombre)} ${escapeHtml(a.fecha)}">`}</td>` : ''}
    ${todas ? `<td><span class="badge-empresa" style="--c:${escapeHtml(colorEmpresa(a.empresaId))}">${escapeHtml(nombreEmpresa(a.empresaId))}</span></td>` : ''}
    <td>${diaSemana(a.fecha)} ${escapeHtml(formatearFecha(a.fecha))}</td><td class="num">${escapeHtml(a.hora.slice(0, 5))}</td>
    <td>${escapeHtml(a.nombre)}</td><td class="num">${escapeHtml(a.rut)}</td><td>${escapeHtml(a.contratista || '—')}${a.contratistaCorregidoEn ? ` <span class="chip-corregido" title="${escapeHtml(`Corregido. Original: ${a.contratistaOriginal || 'sin contratista'}. Motivo: ${a.contratistaMotivo || ''}`)}">✎ corregido</span>` : ''}</td>
    <td>${a.anulada ? '<span class="chip-estado bloqueado">Anulada</span>' : escapeHtml(METODOS[a.metodo] || a.metodo)}${a.alertaQr && !a.anulada ? ` <span class="chip-falta" title="${escapeHtml(a.alertaQr.split('|').map(x => ALERTAS_QR[x] || x).join(' · '))}">⚠ revisar</span>` : ''}</td><td>${escapeHtml(a.registradoPorNombre || '')}</td>
    <td><button type="button" class="link" data-adet="${i}">Detalle</button></td></tr>`).join('')
    : `<tr><td colspan="${8 + (todas ? 1 : 0) + (sel ? 1 : 0)}" class="p-vacio">Sin registros.</td></tr>`;
  const resto = v.filtradas.length - l.length;
  $('aMas').hidden = resto <= 0; $('aMas').textContent = `Ver ${Math.min(PASO, resto)} más (quedan ${num(resto)})`;
  renderSeleccion();
}

function renderSeleccion() {
  const n = v.lista.filter(a => !a.anulada && v.sel.has(claveMarca(a))).length;
  $('aSelBarra').hidden = !n || !e.puedeEditar;
  $('aSelInfo').textContent = `${num(n)} ${n === 1 ? 'marca seleccionada' : 'marcas seleccionadas'}`;
  const visibles = v.filtradas.slice(0, v.limite).filter(a => !a.anulada);
  const marcadas = visibles.filter(a => v.sel.has(claveMarca(a))).length;
  $('aSelTodas').checked = !!visibles.length && marcadas === visibles.length;
  $('aSelTodas').indeterminate = marcadas > 0 && marcadas < visibles.length;
}

/** Corregir el contratista de una o varias marcas ya hechas (con motivo; queda en la Auditoría). */
function abrirCorregir(marcas) {
  if (!exigirEdicion()) return;
  if (!marcas.length) { aviso('Elige al menos una marca.', 'error'); return; }
  v.corregir = marcas;
  const f = $('fCorregir');
  const actuales = [...new Set(marcas.map(a => a.contratistaId || ''))];
  const lista = [...e.contratistas.values()].sort((a, b) => (b.activo !== false) - (a.activo !== false) || a.nombre.localeCompare(b.nombre, 'es'));
  f.contratista.innerHTML = '<option value="">Elige el contratista…</option>' + lista.map(c =>
    `<option value="${escapeHtml(c.id)}">${escapeHtml(c.nombre)}${c.activo === false ? ' (inactivo)' : ''}</option>`).join('');
  f.motivo.value = '';
  const personas = new Set(marcas.map(a => a.rutK)).size, dias = [...new Set(marcas.map(a => a.fecha))].sort();
  $('cResumen').textContent = marcas.length === 1
    ? `${marcas[0].nombre} (${marcas[0].rut}), ${formatearFecha(marcas[0].fecha)} ${marcas[0].hora.slice(0, 5)}. Contratista actual: ${marcas[0].contratista || 'sin contratista'}.`
    : `${num(marcas.length)} marcas de ${num(personas)} ${personas === 1 ? 'persona' : 'personas'} (${formatearFecha(dias[0])}${dias.length > 1 ? ` al ${formatearFecha(dias[dias.length - 1])}` : ''}). ` +
      (actuales.length === 1 ? `Contratista actual: ${marcas[0].contratista || 'sin contratista'}.` : `Tienen ${actuales.length} contratistas distintos.`);
  $('dlgCorregir').showModal();
  setTimeout(() => f.contratista.focus(), 50);
}

async function onCorregir(ev) {
  ev.preventDefault();
  if (!exigirEdicion()) return;
  const f = ev.target, contratistaId = f.contratista.value, motivo = f.motivo.value.trim();
  if (!contratistaId || !motivo || !v.corregir.length) return;
  const nombre = nombreContratista(contratistaId);
  if (!confirm(`¿Cambiar a «${nombre}» el contratista de ${v.corregir.length === 1 ? 'esta marca' : `${v.corregir.length} marcas`}?\nQueda registrado en la Auditoría con el contratista anterior, el motivo y quién lo cambió.`)) return;
  const boton = f.querySelector('[type=submit]'); boton.disabled = true;
  try {
    const r = await fuente.corregirContratista({ contratistaId, motivo, marcas: v.corregir.map(a => ({ empresaId: a.empresaId, fecha: a.fecha, rutK: a.rutK })) });
    const partes = [`${num(r.corregidas)} ${r.corregidas === 1 ? 'marca corregida' : 'marcas corregidas'}`];
    if (r.sinCambio) partes.push(`${num(r.sinCambio)} ya tenían ese contratista`);
    if (r.errores?.length) partes.push(`${num(r.errores.length)} no se pudieron cambiar (${r.errores[0].motivo})`);
    aviso(`${partes.join(' · ')}.`, r.errores?.length ? 'error' : undefined);
    $('dlgCorregir').close();
    v.sel.clear();
    e.cacheAsis.clear();
    await cargar();
  } catch (err) { aviso(err.message, 'error'); }
  finally { boton.disabled = false; }
}

function porContratista() {
  const dias = [...new Set(v.filtradas.map(a => a.fecha))].sort();
  const m = new Map();
  for (const a of v.filtradas) {
    const k = `${a.contratistaId || a.contratista}|${e.empresa === TODAS ? a.empresaId : ''}`;
    if (!m.has(k)) m.set(k, { id: a.contratistaId, nombre: (a.contratista || nombreContratista(a.contratistaId)) + (e.empresa === TODAS ? ` · ${nombreEmpresa(a.empresaId)}` : ''), dias: new Map() });
    const x = m.get(k).dias; x.set(a.fecha, (x.get(a.fecha) || new Set()).add(a.rutK));
  }
  const filas = [...m.values()].sort((a, b) => a.nombre.localeCompare(b.nombre, 'es')).map(c => {
    const total = dias.reduce((s, f) => s + (c.dias.get(f)?.size || 0), 0);
    const conMarca = [...c.dias.keys()].length;
    return { ...c, total, promedio: conMarca ? total / conMarca : 0 };
  });
  return { dias, filas };
}

function renderContratistas() {
  const { dias, filas } = porContratista();
  if (!dias.length) { $('aMatrizCont').innerHTML = '<tbody><tr><td class="p-vacio">Sin registros.</td></tr></tbody>'; return; }
  const tot = (f) => filas.reduce((s, c) => s + (c.dias.get(f)?.size || 0), 0);
  $('aMatrizCont').innerHTML = `<thead><tr><th>Contratista</th>${dias.map(f => `<th class="num" title="${diaSemana(f)}">${fechaCorta(f)}</th>`).join('')}
      <th class="num">Días-hombre</th><th class="num">Promedio diario</th></tr></thead>
    <tbody>${filas.map(c => `<tr><td>${c.id ? `<button type="button" class="link" data-acont="${escapeHtml(c.id)}">${escapeHtml(c.nombre)}</button>` : escapeHtml(c.nombre)}</td>
      ${dias.map(f => { const n = c.dias.get(f)?.size || 0; return `<td class="num ${n ? '' : 'cero'}">${n}</td>`; }).join('')}
      <td class="num"><strong>${num(c.total)}</strong></td><td class="num">${c.promedio.toFixed(1).replace('.', ',')}</td></tr>`).join('')}</tbody>
    <tfoot><tr><td>Total</td>${dias.map(f => `<td class="num">${tot(f)}</td>`).join('')}<td class="num">${num(filas.reduce((s, c) => s + c.total, 0))}</td><td></td></tr></tfoot>`;
}

function porPersona() {
  const m = new Map();
  for (const a of v.filtradas) {
    if (!m.has(a.rutK)) m.set(a.rutK, { rutK: a.rutK, rut: a.rut, nombre: a.nombre, contratista: a.contratista, dias: new Set(), empresas: new Set(), primera: a.fecha, ultima: a.fecha, ultimaHora: '' });
    const p = m.get(a.rutK);
    p.dias.add(`${a.empresaId}|${a.fecha}`); p.empresas.add(a.empresaId);
    if (a.fecha < p.primera) p.primera = a.fecha;
    if (a.fecha >= p.ultima) { p.ultima = a.fecha; p.contratista = a.contratista; p.nombre = a.nombre; }
  }
  return [...m.values()].sort((a, b) => a.nombre.localeCompare(b.nombre, 'es'));
}

function renderPersonas() {
  const todas = porPersona(), l = todas.slice(0, v.limiteP);
  $('aThEmpresas').hidden = e.empresa !== TODAS;
  $('aTablaP').innerHTML = l.length ? l.map(p => `<tr>
    <td><button type="button" class="link" data-ficha="${escapeHtml(p.rutK)}">${escapeHtml(p.nombre)}</button></td>
    <td class="num">${escapeHtml(p.rut)}</td><td>${escapeHtml(p.contratista || '—')}</td>
    ${e.empresa === TODAS ? `<td>${[...p.empresas].map(x => escapeHtml(nombreEmpresa(x))).join(', ')}</td>` : ''}
    <td class="num"><strong>${p.dias.size}</strong></td><td>${formatearFecha(p.primera)}</td><td>${formatearFecha(p.ultima)}</td></tr>`).join('')
    : `<tr><td colspan="7" class="p-vacio">Sin registros.</td></tr>`;
  const resto = todas.length - l.length;
  $('aMasP').hidden = resto <= 0; $('aMasP').textContent = `Ver ${Math.min(PASO, resto)} más (quedan ${num(resto)})`;
}

function datosMatriz() {
  const d = $('aDesde').value, h = $('aHasta').value;
  const dias = diasEntre(d, h);
  const personas = porPersona().sort((a, b) => (a.contratista || '').localeCompare(b.contratista || '', 'es') || a.nombre.localeCompare(b.nombre, 'es'));
  const marca = new Set(v.filtradas.map(a => `${a.rutK}|${a.fecha}`));
  return { dias, personas, marca };
}

function renderMatriz() {
  const d = $('aDesde').value, h = $('aHasta').value;
  if (diasEntre(d, h).length > MAX_MATRIZ) {
    $('aMatriz').innerHTML = `<tbody><tr><td class="p-vacio">La matriz se arma para un mes: elige un rango de hasta ${MAX_MATRIZ} días (por ejemplo "Este mes" o "Mes anterior").</td></tr></tbody>`;
    return;
  }
  const { dias, personas, marca } = datosMatriz();
  if (!personas.length) { $('aMatriz').innerHTML = '<tbody><tr><td class="p-vacio">Sin registros.</td></tr></tbody>'; return; }
  const finde = (f) => [0, 6].includes(new Date(`${f}T12:00:00`).getDay());
  $('aMatriz').innerHTML = `<thead><tr><th class="fijo">Nombre</th><th>RUT</th><th>Contratista</th>
      ${dias.map(f => `<th class="num dia ${finde(f) ? 'finde' : ''}" title="${diaSemana(f)} ${formatearFecha(f)}">${f.slice(8)}<br><small>${diaSemana(f).slice(0, 2)}</small></th>`).join('')}
      <th class="num">Total</th></tr></thead>
    <tbody>${personas.map(p => {
      let n = 0;
      const celdas = dias.map(f => { const si = marca.has(`${p.rutK}|${f}`); if (si) n++; return `<td class="dia ${si ? 'si' : ''} ${finde(f) ? 'finde' : ''}">${si ? '✓' : ''}</td>`; }).join('');
      return `<tr><td class="fijo"><button type="button" class="link" data-ficha="${escapeHtml(p.rutK)}">${escapeHtml(p.nombre)}</button></td><td class="num">${escapeHtml(p.rut)}</td>
        <td>${escapeHtml(p.contratista || '—')}</td>${celdas}<td class="num"><strong>${n}</strong></td></tr>`;
    }).join('')}</tbody>
    <tfoot><tr><td class="fijo">Presentes por día</td><td></td><td></td>${dias.map(f => `<td class="num">${personas.filter(p => marca.has(`${p.rutK}|${f}`)).length || ''}</td>`).join('')}<td></td></tr></tfoot>`;
}

function verDetalle(i) {
  const a = v.filtradas[i]; if (!a) return;
  const fila = (t, x) => `<div class="det-fila"><dt>${t}</dt><dd>${escapeHtml(x ?? '—')}</dd></div>`;
  $('detalle').innerHTML = `<h2>Detalle de asistencia</h2><dl class="det">
    <div class="det-grupo">${fila('Persona', a.nombre)}${fila('RUT', a.rut)}${fila('ID en el teléfono', a.trabajadorId)}</div>
    <div class="det-grupo">${fila('Empresa', nombreEmpresa(a.empresaId))}${fila('Contratista', a.contratista)}${fila('Método', METODOS[a.metodo] || a.metodo)}</div>
    ${a.contratistaCorregidoEn ? `<div class="det-grupo">${fila('Contratista original', a.contratistaOriginal || 'Sin contratista')}${fila('Corregido por', a.contratistaCorregidoPorNombre)}${fila('Cuándo', new Date(a.contratistaCorregidoEn).toLocaleString('es-CL'))}${fila('Motivo de la corrección', a.contratistaMotivo)}</div>` : ''}
    <div class="det-grupo">${fila('Fecha', formatearFecha(a.fecha))}${fila('Hora', a.hora)}${fila('Hora con zona', a.timestamp)}</div>
    <div class="det-grupo">${fila('Registrado por', a.registradoPorNombre)}${fila('Correo', a.registradoPorEmail)}${fila('Dispositivo', a.dispositivoId)}
      ${fila('Marcado sin conexión', a.creadoSinConexion ? 'Sí' : 'No')}${fila('Recibido en Azure', a.recibidoEnUtc ? new Date(a.recibidoEnUtc).toLocaleString('es-CL') : '—')}</div>
    ${a.alertaQr ? `<div class="det-grupo det-alerta">${fila('⚠ Revisar (QR)', a.alertaQr.split('|').map(x => ALERTAS_QR[x] || x).join(' · '))}</div>` : ''}
    <div class="det-grupo">${fila('ID asistencia', a.id)}</div>
    ${a.anulada ? `<div class="det-grupo">${fila('Estado', 'ANULADA')}${fila('Motivo', a.anuladaMotivo)}${fila('Anulada por', a.anuladaPorNombre)}${fila('Cuándo', a.anuladaEn ? new Date(a.anuladaEn).toLocaleString('es-CL') : '—')}</div>` : ''}</dl>
    ${!a.anulada && e.puedeEditar ? `<p><button type="button" class="btn-sec" data-acorregir="${i}">Corregir contratista…</button></p>` : ''}
    ${!a.anulada ? (e.puedeEditar
      ? `<form class="f-anular" data-anular="${i}"><label>Anular esta asistencia (no se borra: queda registrada como anulada con el motivo)
          <input name="motivo" maxlength="300" required placeholder="Ej: se marcó a otra persona por error"></label>
          <button class="btn-sec btn-peligro" type="submit">Anular asistencia</button></form>`
      : `<p class="nota">${escapeHtml(SIN_SESION)}</p>`) : ''}`;
  $('dlgDetalle').showModal();
}

async function onAnular(ev) {
  const f = ev.target.closest('[data-anular]'); if (!f) return;
  ev.preventDefault();
  if (!exigirEdicion()) return;
  const a = v.filtradas[Number(f.dataset.anular)]; const motivo = f.motivo.value.trim();
  if (!a || !motivo) return;
  if (!confirm(`¿Anular la asistencia de ${a.nombre} del ${formatearFecha(a.fecha)}?\nQuedará registrada como anulada con el motivo y quién la anuló.`)) return;
  try {
    await fuente.anular({ empresaId: a.empresaId, fecha: a.fecha, rutK: a.rutK, motivo });
    aviso('Asistencia anulada.');
    $('dlgDetalle').close();
    e.cacheAsis.clear();
    await cargar();
  } catch (err) { aviso(err.message, 'error'); }
}

function exportar(formato) {
  if (!v.filtradas.length) { aviso('No hay datos para exportar con estos filtros.', 'error'); return; }
  const d = $('aDesde').value, h = $('aHasta').value;
  const base = `asistencia_${e.empresa.toLowerCase()}_${d}_${h}`;
  let hojas;
  if (v.vista === 'contratista') {
    const { dias, filas } = porContratista();
    hojas = [{ nombre: 'Por contratista', filas: [['Contratista', ...dias.map(formatearFecha), 'Días-hombre', 'Promedio diario'],
      ...filas.map(c => [c.nombre, ...dias.map(f => c.dias.get(f)?.size || 0), c.total, Math.round(c.promedio * 10) / 10])] }];
  } else if (v.vista === 'persona') {
    hojas = [{ nombre: 'Por persona', filas: [['Nombre', 'RUT', 'Contratista', 'Empresas', 'Días presente', 'Primera', 'Última'],
      ...porPersona().map(p => [p.nombre, p.rut, p.contratista, [...p.empresas].map(nombreEmpresa).join(', '), p.dias.size, formatearFecha(p.primera), formatearFecha(p.ultima)])] }];
  } else if (v.vista === 'matriz') {
    if (diasEntre(d, h).length > MAX_MATRIZ) { aviso(`La matriz se exporta para rangos de hasta ${MAX_MATRIZ} días.`, 'error'); return; }
    const { dias, personas, marca } = datosMatriz();
    hojas = [{ nombre: `Matriz ${d.slice(0, 7)}`, centrar: dias.map((_, i) => i + 3), anchos: [32, 13, 28, ...dias.map(() => 4), 7],
      filas: [['Nombre', 'RUT', 'Contratista', ...dias.map(f => f.slice(8)), 'Total'],
        ...personas.map(p => { const fila = dias.map(f => marca.has(`${p.rutK}|${f}`) ? '✓' : ''); return [p.nombre, p.rut, p.contratista, ...fila, fila.filter(Boolean).length]; })] }];
  } else {
    hojas = [{ nombre: 'Asistencia', filas: [['Empresa', 'Fecha', 'Hora', 'Nombre', 'RUT', 'Contratista', 'Método', 'Registrado por', 'Correo', 'Sin conexión', 'Contratista original (si se corrigió)', 'ID asistencia'],
      ...v.filtradas.map(a => [nombreEmpresa(a.empresaId), formatearFecha(a.fecha), a.hora, a.nombre, a.rut, a.contratista, METODOS[a.metodo] || a.metodo,
        a.registradoPorNombre, a.registradoPorEmail || '', a.creadoSinConexion ? 'Sí' : 'No', a.contratistaCorregidoEn ? (a.contratistaOriginal || 'Sin contratista') : '', a.id])] }];
  }
  const nombre = `${base}_${v.vista}`;
  if (formato === 'xlsx') descargarXlsx(`${nombre}.xlsx`, hojas);
  else descargarCsv(`${nombre}.csv`, hojas[0].filas);
}
