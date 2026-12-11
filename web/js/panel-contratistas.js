// panel-contratistas.js — Módulo Contratistas: ficha, documentos con vencimiento, dotación, días-hombre y reportes.
import {
  $, e, fuente, nav, aviso, exigirEdicion, conServidor, SIN_SESION, revisarRut, num, escapeHtml, formatearFecha, fechaLocal,
  diaSemana, fechaCorta, nombreMes, nombreEmpresa, colorEmpresa, rango, diasEntre, asistencias, docsDeContratista, estadoVencimiento,
  TIPOS_DOC_CONT, normalizar, nuevoId, cargarMaestros, empresasDe, ESTADOS, METODOS,
} from './panel-base.js';
import { columnas } from './panel-graficos.js';
import { descargarXlsx, descargarCsv } from './xlsx.js';
import { verDocumento } from './panel-personas.js';
import { abrirCredenciales } from './panel-credenciales.js';

const v = { hoy: [], id: null, ficha: null, stats: null };

export function iniciarContratistas() {
  $('cBuscar').addEventListener('input', renderListaContratistas);
  $('cFiltro').addEventListener('change', renderListaContratistas);
  $('cXlsx').addEventListener('click', exportarLista);
  $('fichaContratista').addEventListener('click', onClick);
  $('fichaContratista').addEventListener('submit', onSubmit);
  $('fichaContratista').addEventListener('change', (ev) => {
    if (ev.target.matches('#cfDesde, #cfHasta')) { marcar(null); renderStats(); }
  });
}

export function filtrarContratistas({ filtro } = {}) { $('cBuscar').value = ''; $('cFiltro').value = filtro === 'sinRut' ? 'sinRut' : ''; renderListaContratistas(); }

const dotacion = (id) => e.personas.filter(p => p.contratistaId === id && p.estado === 'ACTIVO').length;
function docsEstado(id) {
  const d = docsDeContratista(id), s = d.map(x => estadoVencimiento(x.vence));
  return { n: d.length, vencidos: s.filter(x => x === 'vencido').length, porVencer: s.filter(x => x === 'porVencer').length };
}

export async function prepararContratistas() {
  try { v.hoy = await asistencias(fechaLocal(), fechaLocal()); } catch { v.hoy = []; }
  renderListaContratistas();
}

function lista() {
  const q = normalizar($('cBuscar').value.trim()), f = $('cFiltro').value;
  return [...e.contratistas.values()].filter(c => (!q || normalizar(c.nombre).includes(q) || normalizar(c.rut || '').replace(/\./g, '').includes(q.replace(/\./g, ''))) &&
    (!f || (f === 'sinRut' ? !c.rut : f === 'vencidos' ? (docsEstado(c.id).vencidos + docsEstado(c.id).porVencer) > 0 : f === 'inactivos' ? c.activo === false : true)))
    .sort((a, b) => a.nombre.localeCompare(b.nombre, 'es'));
}

function renderListaContratistas() {
  const presentesHoy = new Map();
  for (const a of v.hoy) presentesHoy.set(a.contratistaId, (presentesHoy.get(a.contratistaId) || new Set()).add(a.rutK));
  const l = lista();
  $('cResumen').innerHTML = `<strong>${num(l.length)}</strong> ${l.length === 1 ? 'contratista' : 'contratistas'} · ${num(v.hoy.length ? new Set(v.hoy.map(a => a.rutK)).size : 0)} personas presentes hoy`;
  $('cTabla').innerHTML = l.length ? l.map(c => {
    const d = docsEstado(c.id);
    return `<tr class="${c.activo === false ? 'tenue-fila' : ''}"><td><button type="button" class="link" data-cficha="${escapeHtml(c.id)}">${escapeHtml(c.nombre)}</button>${c.activo === false ? ' <span class="tenue">(inactivo)</span>' : ''}</td>
      <td class="num">${c.rut ? escapeHtml(c.rut) : '<span class="chip-falta">Sin RUT</span>'}</td>
      <td>${empresasDe(c).map(x => `<span class="badge-empresa" style="--c:${escapeHtml(colorEmpresa(x))}">${escapeHtml(nombreEmpresa(x))}</span>`).join(' ')}</td>
      <td class="num">${num(dotacion(c.id))}</td><td class="num"><strong>${num(presentesHoy.get(c.id)?.size || 0)}</strong></td>
      <td>${d.n}${d.vencidos ? ' <span class="chip-venc vencido">Vencido</span>' : d.porVencer ? ' <span class="chip-venc porVencer">Por vencer</span>' : ''}</td>
      <td>${escapeHtml([c.contactoNombre, c.contactoTelefono].filter(Boolean).join(' · ') || '—')}</td></tr>`;
  }).join('') : '<tr><td colspan="7" class="p-vacio">Sin contratistas para estos filtros.</td></tr>';
}

