// panel-personas.js — Módulo Personas: buscador, ficha 360°, estados, duplicados/fusión e importación masiva.
import {
  $, e, TODAS, PASO, fuente, nav, aviso, exigirEdicion, conServidor, SIN_SESION, revisarRut, rutClave, num, escapeHtml,
  formatearFecha, fechaLocal, sumarDias, diaSemana, nombreMes, nombreEmpresa, colorEmpresa, nombreContratista, docsDePersona,
  estadoVencimiento, gruposDuplicados, ESTADOS, normalizar, nuevoId, EMPRESA_POR_DEFECTO, cargarMaestros, empresasDe,
} from './panel-base.js';
import { calendario } from './panel-graficos.js';
import { crearIndice, buscar } from './search.js';
import { faltantes, nombreTipo } from './documentos.js';
import { descargarXlsx, descargarCsv } from './xlsx.js';
import { abrirCredenciales, imprimirCredencialDe, reemitirCredencialDe, codigoLegible } from './panel-credenciales.js';

const v = { vista: 'lista', limite: PASO, indice: [], filtroDocs: '', ficha: null, importar: [] };

export function iniciarPersonas() {
  $('pBuscar').addEventListener('input', () => { v.limite = PASO; renderLista(); });
  ['pEstado', 'pCont', 'pDocs'].forEach(id => $(id).addEventListener('change', () => { v.limite = PASO; renderLista(); }));
  $('pMas').addEventListener('click', () => { v.limite += PASO; renderLista(); });
  document.querySelectorAll('[data-pvista]').forEach(b => b.addEventListener('click', () => mostrarVista(b.dataset.pvista)));
  $('pXlsx').addEventListener('click', exportarLista);
  $('pCred').addEventListener('click', () => {
    const cont = $('pCont').value, q = $('pBuscar').value.trim();
    const lista = filtradas().filter(p => p.estado === 'ACTIVO' || p.estado === 'INACTIVO');
    abrirCredenciales(lista, cont ? `Contratista ${nombreContratista(cont)}` : q ? `Búsqueda «${q}»` : 'Personas de la lista (activas e inactivas)');
  });
  $('dupLista').addEventListener('click', onDuplicados);
  $('impArchivo').addEventListener('change', leerArchivo);
  $('impPlantilla').addEventListener('click', () => descargarCsv('plantilla_personas.csv', [['rut', 'nombre', 'contratista', 'empresa'], ['12.345.678-5', 'Juan Pérez González', 'Temporeros Unidos SpA', 'Santa Ana']]));
  $('impConfirmar').addEventListener('click', importar);
  $('fichaPersona').addEventListener('click', onFicha);
  $('fichaPersona').addEventListener('submit', onFichaSubmit);
}

function mostrarVista(vista) {
  v.vista = vista;
  document.querySelectorAll('[data-pvista]').forEach(o => o.setAttribute('aria-selected', String(o.dataset.pvista === vista)));
  document.querySelectorAll('.p-pvista').forEach(s => { s.hidden = s.id !== `pv-${vista}`; });
  if (vista === 'duplicados') renderDuplicados();
}

/** Desde las alertas del inicio. */
export function filtrarPersonas({ filtro } = {}) {
  $('pBuscar').value = ''; $('pCont').value = ''; $('pEstado').value = ''; $('pDocs').value = '';
  if (filtro === 'duplicados') return mostrarVista('duplicados');
  if (filtro === 'faltan') $('pDocs').value = 'faltan';
  if (filtro === 'vencidos') $('pDocs').value = 'vencidos';
  if (filtro === 'bloqueados') $('pEstado').value = 'BLOQUEADO';
  mostrarVista('lista'); renderLista();
}

export function prepararPersonas() {
  v.indice = crearIndice(e.personas, e.contratistas);
  const sel = $('pCont'), actual = sel.value;
  sel.innerHTML = '<option value="">Todos</option>' + [...e.contratistas.values()].sort((a, b) => a.nombre.localeCompare(b.nombre, 'es'))
    .map(c => `<option value="${escapeHtml(c.id)}">${escapeHtml(c.nombre)}</option>`).join('');
  sel.value = e.contratistas.has(actual) ? actual : '';
  const n = gruposDuplicados().length;
  $('pDupN').textContent = n ? ` (${n})` : '';
  renderLista();
  if (v.vista === 'duplicados') renderDuplicados();
}

const chipEstado = (p) => `<span class="chip-estado ${p.estado.toLowerCase()}" ${p.motivoEstado ? `title="${escapeHtml(p.motivoEstado)}"` : ''}>${ESTADOS[p.estado] || p.estado}</span>`;

function estadoDocs(p) {
  const docs = docsDePersona(p);
  const falta = p.origen === 'TERRENO' && faltantes(new Set(docs.map(d => d.tipo))).length > 0;
  const venc = docs.map(d => estadoVencimiento(d.vence)).filter(Boolean);
  return { docs, falta, vencido: venc.includes('vencido'), porVencer: venc.includes('porVencer') };
}

