// panel-auditoria.js — Bitácora: quién hizo qué, cuándo, desde qué dispositivo, con el valor anterior y el nuevo.
import {
  $, e, TODAS, PASO, fuente, conServidor, aviso, escapeHtml, num, fechaLocal, sumarDias, formatearFecha, nombreEmpresa, colorEmpresa,
  TIPOS_AUDITORIA, nav,
} from './panel-base.js';
import { descargarXlsx } from './xlsx.js';

const v = { eventos: [], limite: PASO, cargado: false };
const CATEGORIA = (t) => t.startsWith('ASISTENCIA') || t.startsWith('RAPIDA') ? 'asis' : t.startsWith('PERSONA') ? 'pers' : t.startsWith('CONTRATISTA') ? 'cont'
  : t.startsWith('DOCUMENTO') ? 'docs' : t.includes('SESION') || t === 'CAMBIO_EMPRESA' ? 'ses' : t.includes('ERROR') || t.endsWith('RECHAZADA') ? 'err' : 'sis';

export function iniciarAuditoria() {
  $('auDesde').value = sumarDias(fechaLocal(), -6); $('auHasta').value = fechaLocal();
  $('auDesde').max = $('auHasta').max = fechaLocal();
  $('auTipo').innerHTML = '<option value="">Todos los eventos</option>' + Object.entries(TIPOS_AUDITORIA).map(([k, t]) => `<option value="${k}">${escapeHtml(t)}</option>`).join('');
  $('auBuscar').addEventListener('click', cargarAuditoria);
  ['auDesde', 'auHasta', 'auTipo'].forEach(id => $(id).addEventListener('change', cargarAuditoria));
  let t = null;
  ['auUsuario', 'auTexto'].forEach(id => $(id).addEventListener('input', () => { clearTimeout(t); t = setTimeout(cargarAuditoria, 500); }));
  document.querySelectorAll('[data-aurango]').forEach(b => b.addEventListener('click', () => {
    const n = Number(b.dataset.aurango); $('auDesde').value = sumarDias(fechaLocal(), -n); $('auHasta').value = fechaLocal(); cargarAuditoria();
  }));
  $('auMas').addEventListener('click', () => { v.limite += PASO; render(); });
  $('auXlsx').addEventListener('click', exportar);
  $('auTabla').addEventListener('click', (ev) => {
    const b = ev.target.closest('[data-auev]'); if (b) verEvento(Number(b.dataset.auev));
    const f = ev.target.closest('[data-aurut]'); if (f) nav.abrirPersona(f.dataset.aurut);
  });
}

/** Desde otras secciones (ej. ficha de persona → ver su historial completo). */
export function filtrarAuditoria({ texto } = {}) { if (texto !== undefined) $('auTexto').value = texto; return cargarAuditoria(); }

export async function cargarAuditoria() {
  if (conServidor && !e.usuario) {
    $('auResumen').innerHTML = 'La bitácora es información sensible: <a href="/.auth/login/aad?post_login_redirect_uri=/panel.html%23auditoria">inicia sesión con tu cuenta @monfrut.cl</a> para verla.';
    $('auTabla').innerHTML = ''; $('auMas').hidden = true; return;
  }
  const desde = $('auDesde').value, hasta = $('auHasta').value;
  if (!desde || !hasta || desde > hasta) { $('auResumen').textContent = 'Revisa el rango de fechas.'; return; }
  $('auResumen').textContent = 'Cargando…';
  try {
    const r = await fuente.auditoria({ desde, hasta, tipo: $('auTipo').value, usuario: $('auUsuario').value.trim(), texto: $('auTexto').value.trim(),
      empresa: e.empresa === TODAS ? '' : e.empresa });
    v.eventos = r.eventos; v.limite = PASO; v.cargado = true;
    const porTipo = {}; r.eventos.forEach(x => { porTipo[x.tipo] = (porTipo[x.tipo] || 0) + 1; });
    const top = Object.entries(porTipo).sort((a, b) => b[1] - a[1]).slice(0, 4).map(([t, n]) => `${num(n)} ${escapeHtml((TIPOS_AUDITORIA[t] || t).toLowerCase())}`).join(' · ');
    $('auResumen').innerHTML = `<strong>${num(r.total)}</strong> eventos entre el ${formatearFecha(desde)} y el ${formatearFecha(hasta)}${top ? ` (${top})` : ''}.` +
      (r.truncado ? ' Se muestran los 5.000 más recientes: acota el rango o usa los filtros.' : '');
    render();
  } catch (err) { $('auResumen').textContent = `No se pudo cargar la bitácora: ${err.message}`; }
}

const hora = (iso) => new Date(iso).toLocaleString('es-CL', { day: '2-digit', month: '2-digit', year: 'numeric', hour: '2-digit', minute: '2-digit', second: '2-digit' });