function exportarLista() {
  descargarXlsx(`contratistas_${e.empresa.toLowerCase()}_${fechaLocal()}.xlsx`, [{ nombre: 'Contratistas', filas: [
    ['Razón social', 'RUT', 'Empresas', 'Activo', 'Dotación actual', 'Contacto', 'Teléfono', 'Correo', 'Documentos', 'Vencidos'],
    ...lista().map(c => [c.nombre, c.rut || '', empresasDe(c).map(nombreEmpresa).join(', '), c.activo === false ? 'No' : 'Sí', dotacion(c.id),
      c.contactoNombre || '', c.contactoTelefono || '', c.contactoCorreo || '', docsEstado(c.id).n, docsEstado(c.id).vencidos])] }]);
}

/* ---------------- Ficha ---------------- */
export async function abrirContratista(id) {
  v.id = id;
  const c = e.contratistas.get(id);
  if (!c) { aviso('Ese contratista no está habilitado en la empresa elegida.', 'error'); return; }
  $('fichaContratista').innerHTML = '<p class="p-cargando">Cargando…</p>';
  if (!$('dlgContratista').open) $('dlgContratista').showModal();
  try { v.ficha = await fuente.fichaContratista(id); } catch (err) { v.ficha = { historial: [], documentos: [] }; aviso(err.message, 'error'); }
  renderFicha();
}

function marcar(tipo) { document.querySelectorAll('[data-crango]').forEach(b => b.setAttribute('aria-pressed', String(b.dataset.crango === tipo))); }

