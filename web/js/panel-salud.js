// panel-salud.js — Salud del sistema: almacenamiento en la nube (con proyección) y estado de cada teléfono.
import { CONFIG } from './config.js';
import { $, e, fuente, conServidor, escapeHtml, num, pct, nombreEmpresa, nombreMes, MESES } from './panel-base.js';
import { columnas } from './panel-graficos.js';

// Unidades binarias (1 GB = 1024³ bytes), las mismas con que se define la cuota
const GB = 1024 ** 3, MB = 1024 ** 2;
export const bytes = (b) => b >= GB ? `${(b / GB).toFixed(2).replace('.', ',')} GB` : b >= MB ? `${(b / MB).toFixed(1).replace('.', ',')} MB` : `${Math.round((b || 0) / 1024)} KB`;
const hace = (iso) => {
  if (!iso) return '—';
  const m = Math.round((Date.now() - Date.parse(iso)) / 60000);
  if (m < 1) return 'recién'; if (m < 60) return `hace ${m} min`;
  const h = Math.round(m / 60); if (h < 48) return `hace ${h} h`;
  return `hace ${Math.round(h / 24)} días`;
};
export const VERSION_ACTUAL = CONFIG.version || '';

/** Alertas de teléfonos (también las usa el Inicio). */
export function alertasTelefono(d) {
  const a = [];
  const totalPend = Object.values(d.pendientes || {}).reduce((s, x) => s + x, 0);
  const horas = d.vistoEn ? (Date.now() - Date.parse(d.vistoEn)) / 36e5 : 999;
  if (totalPend && horas > 2) a.push(['serious', `${totalPend} pendientes sin enviar y sin conectarse ${hace(d.vistoEn)}`]);
  else if (totalPend && d.ultimoMotivo) a.push(['warning', `${totalPend} pendientes; último intento falló (${d.ultimoMotivo})`]);
  if (d.errores) a.push(['warning', `${d.errores} ${d.errores === 1 ? 'marca rechazada' : 'marcas rechazadas'} por la base central`]);
  const uso = d.almacenamiento?.cuota ? d.almacenamiento.usado / d.almacenamiento.cuota : 0;
  if (uso >= 0.9) a.push(['critical', `Espacio del teléfono casi lleno (${Math.round(uso * 100)} %)`]);
  else if (uso >= 0.7) a.push(['warning', `Espacio del teléfono sobre el 70 % (${Math.round(uso * 100)} %)`]);
  if (VERSION_ACTUAL && d.version && d.version !== VERSION_ACTUAL) a.push(['warning', `Versión ${d.version} (la actual es ${VERSION_ACTUAL}): abrir la app con señal para actualizar`]);
  return a;
}

/** Espacio en la nube (cálculo del servidor, que se renueva cada 10 min). Lo usan Inicio y Salud. */
let espacio = null, espacioEn = 0, enCurso = null;
export async function espacioNube({ forzar = false } = {}) {
  if (conServidor && !e.usuario) return null;
  if (!forzar && espacio && Date.now() - espacioEn < 600000) return espacio;
  if (!forzar && enCurso) return enCurso;
  enCurso = fuente.salud(forzar).then(s => { espacio = s; espacioEn = Date.now(); return s; }).catch(() => espacio).finally(() => { enCurso = null; });
  return enCurso;
}
const libreDe = (s) => s.libre ?? Math.max(0, (s.cuota ?? s.cuotaGB * GB) - (s.usado || 0));
export const nivelEspacio = (s) => { const p = Math.round((s.porcentaje || 0) * 100); return p >= 90 ? 'critico' : p >= 70 ? 'alto' : 'ok'; };
const duracion = (s) => s.mesesRestantes === null || s.mesesRestantes === undefined ? 'aún sin ritmo de crecimiento medible'
  : `alcanza para ${s.mesesRestantes > 120 ? 'más de 10 años' : `${num(s.mesesRestantes)} ${s.mesesRestantes === 1 ? 'mes' : 'meses'}`} a este ritmo`;