function filtradas() {
  const q = $('pBuscar').value.trim(), est = $('pEstado').value, cont = $('pCont').value, docs = $('pDocs').value;
  const base = q ? buscar(v.indice, q).map(x => x.t) : e.personas;
  return base.filter(p => (est === 'TODAS' ? true : est ? p.estado === est : p.estado !== 'FUSIONADA') && (!cont || p.contratistaId === cont) && (() => {
    if (!docs) return true;
    const s = estadoDocs(p);
    return docs === 'faltan' ? s.falta : (s.vencido || s.porVencer);
  })());
}

function renderLista() {
  const q = $('pBuscar').value.trim();
  const pareceRut = /^[\d.]{7,}-?[\dkK]$/.test(q.replace(/\s/g, ''));
  const r = pareceRut ? revisarRut(q) : null;
  $('pAvisoRut').hidden = !(r && !r.ok);
  $('pAvisoRut').textContent = r && !r.ok ? `Ojo: ${q} no es un RUT válido (${r.error.toLowerCase()}). Revisa los números.` : '';
  const todas = filtradas(), l = todas.slice(0, v.limite);
  $('pResumen').innerHTML = `<strong>${num(todas.length)}</strong> ${todas.length === 1 ? 'persona' : 'personas'} · ${num(e.personas.filter(p => p.estado === 'ACTIVO').length)} activas en ${e.empresa === TODAS ? 'todas las empresas' : escapeHtml(nombreEmpresa(e.empresa))}`;
  $('pTabla').innerHTML = l.length ? l.map(p => {
    const s = estadoDocs(p);
    return `<tr class="${p.estado !== 'ACTIVO' ? 'tenue-fila' : ''}">
      <td><button type="button" class="link" data-ficha="${escapeHtml(p.rutK)}">${escapeHtml(p.nombre)}</button></td>
      <td class="num">${escapeHtml(p.rut)}</td><td>${chipEstado(p)}</td>
      <td>${escapeHtml(nombreContratista(p.contratistaId))}</td>
      <td>${empresasDe(p).map(x => `<span class="badge-empresa" style="--c:${escapeHtml(colorEmpresa(x))}">${escapeHtml(nombreEmpresa(x))}</span>`).join(' ')}</td>
      <td>${s.docs.length} ${s.docs.length === 1 ? 'doc.' : 'docs.'}${s.falta ? ' <span class="chip-falta">Faltan obligatorios</span>' : ''}${s.vencido ? ' <span class="chip-venc vencido">Vencido</span>' : s.porVencer ? ' <span class="chip-venc porVencer">Por vencer</span>' : ''}</td>
      <td>${p.origen === 'TERRENO' ? 'Terreno' : 'Plataforma'}</td></tr>`;
  }).join('') : '<tr><td colspan="7" class="p-vacio">Sin personas para estos filtros.</td></tr>';
  const resto = todas.length - l.length;
  $('pMas').hidden = resto <= 0; $('pMas').textContent = `Ver ${Math.min(PASO, resto)} más (quedan ${num(resto)})`;
}

function exportarLista() {
  const l = filtradas();
  descargarXlsx(`personas_${e.empresa.toLowerCase()}_${fechaLocal()}.xlsx`, [{ nombre: 'Personas', filas: [
    ['Nombre', 'RUT', 'Estado', 'Motivo', 'Contratista', 'Empresas', 'Origen', 'Documentos', 'Faltan obligatorios', 'Documento vencido o por vencer'],
    ...l.map(p => { const s = estadoDocs(p); return [p.nombre, p.rut, ESTADOS[p.estado], p.motivoEstado || '', nombreContratista(p.contratistaId, ''),
      empresasDe(p).map(nombreEmpresa).join(', '), p.origen === 'TERRENO' ? 'Terreno' : 'Plataforma', s.docs.length, s.falta ? 'Sí' : 'No', s.vencido || s.porVencer ? 'Sí' : 'No']; })] }]);
}

/* ---------------- Ficha 360° ---------------- */
export async function abrirFicha(rutK) {
  $('fichaPersona').innerHTML = '<p class="p-cargando">Cargando ficha…</p>';
  if (!$('dlgPersona').open) $('dlgPersona').showModal();
  try {
    v.ficha = await fuente.ficha(rutK);
    renderFicha();
  } catch (err) {
    $('fichaPersona').innerHTML = `<p class="p-error">No se pudo abrir la ficha: ${escapeHtml(err.message)}</p><button type="button" class="btn-sec" data-cerrar>Cerrar</button>`;
  }
}