function renderFicha() {
  const c = e.contratistas.get(v.id), editable = e.puedeEditar;
  const [d, h] = rango('mes');
  const docs = v.ficha.documentos;
  const personas = e.personas.filter(p => p.contratistaId === v.id && p.estado !== 'FUSIONADA');
  $('fichaContratista').innerHTML = `
    <header class="f-cab"><div><h2>${escapeHtml(c.nombre)}</h2>
      <p class="f-sub">${c.rut ? `RUT <span class="num">${escapeHtml(c.rut)}</span>` : '<span class="chip-falta">Sin RUT</span>'} ·
        ${empresasDe(c).map(x => `<span class="badge-empresa" style="--c:${escapeHtml(colorEmpresa(x))}">${escapeHtml(nombreEmpresa(x))}</span>`).join(' ')}
        · Dotación actual: <strong>${num(dotacion(c.id))}</strong> ${c.activo === false ? '· <span class="chip-estado inactivo">Inactivo</span>' : ''}</p></div>
      <div class="f-botones-izq"><button type="button" class="btn-sec" data-ccred title="Credenciales con QR para el Modo Bus">🪪 Credenciales (${num(personas.filter(p => p.estado === 'ACTIVO').length)})</button>
      <button type="button" class="btn-sec" data-cerrar>Cerrar</button></div></header>

    <section class="f-sec"><h3>Asistencia y días-hombre</h3>
      <div class="p-filtros p-filtros-int">
        <div class="p-rapidos" role="group" aria-label="Período">
          <button type="button" data-crango="semana">Esta semana</button><button type="button" data-crango="mes" aria-pressed="true">Este mes</button>
          <button type="button" data-crango="mesAnterior">Mes anterior</button></div>
        <label>Desde <input id="cfDesde" type="date" value="${d}" max="${fechaLocal()}"></label>
        <label>Hasta <input id="cfHasta" type="date" value="${h}" max="${fechaLocal()}"></label>
        <span class="p-sep"></span>
        <button type="button" class="btn-sec" data-crep="xlsx">Reporte Excel</button>
        <button type="button" class="btn-sec" data-crep="csv">CSV</button>
        <button type="button" class="btn-sec" data-crep="pdf">PDF / imprimir</button>
      </div>
      <div id="cfStats"><p class="p-cargando">Calculando…</p></div>
    </section>

    <div class="f-cols">
      <section class="f-sec"><h3>Datos del contratista</h3>
        <form id="cfDatos" class="f-form">
          <label>Razón social <input name="nombre" required maxlength="200" value="${escapeHtml(c.nombre)}"></label>
          <label>RUT <input name="rut" maxlength="12" value="${escapeHtml(c.rut || '')}" placeholder="76.123.456-7"></label>
          <label>Contacto <input name="contactoNombre" maxlength="120" value="${escapeHtml(c.contactoNombre || '')}"></label>
          <label>Teléfono <input name="contactoTelefono" maxlength="40" value="${escapeHtml(c.contactoTelefono || '')}" inputmode="tel"></label>
          <label>Correo <input name="contactoCorreo" maxlength="120" type="email" value="${escapeHtml(c.contactoCorreo || '')}"></label>
          <fieldset class="f-check"><legend>Opera en</legend>${e.empresas.map(x => `<label><input type="checkbox" name="empresas" value="${escapeHtml(x.id)}" ${empresasDe(c).includes(x.id) ? 'checked' : ''}> ${escapeHtml(x.nombre)}</label>`).join('')}</fieldset>
          <label class="f-check"><input type="checkbox" name="activo" ${c.activo === false ? '' : 'checked'}> Activo</label>
          <button class="btn-grande" type="submit" ${editable ? '' : 'disabled'}>Guardar datos</button>
          ${editable ? '' : `<p class="nota">${SIN_SESION}</p>`}
        </form></section>
      <section class="f-sec"><h3>Documentos</h3>
        ${docs.length ? `<table class="p-tabla"><thead><tr><th>Documento</th><th>Vence</th><th></th></tr></thead><tbody>${docs.map(x => {
          const ev = estadoVencimiento(x.vence);
          return `<tr><td>${escapeHtml(TIPOS_DOC_CONT[x.tipo] || x.tipo)}<br><span class="nota">${escapeHtml(x.nombreArchivo || '')}${x.tomadoEn ? ` · ${new Date(x.tomadoEn).toLocaleDateString('es-CL')}` : ''}</span></td>
            <td>${editable ? `<form class="f-venc" data-venc="${escapeHtml(x.id)}" data-pk="${escapeHtml(x.trabajadorId)}"><input type="date" name="vence" value="${escapeHtml(x.vence || '')}" aria-label="Vencimiento"><button class="btn-sec" type="submit">Guardar</button></form>` : escapeHtml(x.vence ? formatearFecha(x.vence) : '—')}
              ${ev === 'vencido' ? '<span class="chip-venc vencido">Vencido</span>' : ev === 'porVencer' ? '<span class="chip-venc porVencer">Por vencer</span>' : ''}</td>
            <td><button type="button" class="link" data-cverdoc="${escapeHtml(x.id)}">Ver</button></td></tr>`;
        }).join('')}</tbody></table>` : '<p class="nota">Sin documentos.</p>'}
        <form id="cfDoc" class="f-form f-doc">
          <label>Tipo <select name="tipo">${Object.entries(TIPOS_DOC_CONT).map(([k, n]) => `<option value="${k}">${n}</option>`).join('')}</select></label>
          <label>Vence <input type="date" name="vence"></label>
          <label>Archivo (PDF o JPG, máx. 10 MB) <input type="file" name="archivo" accept="application/pdf,image/jpeg" required></label>
          <button class="btn-grande" type="submit" ${editable ? '' : 'disabled'}>Subir documento</button>
        </form>
        <h3>Historial</h3>
        ${v.ficha.historial.length ? `<ul class="f-hist">${v.ficha.historial.map(x => `<li><span class="f-hist-f">${new Date(x.fecha).toLocaleString('es-CL', { dateStyle: 'short', timeStyle: 'short' })}</span>
          <span>${x.tipo === 'FICHA' ? 'Datos actualizados' + cambios(x.antes, x.despues) : x.tipo === 'DOCUMENTO' ? `Documento subido: ${escapeHtml(TIPOS_DOC_CONT[x.despues?.tipo] || '')}` : x.tipo === 'VENCIMIENTO' ? 'Vencimiento de documento actualizado' : escapeHtml(x.tipo)}
          ${x.porNombre ? ` <span class="nota">(${escapeHtml(x.porNombre)})</span>` : ''}</span></li>`).join('')}</ul>` : '<p class="nota">Sin cambios registrados.</p>'}
      </section>
    </div>

    <section class="f-sec"><h3>Personas asociadas (${num(personas.length)})</h3>
      <div class="p-tabla-wrap f-scroll"><table class="p-tabla"><thead><tr><th>Nombre</th><th>RUT</th><th>Estado</th><th class="num">Días en el período</th></tr></thead>
      <tbody id="cfPersonas">${personas.map(p => `<tr><td><button type="button" class="link" data-ficha="${escapeHtml(p.rutK)}">${escapeHtml(p.nombre)}</button></td>
        <td class="num">${escapeHtml(p.rut)}</td><td>${ESTADOS[p.estado]}</td><td class="num" data-dias="${escapeHtml(p.rutK)}">…</td></tr>`).join('') || '<tr><td colspan="4" class="p-vacio">Sin personas asociadas.</td></tr>'}</tbody></table></div>
    </section>`;
  renderStats();
}