function render() {
  const l = v.eventos.slice(0, v.limite);
  $('auTabla').innerHTML = l.length ? l.map((x, i) => `<tr>
    <td class="num">${escapeHtml(hora(x.fecha))}</td>
    <td><span class="chip-aud ${CATEGORIA(x.tipo)}">${escapeHtml(TIPOS_AUDITORIA[x.tipo] || x.tipo)}</span></td>
    <td>${escapeHtml(x.usuarioNombre || '—')}${x.conSesion ? '' : ' <span class="tenue">(sin sesión)</span>'}</td>
    <td class="tenue">${escapeHtml(x.dispositivoId || (x.origen === 'panel' ? 'Panel web' : '—'))}</td>
    <td>${x.empresaId ? `<span class="badge-empresa" style="--c:${escapeHtml(colorEmpresa(x.empresaId))}">${escapeHtml(nombreEmpresa(x.empresaId))}</span>` : ''}</td>
    <td>${escapeHtml(x.resumen || '')}${x.rut && e.porRutK.has(x.rut) ? ` <button type="button" class="link" data-aurut="${escapeHtml(x.rut)}">${escapeHtml(e.porRutK.get(x.rut).nombre)}</button>` : ''}</td>
    <td><button type="button" class="link" data-auev="${i}">Ver</button></td></tr>`).join('')
    : '<tr><td colspan="7" class="p-vacio">Sin eventos con estos filtros.</td></tr>';
  const resto = v.eventos.length - l.length;
  $('auMas').hidden = resto <= 0; $('auMas').textContent = `Ver ${Math.min(PASO, resto)} más (quedan ${num(resto)})`;
}

function tablaCambios(antes, despues) {
  const esObj = (o) => o && typeof o === 'object' && !Array.isArray(o);
  if (!esObj(antes) && !esObj(despues)) return '';
  const claves = [...new Set([...Object.keys(antes || {}), ...Object.keys(despues || {})])];
  const val = (x) => x === null || x === undefined || x === '' ? '—' : Array.isArray(x) ? x.join(', ') : typeof x === 'object' ? JSON.stringify(x) : String(x);
  return `<table class="p-tabla"><thead><tr><th>Campo</th><th>Antes</th><th>Después</th></tr></thead><tbody>${claves.map(k => {
    const a = val(antes?.[k]), d = val(despues?.[k]);
    return `<tr class="${a !== d ? 'cambio' : ''}"><td>${escapeHtml(k)}</td><td>${escapeHtml(a)}</td><td>${escapeHtml(d)}</td></tr>`;
  }).join('')}</tbody></table>`;
}

function verEvento(i) {
  const x = v.eventos[i]; if (!x) return;
  const fila = (t, val) => `<div class="det-fila"><dt>${t}</dt><dd>${escapeHtml(val ?? '—')}</dd></div>`;
  $('detalle').innerHTML = `<h2>${escapeHtml(TIPOS_AUDITORIA[x.tipo] || x.tipo)}</h2><dl class="det">
    <div class="det-grupo">${fila('Cuándo', hora(x.fecha))}${fila('Quién', `${x.usuarioNombre || '—'}${x.conSesion ? '' : ' (sin sesión, nombre escrito en el teléfono)'}`)}${fila('Correo', x.usuarioEmail || '—')}
      ${fila('Desde', x.dispositivoId || (x.origen === 'panel' ? 'Panel web' : x.origen))}${fila('Empresa', x.empresaId ? nombreEmpresa(x.empresaId) : '—')}</div>
    <div class="det-grupo">${fila('Qué', x.resumen)}${fila('Registro', `${x.entidad || ''} ${x.entidadId || ''}`.trim() || '—')}</div></dl>
    ${tablaCambios(x.antes, x.despues) ? `<h3>Valor anterior y nuevo</h3>${tablaCambios(x.antes, x.despues)}` : ''}`;
  $('dlgDetalle').showModal();
}

function exportar() {
  if (!v.eventos.length) { aviso('No hay eventos para exportar.', 'error'); return; }
  const j = (o) => o === null || o === undefined ? '' : typeof o === 'object' ? JSON.stringify(o) : String(o);
  descargarXlsx(`auditoria_${$('auDesde').value}_${$('auHasta').value}.xlsx`, [{ nombre: 'Auditoría', anchos: [20, 24, 26, 18, 12, 70, 30, 30], filas: [
    ['Fecha y hora', 'Evento', 'Usuario', 'Dispositivo', 'Empresa', 'Detalle', 'Antes', 'Después'],
    ...v.eventos.map(x => [hora(x.fecha), TIPOS_AUDITORIA[x.tipo] || x.tipo, `${x.usuarioNombre || ''}${x.conSesion ? '' : ' (sin sesión)'}`, x.dispositivoId || x.origen,
      x.empresaId ? nombreEmpresa(x.empresaId) : '', x.resumen, j(x.antes), j(x.despues)])] }]);
}