function renderFicha() {
  const { persona: p, fusionadas, asistencias, historial, documentos } = v.ficha;
  const hoy = fechaLocal();
  const diasUnicos = new Set(asistencias.map(a => a.fecha));
  const primera = asistencias.length ? asistencias[asistencias.length - 1] : null, ultima = asistencias[0] || null;
  const esteMes = new Set(asistencias.filter(a => a.fecha.startsWith(hoy.slice(0, 7))).map(a => a.fecha)).size;

  // Calendario: últimos 6 meses
  const d6 = new Date(`${hoy}T12:00:00`); d6.setMonth(d6.getMonth() - 5); d6.setDate(1);
  const desdeCal = `${d6.getFullYear()}-${String(d6.getMonth() + 1).padStart(2, '0')}-01`;
  const porDia = new Map();
  for (const a of asistencias) {
    const x = porDia.get(a.fecha) || { empresas: new Set(), detalle: [] };
    x.empresas.add(a.empresaId); x.detalle.push(`${escapeHtml(nombreEmpresa(a.empresaId))} ${escapeHtml(a.hora.slice(0, 5))} · ${escapeHtml(a.contratista || '')}`);
    porDia.set(a.fecha, x);
  }
  const valores = new Map([...porDia].map(([f, x]) => [f, { n: x.empresas.size, tip: `<strong>${diaSemana(f)} ${formatearFecha(f)}</strong><br>${x.detalle.join('<br>')}` }]));

  // Días por mes (12 meses)
  const meses = [];
  for (let i = 0; i < 12; i++) { const d = new Date(`${hoy}T12:00:00`); d.setDate(1); d.setMonth(d.getMonth() - i); meses.push(`${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}`); }
  const porMes = (m, emp) => new Set(asistencias.filter(a => a.fecha.startsWith(m) && (!emp || a.empresaId === emp)).map(a => `${a.empresaId}|${a.fecha}`)).size;
  const empresasConDatos = [...new Set(asistencias.map(a => a.empresaId))];

  const editable = e.puedeEditar;
  const docsHtml = documentos.length ? `<table class="p-tabla"><thead><tr><th>Documento</th><th>Tomado</th><th>Vence</th><th></th></tr></thead><tbody>${documentos.map(d => {
    const ev = estadoVencimiento(d.vence);
    return `<tr><td>${escapeHtml(nombreTipo(d.tipo))}</td><td>${d.tomadoEn ? new Date(d.tomadoEn).toLocaleDateString('es-CL') : '—'}${d.tomadoPorNombre ? ` · ${escapeHtml(d.tomadoPorNombre)}` : ''}</td>
      <td>${editable ? `<form class="f-venc" data-venc="${escapeHtml(d.id)}" data-pk="${escapeHtml(d.trabajadorId)}"><input type="date" name="vence" value="${escapeHtml(d.vence || '')}" aria-label="Vencimiento"><button class="btn-sec" type="submit">Guardar</button></form>` : escapeHtml(d.vence ? formatearFecha(d.vence) : '—')}
        ${ev === 'vencido' ? '<span class="chip-venc vencido">Vencido</span>' : ev === 'porVencer' ? '<span class="chip-venc porVencer">Por vencer</span>' : ''}</td>
      <td><button type="button" class="link" data-verdoc="${escapeHtml(d.id)}">Ver</button></td></tr>`;
  }).join('')}</tbody></table>` : '<p class="nota">Sin documentos.</p>';

  const histTexto = (h) => {
    const n = (id) => escapeHtml(nombreContratista(id, id || 'sin contratista'));
    if (h.tipo === 'CONTRATISTA') return `Cambio de contratista: ${n(h.antes)} → <strong>${n(h.despues)}</strong>`;
    if (h.tipo === 'ESTADO') return `Estado: ${ESTADOS[h.antes?.estado] || '—'} → <strong>${ESTADOS[h.despues?.estado] || '—'}</strong>`;
    if (h.tipo === 'FUSION') return h.despues?.recibe ? `Recibió la ficha de ${escapeHtml(h.despues.nombre)} (${escapeHtml(h.despues.rut)})` : `Fusionada en ${escapeHtml(h.despues?.nombre || '')} (${escapeHtml(h.despues?.rut || '')})`;
    if (h.tipo === 'SEPARACION') return 'Fusión deshecha (separadas)';
    if (h.tipo === 'VENCIMIENTO') return `Vencimiento de documento: ${escapeHtml(h.despues?.vence ? formatearFecha(h.despues.vence) : 'sin fecha')}`;
    if (h.tipo === 'DISTINTAS') return 'Marcada como persona distinta de otra con el mismo nombre';
    return escapeHtml(h.tipo);
  };

  const fusion = p.estado === 'FUSIONADA'
    ? `<div class="f-aviso">Esta ficha está <strong>fusionada</strong> en la de RUT ${escapeHtml(e.porRutK.get(p.fusionadaEn)?.rut || p.fusionadaEn)}.
        ${p.motivoEstado ? `Motivo: ${escapeHtml(p.motivoEstado)}.` : ''} <button type="button" class="link" data-ficha="${escapeHtml(p.fusionadaEn)}">Abrir la principal</button>
        ${e.esAdmin ? `<button type="button" class="btn-sec" data-separar="${escapeHtml(p.rutK)}">Separar (deshacer fusión)</button>` : ''}</div>` : '';
  const fusionadasHtml = fusionadas.length ? `<div class="f-aviso info">Incluye la asistencia de ${fusionadas.map(f => `<strong>${escapeHtml(f.nombre)}</strong> (${escapeHtml(f.rut)})
    ${e.esAdmin ? `<button type="button" class="btn-sec" data-separar="${escapeHtml(f.rutK || rutClave(f.rut))}">Separar</button>` : ''}`).join(', ')}, fusionada en esta ficha.</div>` : '';

  $('fichaPersona').innerHTML = `
    <header class="f-cab">
      <div><h2>${escapeHtml(p.nombre)}</h2>
        <p class="f-sub"><span class="num">${escapeHtml(p.rut)}</span> · ${chipEstado(p)} · ${escapeHtml(nombreContratista(p.contratistaId))}
          · ${empresasDe(p).map(x => `<span class="badge-empresa" style="--c:${escapeHtml(colorEmpresa(x))}">${escapeHtml(nombreEmpresa(x))}</span>`).join(' ')}</p>
        <p class="nota">${p.origen === 'TERRENO' ? `Ingresada en terreno${p.creadoPorNombre ? ` por ${escapeHtml(p.creadoPorNombre)}` : ''}` : 'Cargada desde la plataforma'}${p.creadoEn ? ` el ${new Date(p.creadoEn).toLocaleDateString('es-CL')}` : ''}${p.motivoEstado && p.estado !== 'FUSIONADA' ? ` · Motivo del estado: ${escapeHtml(p.motivoEstado)}` : ''}</p></div>
      <button type="button" class="btn-sec" data-cerrar>Cerrar</button>
    </header>
    ${fusion}${fusionadasHtml}
    <div class="kpis kpis-4">
      <div class="kpi"><span class="kpi-t">Días trabajados</span><strong class="kpi-v">${num(diasUnicos.size)}</strong><span class="kpi-d">en toda su historia</span></div>
      <div class="kpi"><span class="kpi-t">Este mes</span><strong class="kpi-v">${num(esteMes)}</strong><span class="kpi-d">${nombreMes(hoy.slice(0, 7))}</span></div>
      <div class="kpi"><span class="kpi-t">Primera asistencia</span><strong class="kpi-v kpi-txt">${primera ? formatearFecha(primera.fecha) : '—'}</strong><span class="kpi-d">${primera ? escapeHtml(nombreEmpresa(primera.empresaId)) : ''}</span></div>
      <div class="kpi"><span class="kpi-t">Última asistencia</span><strong class="kpi-v kpi-txt">${ultima ? formatearFecha(ultima.fecha) : '—'}</strong><span class="kpi-d">${ultima ? `${escapeHtml(ultima.hora.slice(0, 5))} · ${escapeHtml(nombreEmpresa(ultima.empresaId))}` : ''}</span></div>
    </div>
    <section class="f-sec"><h3>Asistencia de los últimos 6 meses</h3>${calendario(valores, desdeCal, hoy)}</section>
    <div class="f-cols">
      <section class="f-sec"><h3>Días trabajados por mes</h3><table class="p-tabla"><thead><tr><th>Mes</th>${empresasConDatos.length > 1 ? empresasConDatos.map(x => `<th class="num">${escapeHtml(nombreEmpresa(x))}</th>`).join('') : ''}<th class="num">Total</th></tr></thead>
        <tbody>${meses.map(m => `<tr><td>${nombreMes(m)}</td>${empresasConDatos.length > 1 ? empresasConDatos.map(x => `<td class="num">${porMes(m, x) || ''}</td>`).join('') : ''}<td class="num"><strong>${porMes(m) || ''}</strong></td></tr>`).join('')}</tbody></table></section>
      <section class="f-sec"><h3>Estado</h3>
        ${p.estado === 'FUSIONADA' ? '<p class="nota">Una ficha fusionada no cambia de estado: primero hay que separarla.</p>' : `
        <form id="fEstado" class="f-form">
          <label>Estado <select name="estado">${['ACTIVO', 'INACTIVO', 'BLOQUEADO'].map(x => `<option value="${x}" ${p.estado === x ? 'selected' : ''}>${ESTADOS[x]}</option>`).join('')}</select></label>
          <label>Motivo <input name="motivo" maxlength="300" value="${escapeHtml(p.motivoEstado || '')}" placeholder="Obligatorio para bloquear"></label>
          <button class="btn-grande" type="submit" ${editable ? '' : 'disabled'}>Guardar estado</button>
          ${editable ? '<p class="nota">Bloqueada: el teléfono la muestra pero no deja marcarla. Inactiva: no aparece al buscar.</p>' : `<p class="nota">${SIN_SESION}</p>`}
        </form>`}
        <h3>QR de autoservicio</h3>
        ${v.ficha.qr ? `<p class="nota">${v.ficha.qr.cedulaRegistrada ? `✓ Cédula registrada${v.ficha.qr.desde ? ` desde el ${new Date(v.ficha.qr.desde).toLocaleDateString('es-CL')}` : ''}: al marcar con QR debe escribir esos mismos 4 caracteres.`
          : 'Aún no marca con QR: la primera vez que lo haga quedará registrada su cédula.'}${v.ficha.qr.fallosHoy ? ` <strong class="txt-error">${v.ficha.qr.fallosHoy} ${v.ficha.qr.fallosHoy === 1 ? 'intento fallido' : 'intentos fallidos'} hoy${v.ficha.qr.fallosHoy >= 5 ? ' (bloqueado hasta mañana)' : ''}.</strong>` : ''}</p>
        ${v.ficha.qr.cedulaRegistrada || v.ficha.qr.fallosHoy ? `<button type="button" class="btn-sec" data-qr-reiniciar ${editable ? '' : 'disabled'}>Reiniciar cédula del QR</button>
          <p class="nota">Úsalo si la registró mal o cambió de cédula: la próxima vez que marque se registra de nuevo (y se quitan los intentos fallidos).</p>` : ''}` : '<p class="nota">—</p>'}
        <h3>Credencial con QR (Modo Bus)</h3>
        ${p.estado === 'FUSIONADA' ? '<p class="nota">Una ficha fusionada no lleva credencial: se usa la de la ficha principal.</p>'
          : `${p.credencial ? `<p class="nota">Código <strong class="num">${escapeHtml(codigoLegible(p.credencial))}</strong>${p.credencialVersion > 1 ? ` (versión ${p.credencialVersion})` : ''}${p.credencialEmitidaEn ? ` · emitida el ${new Date(p.credencialEmitidaEn).toLocaleDateString('es-CL')}` : ''}.
            Al escanearla en el Modo Bus queda registrada con el contratista del bus.</p>` : '<p class="nota">Aún no tiene credencial. Imprímela aquí o para todo su contratista desde Personas → 🪪 Credenciales.</p>'}
          <div class="f-botones-izq"><button type="button" class="btn-sec" data-cred-imprimir ${editable ? '' : 'disabled'}>🪪 ${p.credencial ? 'Reimprimir (mismo código)' : 'Crear e imprimir'}</button>
            ${p.credencial ? `<button type="button" class="btn-sec" data-cred-reemitir ${editable ? '' : 'disabled'}>Reemitir (perdida o dañada)</button>` : ''}</div>
          ${p.credencial ? '<p class="nota">Reemitir crea un código nuevo: la credencial anterior deja de servir en cuanto los teléfonos se actualizan.</p>' : ''}`}
        <h3>Historial de cambios</h3>
        ${historial.length ? `<ul class="f-hist">${historial.map(h => `<li><span class="f-hist-f">${new Date(h.fecha).toLocaleString('es-CL', { dateStyle: 'short', timeStyle: 'short' })}</span>
          <span>${histTexto(h)}${h.motivo ? ` <em>— ${escapeHtml(h.motivo)}</em>` : ''}${h.porNombre ? ` <span class="nota">(${escapeHtml(h.porNombre)})</span>` : ''}</span></li>`).join('')}</ul>` : '<p class="nota">Sin cambios registrados.</p>'}
      </section>
    </div>
    <p class="nota"><button type="button" class="link" data-iraud="${escapeHtml(p.rutK || rutClave(p.rut))}">Ver todo lo que pasó con esta persona en Auditoría</button></p>
    <section class="f-sec"><h3>Documentos</h3>${docsHtml}
      ${conServidor && !e.usuario ? '<p class="nota">Ver fotos de cédula exige iniciar sesión con tu cuenta @monfrut.cl.</p>' : ''}</section>
    <section class="f-sec"><h3>Últimas asistencias</h3>
      ${asistencias.length ? `<table class="p-tabla"><thead><tr><th>Fecha</th><th>Hora</th><th>Empresa</th><th>Contratista</th><th>Registrado por</th></tr></thead><tbody>
      ${asistencias.slice(0, 30).map(a => `<tr><td>${diaSemana(a.fecha)} ${formatearFecha(a.fecha)}</td><td class="num">${escapeHtml(a.hora.slice(0, 5))}</td>
        <td><span class="badge-empresa" style="--c:${escapeHtml(colorEmpresa(a.empresaId))}">${escapeHtml(nombreEmpresa(a.empresaId))}</span></td>
        <td>${escapeHtml(a.contratista || '—')}</td><td>${escapeHtml(a.registradoPorNombre || '')}</td></tr>`).join('')}</tbody></table>
      ${asistencias.length > 30 ? `<p class="nota">Mostrando 30 de ${num(asistencias.length)}. <button type="button" class="link" data-irasis="${escapeHtml(p.rut)}">Ver todas en Asistencia</button></p>` : ''}`
      : '<p class="nota">Aún no tiene asistencias registradas.</p>'}</section>`;
}