function cambios(a, d) {
  if (!a || !d) return '';
  const etq = { nombre: 'razón social', rut: 'RUT', contactoNombre: 'contacto', contactoTelefono: 'teléfono', contactoCorreo: 'correo', empresas: 'empresas', activo: 'activo' };
  const l = Object.keys(etq).filter(k => JSON.stringify(a[k]) !== JSON.stringify(d[k])).map(k => etq[k]);
  return l.length ? `: ${l.join(', ')}` : '';
}

async function calcular(desde, hasta) {
  const marcas = (await asistencias(desde, hasta)).filter(a => a.contratistaId === v.id);
  const porDia = new Map();
  for (const a of marcas) porDia.set(a.fecha, (porDia.get(a.fecha) || new Set()).add(`${a.empresaId}|${a.rutK}`));
  const dias = diasEntre(desde, hasta);
  const conMarca = dias.filter(f => porDia.get(f)?.size);
  const diasHombre = [...porDia.values()].reduce((s, x) => s + x.size, 0);
  const porPersona = new Map();
  for (const a of marcas) {
    if (!porPersona.has(a.rutK)) porPersona.set(a.rutK, { rutK: a.rutK, rut: a.rut, nombre: a.nombre, dias: new Set() });
    porPersona.get(a.rutK).dias.add(`${a.empresaId}|${a.fecha}`);
  }
  const maxDia = conMarca.reduce((m, f) => (porDia.get(f).size > (m ? porDia.get(m).size : 0) ? f : m), null);
  const porMes = new Map();
  for (const [f, s] of porDia) porMes.set(f.slice(0, 7), (porMes.get(f.slice(0, 7)) || 0) + s.size);
  return { desde, hasta, marcas, porDia, dias, conMarca, diasHombre, porPersona, maxDia, porMes,
    promedio: conMarca.length ? diasHombre / conMarca.length : 0 };
}

