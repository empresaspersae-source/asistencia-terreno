// panel-credenciales.js — Credenciales con QR para el Modo Bus: se generan y se imprimen desde el panel.
// Cada persona tiene UN código (8 caracteres). El QR impreso dice "ASIS:<código>": el teléfono lo reconoce sin señal.
// Reimprimir usa el mismo código; "reemitir" (perdida o dañada) crea uno nuevo y la credencial anterior deja de servir.
import { $, e, TODAS, fuente, aviso, exigirEdicion, escapeHtml, num, nombreEmpresa, colorEmpresa, nombreContratista, empresasDe } from './panel-base.js';
import { qrcode } from './vendor/qrcode.js';
import { colorTexto } from './empresas.js';

const POR_HOJA = 8;
const LOTE = 150;
const v = { personas: [], titulo: '' };

export function iniciarCredenciales() {
  $('credForm').addEventListener('submit', onSubmit);
  $('credSoloNuevas').addEventListener('change', resumen);
}

/** Abre el diálogo para imprimir las credenciales de una lista (filtro de Personas, un contratista o una persona). */
export function abrirCredenciales(personas, titulo) {
  if (e.empresa === TODAS) { aviso('Elige una empresa (arriba a la derecha) para imprimir credenciales.', 'error'); return; }
  v.personas = personas.filter(p => p.estado !== 'FUSIONADA');
  v.titulo = titulo;
  if (!v.personas.length) { aviso('No hay personas en esta lista.', 'error'); return; }
  const con = v.personas.filter(p => p.credencial).length;
  $('credSoloNuevas').checked = con > 0 && con < v.personas.length; // la primera vez se imprimen todas; después, solo las nuevas
  $('credSoloNuevas').closest('label').style.display = con === 0 || con === v.personas.length ? 'none' : ''; // (.f-form label tiene display propio)
  $('credQue').innerHTML = `${escapeHtml(titulo)} · <strong>${num(v.personas.length)}</strong> ${v.personas.length === 1 ? 'persona' : 'personas'}` +
    (con ? ` · ${num(con)} ya ${con === 1 ? 'tiene' : 'tienen'} credencial (se reimprime con el mismo código)` : '');
  const muestra = v.personas[0];
  $('credMuestra').innerHTML = tarjeta({ ...muestra, credencial: muestra.credencial || 'K7M2QX9P' });
  resumen();
  $('dlgCredenciales').showModal();
}

function aImprimir() { return $('credSoloNuevas').checked ? v.personas.filter(p => !p.credencial) : v.personas; }

function resumen() {
  const n = aImprimir().length, hojas = Math.ceil(n / POR_HOJA);
  $('credResumen').innerHTML = n ? `Se imprimirán <strong>${num(n)}</strong> ${n === 1 ? 'credencial' : 'credenciales'} en <strong>${num(hojas)}</strong> ${hojas === 1 ? 'hoja' : 'hojas'}.`
    : 'Todas las personas de esta lista ya tienen credencial. Desmarca la opción para reimprimirlas.';
  $('credImprimir').disabled = !n;
}

/** Pide al servidor los códigos (crea los que falten) y actualiza las personas cargadas en el panel. */
async function emitir(personas, { reemitir = false, motivo = '' } = {}) {
  const ruts = personas.map(p => p.rutK), errores = [];
  for (let i = 0; i < ruts.length; i += LOTE) {
    const r = await fuente.emitirCredenciales({ empresaId: e.empresa, ruts: ruts.slice(i, i + LOTE), reemitir, motivo });
    for (const c of r.credenciales || []) {
      const p = e.porRutK.get(c.rutK) || personas.find(x => x.rutK === c.rutK);
      if (p) Object.assign(p, { credencial: c.credencial, credencialVersion: c.version, ...(c.nueva ? { credencialEmitidaEn: new Date().toISOString() } : {}) });
    }
    errores.push(...(r.errores || []));
  }
  return errores;
}

async function onSubmit(ev) {
  ev.preventDefault();
  if (!exigirEdicion()) return;
  const lista = aImprimir();
  if (!lista.length) return;
  const btn = $('credImprimir'), txt = btn.textContent;
  btn.disabled = true; btn.textContent = `Generando ${num(lista.length)}…`;
  try {
    const errores = await emitir(lista);
    const listas = lista.filter(p => p.credencial);
    if (errores.length) aviso(`${errores.length} sin credencial: ${errores.slice(0, 3).map(x => `${x.rutK} (${x.motivo})`).join(', ')}${errores.length > 3 ? '…' : ''}`, 'error');
    if (!listas.length) return;
    $('dlgCredenciales').close();
    imprimir(listas);
  } catch (err) { aviso(`No se pudieron generar: ${err.message}`, 'error'); }
  finally { btn.disabled = false; btn.textContent = txt; resumen(); }
}