async function onFicha(ev) {
  if (ev.target.closest('[data-cred-imprimir]') || ev.target.closest('[data-cred-reemitir]')) {
    const p = e.porRutK.get(v.ficha.persona.rutK || rutClave(v.ficha.persona.rut)) || { ...v.ficha.persona, rutK: v.ficha.persona.rutK || rutClave(v.ficha.persona.rut) };
    const ok = ev.target.closest('[data-cred-reemitir]') ? await reemitirCredencialDe(p) : await imprimirCredencialDe(p);
    if (ok) { Object.assign(v.ficha.persona, { credencial: p.credencial, credencialVersion: p.credencialVersion, credencialEmitidaEn: p.credencialEmitidaEn }); renderFicha(); }
    return;
  }
  if (ev.target.closest('[data-qr-reiniciar]')) {
    if (!exigirEdicion()) return;
    if (!confirm(`¿Reiniciar la cédula del QR de ${v.ficha.persona.nombre}? La próxima vez que marque con QR se registrará de nuevo.`)) return;
    try { await fuente.reiniciarQr(v.ficha.persona.rut); aviso('Cédula del QR reiniciada.'); await refrescar(); } catch (err) { aviso(err.message, 'error'); }
    return;
  }
  const sep = ev.target.closest('[data-separar]');
  if (sep) {
    if (!exigirEdicion()) return;
    if (!confirm('¿Separar estas fichas? La persona vuelve a quedar como estaba antes de la fusión.')) return;
    try { await fuente.separar(sep.dataset.separar); aviso('Fichas separadas.'); await refrescar(); } catch (err) { aviso(err.message, 'error'); }
    return;
  }
  const doc = ev.target.closest('[data-verdoc]');
  if (doc) return verDocumento(v.ficha.documentos.find(d => d.id === doc.dataset.verdoc));
  const au = ev.target.closest('[data-iraud]');
  if (au) { $('dlgPersona').close(); nav.ir('auditoria', { texto: au.dataset.iraud }); return; }
  const ir = ev.target.closest('[data-irasis]');
  if (ir) { $('dlgPersona').close(); nav.ir('asistencia', { persona: ir.dataset.irasis, rango: 'mes' }); }
}