async function renderStats() {
  const desde = $('cfDesde').value, hasta = $('cfHasta').value;
  if (!desde || !hasta || desde > hasta) { $('cfStats').innerHTML = '<p class="p-error-inline">Revisa el rango de fechas.</p>'; return; }
  $('cfStats').innerHTML = '<p class="p-cargando">Calculando…</p>';
  try { v.stats = await calcular(desde, hasta); } catch (err) { $('cfStats').innerHTML = `<p class="p-error-inline">${escapeHtml(err.message)}</p>`; return; }
  const s = v.stats;
  $('cfStats').innerHTML = `
    <div class="kpis kpis-4">
      <div class="kpi principal"><span class="kpi-t">Días-hombre</span><strong class="kpi-v">${num(s.diasHombre)}</strong><span class="kpi-d">${formatearFecha(desde)} al ${formatearFecha(hasta)}</span></div>
      <div class="kpi"><span class="kpi-t">Dotación promedio</span><strong class="kpi-v">${s.promedio.toFixed(1).replace('.', ',')}</strong><span class="kpi-d">personas por día con asistencia</span></div>
      <div class="kpi"><span class="kpi-t">Días con asistencia</span><strong class="kpi-v">${num(s.conMarca.length)}</strong><span class="kpi-d">de ${num(s.dias.length)} días del período</span></div>
      <div class="kpi"><span class="kpi-t">Personas distintas</span><strong class="kpi-v">${num(s.porPersona.size)}</strong><span class="kpi-d">${s.maxDia ? `máximo ${num(s.porDia.get(s.maxDia).size)} el ${fechaCorta(s.maxDia)}` : 'sin asistencia'}</span></div>
    </div>
    <div class="g-card"><h4>Presentes por día</h4>${columnas(s.dias.map(f => ({ etiqueta: fechaCorta(f), valor: s.porDia.get(f)?.size || 0,
      tip: `<strong>${diaSemana(f)} ${formatearFecha(f)}</strong><br>${num(s.porDia.get(f)?.size || 0)} presentes` })), { vacio: 'Sin asistencia en el período.' })}</div>
    ${s.porMes.size > 1 ? `<table class="p-tabla"><thead><tr><th>Mes</th><th class="num">Días-hombre</th></tr></thead><tbody>${[...s.porMes].sort().map(([m, n]) => `<tr><td>${nombreMes(m)}</td><td class="num">${num(n)}</td></tr>`).join('')}</tbody></table>` : ''}`;
  document.querySelectorAll('[data-dias]').forEach(td => { td.textContent = s.porPersona.get(td.dataset.dias)?.dias.size || 0; });
}

async function onClick(ev) {
  const r = ev.target.closest('[data-crango]');
  if (r) { const [d, h] = rango(r.dataset.crango); $('cfDesde').value = d; $('cfHasta').value = h; marcar(r.dataset.crango); return renderStats(); }
  if (ev.target.closest('[data-ccred]')) {
    const c = e.contratistas.get(v.id);
    abrirCredenciales(e.personas.filter(p => p.contratistaId === v.id && p.estado === 'ACTIVO'), `Contratista ${c?.nombre || ''}`);
    return;
  }
  const rep = ev.target.closest('[data-crep]');
  if (rep) return reporte(rep.dataset.crep);
  const doc = ev.target.closest('[data-cverdoc]');
  if (doc) return verDocumento(v.ficha.documentos.find(d => d.id === doc.dataset.cverdoc));
}

async function onSubmit(ev) {
  ev.preventDefault();
  if (!exigirEdicion()) return;
  const f = ev.target;
  try {
    if (f.id === 'cfDatos') {
      const rut = f.rut.value.trim();
      if (rut && !revisarRut(rut).ok) { aviso('El RUT del contratista no es válido.', 'error'); f.rut.focus(); return; }
      const empresas = [...f.querySelectorAll('[name="empresas"]:checked')].map(x => x.value);
      if (!empresas.length) { aviso('Marca al menos una empresa.', 'error'); return; }
      await fuente.guardarContratista(v.id, { nombre: f.nombre.value.trim(), rut: rut ? revisarRut(rut).rut : '', contactoNombre: f.contactoNombre.value.trim(),
        contactoTelefono: f.contactoTelefono.value.trim(), contactoCorreo: f.contactoCorreo.value.trim(), empresas, activo: f.activo.checked });
      aviso('Datos del contratista guardados.');
    } else if (f.id === 'cfDoc') {
      const archivo = f.archivo.files[0];
      if (!archivo) return;
      if (!['application/pdf', 'image/jpeg'].includes(archivo.type)) { aviso('El archivo debe ser PDF o JPG.', 'error'); return; }
      if (archivo.size > 10 * 1024 * 1024) { aviso('El archivo pesa más de 10 MB.', 'error'); return; }
      await fuente.subirDocContratista(v.id, { id: nuevoId(), tipo: f.tipo.value, vence: f.vence.value || '', nombreArchivo: archivo.name }, archivo);
      aviso('Documento subido.');
    } else if (f.dataset.venc) {
      await fuente.vencimiento(f.dataset.pk, f.dataset.venc, f.vence.value);
      aviso('Vencimiento guardado.');
    } else return;
    await cargarMaestros();
    window.dispatchEvent(new CustomEvent('panel:datos'));
    if (e.contratistas.has(v.id)) await abrirContratista(v.id); else $('dlgContratista').close();
  } catch (err) { aviso(err.message, 'error'); }
}