/** Recuadro "Almacenamiento disponible" (mismo formato que los demás indicadores). */
export function tileEspacio(s, { enlace = false } = {}) {
  if (!s) return `<div class="kpi kpi-espacio"><span class="kpi-t">Espacio disponible</span><strong class="kpi-v kpi-txt">—</strong>
    <span class="kpi-d">${conServidor && !e.usuario ? '<a href="/.auth/login/aad?post_login_redirect_uri=/panel.html">Inicia sesión</a> para verlo' : 'No se pudo calcular'}</span></div>`;
  const p = Math.round((s.porcentaje || 0) * 100), nivel = nivelEspacio(s);
  const Etiq = enlace ? 'button' : 'div';
  return `<${Etiq} ${enlace ? 'type="button" data-ir-salud' : ''} class="kpi kpi-espacio ${nivel !== 'ok' ? 'atencion' : ''}" ${enlace ? 'title="Ver detalle en Salud"' : ''}>
    <span class="kpi-t">Espacio disponible</span>
    <strong class="kpi-v kpi-txt">${bytes(libre_(s))}</strong>
    <span class="kpi-d">de ${num(s.cuotaGB)} GB (usado ${p} %) · ${duracion(s)}</span>
    <span class="est-barra ${nivel}" role="meter" aria-valuemin="0" aria-valuemax="100" aria-valuenow="${p}" aria-label="Uso del almacenamiento"><span style="width:${Math.max(1, p)}%"></span></span>
  </${Etiq}>`;
}
const libre_ = libreDe;

export function iniciarSalud() {
  $('saRecalcular').addEventListener('click', () => cargarSalud(true));
}

export async function cargarSalud(recalcular = false) {
  if (conServidor && !e.usuario) {
    $('saNube').innerHTML = '<p class="p-resumen">Para ver la salud del sistema <a href="/.auth/login/aad?post_login_redirect_uri=/panel.html%23salud">inicia sesión con tu cuenta @monfrut.cl</a>.</p>';
    $('saTelefonos').innerHTML = ''; return;
  }
  $('saNube').innerHTML = '<p class="p-cargando">Calculando el uso del almacenamiento…</p>';
  const [s, disp] = await Promise.all([espacioNube({ forzar: recalcular }).then(x => x || { error: 'sin datos' }).catch(err => ({ error: err.message })), fuente.dispositivos().catch(() => [])]);
  renderNube(s);
  renderTelefonos(disp);
}

