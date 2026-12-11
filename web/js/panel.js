// panel.js — Panel web de la oficina (Fase 2): Inicio, Asistencia, Personas y Contratistas.
// Con servidor lee y escribe en Azure; sin servidor (vista previa) usa los datos de este navegador.
import { CONFIG } from './config.js';
import {
  $, e, TODAS, conServidor, fuente, nav, aviso, cargarMaestros, activarTooltips, escapeHtml, rango, EMPRESA_POR_DEFECTO, nuevoId,
} from './panel-base.js';
import { listarEmpresas, colorTexto } from './empresas.js';
import { iniciarInicio, renderInicio, llenarContratistasInicio } from './panel-inicio.js';
import { iniciarAsistencia, llenarFiltrosAsistencia, cargar as cargarAsistencia, filtrarAsistencia } from './panel-asistencia.js';
import { iniciarPersonas, prepararPersonas, abrirFicha, filtrarPersonas } from './panel-personas.js';
import { iniciarContratistas, prepararContratistas, abrirContratista, filtrarContratistas } from './panel-contratistas.js';
import { iniciarAuditoria, cargarAuditoria, filtrarAuditoria } from './panel-auditoria.js';
import { iniciarSalud, cargarSalud } from './panel-salud.js';
import { iniciarRapidas } from './panel-rapidas.js';
import { iniciarAppCelular } from './panel-app.js';
import { iniciarBuses, cargarBuses } from './panel-buses.js';
import { iniciarCredenciales } from './panel-credenciales.js';

const VISTAS = ['inicio', 'asistencia', 'buses', 'personas', 'contratistas', 'auditoria', 'salud'];
let vista = 'inicio';
const cargadas = new Set();
const guardar = (k, x) => { try { localStorage.setItem(k, x); } catch { /* preferencia no crítica */ } };
const leer = (k) => { try { return localStorage.getItem(k); } catch { return null; } };

/* ---------------- Tema ---------------- */
const SOL = '<svg viewBox="0 0 24 24" aria-hidden="true"><circle cx="12" cy="12" r="4.5" fill="none" stroke="currentColor" stroke-width="2"/><path d="M12 2v2.5M12 19.5V22M2 12h2.5M19.5 12H22M4.9 4.9l1.8 1.8M17.3 17.3l1.8 1.8M4.9 19.1l1.8-1.8M17.3 6.7l1.8-1.8" stroke="currentColor" stroke-width="2" stroke-linecap="round"/></svg>';
const LUNA = '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M20 14.5A8 8 0 0 1 9.5 4a8 8 0 1 0 10.5 10.5z" fill="none" stroke="currentColor" stroke-width="2" stroke-linejoin="round"/></svg>';
function tema(t, persistir) {
  document.documentElement.dataset.theme = t;
  $('metaTema').content = t === 'dark' ? '#171e1b' : '#ffffff';
  $('btnTema').innerHTML = t === 'dark' ? SOL : LUNA;
  $('btnTema').setAttribute('aria-label', t === 'dark' ? 'Cambiar a modo día' : 'Cambiar a modo noche');
  if (persistir) guardar('asistencia.tema', t);
}

/* ---------------- Sesión y empresas ---------------- */
async function cargarSesion() {
  if (!conServidor) { $('pUsuario').textContent = 'Vista previa'; return; }
  try {
    const cp = (await (await fetch('/.auth/me', { cache: 'no-store' })).json())?.clientPrincipal;
    const correo = String(cp?.userDetails || '').toLowerCase();
    const dominio = correo.split('@')[1] || '';
    e.usuario = cp && (!CONFIG.dominiosPermitidos?.length || CONFIG.dominiosPermitidos.includes(dominio)) ? correo : null;
  } catch { e.usuario = null; }
  e.puedeEditar = Boolean(e.usuario);
  $('pUsuario').innerHTML = e.usuario
    ? `${escapeHtml(e.usuario)} · <a href="/.auth/logout?post_logout_redirect_uri=/panel.html">Cerrar sesión</a>`
    : '<a href="/.auth/login/aad?post_login_redirect_uri=/panel.html">Iniciar sesión</a> <span class="nota">para editar y ver documentos</span>';
}

async function cargarEmpresas() {
  try { e.empresas = await fuente.empresas(); } catch { e.empresas = await listarEmpresas(); }
  try { e.esAdmin = (await fuente.yo())?.rol === 'ADMIN'; } catch { e.esAdmin = false; }
  const validas = e.empresas.map(x => x.id).concat(e.esAdmin ? [TODAS] : []);
  const g = leer('panel.empresa');
  e.empresa = validas.includes(g) ? g : (validas.includes(EMPRESA_POR_DEFECTO) ? EMPRESA_POR_DEFECTO : validas[0]);
  $('fEmpresa').innerHTML = e.empresas.map(x => `<option value="${escapeHtml(x.id)}">${escapeHtml(x.nombre)}</option>`).join('') +
    (e.esAdmin ? `<option value="${TODAS}">Todas las empresas</option>` : '');
  $('fEmpresa').value = e.empresa;
  colorear();
}

function colorear() {
  const emp = e.empresas.find(x => x.id === e.empresa);
  const color = e.empresa === TODAS ? '#5b6470' : (emp?.color || '#5b6470');
  document.body.style.setProperty('--empresa', color);
  document.body.style.setProperty('--empresa-texto', colorTexto(color));
  $('pEmpresa').textContent = e.empresa === TODAS ? 'Todas las empresas' : (emp?.nombre || e.empresa);
  document.body.classList.toggle('p-todas', e.empresa === TODAS);
}

