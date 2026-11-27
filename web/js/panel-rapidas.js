// panel-rapidas.js — Asistencia rápida en el panel: ver las personas que se marcaron solo con foto y contratista,
// identificarlas (RUT y nombre → asistencia normal con la hora original) o descartarlas con motivo.
import {
  $, e, TODAS, fuente, conServidor, escapeHtml, num, formatearFecha, fechaLocal, sumarDias, nombreEmpresa, revisarRut,
  aviso, exigirEdicion, SIN_SESION, cargarMaestros,
} from './panel-base.js';

const DIAS_ATRAS = 60; // se buscan pendientes de los últimos 2 meses
const r = { lista: [], urls: [] };
let alCambiar = () => {};

export function iniciarRapidas({ despuesDeCambio } = {}) {
  alCambiar = despuesDeCambio || alCambiar;
  $('aRapidas').addEventListener('click', (ev) => { if (ev.target.closest('[data-rap-abrir]')) abrirRapidas(); });
  $('dlgRapidas').addEventListener('close', liberar);
  const c = $('rCuerpo');
  c.addEventListener('input', (ev) => { const f = ev.target.closest('[data-rap]'); if (f && ev.target.name === 'rut') revisar(f); });
  c.addEventListener('submit', onEnviar);
  c.addEventListener('click', (ev) => {
    const d = ev.target.closest('[data-rap-descartar]');
    if (d) { const f = d.closest('[data-rap]'); f.querySelector('.rap-descartar').hidden = false; f.querySelector('[name=motivo]').focus(); }
  });
}

/** Pendientes de la empresa elegida (últimos 60 días). Se usa en Inicio y en Asistencia. */
export async function pendientesRapidas() {
  const hoy = fechaLocal();
  try { r.lista = await fuente.rapidas(e.empresa, sumarDias(hoy, -DIAS_ATRAS), hoy, 'PENDIENTE'); }
  catch { r.lista = []; }
  return r.lista;
}

/** Aviso en Asistencia: cuántas faltan por identificar. */
export async function renderAvisoRapidas() {
  const l = await pendientesRapidas();
  const caja = $('aRapidas');
  caja.hidden = !l.length;
  if (!l.length) return;
  const hoy = l.filter(x => x.fecha === fechaLocal()).length;
  caja.innerHTML = `📷 <strong>${num(l.length)} ${l.length === 1 ? 'persona' : 'personas'} sin identificar</strong> (asistencia rápida${hoy ? `, ${num(hoy)} de hoy` : ''}).
    Ya cuentan como presentes, pero sin RUT no aparecen en estas consultas ni en los días-hombre.
    <button type="button" class="btn-sec" data-rap-abrir>Identificar</button>`;
}

export async function abrirRapidas() {
  if (!$('dlgRapidas').open) $('dlgRapidas').showModal();
  $('rCuerpo').innerHTML = '<p class="p-cargando">Cargando…</p>';
  await pendientesRapidas();
  await render();
}

function liberar() { r.urls.splice(0).forEach(u => { if (u.startsWith('blob:')) URL.revokeObjectURL(u); }); }

async function render() {
  liberar();
  const l = r.lista;
  $('rTitulo').textContent = `Sin identificar (${num(l.length)})`;
  if (!l.length) { $('rCuerpo').innerHTML = '<p class="p-resumen">No queda nadie por identificar. ✓</p>'; return; }
  const verFotos = !conServidor || !!e.usuario;
  const contratistas = [...e.contratistas.values()].filter(c => c.activo !== false).sort((a, b) => a.nombre.localeCompare(b.nombre, 'es'));
  const tarjetas = [];
  for (const x of l) {
    let foto = '<div class="rap-sinfoto">Sin foto</div>';
    if (x.conFoto && verFotos) { const u = await fuente.urlFotoRapida(x).catch(() => ''); if (u) { r.urls.push(u); foto = `<a href="${escapeHtml(u)}" target="_blank" rel="noopener"><img src="${escapeHtml(u)}" alt="Foto de la asistencia rápida" loading="lazy"></a>`; } }
    else if (x.conFoto) foto = `<div class="rap-sinfoto">La foto puede ser una cédula: <a href="/.auth/login/aad?post_login_redirect_uri=/panel.html%23asistencia">inicia sesión</a> para verla.</div>`;
    const opciones = (contratistas.some(c => c.id === x.contratistaId) ? [] : [{ id: x.contratistaId, nombre: x.contratista }]).concat(contratistas);
    tarjetas.push(`<form class="rap-tarjeta" data-rap="${escapeHtml(x.id)}" novalidate>
      <div class="rap-foto">${foto}</div>
      <div class="rap-datos">
        <p class="rap-t"><strong>${escapeHtml(formatearFecha(x.fecha))} ${escapeHtml(String(x.hora).slice(0, 5))}</strong> · ${escapeHtml(x.contratista)}${e.empresa === TODAS ? ` · ${escapeHtml(nombreEmpresa(x.empresaId))}` : ''}</p>
        <p class="rap-m">${x.nota ? `Seña: <strong>${escapeHtml(x.nota)}</strong> · ` : ''}registrada por ${escapeHtml(x.registradoPorNombre)}${x.creadoSinConexion ? ' · sin señal' : ''}</p>
        <div class="rap-campos">
          <label>RUT <input name="rut" autocomplete="off" placeholder="12.345.678-5" required></label>
          <label>Contratista <select name="contratistaId">${opciones.map(c => `<option value="${escapeHtml(c.id)}" ${c.id === x.contratistaId ? 'selected' : ''}>${escapeHtml(c.nombre)}</option>`).join('')}</select></label>
        </div>
        <p class="rap-estado" aria-live="polite"></p>
        <div class="rap-campos rap-nueva" hidden>
          <label>Nombres <input name="nombres" autocomplete="off"></label>
          <label>Apellidos <input name="apellidos" autocomplete="off"></label>
        </div>
        ${x.conFoto ? `<label class="rap-doc">Guardar la foto en sus documentos <select name="guardarFotoComo"><option value="">No</option><option value="CARNET_FRENTE">Carnet (frente)</option><option value="CARNET_REVERSO">Carnet (reverso)</option><option value="OTRO">Otro documento</option></select></label>` : ''}
        <div class="rap-acciones">
          <button type="submit" class="btn-pri" data-accion="identificar">Identificar</button>
          <button type="button" class="btn-sec" data-rap-descartar>Descartar…</button>
        </div>
        <div class="rap-descartar" hidden>
          <label>Motivo <input name="motivo" placeholder="Ej: foto repetida, se retiró antes de empezar"></label>
          <button type="submit" class="btn-sec btn-peligro" data-accion="descartar">Descartar con este motivo</button>
        </div>
        <p class="rap-error p-error" role="alert" hidden></p>
      </div></form>`);
  }
  $('rCuerpo').innerHTML = `${!e.puedeEditar ? `<p class="f-aviso">${SIN_SESION}</p>` : ''}<div class="rap-grilla">${tarjetas.join('')}</div>`;
}