async function onFichaSubmit(ev) {
  ev.preventDefault();
  if (!exigirEdicion()) return;
  const f = ev.target;
  try {
    if (f.id === 'fEstado') {
      const estado = f.estado.value, motivo = f.motivo.value.trim();
      if (estado === 'BLOQUEADO' && !motivo) { aviso('Para bloquear escribe el motivo.', 'error'); f.motivo.focus(); return; }
      await fuente.cambiarEstado(v.ficha.persona.rutK || rutClave(v.ficha.persona.rut), estado, motivo);
      aviso(`Estado guardado: ${ESTADOS[estado]}.`);
    } else if (f.dataset.venc) {
      await fuente.vencimiento(f.dataset.pk, f.dataset.venc, f.vence.value);
      aviso('Vencimiento guardado.');
    } else return;
    await refrescar();
  } catch (err) { aviso(err.message, 'error'); }
}

async function refrescar() {
  const rutK = v.ficha?.persona?.rutK || rutClave(v.ficha?.persona?.rut);
  await cargarMaestros();
  window.dispatchEvent(new CustomEvent('panel:datos'));
  if (rutK && $('dlgPersona').open) await abrirFicha(rutK);
}

export async function verDocumento(d) {
  if (!d) return;
  if (conServidor && !e.usuario) {
    $('docs').innerHTML = `<h2>${escapeHtml(nombreTipo(d.tipo))}</h2><p>Los documentos son datos personales: para verlos inicia sesión con tu cuenta @monfrut.cl.</p>
      <a class="btn-grande enlace-btn" href="/.auth/login/aad?post_login_redirect_uri=/panel.html">Iniciar sesión</a><button type="button" class="btn-sec" data-cerrar>Cerrar</button>`;
    $('dlgDocs').showModal(); return;
  }
  const url = await fuente.urlArchivo(d);
  const esPdf = (d.contentType || '').includes('pdf');
  $('docs').innerHTML = `<h2>${escapeHtml(nombreTipo(d.tipo))}${d.nombreArchivo ? ` · ${escapeHtml(d.nombreArchivo)}` : ''}</h2>
    ${esPdf ? `<p><a class="btn-grande enlace-btn" href="${url}" target="_blank" rel="noopener">Abrir PDF</a></p>` : `<a href="${url}" target="_blank" rel="noopener"><img class="doc-img" src="${url}" alt="${escapeHtml(nombreTipo(d.tipo))}"></a>`}
    <button type="button" class="btn-sec" data-cerrar>Cerrar</button>`;
  $('dlgDocs').showModal();
}

