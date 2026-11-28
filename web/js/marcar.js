// marcar.js — Autoservicio: el trabajador escanea el QR del día en el teléfono del capataz, escribe su RUT y los
// últimos 4 del N° de documento de su cédula, y queda presente. Necesita internet (es su propio celular).
import { CONFIG } from './config.js';
import { validarRut, generarUUID, fechaLarga } from './utils.js';

const $ = (id) => document.getElementById(id);
const api = (ruta, op = {}) => fetch((CONFIG.apiBase || '/api') + ruta, { cache: 'no-store', ...op });
const token = new URLSearchParams(location.hash.slice(1)).get('t') || new URLSearchParams(location.search).get('t') || '';
const guardado = (k, v) => { try { if (v === undefined) return localStorage.getItem(k); localStorage.setItem(k, v); } catch { return null; } };
let dispositivo = guardado('asistencia.qr.dispositivo');
if (!dispositivo) { dispositivo = `CEL-${generarUUID()}`; guardado('asistencia.qr.dispositivo', dispositivo); }

try { const t = guardado('asistencia.tema'); if (t === 'light' || t === 'dark') document.documentElement.dataset.theme = t; } catch { /* */ }

const mostrar = (id) => ['mcCargando', 'mcError', 'mcForm', 'mcOk'].forEach(x => { $(x).hidden = x !== id; });
function error(txt, reintentar = false) { $('mcErrorTxt').textContent = txt; $('mcReintentar').hidden = !reintentar; mostrar('mcError'); }

async function iniciar() {
  if (!token) return error('Falta el código. Escanea el QR que muestra el capataz en su teléfono.');
  if (!navigator.onLine) return error('Necesitas internet para marcar con QR. Si no tienes señal, pide al capataz que te marque.', true);
  mostrar('mcCargando');
  let r;
  try { r = await api(`/v2/qr/info?t=${encodeURIComponent(token)}`); } catch { return error('No hay conexión. Revisa tu internet e intenta de nuevo.', true); }
  const d = await r.json().catch(() => ({}));
  if (!r.ok) return error(d.motivo || 'Código QR inválido.');
  $('mcEmpresa').textContent = d.empresaNombre; $('mcEmpresa').hidden = false;
  if (d.color) $('mcEmpresa').style.background = d.color;
  $('mcInfo').textContent = `${fechaLarga(new Date(`${d.fecha}T12:00:00`))} · QR de ${d.capatazNombre}`;
  const rut = guardado('asistencia.qr.rut');
  if (rut) $('mcRut').value = rut;
  mostrar('mcForm');
  (rut ? $('mcDoc') : $('mcRut')).focus();
}

function revisarRut() {
  const v = validarRut($('mcRut').value), est = $('mcRutEstado');
  if ($('mcRut').value.replace(/[^0-9kK]/g, '').length < 7) { est.textContent = ''; est.className = 'campo-estado'; return null; }
  est.textContent = v.ok ? `✓ ${v.formateado}` : v.error; est.className = `campo-estado ${v.ok ? 'ok' : 'error'}`;
  return v.ok ? v : null;
}

async function onMarcar(ev) {
  ev.preventDefault();
  const err = (m, campo) => { $('mcFormError').textContent = m; $('mcFormError').hidden = false; if (campo) $(campo).focus(); };
  $('mcFormError').hidden = true;
  const v = revisarRut(); if (!v) return err('Escribe tu RUT completo, con dígito verificador.', 'mcRut');
  const doc = $('mcDoc').value.toUpperCase().replace(/[^0-9A-Z]/g, '');
  if (doc.length !== 4) return err('Escribe los últimos 4 del N° de documento de tu cédula.', 'mcDoc');
  const b = $('mcMarcar'); b.disabled = true; b.textContent = 'Marcando…';
  try {
    const r = await api('/v2/qr/marcar', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ t: token, rut: v.formateado, doc4: doc, dispositivo }) });
    const d = await r.json().catch(() => ({}));
    if (!r.ok) {
      if (d.vencido) return error(d.motivo);
      $('mcDoc').value = '';
      return err(d.motivo || 'No se pudo marcar. Intenta de nuevo.', r.status === 404 ? 'mcRut' : 'mcDoc');
    }
    guardado('asistencia.qr.rut', v.formateado);
    navigator.vibrate?.(80);
    $('mcOkTitulo').textContent = d.yaEstaba ? 'Ya estabas presente' : '¡Presente!';
    $('mcOkNombre').textContent = d.nombre;
    $('mcOkDetalle').textContent = `${d.yaEstaba ? 'Desde las' : 'A las'} ${d.hora} · ${$('mcEmpresa').textContent}` +
      (d.alertas?.includes('PRIMERA_VEZ') ? '. Tu cédula quedó registrada para las próximas veces.' : '');
    mostrar('mcOk');
  } catch { err('Se cortó la conexión. Intenta de nuevo.'); }
  finally { b.disabled = false; b.textContent = 'Marcar mi asistencia'; }
}

$('mcForm').addEventListener('submit', onMarcar);
$('mcRut').addEventListener('input', revisarRut);
$('mcRut').addEventListener('blur', () => { const v = validarRut($('mcRut').value); if (v.ok) $('mcRut').value = v.formateado; });
$('mcReintentar').addEventListener('click', iniciar);
window.addEventListener('online', () => { if (!$('mcError').hidden) iniciar(); });
iniciar();
window.addEventListener('hashchange', () => location.reload()); // otro QR escaneado con la página abierta