async function recargarDatos() {
  try { await cargarMaestros(); }
  catch (err) { aviso(`No se pudieron cargar personas y contratistas: ${err.message}`, 'error'); }
  llenarContratistasInicio(); llenarFiltrosAsistencia(); prepararPersonas();
  cargadas.clear();
  await mostrar(vista);
}

/** Un inicio de sesión en el panel queda en la bitácora (una vez por sesión del navegador). */
function anotarInicioSesion() {
  if (!conServidor || !e.usuario) return;
  try { if (sessionStorage.getItem('panel.sesionAnotada') === e.usuario) return; sessionStorage.setItem('panel.sesionAnotada', e.usuario); } catch { /* sin almacenamiento */ }
  const id = crypto.randomUUID ? crypto.randomUUID() : nuevoId();
  fuente.eventoPanel({ id, tipo: 'INICIO_SESION_PANEL', fecha: new Date().toISOString(), detalle: `${e.usuario} abrió el panel web`, empresaId: e.empresa === TODAS ? '' : e.empresa }).catch(() => {});
}

/* ---------------- Navegación ---------------- */
async function mostrar(v, opciones = {}) {
  vista = VISTAS.includes(v) ? v : 'inicio';
  guardar('panel.vista', vista);
  if (location.hash !== `#${vista}`) history.replaceState(null, '', `#${vista}`);
  document.querySelectorAll('[data-vista]').forEach(b => b.setAttribute('aria-current', b.dataset.vista === vista ? 'page' : 'false'));
  document.querySelectorAll('.p-seccion').forEach(s => { s.hidden = s.id !== `s-${vista}`; });
  if (vista === 'inicio') await renderInicio();
  if (vista === 'asistencia') {
    if (opciones.rango) { const [d, h] = rango(opciones.rango); $('aDesde').value = d; $('aHasta').value = h; }
    if (opciones.filtro || opciones.persona !== undefined || opciones.contratistaId !== undefined) await filtrarAsistencia(opciones);
    else if (!cargadas.has('asistencia')) await cargarAsistencia();
  }
  if (vista === 'buses') await cargarBuses();
  if (vista === 'personas' && opciones.filtro) filtrarPersonas(opciones);
  if (vista === 'contratistas') { if (opciones.filtro) filtrarContratistas(opciones); await prepararContratistas(); }
  if (vista === 'auditoria') { if (opciones.texto !== undefined) await filtrarAuditoria(opciones); else if (!cargadas.has('auditoria')) await cargarAuditoria(); }
  if (vista === 'salud') await cargarSalud();
  cargadas.add(vista);
}

nav.ir = (v, opciones) => mostrar(v, opciones);
nav.abrirPersona = (rutK) => abrirFicha(rutK);
nav.abrirContratista = (id) => abrirContratista(id);

/* ---------------- Inicio ---------------- */
async function init() {
  tema(document.documentElement.dataset.theme || 'light', false);
  $('btnTema').addEventListener('click', () => tema(document.documentElement.dataset.theme === 'dark' ? 'light' : 'dark', true));
  $('pFuente').textContent = conServidor
    ? 'Datos de todos los teléfonos, desde la base central en Azure.'
    : 'Vista previa: muestra solo los datos guardados en este navegador.';
  activarTooltips();
  iniciarInicio(); iniciarAsistencia(); iniciarPersonas(); iniciarContratistas(); iniciarAuditoria(); iniciarSalud();
  iniciarAppCelular();
  iniciarBuses(); iniciarCredenciales();
  $('btnRecargar').addEventListener('click', () => { $('btnRecargar').disabled = true; location.reload(); });
  iniciarRapidas({ despuesDeCambio: () => { cargadas.delete('inicio'); if (vista === 'asistencia') cargarAsistencia(); } });

  document.querySelectorAll('[data-vista]').forEach(b => b.addEventListener('click', (ev) => { ev.preventDefault(); mostrar(b.dataset.vista); }));
  $('fEmpresa').addEventListener('change', async () => {
    e.empresa = $('fEmpresa').value; guardar('panel.empresa', e.empresa); colorear(); await recargarDatos();
  });
  document.addEventListener('click', (ev) => {
    const f = ev.target.closest('[data-ficha]'); if (f) { ev.preventDefault(); abrirFicha(f.dataset.ficha); return; }
    const c = ev.target.closest('[data-cficha]'); if (c) { ev.preventDefault(); abrirContratista(c.dataset.cficha); return; }
    const x = ev.target.closest('[data-cerrar]'); if (x) x.closest('dialog')?.close();
  });
  window.addEventListener('panel:datos', () => {
    llenarContratistasInicio(); llenarFiltrosAsistencia(); prepararPersonas();
    if (vista === 'inicio') renderInicio();
    if (vista === 'contratistas') prepararContratistas();
  });

  await cargarSesion();
  await cargarEmpresas();
  anotarInicioSesion();
  try { await cargarMaestros(); } catch (err) { aviso(`No se pudieron cargar personas y contratistas: ${err.message}`, 'error'); }
  llenarContratistasInicio(); llenarFiltrosAsistencia(); prepararPersonas();
  const inicial = location.hash.slice(1) || leer('panel.vista') || 'inicio';
  await mostrar(inicial);
  document.body.classList.add('listo');
}

init();