/* ---------------- Duplicados ---------------- */
function renderDuplicados() {
  const grupos = gruposDuplicados();
  $('dupResumen').textContent = grupos.length
    ? `${grupos.length} ${grupos.length === 1 ? 'grupo' : 'grupos'} de personas con el mismo nombre y distinto RUT. Revisa el carnet antes de fusionar: la fusión se puede deshacer y no borra ninguna asistencia.`
    : 'No hay posibles duplicados. 👍';
  $('dupLista').innerHTML = grupos.map((g, i) => {
    const orden = [...g].sort((a, b) => String(a.creadoEn || '').localeCompare(String(b.creadoEn || '')));
    return `<form class="dup" data-dup="${i}">
      <table class="p-tabla"><thead><tr><th>Principal</th><th>Nombre</th><th>RUT</th><th>Estado</th><th>Contratista</th><th>Origen</th><th>Docs.</th></tr></thead><tbody>
      ${orden.map((p, k) => `<tr><td><input type="radio" name="principal" value="${escapeHtml(p.rutK)}" ${k === 0 ? 'checked' : ''} aria-label="Usar ${escapeHtml(p.rut)} como principal"></td>
        <td><button type="button" class="link" data-ficha="${escapeHtml(p.rutK)}">${escapeHtml(p.nombre)}</button></td><td class="num">${escapeHtml(p.rut)}</td>
        <td>${chipEstado(p)}</td><td>${escapeHtml(nombreContratista(p.contratistaId))}</td><td>${p.origen === 'TERRENO' ? 'Terreno' : 'Plataforma'}${p.creadoEn ? ` · ${new Date(p.creadoEn).toLocaleDateString('es-CL')}` : ''}</td>
        <td class="num">${docsDePersona(p).length}</td></tr>`).join('')}
      </tbody></table>
      <div class="dup-acc">
        <input name="motivo" maxlength="300" placeholder="Motivo (ej: RUT mal digitado en terreno)" aria-label="Motivo">
        <button type="button" class="btn-grande" data-fusionar="${i}" ${e.esAdmin ? '' : 'disabled'}>Fusionar en la principal</button>
        <button type="button" class="btn-sec" data-distintas="${i}" ${e.puedeEditar ? '' : 'disabled'}>No son la misma persona</button>
      </div>
      ${e.esAdmin ? '' : '<p class="nota">Fusionar es solo para administradores con sesión iniciada.</p>'}
    </form>`;
  }).join('');
  v.grupos = grupos;
}