/** Ficha de la persona: imprimir su credencial (la crea si no tiene). */
export async function imprimirCredencialDe(p) {
  if (e.empresa === TODAS) { aviso('Elige una empresa (arriba a la derecha) para imprimir credenciales.', 'error'); return false; }
  if (!exigirEdicion()) return false;
  try {
    if (!p.credencial) { const err = await emitir([p]); if (err.length) throw new Error(err[0].motivo); }
    imprimir([e.porRutK.get(p.rutK) || p]);
    return true;
  } catch (err) { aviso(`No se pudo: ${err.message}`, 'error'); return false; }
}

/** Ficha de la persona: credencial perdida o dañada → código nuevo (la anterior deja de servir). */
export async function reemitirCredencialDe(p) {
  if (e.empresa === TODAS) { aviso('Elige una empresa (arriba a la derecha) para reemitir.', 'error'); return false; }
  if (!exigirEdicion()) return false;
  const motivo = prompt(`¿Por qué se reemite la credencial de ${p.nombre}? (ej: la perdió, se dañó)`);
  if (motivo === null) return false;
  if (!motivo.trim()) { aviso('Escribe el motivo para reemitir.', 'error'); return false; }
  try {
    const err = await emitir([p], { reemitir: true, motivo: motivo.trim() });
    if (err.length) throw new Error(err[0].motivo);
    aviso('Credencial nueva lista: la anterior deja de servir en cuanto los teléfonos se actualicen.');
    imprimir([e.porRutK.get(p.rutK) || p]);
    return true;
  } catch (err) { aviso(`No se pudo reemitir: ${err.message}`, 'error'); return false; }
}

/* ---------------- Diseño e impresión ---------------- */
export const codigoLegible = (c) => String(c || '').replace(/^(.{4})(.{4})$/, '$1-$2');

function qrSvg(codigo) {
  const qr = qrcode(0, 'Q'); // nivel Q: se lee aunque la tarjeta esté rayada o sucia
  qr.addData(`ASIS:${codigo}`, 'Alphanumeric');
  qr.make();
  return qr.createSvgTag({ cellSize: 4, margin: 2, scalable: true });
}

function tarjeta(p) {
  const color = colorEmpresa(e.empresa), texto = colorTexto(color);
  const empresas = empresasDe(p).filter(x => e.empresas.some(y => y.id === x)).map(nombreEmpresa);
  return `<div class="r-cred" style="--c:${escapeHtml(color)};--t:${texto}">
    <div class="rc-banda"><span>${escapeHtml((empresas.length ? empresas : [nombreEmpresa(e.empresa)]).join(' · ').toUpperCase())}</span><span>Asistencia</span></div>
    <div class="rc-cuerpo">
      <div class="rc-datos">
        <div class="rc-nombre">${escapeHtml(p.nombre)}</div>
        <div class="rc-rut">${escapeHtml(p.rut)}</div>
        <div class="rc-cont">${escapeHtml(nombreContratista(p.contratistaId, ''))}</div>
      </div>
      <div class="rc-qr">${qrSvg(p.credencial)}</div>
    </div>
    <div class="rc-pie"><span>Muéstrala al bajar del bus · Es personal</span><span class="rc-cod">${escapeHtml(codigoLegible(p.credencial))}${p.credencialVersion > 1 ? ` v${p.credencialVersion}` : ''}</span></div>
  </div>`;
}

function imprimir(lista) {
  const orden = [...lista].sort((a, b) => nombreContratista(a.contratistaId, '').localeCompare(nombreContratista(b.contratistaId, ''), 'es') || a.nombre.localeCompare(b.nombre, 'es'));
  const hojas = [];
  for (let i = 0; i < orden.length; i += POR_HOJA) hojas.push(`<div class="r-cred-hoja">${orden.slice(i, i + POR_HOJA).map(tarjeta).join('')}</div>`);
  $('reporte').innerHTML = `<div class="r-creds">${hojas.join('')}</div>`;
  document.body.classList.add('imprimiendo', 'imprimiendo-cred');
  const fin = () => { document.body.classList.remove('imprimiendo', 'imprimiendo-cred'); window.removeEventListener('afterprint', fin); };
  window.addEventListener('afterprint', fin);
  window.print();
  setTimeout(fin, 1000);
  aviso(`${num(orden.length)} ${orden.length === 1 ? 'credencial lista' : 'credenciales listas'} para imprimir.`);
}