function renderNube(s) {
  if (s.error) { $('saNube').innerHTML = `<p class="p-error">No se pudo calcular: ${escapeHtml(s.error)}</p>`; return; }
  const p = Math.round((s.porcentaje || 0) * 100);
  const nivel = p >= 90 ? 'critico' : p >= 70 ? 'alto' : 'ok';
  const meses = Object.keys(s.asistenciasPorMes || {}).sort().slice(-12);
  const tablas = Object.entries(s.tablas || {}).filter(([, t]) => t.filas).sort((a, b) => b[1].filas - a[1].filas);
  const proy = s.mesesRestantes === null || s.mesesRestantes === undefined ? 'sin crecimiento medible aún'
    : s.mesesRestantes > 120 ? 'más de 10 años' : `${num(s.mesesRestantes)} ${s.mesesRestantes === 1 ? 'mes' : 'meses'}`;
  $('saNube').innerHTML = `
    ${s.vistaPrevia ? '<p class="nota">Vista previa: se calcula con lo guardado en este navegador.</p>' : ''}
    <div class="kpis">
      ${tileEspacio(s)}
      <div class="kpi principal"><span class="kpi-t">Espacio usado</span><strong class="kpi-v">${bytes(s.usado)}</strong>
        <span class="kpi-d">${p} % de la cuota de ${num(s.cuotaGB)} GB</span>
        <span class="est-barra ${nivel}" role="meter" aria-valuemin="0" aria-valuemax="100" aria-valuenow="${p}" aria-label="Uso de la cuota"><span style="width:${Math.max(1, p)}%"></span></span></div>
      <div class="kpi"><span class="kpi-t">Fotos y documentos</span><strong class="kpi-v">${num(s.fotos?.cantidad)}</strong><span class="kpi-d">${bytes(s.fotos?.bytes)}</span></div>
      <div class="kpi"><span class="kpi-t">Registros en tablas</span><strong class="kpi-v">${num(Object.values(s.tablas || {}).reduce((x, t) => x + t.filas, 0))}</strong><span class="kpi-d">≈ ${bytes(s.tablasBytes)}</span></div>
      <div class="kpi"><span class="kpi-t">Crecimiento mensual</span><strong class="kpi-v kpi-txt">${bytes(s.crecimientoMensual)}</strong><span class="kpi-d">promedio de ${(s.mesesBase || []).map(m => MESES[Number(m.slice(5)) - 1].slice(0, 3)).join(', ') || '—'}</span></div>
      <div class="kpi ${nivel !== 'ok' ? 'atencion' : ''}"><span class="kpi-t">A este ritmo, queda espacio para</span><strong class="kpi-v kpi-txt">${proy}</strong><span class="kpi-d">según la cuota definida (${num(s.cuotaGB)} GB)</span></div>
    </div>
    <div class="g-grid">
      <article class="g-card"><h3>Asistencias por mes</h3>${columnas(meses.map((m, i) => ({ etiqueta: (i === 0 || m.endsWith('-01')) ? `${MESES[Number(m.slice(5)) - 1].slice(0, 3)}'${m.slice(2, 4)}` : MESES[Number(m.slice(5)) - 1].slice(0, 3), valor: s.asistenciasPorMes[m],
        tip: `<strong>${nombreMes(m)}</strong><br>${num(s.asistenciasPorMes[m])} asistencias` })), { vacio: 'Sin asistencias.' })}</article>
      <article class="g-card"><h3>Detalle por tabla</h3><div class="p-tabla-wrap f-scroll"><table class="p-tabla"><thead><tr><th>Tabla</th><th class="num">Registros</th><th class="num">Tamaño aprox.</th></tr></thead>
        <tbody>${tablas.map(([n, t]) => `<tr><td>${escapeHtml(n)}</td><td class="num">${num(t.filas)}</td><td class="num">${bytes(t.bytesAprox)}</td></tr>`).join('')}
        <tr><td>Fotos (Blob Storage)</td><td class="num">${num(s.fotos?.cantidad)}</td><td class="num">${bytes(s.fotos?.bytes)}</td></tr></tbody></table></div>
        <p class="nota">Las fotos se miden exacto; las tablas, aproximado. Calculado ${new Date(s.calculadoEn).toLocaleString('es-CL')}.</p></article>
    </div>`;
}

function renderTelefonos(lista) {
  const conAlerta = lista.filter(d => alertasTelefono(d).length).length;
  $('saTelefonos').innerHTML = `
    <p class="p-resumen"><strong>${num(lista.length)}</strong> ${lista.length === 1 ? 'teléfono' : 'teléfonos'} han informado su estado${conAlerta ? ` · <strong class="txt-error">${conAlerta} con alertas</strong>` : ' · sin alertas'}.</p>
    <div class="p-tabla-wrap"><table class="p-tabla"><thead><tr><th>Usuario</th><th>Empresa</th><th>Última conexión</th><th>Versión</th>
      <th class="num">Pendientes</th><th class="num">Rechazadas</th><th>Último envío correcto</th><th>Espacio</th><th>Alertas</th></tr></thead>
    <tbody>${lista.length ? lista.map(d => {
      const pend = Object.values(d.pendientes || {}).reduce((s, x) => s + x, 0);
      const uso = d.almacenamiento?.cuota ? Math.round((d.almacenamiento.usado / d.almacenamiento.cuota) * 100) : null;
      const al = alertasTelefono(d);
      return `<tr><td>${escapeHtml(d.usuarioNombre || '—')}<br><span class="tenue">${escapeHtml(d.dispositivoId)}</span></td>
        <td>${escapeHtml(d.empresaId ? nombreEmpresa(d.empresaId) : '—')}</td><td>${escapeHtml(hace(d.vistoEn))}</td>
        <td>${escapeHtml(d.version || '—')}${d.version && VERSION_ACTUAL && d.version !== VERSION_ACTUAL ? ' <span class="chip-falta">Antigua</span>' : ''}</td>
        <td class="num">${pend ? `<strong>${num(pend)}</strong>` : '0'}</td><td class="num">${num(d.errores || 0)}</td><td>${escapeHtml(hace(d.ultimoEnvioOk))}</td>
        <td>${uso === null ? '—' : `${uso} %`}${d.almacenamiento?.persistente ? '' : ' <span class="tenue">(no protegido)</span>'}</td>
        <td>${al.length ? al.map(([n, t]) => `<span class="alerta-mini ${n}">${escapeHtml(t)}</span>`).join('') : '<span class="tenue">—</span>'}</td></tr>`;
    }).join('') : '<tr><td colspan="9" class="p-vacio">Ningún teléfono ha informado todavía. Aparecen al abrir la app con señal (versión 3.2.0 o más nueva).</td></tr>'}</tbody></table></div>`;
}