async function onDuplicados(ev) {
  const bf = ev.target.closest('[data-fusionar]'), bd = ev.target.closest('[data-distintas]');
  if (!bf && !bd) return;
  if (!exigirEdicion()) return;
  const form = ev.target.closest('form'), g = v.grupos[Number(form.dataset.dup)];
  try {
    if (bd) {
      await fuente.distintas(g.map(p => p.rutK));
      aviso('Marcadas como personas distintas.');
    } else {
      const principal = form.principal.value, motivo = form.motivo.value.trim();
      if (!motivo) { aviso('Escribe el motivo de la fusión.', 'error'); form.motivo.focus(); return; }
      const otras = g.filter(p => p.rutK !== principal);
      const P = g.find(p => p.rutK === principal);
      if (!confirm(`Se fusionará ${otras.map(o => o.rut).join(', ')} en ${P.rut}.\nLas asistencias no se modifican y se puede deshacer con "Separar". ¿Continuar?`)) return;
      for (const o of otras) await fuente.fusionar(principal, o.rutK, motivo);
      aviso('Fusión realizada.');
    }
    await cargarMaestros();
    window.dispatchEvent(new CustomEvent('panel:datos'));
    renderDuplicados();
  } catch (err) { aviso(err.message, 'error'); }
}

/* ---------------- Importación masiva ---------------- */
const empresaImport = () => e.empresa === TODAS ? EMPRESA_POR_DEFECTO : e.empresa;