/* ---------------- Reportes ---------------- */
function reporte(formato) {
  const s = v.stats, c = e.contratistas.get(v.id);
  if (!s) return;
  const base = `contratista_${normalizar(c.nombre).replace(/[^a-z0-9]+/g, '_').slice(0, 40)}_${s.desde}_${s.hasta}`;
  const personas = [...s.porPersona.values()].sort((a, b) => a.nombre.localeCompare(b.nombre, 'es'));
  const resumen = [['Campo', 'Valor'], ['Contratista', c.nombre], ['RUT', c.rut || ''], ['Empresa', e.empresa === 'TODAS' ? 'Todas' : nombreEmpresa(e.empresa)],
    ['Período', `${formatearFecha(s.desde)} al ${formatearFecha(s.hasta)}`], ['Días-hombre', s.diasHombre], ['Dotación promedio por día con asistencia', Math.round(s.promedio * 10) / 10],
    ['Días con asistencia', s.conMarca.length], ['Personas distintas', s.porPersona.size], ['Generado', new Date().toLocaleString('es-CL')]];
  const porDia = [['Fecha', 'Día', 'Presentes'], ...s.dias.map(f => [formatearFecha(f), diaSemana(f), s.porDia.get(f)?.size || 0])];
  const matriz = [['Nombre', 'RUT', ...s.dias.map(f => f.slice(8)), 'Total'], ...personas.map(p => {
    const fila = s.dias.map(f => [...p.dias].some(x => x.endsWith(`|${f}`)) ? '✓' : ''); return [p.nombre, p.rut, ...fila, p.dias.size]; })];
  if (formato === 'xlsx') {
    descargarXlsx(`${base}.xlsx`, [
      { nombre: 'Resumen', filas: resumen, anchos: [40, 40] },
      { nombre: 'Por día', filas: porDia },
      { nombre: 'Personas x día', filas: matriz, centrar: s.dias.map((_, i) => i + 2), anchos: [32, 13, ...s.dias.map(() => 4), 7] },
      { nombre: 'Marcas', filas: [['Fecha', 'Hora', 'Nombre', 'RUT', 'Empresa', 'Método', 'Registrado por'],
        ...s.marcas.sort((a, b) => (a.fecha + a.hora).localeCompare(b.fecha + b.hora)).map(a => [formatearFecha(a.fecha), a.hora, a.nombre, a.rut, nombreEmpresa(a.empresaId), METODOS[a.metodo] || a.metodo, a.registradoPorNombre])] },
    ]);
  } else if (formato === 'csv') {
    descargarCsv(`${base}.csv`, matriz);
  } else {
    $('reporte').innerHTML = `<h1>${escapeHtml(c.nombre)}</h1><p>${c.rut ? `RUT ${escapeHtml(c.rut)} · ` : ''}${escapeHtml(e.empresa === 'TODAS' ? 'Todas las empresas' : nombreEmpresa(e.empresa))} · Período ${formatearFecha(s.desde)} al ${formatearFecha(s.hasta)}</p>
      <table class="r-res">${resumen.slice(5, 9).map(([k, x]) => `<tr><th>${escapeHtml(k)}</th><td>${escapeHtml(x)}</td></tr>`).join('')}</table>
      <table class="r-mat"><thead><tr>${matriz[0].map(x => `<th>${escapeHtml(x)}</th>`).join('')}</tr></thead>
      <tbody>${matriz.slice(1).map(f => `<tr>${f.map(x => `<td>${escapeHtml(x)}</td>`).join('')}</tr>`).join('')}</tbody>
      <tfoot><tr><td>Presentes por día</td><td></td>${s.dias.map(f => `<td>${s.porDia.get(f)?.size || ''}</td>`).join('')}<td>${s.diasHombre}</td></tr></tfoot></table>
      <p class="r-pie">Generado el ${new Date().toLocaleString('es-CL')} desde el panel de asistencia. Días-hombre: cada persona presente un día cuenta 1.</p>`;
    document.body.classList.add('imprimiendo');
    const fin = () => { document.body.classList.remove('imprimiendo'); window.removeEventListener('afterprint', fin); };
    window.addEventListener('afterprint', fin);
    window.print();
    setTimeout(fin, 1000);
  }
}