/** Con el RUT escrito: si la persona ya existe muestra su nombre; si no, pide nombres y apellidos. */
function revisar(f) {
  const est = f.querySelector('.rap-estado'), nueva = f.querySelector('.rap-nueva');
  const v = revisarRut(f.rut.value);
  nueva.hidden = true; est.className = 'rap-estado';
  if (f.rut.value.replace(/[^0-9kK]/g, '').length < 7) { est.textContent = ''; return null; }
  if (!v.ok) { est.textContent = v.error; est.className = 'rap-estado txt-error'; return null; }
  const p = e.porRutK.get(v.rutK);
  if (p) {
    est.innerHTML = `✓ <strong>${escapeHtml(p.nombre)}</strong>${p.estado === 'BLOQUEADO' ? ' · <span class="txt-error">bloqueada</span>' : ''}`;
    est.className = 'rap-estado txt-ok';
  } else {
    est.textContent = `RUT válido (${v.rut}). No está en ${e.empresa === TODAS ? 'la base' : nombreEmpresa(e.empresa)}: si es persona nueva, escribe su nombre.`;
    nueva.hidden = false;
  }
  return v;
}

async function onEnviar(ev) {
  ev.preventDefault();
  const f = ev.target.closest('[data-rap]'); if (!f) return;
  if (!exigirEdicion()) return;
  const accion = ev.submitter?.dataset.accion || 'identificar';
  const x = r.lista.find(y => y.id === f.dataset.rap); if (!x) return;
  const err = f.querySelector('.rap-error');
  const mostrarError = (m) => { err.textContent = m; err.hidden = false; };
  err.hidden = true;
  const botones = [...f.querySelectorAll('button')];
  botones.forEach(b => { b.disabled = true; });
  try {
    if (accion === 'descartar') {
      const motivo = f.motivo.value.trim();
      if (!motivo) { mostrarError('Indica el motivo.'); f.motivo.focus(); return; }
      await fuente.descartarRapida({ empresaId: x.empresaId, fecha: x.fecha, id: x.id, motivo });
      aviso('Asistencia rápida descartada (queda registrada con el motivo).');
    } else {
      const v = revisar(f);
      if (!v) { mostrarError('Escribe un RUT válido.'); f.rut.focus(); return; }
      const res = await fuente.identificarRapida({ empresaId: x.empresaId, fecha: x.fecha, id: x.id, rut: v.rut, contratistaId: f.contratistaId.value,
        nombres: f.nombres.value.trim(), apellidos: f.apellidos.value.trim(), guardarFotoComo: f.guardarFotoComo?.value || '' });
      aviso(res.resultado === 'YA_TENIA_MARCA'
        ? `${res.nombre} ya tenía asistencia ese día: quedó identificada sin duplicarla.`
        : `${res.nombre} quedó presente el ${formatearFecha(x.fecha)} a las ${String(x.hora).slice(0, 5)}.`);
      if (!e.porRutK.has(v.rutK)) await cargarMaestros().catch(() => {}); // persona nueva: refrescar la lista
    }
    r.lista = r.lista.filter(y => y.id !== x.id);
    f.remove();
    $('rTitulo').textContent = `Sin identificar (${num(r.lista.length)})`;
    if (!r.lista.length) $('rCuerpo').innerHTML = '<p class="p-resumen">No queda nadie por identificar. ✓</p>';
    e.cacheAsis.clear();
    alCambiar();
  } catch (e2) {
    if (/Persona nueva/i.test(e2.message)) { f.querySelector('.rap-nueva').hidden = false; f.nombres.focus(); }
    mostrarError(e2.message);
  } finally { botones.forEach(b => { b.disabled = false; }); }
}