async function leerArchivo() {
  const archivo = $('impArchivo').files[0];
  if (!archivo) return;
  let texto = await archivo.text();
  if (/^PK/.test(texto)) { $('impResumen').innerHTML = '<span class="p-error-inline">Ese archivo es un Excel (.xlsx). Guárdalo como "CSV UTF-8" desde Excel y vuelve a elegirlo.</span>'; return; }
  texto = texto.replace(/^﻿/, '');
  const lineas = texto.split(/\r?\n/).filter(l => l.trim());
  if (lineas.length < 2) { $('impResumen').textContent = 'El archivo no tiene filas.'; return; }
  const sep = lineas[0].includes(';') ? ';' : ',';
  const cols = (l) => l.split(sep).map(x => x.trim().replace(/^"|"$/g, '').trim());
  const enc = cols(lineas[0]).map(h => normalizar(h));
  const iRut = enc.indexOf('rut'), iNom = enc.indexOf('nombre');
  const iCon = enc.findIndex(h => h.startsWith('contratista')), iEmp = enc.findIndex(h => h.startsWith('empresa'));
  if (iRut < 0 || iNom < 0) { $('impResumen').textContent = 'El archivo debe tener las columnas "rut" y "nombre" (y opcionales "contratista" y "empresa").'; return; }
  const empPorNombre = new Map();
  e.empresas.forEach(x => { empPorNombre.set(normalizar(x.id), x.id); empPorNombre.set(normalizar(x.nombre), x.id); empPorNombre.set(normalizar(x.id.replace(/_/g, ' ')), x.id); });
  const contPorNombre = new Map([...e.contratistas.values()].map(c => [normalizar(c.nombre), c]));
  const vistos = new Set();
  v.importar = lineas.slice(1).map((l, n) => {
    const c = cols(l), fila = n + 2;
    const r = revisarRut(c[iRut]);
    const nombre = (c[iNom] || '').replace(/\s+/g, ' ');
    const empresas = iEmp >= 0 && c[iEmp] ? c[iEmp].split('|').map(x => empPorNombre.get(normalizar(x))) : [empresaImport()];
    const contNom = iCon >= 0 ? c[iCon] : '';
    const base = { fila, rut: c[iRut], nombre, contNom, empresas };
    if (!r.ok) return { ...base, estado: 'error', motivo: `RUT: ${r.error.toLowerCase()}` };
    if (!nombre) return { ...base, estado: 'error', motivo: 'Falta el nombre' };
    if (empresas.some(x => !x)) return { ...base, estado: 'error', motivo: `Empresa "${c[iEmp]}" no existe` };
    if (vistos.has(r.rutK)) return { ...base, rut: r.rut, estado: 'error', motivo: 'RUT repetido en el archivo' };
    vistos.add(r.rutK);
    const existe = e.porRutK.get(r.rutK);
    return { ...base, rut: r.rut, rutK: r.rutK, contratista: contNom ? contPorNombre.get(normalizar(contNom)) || null : null,
      estado: existe ? 'existe' : 'nueva', motivo: existe ? `Ya existe (${existe.nombre}): solo se suman empresas` : '' };
  });
  const n = (s) => v.importar.filter(x => x.estado === s).length;
  const contNuevos = new Set(v.importar.filter(x => x.estado !== 'error' && x.contNom && !x.contratista).map(x => normalizar(x.contNom))).size;
  $('impResumen').innerHTML = `<strong>${num(v.importar.length)}</strong> filas: <strong>${num(n('nueva'))}</strong> personas nuevas, <strong>${num(n('existe'))}</strong> ya existen,
    <strong class="${n('error') ? 'txt-error' : ''}">${num(n('error'))}</strong> con errores (no se importan)${contNuevos ? `, ${contNuevos} contratistas nuevos` : ''}.`;
  $('impTabla').innerHTML = v.importar.slice(0, 500).map(x => `<tr class="imp-${x.estado}"><td class="num">${x.fila}</td><td class="num">${escapeHtml(x.rut)}</td><td>${escapeHtml(x.nombre)}</td>
    <td>${escapeHtml(x.contNom || '—')}${x.contNom && !x.contratista && x.estado !== 'error' ? ' <span class="chip-falta">Nuevo</span>' : ''}</td>
    <td>${(x.empresas || []).map(id => escapeHtml(id ? nombreEmpresa(id) : '¿?')).join(', ')}</td>
    <td>${x.estado === 'nueva' ? '<span class="chip-estado activo">Nueva</span>' : x.estado === 'existe' ? '<span class="chip-estado inactivo">Ya existe</span>' : '<span class="chip-estado bloqueado">Error</span>'} ${escapeHtml(x.motivo || '')}</td></tr>`).join('');
  $('impTablaWrap').hidden = false;
  $('impConfirmar').hidden = !(n('nueva') + n('existe'));
  $('impConfirmar').textContent = `Importar ${num(n('nueva') + n('existe'))} filas válidas`;
}

async function importar() {
  if (!exigirEdicion()) return;
  const validas = v.importar.filter(x => x.estado !== 'error');
  if (!validas.length) return;
  $('impConfirmar').disabled = true;
  try {
    // 1) Contratistas nuevos (el servidor los reconoce por nombre si ya existían en otra empresa)
    const nuevos = new Map();
    for (const x of validas) {
      if (!x.contNom || x.contratista) continue;
      const k = normalizar(x.contNom);
      if (!nuevos.has(k)) nuevos.set(k, { id: nuevoId(), nombre: x.contNom, empresas: new Set(), origen: 'PLATAFORMA', actualizadoEn: '2000-01-01T00:00:00.000Z' });
      x.empresas.forEach(id => nuevos.get(k).empresas.add(id));
      x.contratistaId = nuevos.get(k).id;
    }
    const listaC = [...nuevos.values()].map(c => ({ ...c, empresas: [...c.empresas] }));
    for (let i = 0; i < listaC.length; i += 200) await fuente.importarContratistas(listaC.slice(i, i + 200));
    // 2) Personas, de a 200. Fecha antigua: nunca pisa un cambio hecho en terreno (nombre, contratista, estado)
    let ok = 0, rech = [];
    for (let i = 0; i < validas.length; i += 200) {
      $('impResumen').textContent = `Importando… ${num(Math.min(i + 200, validas.length))} de ${num(validas.length)}`;
      const r = await fuente.importarPersonas(validas.slice(i, i + 200).map(x => ({
        id: `P-${x.rutK}`, rut: x.rut, nombre: x.nombre, contratistaId: x.contratista?.id || x.contratistaId || '',
        empresas: x.empresas, origen: 'PLATAFORMA', activo: true, actualizadoEn: '2000-01-01T00:00:00.000Z',
      })));
      ok += r.aceptados.length; rech = rech.concat(r.rechazados || []);
    }
    $('impResumen').innerHTML = `Listo: <strong>${num(ok)}</strong> filas importadas${listaC.length ? ` y ${listaC.length} contratistas nuevos` : ''}.${rech.length ? ` <span class="txt-error">${rech.length} rechazadas: ${escapeHtml(rech.slice(0, 5).map(r => r.motivo).join('; '))}</span>` : ''}`;
    $('impTablaWrap').hidden = true; $('impConfirmar').hidden = true; $('impArchivo').value = '';
    await cargarMaestros();
    window.dispatchEvent(new CustomEvent('panel:datos'));
  } catch (err) { aviso(`No se pudo importar: ${err.message}`, 'error'); }
  finally { $('impConfirmar').disabled = false; }
}
