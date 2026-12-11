// app.js — Interfaz: conecta la UI con los módulos de datos, asistencia, búsqueda y sincronización.
import { CONFIG } from './config.js';
import { openDB, getMeta, setMeta, solicitarAlmacenamientoPersistente, resumenDocumentos } from './db.js';
import { crearRapida, pendientesDeIdentificar, identificarRapida, descargarRapidas } from './rapidas.js';
import { iniciarInstalacion } from './instalar.js';
import qrcode from './vendor/qrcode.js';
import { TIPOS_DOCUMENTO, procesarFoto, crearRegistroDocumento, guardarDocumento, documentosDe, eliminarDocumentoPendiente, faltantes, rutDesdeFoto, nombreTipo } from './documentos.js';
import { pasarAsistencia, asistenciasDelDia, presenteEnOtrasEmpresas, obtenerHistorial, filtrarHistorial, generarCSV, SYNC } from './attendance.js';
import { listarEmpresas, obtenerEmpresaActiva, fijarEmpresaActiva, empresasDe, habilitadoEn, colorTexto, EMPRESA_POR_DEFECTO } from './empresas.js';
import { sembrarTrabajadores, listarTrabajadores, actualizarTrabajador, crearTrabajador, habilitarEnEmpresa } from './trabajadores.js';
import { AUTH_CONFIG, obtenerSesion, iniciarSesionDemo, iniciarSesionAbierta, cerrarSesion, irALogin, puedeAgregarTrabajadores, puedeGestionarContratistas } from './auth.js';
import { sembrarContratistas, listarContratistas, crearContratista, actualizarContratista } from './contratistas.js';
import { sembrarUsuarios, listarUsuarios } from './usuarios.js';
import { iniciarMonitorConexion, contarPendientes, sincronizarPendientes, backendConfigurado, descargarMaestros } from './sync.js';
import { registrarEvento, enviarEventos, descargarMarcasDelDia, estadoAlmacenamiento, liberarFotosEnviadas, colaPendiente, reportarEstado, formatoBytes, VERSION } from './salud-telefono.js';
import { crearIndice, buscar, resaltar, resaltarRut, rutDesdeCodigo } from './search.js';
import { escanerDisponible, iniciarEscaner, detenerEscaner } from './scanner.js';
import { iniciarModoBus } from './modo-bus.js';
import { busAbierto, descargarFrecuentes } from './bus.js';
import { fechaLocal, fechaLarga, formatearFecha, escapeHtml, coincide, compactar, generarUUID, validarRut } from './utils.js';

// localStorage SOLO para preferencias simples (nunca asistencias)
const PREF_TECLADO = 'asistencia.teclado';
const PREF_TEMA = 'asistencia.tema';
const PASO = 40;                // filas que se dibujan por tanda
const LIMITE_HISTORIAL = 300;

const estado = {
  empresas: [],            // empresas configuradas (tabla Empresas)
  empresaActiva: null,     // { id, nombre, color }: TODA asistencia se registra para esta empresa
  todosTrabajadores: [],   // personas de todas las empresas (para habilitar en otra empresa)
  fechaHoy: fechaLocal(),
  trabajadores: [],
  contratistas: new Map(),
  usuarios: [],
  usuarioActual: null,   // viene de la sesión de la plataforma
  origenSesion: null,
  asistenciasHoy: new Map(),
  indice: [],
  porRut: new Map(),
  dispositivoId: null,
  enProceso: new Set(),
  filtro: { texto: '', contratistaId: '', estado: 'pendientes' },
  limite: PASO,
  resultados: [],
  historial: [],
  vista: 'asistencia',
  maestroTexto: '',
  maestroLimite: PASO,
  maestroFiltro: '',
  resumenDocs: new Map(),   // trabajadorId -> { total, tipos:Set }
  fotosNuevo: [],           // fotos tomadas en el formulario de persona nueva (aún sin guardar)
  procesandoFoto: null,     // tipo que se está procesando
  captura: null,            // { modo: 'nuevo'|'existente', tipo }
  docsTrabajadorId: null,
  usarGaleria: false,
  rapidasPend: [],         // asistencias rápidas de la empresa activa aún sin identificar
  fotoRapida: null,         // foto tomada en el formulario de asistencia rápida (aún sin guardar)
  rapidaActual: null,       // la que se está completando
  porCredencial: new Map(), // código de credencial (QR impreso) → persona (todas las empresas)
  busUI: null,              // Modo Bus (pantalla completa)
  rapidaBusId: null,        // asistencia rápida abierta desde un bus
  nuevoBus: null,           // persona nueva agregada desde un bus
};

const $ = (id) => document.getElementById(id);
const canal = 'BroadcastChannel' in window ? new BroadcastChannel('asistencia-terreno') : null;

/* ---------- Arranque ---------- */
async function init() {
  if (location.protocol === 'file:') $('avisoProtocolo').hidden = false;
  try {
    await openDB();
    if (backendConfigurado()) {
      await descargarMaestros(); // con servidor: datos reales desde Azure (sin conexión se usan los ya guardados)
    } else {
      await sembrarContratistas(); // sin servidor: datos de ejemplo para probar
      await sembrarTrabajadores();
      await sembrarUsuarios();
    }
    estado.dispositivoId = await obtenerDispositivoId();
    await cargarEmpresas();
    await cargarMaestros();
    restaurarPreferencias();
    await cargarAsistenciasHoy();
    await cargarRapidas();
    estado.resumenDocs = await resumenDocumentos();
    const ses = await obtenerSesion();
    estado.usuarioActual = ses.usuario;
    estado.origenSesion = ses.origen || null;
    estado.motivoSinSesion = ses.motivo || null;
  } catch (e) {
    console.error(e);
    $('listaTrabajadores').innerHTML = `<li class="vacio error">No se pudo abrir la base de datos local: ${escapeHtml(e.message)}. Revisa que el navegador no esté en modo incógnito.</li>`;
    return;
  }
  configurarEventos();
  estado.busUI = iniciarModoBus({
    estado, toast, preguntar, marcar: marcarDesdeBus, habilitar: habilitarParaBus, reactivar: reactivarParaBus,
    abrirRapida: (o) => abrirRapida(o), abrirNuevo: (prefill, o) => abrirNuevo(prefill, o),
    alCambiarBus: ({ enviar = false } = {}) => { renderBotonBus(); actualizarPendientes(); if (enviar) programarEnvio(800); },
  });
  $('btnBus').addEventListener('click', () => estado.busUI.abrir());
  iniciarTema();
  iniciarInstalacion($('btnInstalar'), {
    alInstalar: () => toast('App instalada: ábrela desde el ícono «Asistencia» de tu pantalla de inicio.'),
    mostrarPasos: (pasos) => { $('instalarPasos').innerHTML = pasos.map(p => `<li>${p}</li>`).join(''); $('dlgInstalar').showModal(); },
  });
  $('cerrarInstalar').addEventListener('click', () => $('dlgInstalar').close());
  $('btnRecargar').addEventListener('click', recargarApp);
  $('btnQr').addEventListener('click', abrirQr);
  $('qrCerrar').addEventListener('click', () => $('dlgQr').close());
  $('dlgQr').addEventListener('close', cerrarQr);
  document.addEventListener('visibilitychange', async () => { // al volver a la app, la pantalla se apaga sola de nuevo si no se pide
    if (document.visibilityState === 'visible' && $('dlgQr').open && !qrWake) { try { qrWake = await navigator.wakeLock?.request('screen'); } catch { /* */ } }
  });
  renderTodo();
  iniciarMonitorConexion(onConexion);
  await actualizarPendientes();
  vigilarCambioDeDia();
  iniciarEnvioAutomatico();
  registrarServiceWorker();
  ajustarAltoCabecera();
  const persist = await solicitarAlmacenamientoPersistente();
  $('persistInfo').textContent = persist === true ? 'activado' : persist === false ? 'no otorgado por el navegador' : 'no disponible';
  $('dispId').textContent = estado.dispositivoId;
  $('syncInfo').textContent = backendConfigurado() ? 'configurado' : 'aún no configurado';
  mostrarEspacio();
  if (!estado.usuarioActual) mostrarPantallaSesion(estado.motivoSinSesion);
  else if (!estado.empresaElegida) abrirSelectorEmpresa({ obligatorio: true });
  renderBotonBus();
  if (estado.empresaElegida && navigator.onLine) descargarFrecuentes(estado.empresaActiva.id).catch(() => {});
}

async function obtenerDispositivoId() {
  let id = await getMeta('dispositivoId');
  if (!id) {
    id = 'DEVICE-' + generarUUID().slice(0, 8).toUpperCase();
    await setMeta('dispositivoId', id);
  }
  return id;
}

async function cargarMaestros() {
  const [t, c, u] = await Promise.all([listarTrabajadores(), listarContratistas(), listarUsuarios()]);
  const emp = estado.empresaActiva.id;
  estado.todosTrabajadores = t;
  // Todo lo que se ve y se marca es de la EMPRESA ACTIVA: así es imposible marcar en la empresa equivocada
  estado.trabajadores = t.filter(x => habilitadoEn(x, emp));
  estado.contratistas = new Map(c.map(x => [x.id, x]));               // todos (para mostrar nombres)
  estado.contratistasEmpresa = c.filter(x => habilitadoEn(x, emp));   // los de esta empresa (para elegir)
  estado.usuarios = u;
  // Se buscan los activos y también los BLOQUEADOS (para mostrar el motivo en vez de "no encontrado")
  const activos = estado.trabajadores.filter(x => x.activo !== false || x.estado === 'BLOQUEADO'); // solo la empresa activa
  estado.indice = crearIndice(activos, estado.contratistas);
  estado.porRut = new Map(activos.map(x => [compactar(x.rut), x]));
  // Credenciales con QR: se reconocen sin señal (el código viene con la lista de personas)
  estado.porCredencial = new Map(t.filter(x => x.credencial).map(x => [String(x.credencial).toUpperCase(), x]));
}

async function cargarAsistenciasHoy() {
  // Asistencias de HOY en la empresa activa, asociadas por RUT (una persona puede tener ids antiguos)
  const lista = await asistenciasDelDia(estado.fechaHoy, estado.empresaActiva.id);
  const porRut = new Map(lista.map(a => [a.rutK || compactar(a.rut), a]));
  estado.asistenciasHoy = new Map();
  for (const t of estado.trabajadores) {
    const a = porRut.get(t.rutCompacto || compactar(t.rut));
    if (a) estado.asistenciasHoy.set(t.id, a);
  }
}

/* ---------- Empresa activa ---------- */
const nombreEmpresa = (id) => estado.empresas.find(e => e.id === (id || EMPRESA_POR_DEFECTO))?.nombre || id || EMPRESA_POR_DEFECTO;
const colorEmpresa = (id) => estado.empresas.find(e => e.id === (id || EMPRESA_POR_DEFECTO))?.color || '#888';
async function cargarEmpresas() {
  estado.empresas = await listarEmpresas();
  const guardada = await obtenerEmpresaActiva();
  estado.empresaElegida = !!guardada && estado.empresas.some(e => e.id === guardada);
  estado.empresaActiva = estado.empresas.find(e => e.id === guardada) || estado.empresas.find(e => e.id === EMPRESA_POR_DEFECTO) || estado.empresas[0];
  aplicarColorEmpresa();
}

function aplicarColorEmpresa() {
  const e = estado.empresaActiva;
  const r = document.documentElement.style;
  r.setProperty('--empresa', e.color);
  r.setProperty('--empresa-texto', colorTexto(e.color));
  const meta = document.getElementById('metaTema');
  if (meta) meta.content = e.color;
  const b = $('btnEmpresa');
  if (b) {
    $('empresaNombre').textContent = e.nombre.toUpperCase();
    b.setAttribute('aria-label', `Empresa activa: ${e.nombre}. Cambiar empresa`);
  }
}

function abrirSelectorEmpresa({ obligatorio = false } = {}) {
  $('tEmpresa').textContent = obligatorio ? '¿Para qué empresa pasas asistencia?' : 'Cambiar empresa';
  $('listaEmpresas').innerHTML = estado.empresas.map(e => `
    <li><button type="button" class="empresa-opcion ${e.id === estado.empresaActiva.id && !obligatorio ? 'actual' : ''}"
      data-empresa="${escapeHtml(e.id)}" style="--c:${escapeHtml(e.color)};--t:${colorTexto(e.color)}">
      <span class="empresa-punto" aria-hidden="true"></span>
      <strong>${escapeHtml(e.nombre)}</strong>
      ${e.id === estado.empresaActiva.id && !obligatorio ? '<span class="empresa-actual">Activa ahora</span>' : ''}
    </button></li>`).join('');
  $('cerrarEmpresa').hidden = obligatorio;
  $('dlgEmpresa').showModal();
}

async function elegirEmpresa(id) {
  const e = estado.empresas.find(x => x.id === id);
  if (!e) return;
  const primeraVez = !estado.empresaElegida;
  if (!primeraVez && e.id === estado.empresaActiva.id) { $('dlgEmpresa').close(); return; }
  if (!primeraVez) {
    const ok = await preguntar({
      titulo: `Vas a pasar asistencia para ${e.nombre.toUpperCase()}`,
      texto: `Todas las marcas que hagas desde ahora en este teléfono quedarán registradas en ${e.nombre}. ¿Confirmas?`,
      si: `Sí, cambiar a ${e.nombre}`, color: e.color,
    });
    if (!ok) return;
  }
  $('dlgEmpresa').close();
  evento('CAMBIO_EMPRESA', primeraVez ? `Eligió ${e.nombre}` : `Cambió de ${estado.empresaActiva?.nombre || '—'} a ${e.nombre}`,
    { desde: primeraVez ? null : estado.empresaActiva?.id, hacia: e.id }, e.id);
  await fijarEmpresaActiva(e.id);
  estado.empresaActiva = e;
  estado.empresaElegida = true;
  estado.filtro.contratistaId = '';
  aplicarColorEmpresa();
  estado.busUI?.reiniciar(); // un bus pertenece a una empresa
  await cargarMaestros();
  await cargarAsistenciasHoy();
  await cargarRapidas();
  limpiarBusqueda(false);
  renderTodo();
  renderBotonBus();
  if (navigator.onLine) descargarFrecuentes(e.id).catch(() => {});
  confirmar(e.nombre.toUpperCase(), 'Empresa activa', e.color);
  refrescarMarcasRemotas();
  reportarEstado(datosEstado(), { forzar: true });
}

/** Diálogo de confirmación propio (no bloquea el navegador como confirm()). */
function preguntar({ titulo, texto, si = 'Confirmar', no = 'Cancelar', color = null, peligro = false }) {
  return new Promise((resolve) => {
    const d = $('dlgPregunta');
    $('pTitulo').textContent = titulo;
    $('pTexto').textContent = texto;
    const bSi = $('pSi'), bNo = $('pNo');
    bSi.textContent = si; bNo.textContent = no;
    bSi.style.background = color || (peligro ? 'var(--ambar)' : '');
    bSi.style.color = color ? colorTexto(color) : '';
    const fin = (v) => { bSi.onclick = bNo.onclick = null; d.onclose = null; if (d.open) d.close(); resolve(v); };
    bSi.onclick = () => fin(true);
    bNo.onclick = () => fin(false);
    d.onclose = () => fin(false);
    d.showModal();
    bNo.focus();
  });
}

function pref(k, v) {
  try { if (v === undefined) return localStorage.getItem(k); localStorage.setItem(k, v); } catch { return null; }
}

function restaurarPreferencias() {
  ponerTeclado(pref(PREF_TECLADO) === 'numeric' ? 'numeric' : 'text', false);
}

function ajustarAltoCabecera() {
  const fijar = () => document.documentElement.style.setProperty('--alto-cabecera', $('topbar').offsetHeight + 'px');
  fijar();
  window.addEventListener('resize', fijar);
}

/* ---------- Cambio de día: compara fecha calendario local, sin temporizadores de 24 h ---------- */
function vigilarCambioDeDia() {
  const revisar = async () => {
    const hoy = fechaLocal();
    if (hoy === estado.fechaHoy) return;
    estado.fechaHoy = hoy;
    await cargarAsistenciasHoy();
    renderTodo();
    toast(`Nuevo día: ${formatearFecha(hoy)}. Asistencia disponible para todos.`);
  };
  setInterval(revisar, 30000);
  document.addEventListener('visibilitychange', () => { if (!document.hidden) revisar(); });
  window.addEventListener('focus', revisar);
  estado.revisarDia = revisar;
}

/* ---------- Pasar asistencia ---------- */
async function onPasar(trabajadorId, origen = 'lista') {
  if (!estado.usuarioActual) { mostrarPantallaSesion('sin-sesion'); return; }
  if (estado.enProceso.has(trabajadorId)) return; // bloquea doble toque
  await estado.revisarDia();
  const trab = estado.trabajadores.find(t => t.id === trabajadorId);
  if (!trab) return;

  estado.enProceso.add(trabajadorId);
  renderLista();
  try {
    // Alerta: ¿ya está presente HOY en otra empresa?
    const otras = await presenteEnOtrasEmpresas(trab.rut, estado.fechaHoy, estado.empresaActiva.id);
    if (otras.length) {
      navigator.vibrate?.([80, 60, 80]);
      const o = otras[0];
      const ok = await preguntar({
        titulo: `${trab.nombre} ya está presente hoy en ${nombreEmpresa(o.empresaId).toUpperCase()}`,
        texto: `Lo marcó ${o.registradoPorNombre} a las ${o.hora.slice(0, 5)}. ¿Marcarlo también en ${estado.empresaActiva.nombre}?`,
        si: `Sí, marcar en ${estado.empresaActiva.nombre}`, peligro: true,
      });
      if (!ok) return;
    }
    const res = await pasarAsistencia({
      trabajador: trab,
      contratista: estado.contratistas.get(trab.contratistaId) || null,
      usuario: estado.usuarioActual,
      dispositivoId: estado.dispositivoId,
      empresa: estado.empresaActiva,
      metodo: origen === 'escaner' ? 'CARNET' : 'MANUAL',
    });
    if (res && res.ok) {
      estado.asistenciasHoy.set(trabajadorId, res.registro);
      navigator.vibrate?.(60);
      confirmar(`${trab.nombre}`, `Presente ${res.registro.hora.slice(0, 5)}`);
      canal?.postMessage({ tipo: 'asistencia' });
      // Modo rápido: limpiar la búsqueda y dejar listo para la siguiente persona
      if (origen !== 'escaner' && estado.filtro.texto) limpiarBusqueda(true);
    } else if (res && res.duplicado) {
      await cargarAsistenciasHoy();
      const ex = estado.asistenciasHoy.get(trabajadorId);
      navigator.vibrate?.([80, 60, 80]);
      toast(`${trab.nombre} ya estaba presente${ex ? ` desde las ${ex.hora.slice(0, 5)} (${ex.registradoPorNombre})` : ''}.`, 'aviso');
    }
  } catch (e) {
    console.error(e);
    toast(`No se guardó la asistencia: ${e.message}`, 'error');
  } finally {
    estado.enProceso.delete(trabajadorId);
    renderChips();
    renderResumen();
    renderLista();
    actualizarPendientes();
    programarEnvio(); // con señal, la marca se envía de inmediato (sin esperar a recargar)
  }
}

/* ---------- Modo Bus: marcar, habilitar y reactivar (la pantalla del bus está en modo-bus.js) ---------- */
/** Marca a una persona en un bus. Mismas reglas que la lista: una por persona, día y empresa, y alerta si ya está en otra empresa. */
async function marcarDesdeBus({ trabajador: trab, contratista, metodo, busId }) {
  if (!estado.usuarioActual) { mostrarPantallaSesion('sin-sesion'); return { cancelado: true }; }
  await estado.revisarDia();
  const otras = await presenteEnOtrasEmpresas(trab.rut, estado.fechaHoy, estado.empresaActiva.id);
  if (otras.length) {
    const o = otras[0];
    const ok = await preguntar({
      titulo: `${trab.nombre} ya está presente hoy en ${nombreEmpresa(o.empresaId).toUpperCase()}`,
      texto: `Lo marcó ${o.registradoPorNombre} a las ${o.hora.slice(0, 5)}. ¿Registrarlo también en ${estado.empresaActiva.nombre}?`,
      si: `Sí, registrar en ${estado.empresaActiva.nombre}`, peligro: true,
    });
    if (!ok) return { cancelado: true };
  }
  const res = await pasarAsistencia({ trabajador: trab, contratista, usuario: estado.usuarioActual, dispositivoId: estado.dispositivoId,
    empresa: estado.empresaActiva, metodo, busId });
  if (res?.ok) { estado.asistenciasHoy.set(trab.id, res.registro); canal?.postMessage({ tipo: 'asistencia' }); }
  else if (res?.duplicado) await cargarAsistenciasHoy();
  renderChips(); renderResumen(); renderLista();
  actualizarPendientes();
  programarEnvio(); // con señal, la marca se envía de inmediato
  return res;
}

async function habilitarParaBus(t) {
  const donde = empresasDe(t).map(i => estado.empresas.find(e => e.id === i)?.nombre || i).join(' y ');
  const ok = await preguntar({
    titulo: `${t.nombre} está registrada en ${donde}`,
    texto: `¿Habilitarla también en ${estado.empresaActiva.nombre} y registrarla en este bus? Seguirá habilitada en ${donde}.`,
    si: 'Habilitar y registrar', color: estado.empresaActiva.color,
  });
  if (!ok) return null;
  await habilitarEnEmpresa(t.id, estado.empresaActiva.id);
  await cargarMaestros();
  await cargarAsistenciasHoy();
  canal?.postMessage({ tipo: 'maestro' });
  return estado.trabajadores.find(x => x.id === t.id) || null;
}

/** Una persona desactivada que llegó a trabajar se reactiva (igual que al identificar una asistencia rápida). */
async function reactivarParaBus(t) {
  const n = await actualizarTrabajador(t.id, { activo: true });
  await cargarMaestros();
  canal?.postMessage({ tipo: 'maestro' });
  return estado.trabajadores.find(x => x.id === t.id) || n;
}

/** Botón grande del Modo Bus: si hay un bus abierto, invita a volver a él. */
async function renderBotonBus() {
  const b = $('btnBus');
  if (!b || !estado.empresaActiva) return;
  const abierto = estado.empresaElegida ? await busAbierto(estado.empresaActiva.id, estado.fechaHoy).catch(() => null) : null;
  b.classList.toggle('abierto', !!abierto);
  $('bbTitulo').textContent = abierto ? `Volver al bus de ${abierto.contratista}` : 'Modo Bus';
  $('bbSub').textContent = abierto ? `Llegó ${abierto.horaLlegada.slice(0, 5)}${abierto.etiqueta ? ` · ${abierto.etiqueta}` : ''} · sigue abierto: ciérralo con el conteo`
    : 'Pasar asistencia a la bajada del bus: escanea credenciales sin escribir';
}

/* ---------- Búsqueda ---------- */
let busquedaTimer;
function onBuscar(valor) {
  clearTimeout(busquedaTimer);
  busquedaTimer = setTimeout(() => {
    estado.filtro.texto = valor.trim();
    estado.limite = PASO;
    $('btnLimpiar').hidden = !valor;
    renderLista();
  }, 60);
}

function limpiarBusqueda(enfocar) {
  $('buscarTrabajador').value = '';
  estado.filtro.texto = '';
  estado.limite = PASO;
  $('btnLimpiar').hidden = true;
  renderLista();
  if (enfocar) $('buscarTrabajador').focus();
}

function ponerTeclado(modo, enfocar = true) {
  const inp = $('buscarTrabajador');
  inp.inputMode = modo;
  inp.placeholder = modo === 'numeric' ? 'RUT sin puntos' : 'Nombre o RUT';
  $('btnTeclado').textContent = modo === 'numeric' ? 'ABC' : '123';
  $('btnTeclado').setAttribute('aria-label', modo === 'numeric' ? 'Cambiar a teclado de letras' : 'Cambiar a teclado numérico para RUT');
  pref(PREF_TECLADO, modo);
  if (enfocar) { inp.blur(); setTimeout(() => inp.focus(), 30); }
}

/* ---------- Conexión ---------- */
function onConexion(online, cambio) {
  const el = $('estadoConexion');
  el.classList.toggle('online', online);
  el.classList.toggle('offline', !online);
  el.querySelector('.conn-text').textContent = online ? 'Conectado' : 'Sin conexión';
  $('avisoOffline').hidden = online;
  if (cambio) toast(online ? 'Conexión recuperada.' : 'Sin conexión. Puedes seguir pasando asistencia.', online ? 'ok' : 'aviso');
  if (online) { enviarAhora(); if (cambio) refrescarMarcasRemotas(); }
  if (online && cambio && backendConfigurado()) descargarMaestros().then(async r => { if (r.ok) { await cargarMaestros(); renderTodo(); } });
  ajustarAltoCabecera();
}

/* ---------- Envío automático a Azure ----------
 * Con señal, lo pendiente se envía: ~1,5 s después de cada marca, cada 60 s mientras quede algo,
 * al volver a la app y al tocar el aviso amarillo. Sin señal no se intenta (queda guardado en el teléfono). */
let timerEnvio = null, ultimoEnvio = 0, enviando = false;
function programarEnvio(ms = 1500) {
  if (!backendConfigurado()) return;
  clearTimeout(timerEnvio);
  timerEnvio = setTimeout(enviarAhora, ms);
}
async function enviarAhora({ avisar = false } = {}) {
  if (!backendConfigurado() || enviando) return;
  if (!navigator.onLine) { if (avisar) toast('Sin conexión: se enviará cuando vuelva la señal.', 'aviso'); return; }
  enviando = true; ultimoEnvio = Date.now();
  try {
    const r = await sincronizarPendientes();
    estado.ultimoEnvio = { cuando: new Date(), motivo: r.motivo, ok: r.motivo ? estado.ultimoEnvio?.ok : new Date() };
    if (r.motivo && MOTIVOS_ENVIO[r.motivo] && r.motivo !== 'en-curso') errorDeEnvio(r.motivo);
    await enviarEventos().catch(() => {});
    if (avisar) toast(r.motivo ? `No se pudo enviar (${MOTIVOS_ENVIO[r.motivo] || r.motivo}). Se reintentará.` : 'Enviado a la base central.', r.motivo ? 'error' : 'ok');
  } catch (e) { console.error(e); estado.ultimoEnvio = { cuando: new Date(), motivo: 'servidor' }; }
  finally { enviando = false; }
  if (estado.empresaActiva) { // al arrancar puede no haber empresa elegida todavía
    await cargarAsistenciasHoy(); // para que cada fila pase de "Pendiente" a enviada
    await cargarRapidas();
    renderLista();
    if (estado.vista === 'historial') renderHistorial();
    estado.busUI?.refrescar();
  }
  await actualizarPendientes();
  reportarEstado(datosEstado());
}
const MOTIVOS_ENVIO = { red: 'sin respuesta del servidor', sesion: 'sesión vencida', servidor: 'error del servidor', 'en-curso': 'ya se está enviando' };
function iniciarEnvioAutomatico() {
  setInterval(() => { if ((estado.pendientes?.total || 0) > 0) enviarAhora(); }, 60000);
  // Marcas de otros teléfonos: cada 3 minutos con la app a la vista, y al volver a ella
  setInterval(() => { if (!document.hidden) refrescarMarcasRemotas(); }, 180000);
  document.addEventListener('visibilitychange', () => { if (!document.hidden) refrescarMarcasRemotas(); });
  $('estadoConexion').addEventListener('click', abrirEstado);
  $('avisoEspacio').addEventListener('click', abrirEstado);
  $('avisoEspacio').addEventListener('keydown', (ev) => { if (ev.key === 'Enter' || ev.key === ' ') { ev.preventDefault(); abrirEstado(); } });
  $('estadoConexion').addEventListener('keydown', (ev) => { if (ev.key === 'Enter' || ev.key === ' ') { ev.preventDefault(); abrirEstado(); } });
  $('estadoConexion').tabIndex = 0; $('estadoConexion').title = 'Ver estado del teléfono';
  $('dlgEstado').addEventListener('click', onEstadoClick);
  revisarAlmacenamiento();
  refrescarMarcasRemotas();
  reportarEstado(datosEstado(), { forzar: true });
  document.addEventListener('visibilitychange', () => { if (!document.hidden && (estado.pendientes?.total || 0) > 0) programarEnvio(500); });
  const aviso = $('avisoPendientes');
  aviso.setAttribute('role', 'button'); aviso.tabIndex = 0; aviso.title = 'Tocar para enviar ahora';
  aviso.addEventListener('click', () => enviarAhora({ avisar: true }));
  aviso.addEventListener('keydown', (ev) => { if (ev.key === 'Enter' || ev.key === ' ') { ev.preventDefault(); enviarAhora({ avisar: true }); } });
}

function evento(tipo, detalle, datos, empresaId) {
  registrarEvento(tipo, { detalle, datos, usuarioNombre: estado.usuarioActual?.nombre || '', dispositivoId: estado.dispositivoId || '',
    empresaId: empresaId || estado.empresaActiva?.id || '' }).then(() => programarEnvio(3000));
}
// Un error de envío se anota en la bitácora como máximo 1 vez por hora y por motivo
const erroresAnotados = new Map();
function errorDeEnvio(motivo) {
  if (Date.now() - (erroresAnotados.get(motivo) || 0) < 3600e3) return;
  erroresAnotados.set(motivo, Date.now());
  evento('ERROR_SINCRONIZACION', `No se pudo enviar: ${MOTIVOS_ENVIO[motivo] || motivo}`, { motivo, pendientes: estado.pendientes?.total || 0 });
}
const datosEstado = () => ({ dispositivoId: estado.dispositivoId, usuarioNombre: estado.usuarioActual?.nombre || '', empresaId: estado.empresaActiva?.id || '',
  pendientes: estado.pendientes, ultimoEnvio: estado.ultimoEnvio });

let refrescando = false;
async function refrescarMarcasRemotas() {
  if (refrescando || !estado.empresaElegida || !estado.empresaActiva || !backendConfigurado() || !navigator.onLine) return;
  refrescando = true;
  try {
    const r = await descargarMarcasDelDia(estado.empresaActiva.id, estado.fechaHoy);
    descargarFrecuentes(estado.empresaActiva.id).catch(() => {}); // Modo Bus: quiénes vienen seguido (máx. cada 20 min)
    const rr = await descargarRapidas(estado.empresaActiva.id).catch(() => ({ cambios: 0 }));
    if (rr.cambios) await cargarRapidas();
    if (r.nuevas || r.anuladas || rr.cambios) estado.busUI?.refrescar();
    if (r.nuevas || r.anuladas) {
      await cargarAsistenciasHoy();
      renderChips(); renderResumen(); renderLista();
      if (estado.vista === 'historial') renderHistorial();
      if (r.anuladas) toast(`${r.anuladas} ${r.anuladas === 1 ? 'marca fue anulada' : 'marcas fueron anuladas'} desde la oficina.`, 'aviso');
    }
  } catch (e) { console.warn(e); } finally { refrescando = false; }
}

/* ---------- Estado del teléfono: conexión, cola de envío y almacenamiento ---------- */
async function revisarAlmacenamiento() {
  const a = await estadoAlmacenamiento().catch(() => null);
  const b = $('avisoEspacio');
  if (!a || a.nivel === 'ok') { b.hidden = true; return a; }
  b.hidden = false;
  b.classList.toggle('critico', a.nivel === 'critico');
  $('espacioTexto').textContent = a.nivel === 'critico'
    ? `Espacio del teléfono casi lleno (${Math.round(a.pct * 100)} %). Envía lo pendiente y libera fotos ya enviadas (toca aquí).`
    : `El teléfono usa el ${Math.round(a.pct * 100)} % del espacio disponible para la app. Toca aquí para revisar.`;
  return a;
}

async function abrirEstado() {
  const dlg = $('dlgEstado');
  $('estadoCuerpo').innerHTML = '<p class="nota">Revisando…</p>';
  if (!dlg.open) dlg.showModal();
  const [a, cola] = await Promise.all([estadoAlmacenamiento().catch(() => null), colaPendiente().catch(() => [])]);
  const u = estado.ultimoEnvio;
  const hora = (d) => d ? new Date(d).toLocaleTimeString('es-CL', { hour: '2-digit', minute: '2-digit' }) : '—';
  const pct = a ? Math.round(a.pct * 100) : 0;
  $('estadoCuerpo').innerHTML = `
    <section class="est-sec"><h3>Envío a la base central</h3>
      <dl class="det"><div class="det-grupo">
        <div class="det-fila"><dt>Conexión</dt><dd>${navigator.onLine ? 'Con señal' : 'Sin señal'}</dd></div>
        <div class="det-fila"><dt>Último intento</dt><dd>${hora(u?.cuando)}${u?.motivo && MOTIVOS_ENVIO[u.motivo] ? ` · ${escapeHtml(MOTIVOS_ENVIO[u.motivo])}` : u?.cuando ? ' · correcto' : ''}</dd></div>
        <div class="det-fila"><dt>Último envío correcto</dt><dd>${hora(u?.ok)}</dd></div>
        <div class="det-fila"><dt>Pendientes</dt><dd>${cola.filter(c => c.estado !== 'ERROR').length}</dd></div>
        <div class="det-fila"><dt>Con error</dt><dd>${cola.filter(c => c.estado === 'ERROR').length}</dd></div>
      </div></dl>
      <button type="button" class="btn-grande" data-est="enviar" ${cola.length ? '' : 'disabled'}>Enviar ahora</button>
      ${cola.length ? `<h4>Cola (${cola.length})</h4><ul class="est-cola">${cola.slice(0, 100).map(c => `<li class="${c.estado === 'ERROR' ? 'err' : ''}">
        <strong>${escapeHtml(c.tipo)}</strong> ${escapeHtml(c.nombre)}${c.error ? `<br><span class="est-err">${escapeHtml(c.error)}</span>` : ''}</li>`).join('')}</ul>` : '<p class="nota">No hay nada pendiente. Todo está en la base central.</p>'}
    </section>
    <section class="est-sec"><h3>Espacio en este teléfono</h3>
      ${a && a.cuota ? `<div class="est-barra ${a.nivel}" role="meter" aria-valuemin="0" aria-valuemax="100" aria-valuenow="${pct}" aria-label="Espacio usado"><span style="width:${Math.max(2, pct)}%"></span></div>
        <p class="nota">${formatoBytes(a.usado)} de ${formatoBytes(a.cuota)} disponibles para la app (${pct} %).${a.nivel === 'critico' ? ' <strong>Casi lleno.</strong>' : a.nivel === 'alto' ? ' Sobre el 70 %.' : ''}</p>` : '<p class="nota">Este navegador no informa el espacio.</p>'}
      <dl class="det"><div class="det-grupo">
        <div class="det-fila"><dt>Almacenamiento protegido</dt><dd>${a?.persistente ? 'Sí (el navegador no lo borrará)' : 'No'}</dd></div>
        <div class="det-fila"><dt>Registros guardados</dt><dd>${a ? `${a.asistencias} asistencias · ${a.personas} personas · ${a.contratistas} contratistas` : '—'}</dd></div>
        <div class="det-fila"><dt>Fotos completas</dt><dd>${a ? `${a.fotos} (${formatoBytes(a.fotosBytes)}), ${a.fotosEnviadas} ya enviadas` : '—'}</dd></div>
        <div class="det-fila"><dt>Dispositivo · versión</dt><dd>${escapeHtml(estado.dispositivoId || '—')} · ${escapeHtml(VERSION)}</dd></div>
      </div></dl>
      ${a && !a.persistente ? '<button type="button" class="btn-sec" data-est="persistente">Proteger el almacenamiento</button>' : ''}
      <button type="button" class="btn-sec" data-est="liberar" ${a?.fotosEnviadas ? '' : 'disabled'}>Liberar fotos ya enviadas${a?.fotosEnviadas ? ` (${formatoBytes(a.fotosEnviadasBytes)})` : ''}</button>
      <p class="nota">Solo se liberan fotos que ya están en la base central; se conserva una miniatura. Las pendientes nunca se tocan.</p>
    </section>`;
}

async function onEstadoClick(ev) {
  const b = ev.target.closest('[data-est]');
  if (!b) { if (ev.target.closest('[data-cerrar-estado]')) $('dlgEstado').close(); return; }
  b.disabled = true;
  if (b.dataset.est === 'enviar') await enviarAhora({ avisar: true });
  if (b.dataset.est === 'persistente') {
    const ok = await solicitarAlmacenamientoPersistente();
    toast(ok ? 'Almacenamiento protegido.' : 'El navegador no lo permitió. Instala la app en la pantalla de inicio para protegerlo.', ok ? 'ok' : 'aviso');
  }
  if (b.dataset.est === 'liberar') {
    const ok = await preguntar({ titulo: 'Liberar fotos ya enviadas', texto: 'Se borran de este teléfono las fotos completas que ya están en la base central (queda una miniatura). Las fotos pendientes no se tocan. ¿Continuar?', si: 'Liberar' });
    if (ok) { const r = await liberarFotosEnviadas(); toast(`${r.liberadas} fotos liberadas (${formatoBytes(r.bytes)}).`); estado.resumenDocs = await resumenDocumentos(); }
  }
  await revisarAlmacenamiento();
  await abrirEstado();
}

let ultimaRevisionEspacio = 0;
async function actualizarPendientes() {
  if (Date.now() - ultimaRevisionEspacio > 30000) { ultimaRevisionEspacio = Date.now(); revisarAlmacenamiento(); }
  const p = await contarPendientes();
  // Algo nuevo quedó pendiente (persona nueva, foto, contratista…): enviarlo pronto, sin insistir más de 1 vez cada 20 s
  if (p.total > 0 && !enviando && Date.now() - ultimoEnvio > 20000) programarEnvio();
  estado.pendientes = p;
  $('avisoPendientes').hidden = p.total === 0;
  const partes = [];
  const asisPend = p.asistencias - (p.asistenciasConError || 0);
  if (asisPend) partes.push(`${asisPend} ${asisPend === 1 ? 'asistencia' : 'asistencias'}`);
  if (p.contratistas) partes.push(`${p.contratistas} ${p.contratistas === 1 ? 'contratista' : 'contratistas'}`);
  if (p.documentos) partes.push(`${p.documentos} ${p.documentos === 1 ? 'foto' : 'fotos'}`);
  if (p.rapidas) partes.push(`${p.rapidas} ${p.rapidas === 1 ? 'asistencia rápida' : 'asistencias rápidas'}`);
  if (p.buses) partes.push(`${p.buses} ${p.buses === 1 ? 'bus' : 'buses'}`);
  if (p.trabajadores) partes.push(`${p.trabajadores} ${p.trabajadores === 1 ? 'trabajador nuevo o modificado' : 'trabajadores nuevos o modificados'}`);
  const lista = partes.length > 1 ? `${partes.slice(0, -1).join(', ')} y ${partes.at(-1)}` : partes[0];
  const rech = p.asistenciasConError || 0;
  if (!partes.length && rech) { // solo quedan rechazadas: no es un problema de señal
    $('pendTexto').textContent = `${rech} ${rech === 1 ? 'asistencia rechazada' : 'asistencias rechazadas'} por la base central (por ejemplo, ya estaba marcada ese día en otro teléfono o en el sistema anterior). Revisa el motivo en Historial.`;
    return;
  }
  const falla = estado.ultimoEnvio?.motivo && MOTIVOS_ENVIO[estado.ultimoEnvio.motivo];
  $('pendTexto').textContent = `Pendiente de sincronizar: ${lista}.` +
    (!backendConfigurado() ? ' Están guardados en este dispositivo.'
      : !navigator.onLine ? ' Se enviará cuando vuelva la señal.'
      : falla ? ` No se pudo enviar (${falla}); se reintenta solo. Toca aquí para reintentar.` : ' Enviando… (toca aquí para enviar ahora)') +
    (rech ? ` Además, ${rech} ${rech === 1 ? 'rechazada' : 'rechazadas'} (ver Historial).` : '');
}

/* ---------- Render: asistencia ---------- */
function renderTodo() {
  $('fechaHoyTexto').textContent = fechaLarga();
  $('usuarioNombre').textContent = estado.usuarioActual ? estado.usuarioActual.nombre : 'Sin sesión';
  $('btnNuevo').hidden = !puedeAgregarTrabajadores(estado.usuarioActual);
  renderAvisoRapidas();
  $('btnNuevoMaestro').hidden = !puedeAgregarTrabajadores(estado.usuarioActual);
  $('btnNuevoContratista').hidden = !puedeGestionarContratistas(estado.usuarioActual);
  $('nAgregarContratista').hidden = !puedeGestionarContratistas(estado.usuarioActual);
  renderChips();
  renderResumen();
  renderLista();
  if (estado.vista === 'historial') renderHistorial();
  if (estado.vista === 'trabajadores') renderMaestro();
  if (estado.vista === 'contratistas') renderContratistas();
}

function activos() { return estado.indice.map(i => i.t); }

function renderResumen() {
  const lista = activos();
  const presentes = lista.filter(t => estado.asistenciasHoy.has(t.id)).length;
  $('statPresentes').textContent = presentes;
  $('statTotal').textContent = lista.length;
  $('statFaltan').textContent = lista.length - presentes;
  $('barraAvance').style.width = (lista.length ? Math.round((presentes / lista.length) * 100) : 0) + '%';
}

function renderChips() {
  const conteo = new Map();
  for (const t of activos()) {
    const c = conteo.get(t.contratistaId) || { total: 0, presentes: 0 };
    c.total++;
    if (estado.asistenciasHoy.has(t.id)) c.presentes++;
    conteo.set(t.contratistaId, c);
  }
  const total = activos().length;
  const presentes = activos().filter(t => estado.asistenciasHoy.has(t.id)).length;
  const chip = (id, nombre, p, tot) => `
    <button type="button" class="chip" data-cont="${escapeHtml(id)}" aria-pressed="${estado.filtro.contratistaId === id}">
      <span class="chip-nombre">${escapeHtml(nombre)}</span><span class="chip-num">${p}/${tot}</span>
    </button>`;
  $('chipsContratistas').innerHTML = chip('', 'Todos', presentes, total) +
    [...estado.contratistas.values()].filter(c => conteo.has(c.id))
      .map(c => chip(c.id, c.nombre, conteo.get(c.id).presentes, conteo.get(c.id).total)).join('');
}

function calcularResultados() {
  const { texto, contratistaId, estado: est } = estado.filtro;
  return buscar(estado.indice, texto).map(r => r.t).filter(t => {
    const presente = estado.asistenciasHoy.has(t.id);
    return (!contratistaId || t.contratistaId === contratistaId) &&
      // Al escribir se busca entre TODOS: si ya está presente se ve con su ✓ y no parece "perdido"
      (texto || est === 'todos' || (est === 'presentes' ? presente : !presente));
  });
}

function renderLista() {
  const texto = estado.filtro.texto;
  const lista = calcularResultados();
  estado.resultados = lista;
  const visibles = lista.slice(0, estado.limite);

  $('infoResultados').textContent = texto
    ? `${lista.length} ${lista.length === 1 ? 'resultado' : 'resultados'}` +
      (lista.length === 1 && !estado.asistenciasHoy.has(lista[0].id) ? '. Presiona Enter para marcar.' : '')
    : '';

  if (!lista.length) {
    const sugerencia = texto
      ? (estado.filtro.contratistaId ? 'Prueba quitando el filtro de contratista.' : 'Prueba con otra parte del nombre o del RUT. Si no aparece, no está en la lista de trabajadores activos.')
      : estado.filtro.estado === 'pendientes' ? 'Todos los trabajadores de este filtro ya están presentes.' : 'Prueba con otra parte del nombre o del RUT.';
    const puede = texto && puedeAgregarTrabajadores(estado.usuarioActual);
    const enOtra = texto ? estado.todosTrabajadores.filter(t => !habilitadoEn(t, estado.empresaActiva.id) && t.activo !== false &&
      (coincide(t.nombre, texto) || coincide(t.rut, texto))).slice(0, 5) : [];
    const otras = enOtra.length ? `<li class="otra-empresa"><strong>Registradas en otra empresa</strong>
      ${enOtra.map(t => `<div class="fila-otra"><span>${escapeHtml(t.nombre)}<br><small>${escapeHtml(t.rut)} · ${escapeHtml(empresasDe(t).map(id => estado.empresas.find(e => e.id === id)?.nombre || id).join(', '))}</small></span>
        <button type="button" class="btn-sec" data-habilitar="${escapeHtml(t.id)}" data-marcar="1">Habilitar aquí y marcar</button></div>`).join('')}</li>` : '';
    $('listaTrabajadores').innerHTML = `<li class="vacio"><strong>Sin coincidencias en ${escapeHtml(estado.empresaActiva.nombre)}.</strong><br>${sugerencia}
      ${puede && !enOtra.length ? `<button type="button" class="btn-grande btn-agregar-vacio" data-nuevo-desde-busqueda>+ Agregar persona nueva</button>` : ''}</li>${otras}`;
    $('verMas').hidden = true;
    return;
  }

  $('listaTrabajadores').innerHTML = visibles.map(t => {
    const a = estado.asistenciasHoy.get(t.id);
    const cont = estado.contratistas.get(t.contratistaId);
    const procesando = estado.enProceso.has(t.id);
    const bloqueado = t.estado === 'BLOQUEADO';
    const derecha = bloqueado && !a
      ? `<div class="f-bloqueado" role="note">Bloqueado</div>`
      : a
      ? `<div class="f-presente"><span class="f-check">✓</span><span class="f-hora">${escapeHtml(a.hora.slice(0, 5))}</span></div>`
      : `<button class="btn-marcar" type="button" data-pasar="${escapeHtml(t.id)}" ${procesando ? 'disabled' : ''}
           aria-label="Marcar presente a ${escapeHtml(t.nombre)}">${procesando ? '…' : 'Marcar'}</button>`;
    return `<li class="fila ${a ? 'es-presente' : ''} ${bloqueado ? 'es-bloqueado' : ''}">
      <div class="f-info" data-persona="${escapeHtml(t.id)}" role="button" tabindex="0" aria-label="${escapeHtml(t.nombre)}: ver o cambiar contratista">
        <div class="f-nombre">${resaltar(t.nombre, texto)}${t.origen === 'TERRENO' ? ' <span class="badge-nuevo">Nuevo</span>' : ''}</div>
        <div class="f-meta"><span class="f-rut">${resaltarRut(t.rut, texto)}</span><span class="f-cont">${escapeHtml(cont ? cont.nombre : 'Sin contratista')}<span class="f-cambiar" aria-hidden="true">Cambiar</span></span></div>
        ${bloqueado ? `<div class="f-motivo">No se puede marcar: ${escapeHtml(t.motivoEstado || 'bloqueado por administración')}</div>` : ''}
        ${docsFaltan(t) ? `<button type="button" class="badge-docs" data-docs="${escapeHtml(t.id)}">📷 Faltan documentos</button>` : ''}
        ${a ? `<div class="f-por">Pasado por ${escapeHtml(a.registradoPorNombre)}${a.syncStatus !== SYNC.SYNCED ? ' <span class="sync-chip pend">⏳ Pendiente de sincronizar</span>' : ''}</div>` : ''}
      </div>
      ${derecha}
    </li>`;
  }).join('');

  const resto = lista.length - visibles.length;
  $('verMas').hidden = resto <= 0;
  $('verMas').textContent = `Ver ${Math.min(PASO, resto)} más (quedan ${resto})`;
}

/* ---------- Confirmación visual grande ---------- */
let confTimer;
function confirmar(nombre, detalle, color = null) {
  const c = $('confirmacion');
  c.style.background = color || '';
  c.style.color = color ? colorTexto(color) : '';
  c.innerHTML = `<span class="conf-check" aria-hidden="true">✓</span><span><strong>${escapeHtml(nombre)}</strong><br>${escapeHtml(detalle)}</span>`;
  c.classList.remove('visible');
  void c.offsetWidth;
  c.classList.add('visible');
  clearTimeout(confTimer);
  confTimer = setTimeout(() => c.classList.remove('visible'), 2600);
}

/* ---------- Escanear carnet ---------- */
async function abrirEscaner() {
  if (!estado.usuarioActual) { mostrarPantallaSesion('sin-sesion'); return; }
  if (!escanerDisponible()) {
    toast('Este navegador no puede leer el carnet. Usa Chrome en Android, o busca por RUT con el botón 123.', 'aviso');
    return;
  }
  $('dlgEscaner').showModal();
  $('escanerEstado').textContent = 'Apunta al código QR del carnet (atrás de la cédula).';
  try {
    await iniciarEscaner($('video'), (codigo) => {
      detenerEscaner();
      $('dlgEscaner').close();
      resolverCodigo(codigo);
    });
  } catch (e) {
    $('escanerEstado').textContent = 'No se pudo abrir la cámara. Revisa el permiso de cámara del navegador.';
  }
}

function resolverCodigo(codigo) {
  const rut = rutDesdeCodigo(codigo);
  if (!rut) { toast('No se reconoció un RUT en el código. Intenta de nuevo o búscalo por RUT.', 'error'); return; }
  const t = estado.porRut.get(rut);
  if (!t) {
    // ¿Está registrada en otra empresa? Se muestra la búsqueda, que ofrece habilitarla aquí
    const otra = estado.todosTrabajadores.find(x => compactar(x.rut) === rut);
    if (otra) { $('buscarTrabajador').value = otra.rut; onBuscar(otra.rut); toast(`${otra.nombre} está registrada en otra empresa.`, 'aviso'); return; }
    toast(`El RUT ${rut} no está en la lista de trabajadores de ${estado.empresaActiva.nombre}.`, 'error');
    return;
  }
  mostrarConfirmacionTrabajador(t);
}

function mostrarConfirmacionTrabajador(t) {
  const a = estado.asistenciasHoy.get(t.id);
  const cont = estado.contratistas.get(t.contratistaId);
  $('confNombre').textContent = t.nombre;
  $('confDatos').textContent = `${t.rut}  ·  ${cont ? cont.nombre : 'Sin contratista'}`;
  $('confYa').hidden = !a;
  $('confYa').textContent = a ? `Ya está presente desde las ${a.hora.slice(0, 5)} (pasado por ${a.registradoPorNombre}).` : '';
  $('confMarcar').hidden = !!a;
  $('confMarcar').dataset.id = t.id;
  $('dlgConfirmar').showModal();
}

/* ---------- Render: historial ---------- */
function filtrosHistorial() {
  return {
    texto: $('hBuscar').value.trim(),
    empresa: $('hEmpresa').value === 'TODAS' ? '' : estado.empresaActiva.id,
    fecha: $('hFecha').value,
    contratista: $('hContratista').value,
    usuario: $('hUsuario').value,
    sync: $('hSync').value,
  };
}

function llenarSelect(sel, valores, etiquetaTodos) {
  const actual = sel.value;
  sel.innerHTML = `<option value="">${etiquetaTodos}</option>` +
    valores.map(v => `<option value="${escapeHtml(v)}">${escapeHtml(v)}</option>`).join('');
  sel.value = valores.includes(actual) ? actual : '';
}

async function renderHistorial(recargar = true) {
  if (recargar) estado.historial = await obtenerHistorial();
  const unicos = (k) => [...new Set(estado.historial.map(r => r[k]).filter(Boolean))].sort((a, b) => a.localeCompare(b, 'es'));
  llenarSelect($('hContratista'), unicos('contratista'), 'Todos los contratistas');
  llenarSelect($('hUsuario'), unicos('registradoPorNombre'), 'Todos los usuarios');

  const lista = filtrarHistorial(estado.historial, filtrosHistorial());
  estado.historialFiltrado = lista;
  $('hContador').textContent = `${lista.length} de ${estado.historial.length} registros` +
    (lista.length > LIMITE_HISTORIAL ? `. Se muestran los ${LIMITE_HISTORIAL} más recientes.` : '');

  $('listaHistorial').innerHTML = lista.length ? lista.slice(0, LIMITE_HISTORIAL).map(r => `
    <li><button class="hist" type="button" data-detalle="${escapeHtml(r.id)}">
      <span class="hist-fecha">${escapeHtml(formatearFecha(r.fecha))}<br><strong>${escapeHtml(r.hora)}</strong></span>
      <span class="hist-cuerpo">
        <span class="hist-nombre">${escapeHtml(r.nombre)} <span class="badge-empresa" style="--c:${escapeHtml(colorEmpresa(r.empresaId))}">${escapeHtml(nombreEmpresa(r.empresaId))}</span></span>
        <span class="hist-meta">${escapeHtml(r.rut)} · ${escapeHtml(r.contratista)}</span>
        <span class="hist-meta">Registrado por ${escapeHtml(r.registradoPorNombre)}${r.metodo === 'CARNET' ? ' · con carnet' : r.metodo === 'RAPIDA' ? ' · asistencia rápida' : ''}</span>
        ${r.syncAlerta ? `<span class="hist-alerta">⚠ ${escapeHtml(r.syncAlerta)}</span>` : ''}
        ${r.anulada ? `<span class="hist-alerta">Anulada${r.anuladaMotivo ? `: ${escapeHtml(r.anuladaMotivo)}` : ''}${r.anuladaPorNombre ? ` (${escapeHtml(r.anuladaPorNombre)})` : ''}</span>` : ''}
        ${r.origenRemoto ? '<span class="hist-meta">Marcada en otro teléfono</span>' : ''}
        <span class="hist-id">${escapeHtml(r.id)}</span>
      </span>
      <span class="sync-chip ${r.anulada ? 'err' : r.syncStatus === SYNC.SYNCED ? 'ok' : r.syncStatus === SYNC.ERROR ? 'err' : 'pend'}">${r.anulada ? 'Anulada' : etiquetaSync(r.syncStatus)}</span>
    </button></li>`).join('')
    : '<li class="vacio">Sin registros para estos filtros.</li>';
}

function etiquetaSync(s) {
  return s === SYNC.SYNCED ? 'Sincronizado' : s === SYNC.ERROR ? 'Error' : '⏳ Pendiente';
}

function mostrarDetalle(id) {
  const r = estado.historial.find(x => x.id === id);
  if (!r) return;
  const fila = (t, v, cls = '') => `<div class="det-fila"><dt>${t}</dt><dd class="${cls}">${escapeHtml(v ?? '—')}</dd></div>`;
  $('detalleContenido').innerHTML = `
    <h2>Detalle de asistencia</h2>
    <dl class="det">
      <div class="det-grupo">${fila('Trabajador', r.nombre)}${fila('RUT', r.rut)}${fila('ID trabajador', r.trabajadorId)}</div>
      <div class="det-grupo">${fila('Contratista en ese momento', r.contratista)}${fila('ID contratista', r.contratistaId)}</div>
      <div class="det-grupo">${fila('Empresa', nombreEmpresa(r.empresaId))}${fila('Método de registro', ({ MANUAL: 'Manual', CARNET: 'Carnet', QR: 'QR autoservicio', KIOSCO: 'Kiosco', RAPIDA: 'Asistencia rápida (foto)', IMPORTADO: 'Sistema anterior' })[r.metodo] || 'Manual')}</div>
      <div class="det-grupo">${fila('Asistencia', r.estado === 'PRESENTE' ? 'Presente' : r.estado)}${fila('Fecha', formatearFecha(r.fecha))}${fila('Hora', r.hora)}${fila('Timestamp', r.timestamp, 'mono')}</div>
      <div class="det-grupo">${fila('Registrado por', r.registradoPorNombre)}${fila('ID usuario', r.registradoPorId)}${fila('Dispositivo', r.dispositivoId)}${fila('Creado sin conexión', r.creadoSinConexion ? 'Sí' : 'No')}</div>
      <div class="det-grupo">${fila('ID asistencia', r.id, 'mono')}${fila('Estado de sincronización', etiquetaSync(r.syncStatus))}${r.syncError ? fila('Error', r.syncError) : ''}${r.syncAlerta ? fila('Aviso del servidor', r.syncAlerta) : ''}</div>
    </dl>`;
  $('dlgDetalle').showModal();
}

function exportarCSV() {
  const lista = estado.historialFiltrado || estado.historial;
  if (!lista.length) { toast('No hay registros para exportar.', 'aviso'); return; }
  const blob = new Blob([generarCSV(lista)], { type: 'text/csv;charset=utf-8' });
  const a = document.createElement('a');
  a.href = URL.createObjectURL(blob);
  a.download = `asistencias_${fechaLocal()}.csv`;
  document.body.appendChild(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(a.href), 2000);
  toast(`Exportados ${lista.length} registros.`);
}

/* ---------- Render: trabajadores (maestro) ---------- */
function renderMaestro() {
  const opciones = (sel) => [...estado.contratistas.values()].filter(c => (c.activo !== false && habilitadoEn(c, estado.empresaActiva.id)) || c.id === sel)
    .map(c => `<option value="${escapeHtml(c.id)}" ${c.id === sel ? 'selected' : ''}>${escapeHtml(c.nombre)}${c.activo === false ? ' (inactivo)' : ''}</option>`).join('');
  const q = estado.maestroTexto;
  const f = estado.maestroFiltro;
  const lista = estado.trabajadores.filter(t => (!q || coincide(t.nombre, q) || coincide(t.rut, q)) &&
    (!f || (f === 'nuevos' ? t.origen === 'TERRENO' : docsFaltan(t))));
  const visibles = lista.slice(0, estado.maestroLimite);
  $('maestroInfo').textContent = `${lista.length} trabajadores`;
  $('listaMaestro').innerHTML = visibles.map(t => `
    <li class="maestro ${t.activo === false ? 'inactivo' : ''}">
      <label class="m-campo"><span>Nombre</span>
        <input type="text" value="${escapeHtml(t.nombre)}" data-m-nombre="${escapeHtml(t.id)}"></label>
      <div class="m-fila">
        <span class="m-rut">${escapeHtml(t.rut)}</span>
        ${['BLOQUEADO', 'FUSIONADA'].includes(t.estado)
          ? `<span class="m-activo m-estado" title="${escapeHtml(t.motivoEstado || '')}">${t.estado === 'BLOQUEADO' ? 'Bloqueado' : 'Fusionada'} (lo cambia la oficina)</span>`
          : `<label class="m-activo"><input type="checkbox" data-m-activo="${escapeHtml(t.id)}" ${t.activo !== false ? 'checked' : ''}> Activo</label>`}
      </div>
      <label class="m-campo"><span>Contratista actual</span>
        <select data-m-cont="${escapeHtml(t.id)}">${opciones(t.contratistaId)}</select></label>
      <button type="button" class="btn-sec btn-docs ${docsFaltan(t) ? 'faltan' : ''}" data-docs="${escapeHtml(t.id)}">
        📷 Documentos (${estado.resumenDocs.get(t.id)?.total || 0})${docsFaltan(t) ? ' · faltan obligatorios' : ''}</button>
    </li>`).join('') || '<li class="vacio">Sin coincidencias.</li>';
  const resto = lista.length - visibles.length;
  $('maestroMas').hidden = resto <= 0;
  $('maestroMas').textContent = `Ver ${Math.min(PASO, resto)} más (quedan ${resto})`;
}

async function guardarCambioMaestro(id, cambios, mensaje) {
  try {
    await actualizarTrabajador(id, cambios);
    await cargarMaestros();
    renderMaestro();
    renderChips();
    renderResumen();
    renderLista();
    toast(mensaje);
    canal?.postMessage({ tipo: 'maestro' });
  } catch (e) { toast(`No se guardó el cambio: ${e.message}`, 'error'); }
}

/* ---------- Sesión (viene de la plataforma) ---------- */
function mostrarPantallaSesion(motivo) {
  const p = $('pantallaSesion');
  if (AUTH_CONFIG.modo === 'abierto') {
    const actual = estado.usuarioActual?.nombre || '';
    p.innerHTML = `
      <form class="sesion-caja" data-form-nombre>
        <h2>¿Quién pasa asistencia?</h2>
        <p class="nota">Escribe tu nombre y apellido. Quedará guardado en este teléfono y en cada asistencia que marques.</p>
        <label class="campo" for="sNombre">Nombre y apellido</label>
        <input id="sNombre" class="input-simple" type="text" autocomplete="name" autocapitalize="words" value="${escapeHtml(actual)}" placeholder="Ej: Pedro González" required>
        <p id="sError" class="nuevo-error" role="alert" hidden></p>
        <button type="submit" class="btn-grande">Continuar</button>
        ${actual ? '<button type="button" class="btn-sec" style="width:100%;margin-top:8px" data-cancelar-nombre>Cancelar</button>' : ''}
      </form>`;
    p.hidden = false;
    setTimeout(() => $('sNombre')?.focus(), 50);
    return;
  }
  if (AUTH_CONFIG.modo === 'demo') {
    p.innerHTML = `
      <div class="sesion-caja">
        <h2>Iniciar sesión</h2>
        <p class="nota">Simulación: en producción este paso lo hace la plataforma de la empresa y aquí solo se recibe el usuario.</p>
        <ul class="lista-usuarios">${estado.usuarios.map(u => `
          <li><button type="button" class="usr" data-login="${escapeHtml(u.id)}">
            <strong>${escapeHtml(u.nombre)}</strong><span>${escapeHtml(u.rol || '')}</span></button></li>`).join('')}
        </ul>
      </div>`;
  } else {
    const textos = {
      'sin-sesion': ['Inicia sesión en la plataforma', 'Para pasar asistencia necesitas entrar con tu usuario.'],
      'primera-vez-sin-conexion': ['Necesitas conexión la primera vez', 'Inicia sesión una vez con Internet en este teléfono. Después podrás pasar asistencia sin señal.'],
      'dominio': ['Cuenta no autorizada', 'Entra con tu cuenta de Monfrut (@monfrut.cl). Si entraste con otra cuenta, cierra sesión e inténtalo de nuevo.'],
      'sesion-vencida': ['Tu sesión venció', `Llevas más de ${AUTH_CONFIG.diasMaxSinConexion} días sin conectarte. Conéctate e inicia sesión de nuevo. Los registros guardados no se pierden.`],
    };
    const [titulo, texto] = textos[motivo] || textos['sin-sesion'];
    p.innerHTML = `<div class="sesion-caja"><h2>${titulo}</h2><p>${texto}</p>
      ${navigator.onLine ? '<button type="button" class="btn-grande" data-ir-login>Ir a iniciar sesión</button>' : ''}
      ${motivo === 'dominio' ? '<a class="btn-sec" style="display:flex;justify-content:center;align-items:center;margin-top:10px" href="/.auth/logout?post_logout_redirect_uri=/">Cerrar sesión de la otra cuenta</a>' : ''}</div>`;
  }
  p.hidden = false;
}

async function onGuardarNombre(e) {
  e.preventDefault();
  try {
    estado.usuarioActual = await iniciarSesionAbierta($('sNombre').value);
    estado.origenSesion = 'dispositivo';
    evento('INICIO_SESION', `${estado.usuarioActual.nombre} empezó a usar este teléfono`);
    reportarEstado(datosEstado(), { forzar: true });
    $('pantallaSesion').hidden = true;
    renderTodo();
    if (!estado.empresaElegida) abrirSelectorEmpresa({ obligatorio: true });
    else toast(`Listo, ${estado.usuarioActual.nombre}. Ya puedes pasar asistencia.`);
  } catch (err) {
    $('sError').textContent = err.message;
    $('sError').hidden = false;
  }
}

async function onLoginDemo(id) {
  const u = estado.usuarios.find(x => x.id === id);
  if (!u) return;
  estado.usuarioActual = await iniciarSesionDemo(u);
  estado.origenSesion = 'plataforma';
  evento('INICIO_SESION', `${estado.usuarioActual.nombre} inició sesión`);
  $('pantallaSesion').hidden = true;
  renderTodo();
  if (!estado.empresaElegida) abrirSelectorEmpresa({ obligatorio: true });
  else toast(`Sesión iniciada: ${estado.usuarioActual.nombre}.`);
}

function abrirDialogoSesion() {
  const u = estado.usuarioActual;
  if (!u) { mostrarPantallaSesion('sin-sesion'); return; }
  $('btnCerrarSesion').textContent = AUTH_CONFIG.modo === 'abierto' ? 'Cambiar nombre' : 'Cerrar sesión';
  $('btnCerrarSesion').classList.toggle('btn-peligro', AUTH_CONFIG.modo !== 'abierto');
  const pend = estado.pendientes?.total || 0;
  $('sesionInfo').innerHTML = `
    <div class="det-grupo">
      <div class="det-fila"><dt>Nombre</dt><dd>${escapeHtml(u.nombre)}</dd></div>
      <div class="det-fila"><dt>Correo</dt><dd>${escapeHtml(u.email || '—')}</dd></div>
      <div class="det-fila"><dt>ID de usuario</dt><dd>${escapeHtml(u.id)}</dd></div>
      <div class="det-fila"><dt>Rol</dt><dd>${escapeHtml((u.roles || []).join(', ') || '—')}</dd></div>
      <div class="det-fila"><dt>Empresa activa</dt><dd>${escapeHtml(estado.empresaActiva.nombre)}</dd></div>
      <div class="det-fila"><dt>Sesión</dt><dd>${AUTH_CONFIG.modo === 'abierto' ? 'Nombre guardado en este teléfono (sin clave)' : estado.origenSesion === 'dispositivo' ? 'Guardada en este teléfono (sin conexión)' : 'Validada con la plataforma'}</dd></div>
    </div>
    ${pend ? `<p class="conf-ya">Hay ${pend} registros pendientes de sincronizar. Cerrar sesión no los borra.</p>` : ''}`;
  $('dlgSesion').showModal();
}

async function onCerrarSesion() {
  $('dlgSesion').close();
  evento('CIERRE_SESION', AUTH_CONFIG.modo === 'abierto' ? `${estado.usuarioActual?.nombre || ''} cambia el nombre de este teléfono` : `${estado.usuarioActual?.nombre || ''} cerró sesión`);
  if (AUTH_CONFIG.modo === 'abierto') { mostrarPantallaSesion('abierto'); return; } // cambiar de nombre

  await cerrarSesion();
  estado.usuarioActual = null;
  renderTodo();
  mostrarPantallaSesion('sin-sesion');
}

/* ---------- Agregar persona nueva ---------- */
function abrirNuevo(prefill = '', { bus = null } = {}) {
  if (!puedeAgregarTrabajadores(estado.usuarioActual)) { toast('Tu usuario no tiene permiso para agregar trabajadores.', 'aviso'); return; }
  estado.nuevoBus = bus; // si viene del Modo Bus, al guardar queda registrada en ese bus
  const f = $('formNuevo');
  f.reset();
  $('nuevoError').hidden = true;
  $('nuevoExistente').hidden = true;
  $('nuevoRutEstado').textContent = '';
  llenarSelectContratistas(bus?.contratistaId || estado.filtro.contratistaId);
  $('nEmpresas').innerHTML = estado.empresas.map(e => `
    <label class="check-empresa" style="--c:${escapeHtml(e.color)}"><input type="checkbox" value="${escapeHtml(e.id)}"
      ${e.id === estado.empresaActiva.id ? 'checked disabled' : ''}> ${escapeHtml(e.nombre)}${e.id === estado.empresaActiva.id ? ' (activa)' : ''}</label>`).join('');
  const p = prefill.trim();
  if (p && /^[\d.\-\skK]+$/.test(p)) {
    const solo = p.replace(/[^\dkK]/g, '');
    $('nRut').value = /^\d{7,8}$/.test(solo) && !/[-]/.test(p) ? `${solo}-` : p;
  } else if (p) $('nNombres').value = p;
  $('nMarcar').checked = true;
  estado.fotosNuevo = [];
  renderGrillaDocs('nDocs', estado.fotosNuevo);
  $('dlgNuevo').showModal();
  revisarRutNuevo();
  setTimeout(() => ($('nRut').value ? $('nNombres') : $('nRut')).focus(), 50);
}

function llenarSelectContratistas(seleccion = '') {
  const activos = estado.contratistasEmpresa.filter(c => c.activo !== false);
  $('nContratista').innerHTML = '<option value="">Elegir contratista…</option>' +
    activos.map(c => `<option value="${escapeHtml(c.id)}">${escapeHtml(c.nombre)}</option>`).join('');
  $('nContratista').value = activos.some(c => c.id === seleccion) ? seleccion : '';
}

/* ---------- Habilitar en la empresa activa ---------- */
async function onHabilitar(id, marcar) {
  const t = estado.todosTrabajadores.find(x => x.id === id);
  if (!t) return;
  const ok = await preguntar({
    titulo: `Habilitar a ${t.nombre} en ${estado.empresaActiva.nombre}`,
    texto: `Seguirá habilitada también en ${empresasDe(t).map(i => estado.empresas.find(e => e.id === i)?.nombre || i).join(' y ')}.${marcar ? ' Además quedará presente hoy.' : ''}`,
    si: marcar ? 'Habilitar y marcar presente' : 'Habilitar', color: estado.empresaActiva.color,
  });
  if (!ok) return;
  await habilitarEnEmpresa(id, estado.empresaActiva.id);
  if ($('dlgNuevo').open) $('dlgNuevo').close();
  await cargarMaestros();
  await cargarAsistenciasHoy();
  limpiarBusqueda(false);
  renderTodo();
  actualizarPendientes();
  canal?.postMessage({ tipo: 'maestro' });
  if (marcar) await onPasar(id, 'habilitar');
  else toast(`${t.nombre} quedó habilitada en ${estado.empresaActiva.nombre}.`);
}

/* ---------- Contratistas ---------- */
function renderContratistas() {
  const q = $('contBuscar').value.trim();
  const conteo = new Map();
  estado.trabajadores.filter(t => t.activo !== false).forEach(t => conteo.set(t.contratistaId, (conteo.get(t.contratistaId) || 0) + 1));
  const presentesHoy = new Map();
  for (const a of estado.asistenciasHoy.values()) presentesHoy.set(a.contratistaId, (presentesHoy.get(a.contratistaId) || 0) + 1);
  const puede = puedeGestionarContratistas(estado.usuarioActual);
  const lista = estado.contratistasEmpresa.filter(c => !q || coincide(c.nombre, q) || coincide(c.rut || '', q));
  $('contInfo').textContent = `${lista.length} contratistas en ${estado.empresaActiva.nombre}`;
  $('listaContratistas').innerHTML = lista.map(c => `
    <li class="maestro ${c.activo === false ? 'inactivo' : ''}">
      <label class="m-campo"><span>Nombre</span>
        <input type="text" value="${escapeHtml(c.nombre)}" data-c-nombre="${escapeHtml(c.id)}" ${puede ? '' : 'disabled'}></label>
      <div class="m-fila">
        <span class="m-rut">${c.rut ? escapeHtml(c.rut) : '<span class="tenue">Sin RUT</span>'}
          ${c.origen === 'TERRENO' ? '<span class="badge-nuevo">Nuevo</span>' : ''}
          ${c.syncStatus === 'PENDING' ? '<span class="sync-chip pend">⏳ Pendiente</span>' : ''}</span>
        <label class="m-activo"><input type="checkbox" data-c-activo="${escapeHtml(c.id)}" ${c.activo !== false ? 'checked' : ''} ${puede ? '' : 'disabled'}> Activo</label>
      </div>
      <p class="c-stats">${conteo.get(c.id) || 0} trabajadores activos · ${presentesHoy.get(c.id) || 0} presentes hoy</p>
    </li>`).join('') || '<li class="vacio">Sin coincidencias.</li>';
}

let contratistaDesdePersona = false;
function abrirNuevoContratista(desdePersona = false) {
  if (!puedeGestionarContratistas(estado.usuarioActual)) { toast('Tu usuario no tiene permiso para crear contratistas.', 'aviso'); return; }
  contratistaDesdePersona = desdePersona;
  $('formContratista').reset();
  $('contError').hidden = true;
  $('dlgContratista').showModal();
  setTimeout(() => $('cNombre').focus(), 50);
}

async function guardarContratista(e) {
  e.preventDefault();
  const btn = $('cGuardar');
  btn.disabled = true;
  try {
    const r = await crearContratista({ nombre: $('cNombre').value, rut: $('cRut').value, empresas: [estado.empresaActiva.id] }, estado.usuarioActual);
    if (!r.ok) {
      $('contError').textContent = r.error;
      $('contError').hidden = false;
      $(r.campo === 'rut' ? 'cRut' : 'cNombre').focus();
      return;
    }
    $('dlgContratista').close();
    await cargarMaestros();
    canal?.postMessage({ tipo: 'maestro' });
    if (contratistaDesdePersona && $('dlgNuevo').open) llenarSelectContratistas(r.contratista.id);
    renderTodo();
    toast(r.habilitado ? `${r.contratista.nombre} ya existía: quedó habilitado también en ${estado.empresaActiva.nombre}.` : `Contratista creado: ${r.contratista.nombre}.`);
    actualizarPendientes();
  } catch (err) {
    $('contError').textContent = `No se pudo guardar: ${err.message}`;
    $('contError').hidden = false;
  } finally { btn.disabled = false; }
}

async function guardarCambioContratista(id, cambios, mensaje) {
  try {
    await actualizarContratista(id, cambios);
    await cargarMaestros();
    renderTodo();
    toast(mensaje);
    canal?.postMessage({ tipo: 'maestro' });
    actualizarPendientes();
  } catch (e) { toast(`No se guardó el cambio: ${e.message}`, 'error'); }
}

function revisarRutNuevo() {
  const val = $('nRut').value;
  const est = $('nuevoRutEstado');
  $('nuevoExistente').hidden = true;
  if (compactar(val).length < 7) { est.textContent = ''; est.className = 'campo-estado'; return null; }
  if (/-\s*$/.test(val)) { est.textContent = 'Escribe el dígito verificador.'; est.className = 'campo-estado'; return null; }
  const v = validarRut(val);
  if (!v.ok) {
    const faltaDV = /-\s*$/.test(val) || !/[-kK]/.test(val);
    est.textContent = faltaDV && /^\d{7,8}$/.test(compactar(val))
      ? 'Falta el dígito verificador: escríbelo después de un guion (ej: 12345678-5).'
      : v.error;
    est.className = 'campo-estado error';
    return null;
  }
  const ex = estado.todosTrabajadores.find(t => compactar(t.rut) === v.compacto);
  if (ex) { mostrarExistente(ex); est.textContent = ''; return null; }
  est.textContent = `✓ RUT válido: ${v.formateado}`;
  est.className = 'campo-estado ok';
  return v;
}

function mostrarExistente(t) {
  const cont = estado.contratistas.get(t.contratistaId);
  const a = estado.asistenciasHoy.get(t.id);
  if (!habilitadoEn(t, estado.empresaActiva.id)) {
    const donde = empresasDe(t).map(id => estado.empresas.find(e => e.id === id)?.nombre || id).join(' y ');
    $('nuevoExistente').innerHTML = `<strong>Esta persona ya está registrada en ${escapeHtml(donde)}</strong><br>${escapeHtml(t.nombre)} · ${escapeHtml(cont ? cont.nombre : 'Sin contratista')}
      <button type="button" class="btn-grande" data-habilitar="${escapeHtml(t.id)}" data-marcar="1">Habilitar en ${escapeHtml(estado.empresaActiva.nombre)} y marcar presente</button>`;
    $('nuevoExistente').hidden = false;
    return;
  }
  $('nuevoExistente').innerHTML = `<strong>Este RUT ya está registrado</strong><br>${escapeHtml(t.nombre)} · ${escapeHtml(cont ? cont.nombre : 'Sin contratista')}
    ${t.estado === 'BLOQUEADO' ? `<br>Está bloqueada: ${escapeHtml(t.motivoEstado || 'por administración')}. Habla con el administrador.`
      : t.activo === false ? '<br>Está desactivado: actívalo en Trabajadores.' : a ? `<br>Ya está presente hoy (${escapeHtml(a.hora.slice(0, 5))}).`
      : `<button type="button" class="btn-grande" data-marcar-existente="${escapeHtml(t.id)}">Marcar presente a esta persona</button>`}`;
  $('nuevoExistente').hidden = false;
}

async function guardarNuevo(e) {
  e.preventDefault();
  const bus = estado.nuevoBus; // se guarda antes de cerrar el diálogo
  const btn = $('nGuardar');
  btn.disabled = true;
  try {
    const r = await crearTrabajador({
      rut: $('nRut').value, nombres: $('nNombres').value, apellidos: $('nApellidos').value, contratistaId: $('nContratista').value,
      empresas: [...new Set([estado.empresaActiva.id, ...[...document.querySelectorAll('#nEmpresas input:checked')].map(i => i.value)])],
    }, estado.usuarioActual, estado.fotosNuevo.map(({ sinGuardar, ...d }) => d));
    if (!r.ok) {
      if (r.existente) { mostrarExistente(r.existente); return; }
      $('nuevoError').textContent = r.error;
      $('nuevoError').hidden = false;
      const campo = { rut: 'nRut', nombres: 'nNombres', apellidos: 'nApellidos', contratista: 'nContratista' }[r.campo];
      if (campo) $(campo).focus();
      return;
    }
    const marcar = $('nMarcar').checked;
    const tiposFoto = new Set(estado.fotosNuevo.map(d => d.tipo));
    estado.fotosNuevo = [];
    $('dlgNuevo').close();
    await cargarMaestros();
    estado.resumenDocs = await resumenDocumentos();
    const falta = faltantes(tiposFoto);
    if (falta.length) setTimeout(() => toast(`Faltan fotos: ${falta.map(f => f.nombre.toLowerCase()).join(' y ')}. Puedes agregarlas después en Trabajadores.`, 'aviso'), 2700);
    canal?.postMessage({ tipo: 'maestro' });
    if (marcar && bus && estado.busUI) {
      await estado.busUI.registrarPorId(r.trabajador.id);
    } else if (marcar) {
      await onPasar(r.trabajador.id, 'nuevo');
      limpiarBusqueda(false);
    } else {
      confirmar(r.trabajador.nombre, 'Agregado a la lista');
      renderTodo();
    }
    actualizarPendientes();
  } catch (err) {
    $('nuevoError').textContent = `No se pudo guardar: ${err.message}`;
    $('nuevoError').hidden = false;
  } finally { btn.disabled = false; }
}

/* ---------- Fotos de documentos ---------- */
function docsFaltan(t) {
  // Solo se exige a las personas ingresadas en terreno (las de la plataforma ya tienen su carpeta)
  return t.origen === 'TERRENO' && faltantes(estado.resumenDocs.get(t.id)?.tipos).length > 0;
}

const urlsActivas = new Map(); // contenedor -> [objectURL] para liberarlas al redibujar
function urlDe(contenedor, blob) {
  const u = URL.createObjectURL(blob);
  urlsActivas.get(contenedor).push(u);
  return u;
}

/** Dibuja la grilla: una casilla por tipo de documento (foto tomada o botón para tomarla). */
function renderGrillaDocs(contenedor, docs) {
  (urlsActivas.get(contenedor) || []).forEach(u => URL.revokeObjectURL(u));
  urlsActivas.set(contenedor, []);
  const casillas = [];
  for (const tipo of TIPOS_DOCUMENTO) {
    const deTipo = docs.filter(d => d.tipo === tipo.id);
    for (const d of deTipo) {
      const pend = d.syncStatus !== 'SYNCED';
      casillas.push(`<div class="doc-casilla con-foto">
        <button type="button" class="doc-img" data-ver-doc="${escapeHtml(d.id)}" aria-label="Ver ${escapeHtml(tipo.nombre)}">
          <img src="${urlDe(contenedor, d.miniatura || d.blob)}" alt=""></button>
        <span class="doc-nombre">${escapeHtml(tipo.nombre)}</span>
        <span class="doc-estado ${pend ? 'pend' : 'ok'}">${d.sinGuardar ? 'Lista para guardar' : pend ? '⏳ Pendiente de envío' : '✓ Enviada'}</span>
        ${pend ? `<button type="button" class="doc-quitar" data-quitar-doc="${escapeHtml(d.id)}" aria-label="Quitar foto de ${escapeHtml(tipo.nombre)}">✕</button>` : ''}
      </div>`);
    }
    if (estado.procesandoFoto === tipo.id) {
      casillas.push(`<div class="doc-casilla procesando"><span class="doc-icono">⏳</span><span class="doc-nombre">Procesando foto…</span></div>`);
    } else if (!deTipo.length || tipo.multiple) {
      casillas.push(`<button type="button" class="doc-casilla vacia ${tipo.obligatorio ? 'oblig' : ''}" data-capturar="${tipo.id}">
        <span class="doc-icono" aria-hidden="true">📷</span>
        <span class="doc-nombre">${deTipo.length ? 'Agregar otro' : escapeHtml(tipo.nombre)}</span>
        ${tipo.obligatorio ? '<span class="doc-oblig">Obligatorio</span>' : ''}
      </button>`);
    }
  }
  $(contenedor).innerHTML = casillas.join('');
}

function capturar(modo, tipo) {
  estado.captura = { modo, tipo };
  const input = estado.usarGaleria ? $('inputGaleria') : $('inputCamara');
  input.value = '';
  input.click();
}

async function onFotoElegida(e) {
  const archivo = e.target.files?.[0];
  const cap = estado.captura;
  e.target.value = '';
  if (!archivo || !cap) return;
  if (cap.modo === 'rapida') return onFotoRapida(archivo);
  estado.procesandoFoto = cap.tipo;
  redibujarGrilla(cap.modo);
  try {
    const foto = await procesarFoto(archivo);
    const doc = crearRegistroDocumento({
      foto, tipo: cap.tipo, usuario: estado.usuarioActual, dispositivoId: estado.dispositivoId,
      trabajadorId: cap.modo === 'existente' ? estado.docsTrabajadorId : null,
    });
    if (cap.modo === 'nuevo') {
      estado.fotosNuevo.push({ ...doc, sinGuardar: true });
      // Si es el reverso del carnet y aún no hay RUT, intentar leerlo del código
      if (cap.tipo === 'CARNET_REVERSO' && compactar($('nRut').value).length < 7) {
        const rut = await rutDesdeFoto(foto.blob);
        if (rut) {
          const v = validarRut(rut);
          if (v.ok) { $('nRut').value = v.formateado; revisarRutNuevo(); toast('RUT leído desde el carnet. Revisa que coincida.'); }
        }
      }
    } else {
      await guardarDocumento(doc);
      estado.resumenDocs = await resumenDocumentos();
      renderLista(); if (estado.vista === 'trabajadores') renderMaestro();
      actualizarPendientes();
      mostrarEspacio();
    }
    navigator.vibrate?.(30);
  } catch (err) {
    toast(`No se pudo guardar la foto: ${err.message}`, 'error');
  } finally {
    estado.procesandoFoto = null;
    redibujarGrilla(cap.modo);
  }
}

async function redibujarGrilla(modo) {
  if (modo === 'nuevo') renderGrillaDocs('nDocs', estado.fotosNuevo);
  else if (estado.docsTrabajadorId) renderGrillaDocs('dDocs', await documentosDe(estado.docsTrabajadorId));
}

async function abrirDocumentos(trabajadorId) {
  const t = estado.trabajadores.find(x => x.id === trabajadorId);
  if (!t) return;
  estado.docsTrabajadorId = trabajadorId;
  const cont = estado.contratistas.get(t.contratistaId);
  $('docsTitulo').textContent = t.nombre;
  $('docsDatos').textContent = `${t.rut} · ${cont ? cont.nombre : 'Sin contratista'}`;
  await redibujarGrilla('existente');
  $('dlgDocs').showModal();
}

async function verDocumento(id) {
  const enNuevo = estado.fotosNuevo.find(d => d.id === id);
  const d = enNuevo || (await documentosDe(estado.docsTrabajadorId)).find(x => x.id === id);
  if (!d) return;
  const img = $('visorImg');
  if (img.dataset.url) URL.revokeObjectURL(img.dataset.url);
  img.dataset.url = URL.createObjectURL(d.blob || d.miniatura);
  img.src = img.dataset.url;
  $('visorTitulo').textContent = nombreTipo(d.tipo);
  $('visorInfo').innerHTML = `
    <div class="det-fila"><dt>Tomada por</dt><dd>${escapeHtml(d.tomadoPorNombre)}</dd></div>
    <div class="det-fila"><dt>Fecha</dt><dd>${escapeHtml(new Date(d.tomadoEn).toLocaleString('es-CL'))}</dd></div>
    <div class="det-fila"><dt>Tamaño</dt><dd>${Math.round(d.bytes / 1024)} KB · ${d.ancho}×${d.alto}</dd></div>
    <div class="det-fila"><dt>Estado</dt><dd>${d.sinGuardar ? 'Aún no guardada' : d.syncStatus === 'SYNCED' ? 'Enviada a la base central' : '⏳ Pendiente de envío'}</dd></div>
    ${d.blob ? '' : '<p class="nota">La foto completa ya se liberó del teléfono; está en la base central. Se muestra la miniatura.</p>'}`;
  $('dlgVisor').showModal();
}

async function quitarDocumento(id, modo) {
  if (!confirm('¿Quitar esta foto? Podrás tomarla de nuevo.')) return;
  if (modo === 'nuevo') {
    estado.fotosNuevo = estado.fotosNuevo.filter(d => d.id !== id);
  } else {
    try { await eliminarDocumentoPendiente(id); } catch (e) { toast(e.message, 'aviso'); return; }
    estado.resumenDocs = await resumenDocumentos();
    renderLista(); if (estado.vista === 'trabajadores') renderMaestro();
    actualizarPendientes();
  }
  redibujarGrilla(modo);
}

async function mostrarEspacio() {
  try {
    const e = await navigator.storage?.estimate?.();
    if (e) $('espacioInfo').textContent = `${(e.usage / 1048576).toFixed(1)} MB usados`;
  } catch { /* no disponible */ }
}

/* ---------- Tema día / noche (preferencia simple en localStorage) ---------- */
const ICONO_SOL = '<svg viewBox="0 0 24 24" aria-hidden="true"><circle cx="12" cy="12" r="4.5" fill="none" stroke="currentColor" stroke-width="2"/><path d="M12 2v2.5M12 19.5V22M2 12h2.5M19.5 12H22M4.9 4.9l1.8 1.8M17.3 17.3l1.8 1.8M4.9 19.1l1.8-1.8M17.3 6.7l1.8-1.8" stroke="currentColor" stroke-width="2" stroke-linecap="round"/></svg>';
const ICONO_LUNA = '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M20 14.5A8 8 0 0 1 9.5 4a8 8 0 1 0 10.5 10.5z" fill="none" stroke="currentColor" stroke-width="2" stroke-linejoin="round"/></svg>';

function aplicarTema(tema, guardar) {
  document.documentElement.dataset.theme = tema;
  const meta = document.getElementById('metaTema');
  if (meta) meta.content = tema === 'dark' ? '#171e1b' : '#ffffff';
  const b = $('btnTema');
  b.innerHTML = tema === 'dark' ? ICONO_SOL : ICONO_LUNA;
  b.setAttribute('aria-label', tema === 'dark' ? 'Cambiar a modo día' : 'Cambiar a modo noche');
  b.title = b.getAttribute('aria-label');
  if (guardar) pref(PREF_TEMA, tema);
}

function iniciarTema() {
  const guardado = pref(PREF_TEMA);
  const sistema = matchMedia('(prefers-color-scheme: dark)');
  aplicarTema(guardado === 'light' || guardado === 'dark' ? guardado : (sistema.matches ? 'dark' : 'light'), false);
  // Si el usuario nunca eligió, seguir el modo del teléfono cuando cambie
  sistema.addEventListener?.('change', e => { if (!pref(PREF_TEMA)) aplicarTema(e.matches ? 'dark' : 'light', false); });
  $('btnTema').addEventListener('click', () => {
    aplicarTema(document.documentElement.dataset.theme === 'dark' ? 'light' : 'dark', true);
  });
}

/* ---------- Navegación y eventos ---------- */
function cambiarVista(v) {
  estado.vista = v;
  document.querySelectorAll('.vista').forEach(s => s.classList.toggle('activa', s.id === `vista-${v}`));
  document.querySelectorAll('.tab').forEach(b => b.setAttribute('aria-current', b.dataset.vista === v ? 'page' : 'false'));
  if (v === 'historial') renderHistorial();
  if (v === 'trabajadores') renderMaestro();
  if (v === 'contratistas') renderContratistas();
  window.scrollTo(0, 0);
}

function configurarEventos() {
  const inp = $('buscarTrabajador');
  inp.addEventListener('input', e => onBuscar(e.target.value));
  inp.addEventListener('keydown', e => {
    if (e.key !== 'Enter') return;
    e.preventDefault();
    clearTimeout(busquedaTimer);
    estado.filtro.texto = inp.value.trim();
    const pend = calcularResultados().filter(t => !estado.asistenciasHoy.has(t.id));
    if (estado.filtro.texto && pend.length === 1) onPasar(pend[0].id);
    else renderLista();
  });
  $('btnLimpiar').addEventListener('click', () => limpiarBusqueda(true));
  $('btnTeclado').addEventListener('click', () => ponerTeclado(inp.inputMode === 'numeric' ? 'text' : 'numeric'));
  $('btnEscanear').addEventListener('click', abrirEscaner);

  $('listaTrabajadores').addEventListener('click', e => {
    const b = e.target.closest('[data-pasar]');
    if (b) onPasar(b.dataset.pasar);
  });
  $('verMas').addEventListener('click', () => { estado.limite += PASO; renderLista(); });
  $('chipsContratistas').addEventListener('click', e => {
    const b = e.target.closest('[data-cont]');
    if (!b) return;
    estado.filtro.contratistaId = b.dataset.cont;
    estado.limite = PASO;
    renderChips();
    renderLista();
  });
  document.querySelectorAll('[data-estado]').forEach(b => b.addEventListener('click', () => {
    estado.filtro.estado = b.dataset.estado;
    estado.limite = PASO;
    document.querySelectorAll('[data-estado]').forEach(x => x.setAttribute('aria-pressed', x === b ? 'true' : 'false'));
    renderLista();
  }));

  document.querySelectorAll('.tab').forEach(b => b.addEventListener('click', () => cambiarVista(b.dataset.vista)));

  ['hBuscar', 'hFecha', 'hContratista', 'hUsuario', 'hSync', 'hEmpresa'].forEach(id =>
    $(id).addEventListener(id === 'hBuscar' ? 'input' : 'change', () => renderHistorial(false)));
  $('hLimpiar').addEventListener('click', () => {
    ['hBuscar', 'hFecha', 'hContratista', 'hUsuario', 'hSync'].forEach(id => { $(id).value = ''; });
    $('hEmpresa').value = 'ACTIVA';
    renderHistorial(false);
  });
  $('hExportar').addEventListener('click', exportarCSV);
  $('listaHistorial').addEventListener('click', e => {
    const b = e.target.closest('[data-detalle]');
    if (b) mostrarDetalle(b.dataset.detalle);
  });

  $('maestroBuscar').addEventListener('input', e => { estado.maestroTexto = e.target.value.trim(); estado.maestroLimite = PASO; renderMaestro(); });
  $('maestroMas').addEventListener('click', () => { estado.maestroLimite += PASO; renderMaestro(); });
  $('listaMaestro').addEventListener('change', e => {
    const el = e.target;
    if (el.dataset.mCont) guardarCambioMaestro(el.dataset.mCont, { contratistaId: el.value }, 'Contratista actualizado. Las asistencias anteriores conservan el contratista original.');
    if (el.dataset.mActivo) guardarCambioMaestro(el.dataset.mActivo, { activo: el.checked }, el.checked ? 'Trabajador activado.' : 'Trabajador desactivado. Su historial se conserva.');
    if (el.dataset.mNombre) {
      const nombre = el.value.trim();
      if (nombre) guardarCambioMaestro(el.dataset.mNombre, { nombre }, 'Nombre actualizado. Las asistencias anteriores conservan el nombre original.');
    }
  });

  $('btnUsuario').addEventListener('click', abrirDialogoSesion);
  $('btnEmpresa').addEventListener('click', () => abrirSelectorEmpresa());
  $('listaEmpresas').addEventListener('click', e => {
    const b = e.target.closest('[data-empresa]');
    if (b) elegirEmpresa(b.dataset.empresa);
  });
  $('cerrarEmpresa').addEventListener('click', () => $('dlgEmpresa').close());
  $('dlgEmpresa').addEventListener('cancel', e => { if (!estado.empresaElegida) e.preventDefault(); }); // la primera vez hay que elegir
  document.addEventListener('click', e => {
    const b = e.target.closest('[data-habilitar]');
    if (b) onHabilitar(b.dataset.habilitar, b.dataset.marcar === '1');
  });
  $('btnCerrarSesion').addEventListener('click', onCerrarSesion);
  $('cerrarSesionDlg').addEventListener('click', () => $('dlgSesion').close());
  $('pantallaSesion').addEventListener('submit', e => { if (e.target.matches('[data-form-nombre]')) onGuardarNombre(e); });
  $('pantallaSesion').addEventListener('click', e => {
    if (e.target.closest('[data-cancelar-nombre]')) { $('pantallaSesion').hidden = true; return; }
    const b = e.target.closest('[data-login]');
    if (b) onLoginDemo(b.dataset.login);
    if (e.target.closest('[data-ir-login]')) irALogin();
  });

  $('btnNuevo').addEventListener('click', () => abrirNuevo(''));
  configurarRapidas();
  configurarFichaPersona();
  $('btnNuevoMaestro').addEventListener('click', () => abrirNuevo(''));
  $('listaTrabajadores').addEventListener('click', e => {
    if (e.target.closest('[data-nuevo-desde-busqueda]')) abrirNuevo($('buscarTrabajador').value);
  });
  $('formNuevo').addEventListener('submit', guardarNuevo);
  $('inputCamara').addEventListener('change', onFotoElegida);
  $('inputGaleria').addEventListener('change', onFotoElegida);
  const enGrilla = (modo) => (e) => {
    const c = e.target.closest('[data-capturar]'); if (c) return capturar(modo, c.dataset.capturar);
    const v = e.target.closest('[data-ver-doc]'); if (v) return verDocumento(v.dataset.verDoc);
    const q = e.target.closest('[data-quitar-doc]'); if (q) return quitarDocumento(q.dataset.quitarDoc, modo);
  };
  $('nDocs').addEventListener('click', enGrilla('nuevo'));
  $('dDocs').addEventListener('click', enGrilla('existente'));
  document.querySelectorAll('[data-galeria]').forEach(chk => chk.addEventListener('change', e => {
    estado.usarGaleria = e.target.checked;
    document.querySelectorAll('[data-galeria]').forEach(o => { o.checked = e.target.checked; });
  }));
  document.addEventListener('click', e => {
    const b = e.target.closest('[data-docs]');
    if (b) abrirDocumentos(b.dataset.docs);
  });
  $('cerrarDocs').addEventListener('click', () => $('dlgDocs').close());
  $('cerrarVisor').addEventListener('click', () => $('dlgVisor').close());
  $('maestroFiltro').addEventListener('change', e => { estado.maestroFiltro = e.target.value; estado.maestroLimite = PASO; renderMaestro(); });
  $('nAgregarContratista').addEventListener('click', () => abrirNuevoContratista(true));
  $('btnNuevoContratista').addEventListener('click', () => abrirNuevoContratista(false));
  $('formContratista').addEventListener('submit', guardarContratista);
  $('cCancelar').addEventListener('click', () => $('dlgContratista').close());
  $('cRut').addEventListener('blur', () => { const v = validarRut($('cRut').value); if (v.ok) $('cRut').value = v.formateado; });
  $('contBuscar').addEventListener('input', renderContratistas);
  $('listaContratistas').addEventListener('change', e => {
    const el = e.target;
    if (el.dataset.cNombre && el.value.trim().length >= 3)
      guardarCambioContratista(el.dataset.cNombre, { nombre: el.value.trim() }, 'Nombre actualizado. Las asistencias anteriores conservan el nombre original.');
    if (el.dataset.cActivo) {
      const n = estado.trabajadores.filter(t => t.activo !== false && t.contratistaId === el.dataset.cActivo).length;
      if (!el.checked && n && !confirm(`Este contratista tiene ${n} trabajadores activos. Seguirán en la lista con este contratista hasta que los cambies. ¿Desactivar igual?`)) { el.checked = true; return; }
      guardarCambioContratista(el.dataset.cActivo, { activo: el.checked }, el.checked ? 'Contratista activado.' : 'Contratista desactivado. Su historial se conserva.');
    }
  });
  $('nRut').addEventListener('input', revisarRutNuevo);
  $('nRut').addEventListener('blur', () => { const v = validarRut($('nRut').value); if (v.ok) $('nRut').value = v.formateado; });
  $('nCancelar').addEventListener('click', () => $('dlgNuevo').close());
  $('nuevoExistente').addEventListener('click', e => {
    const b = e.target.closest('[data-marcar-existente]');
    if (!b) return;
    const bus = estado.nuevoBus;
    $('dlgNuevo').close();
    if (bus && estado.busUI) estado.busUI.registrarPorId(b.dataset.marcarExistente); // vino desde el Modo Bus
    else onPasar(b.dataset.marcarExistente, 'nuevo');
  });
  $('cerrarDetalle').addEventListener('click', () => $('dlgDetalle').close());
  $('cerrarEscaner').addEventListener('click', () => { detenerEscaner(); $('dlgEscaner').close(); });
  $('dlgEscaner').addEventListener('close', detenerEscaner);
  $('confMarcar').addEventListener('click', e => { $('dlgConfirmar').close(); onPasar(e.currentTarget.dataset.id, 'escaner'); });
  $('confCancelar').addEventListener('click', () => $('dlgConfirmar').close());

  canal?.addEventListener('message', async () => {
    await cargarMaestros();
    await cargarAsistenciasHoy();
    renderTodo();
    actualizarPendientes();
    estado.busUI?.refrescar();
  });
  $('dlgNuevo').addEventListener('close', () => { estado.nuevoBus = null; });
}

/* ---------- Asistencia rápida: foto + contratista ahora, RUT y nombre después ---------- */
const PREF_CONT_RAPIDA = 'asistencia.rapida.contratista';
async function cargarRapidas() {
  if (!estado.empresaActiva) return;
  estado.rapidasPend = await pendientesDeIdentificar(estado.empresaActiva.id).catch(() => []);
  renderAvisoRapidas();
}

function renderAvisoRapidas() {
  const l = estado.rapidasPend || [];
  const b = $('avisoRapidas');
  b.hidden = !l.length;
  if (!l.length) { if ($('dlgRapidas').open && !estado.rapidaActual) $('dlgRapidas').close(); return; }
  const hoy = l.filter(r => r.fecha === estado.fechaHoy).length;
  $('rapidasTexto').textContent = `${l.length} ${l.length === 1 ? 'persona sin identificar' : 'personas sin identificar'}` +
    (hoy === l.length ? ' hoy' : ` (${hoy} de hoy)`) + (l.length === 1 ? '. Ya cuenta como presente; falta su RUT y nombre.' : '. Ya cuentan como presentes; falta su RUT y nombre.');
}

function abrirRapida({ contratistaId = '', busId = null } = {}) {
  if (!estado.usuarioActual) { mostrarPantallaSesion('sin-sesion'); return; }
  estado.rapidaBusId = busId; // desde el Modo Bus: la rápida cuenta en ese bus
  $('formRapida').reset();
  $('rapidaError').hidden = true;
  const activos = estado.contratistasEmpresa.filter(c => c.activo !== false).sort((a, b) => a.nombre.localeCompare(b.nombre, 'es'));
  const previo = contratistaId || estado.filtro.contratistaId || pref(PREF_CONT_RAPIDA) || '';
  $('rContratista').innerHTML = '<option value="">Elegir contratista…</option>' + activos.map(c => `<option value="${escapeHtml(c.id)}">${escapeHtml(c.nombre)}</option>`).join('');
  $('rContratista').value = activos.some(c => c.id === previo) ? previo : '';
  estado.fotoRapida = null;
  renderFotoRapida();
  renderConteoRapida();
  document.querySelectorAll('[data-galeria]').forEach(o => { o.checked = estado.usarGaleria; });
  $('dlgRapida').showModal();
  capturar('rapida', 'RAPIDA'); // se abre la cámara de inmediato (mismo toque del botón)
}

function renderConteoRapida() {
  const hoy = (estado.rapidasPend || []).filter(r => r.fecha === estado.fechaHoy).length;
  $('rConteo').textContent = hoy ? `Hoy van ${hoy} sin identificar en ${estado.empresaActiva.nombre}.` : '';
}

let urlFotoRapida = null;
function renderFotoRapida(procesando = false) {
  if (urlFotoRapida) { URL.revokeObjectURL(urlFotoRapida); urlFotoRapida = null; }
  const f = estado.fotoRapida;
  if (procesando) { $('rFoto').innerHTML = '<div class="btn-foto-grande" aria-live="polite"><span aria-hidden="true">⏳</span>Procesando foto…</div>'; return; }
  if (!f) { $('rFoto').innerHTML = '<button type="button" class="btn-foto-grande" data-rapida-foto><span aria-hidden="true">📷</span>Sacar foto</button>'; return; }
  urlFotoRapida = URL.createObjectURL(f.miniatura || f.blob);
  $('rFoto').innerHTML = `<div class="rf-vista"><img src="${urlFotoRapida}" alt="Foto tomada"></div>
    <button type="button" class="btn-sec rf-cambiar" data-rapida-foto>Cambiar foto</button>`;
}

async function onFotoRapida(archivo) {
  renderFotoRapida(true);
  try { estado.fotoRapida = await procesarFoto(archivo); navigator.vibrate?.(30); }
  catch (err) { toast(`No se pudo usar la foto: ${err.message}`, 'error'); }
  renderFotoRapida();
  if (estado.fotoRapida && !$('rContratista').value) $('rContratista').focus();
}

async function guardarRapida(otra) {
  const err = (m) => { $('rapidaError').textContent = m; $('rapidaError').hidden = false; };
  $('rapidaError').hidden = true;
  const cont = estado.contratistas.get($('rContratista').value);
  if (!cont) { err('Elige el contratista.'); $('rContratista').focus(); return; }
  const nota = $('rNota').value.trim();
  if (!estado.fotoRapida && !nota) { err('Saca una foto (o escribe una seña) para poder reconocer a la persona después.'); return; }
  const botones = [$('rGuardarOtra'), $('rGuardar')];
  botones.forEach(b => { b.disabled = true; });
  try {
    const nueva = await crearRapida({ foto: estado.fotoRapida, contratista: cont, nota, usuario: estado.usuarioActual, dispositivoId: estado.dispositivoId,
      empresa: estado.empresaActiva, busId: estado.rapidaBusId });
    if (!estado.rapidaBusId) pref(PREF_CONT_RAPIDA, cont.id);
    navigator.vibrate?.(60);
    await cargarRapidas();
    confirmar(`Sin identificar · ${cont.nombre}`, `Presente ${nueva.hora.slice(0, 5)} · completa el RUT después`);
    actualizarPendientes();
    programarEnvio();
    if (otra) {
      estado.fotoRapida = null;
      $('rNota').value = '';
      renderFotoRapida();
      renderConteoRapida();
      capturar('rapida', 'RAPIDA');
    } else $('dlgRapida').close();
  } catch (e) { err(`No se guardó: ${e.message}`); }
  finally { botones.forEach(b => { b.disabled = false; }); }
}

/* Lista de las que faltan por identificar y formulario para completarlas */
const urlsRapidas = [];
function liberarUrlsRapidas() { urlsRapidas.splice(0).forEach(u => URL.revokeObjectURL(u)); }
function urlRapida(blob) { const u = URL.createObjectURL(blob); urlsRapidas.push(u); return u; }

function abrirListaRapidas() {
  estado.rapidaActual = null;
  renderListaRapidas();
  if (!$('dlgRapidas').open) $('dlgRapidas').showModal();
}

function renderListaRapidas() {
  liberarUrlsRapidas();
  const l = estado.rapidasPend || [];
  $('tRapidas').textContent = `Sin identificar (${l.length})`;
  if (!l.length) { $('rapidasCuerpo').innerHTML = '<p class="nota">No queda nadie por identificar. ✓</p>'; return; }
  let dia = '';
  const items = [];
  for (const r of l) {
    if (r.fecha !== dia) { dia = r.fecha; items.push(`<li><h3 class="rl-dia">${r.fecha === estado.fechaHoy ? 'Hoy' : escapeHtml(fechaLarga(new Date(`${r.fecha}T12:00:00`)))}</h3></li>`); }
    const img = r.miniatura || r.blob ? `<img src="${urlRapida(r.miniatura || r.blob)}" alt="">` : `<span class="rl-sinfoto" aria-hidden="true">${r.fotoSync === 'EN_SERVIDOR' ? '☁️' : '👤'}</span>`;
    items.push(`<li><button type="button" class="rl-item" data-completar="${escapeHtml(r.id)}">${img}
      <span><span class="rl-t">${escapeHtml(String(r.hora).slice(0, 5))} · ${escapeHtml(r.contratista)}</span><br>
      <span class="rl-m">${r.nota ? `${escapeHtml(r.nota)} · ` : ''}por ${escapeHtml(r.registradoPorNombre)}${r.origenRemoto ? ' (otro teléfono)' : ''}</span><br>
      <span class="rl-accion">Completar RUT y nombre ›</span></span></button></li>`);
  }
  $('rapidasCuerpo').innerHTML = `<p class="nota">Ya cuentan como presentes con su contratista. Al completar el RUT queda como asistencia normal con la hora de la foto.
    Si una sobra (foto repetida, se fue), pide en la oficina que la descarten desde el panel.</p><ul class="rl-lista">${items.join('')}</ul>`;
}

function completarRapida(id) {
  const r = (estado.rapidasPend || []).find(x => x.id === id);
  if (!r) return;
  estado.rapidaActual = r;
  liberarUrlsRapidas();
  const activos = estado.contratistasEmpresa.filter(c => c.activo !== false || c.id === r.contratistaId).sort((a, b) => a.nombre.localeCompare(b.nombre, 'es'));
  if (!activos.some(c => c.id === r.contratistaId)) activos.unshift({ id: r.contratistaId, nombre: r.contratista });
  const foto = r.blob || r.miniatura;
  $('tRapidas').textContent = 'Completar persona';
  $('rapidasCuerpo').innerHTML = `
    <form id="formIdentificar" novalidate>
      <div class="ri-foto">${foto ? `<img src="${urlRapida(foto)}" alt="Foto de la asistencia rápida">`
        : `<div class="ri-sinfoto">${r.fotoSync === 'EN_SERVIDOR' ? 'La foto se sacó en otro teléfono: se ve en el panel (con tu cuenta @monfrut.cl).' : 'Sin foto.'}</div>`}</div>
      <p class="conf-datos ri-datos"><strong>${escapeHtml(r.fecha === estado.fechaHoy ? 'Hoy' : formatearFecha(r.fecha))} ${escapeHtml(String(r.hora).slice(0, 5))}</strong> · ${escapeHtml(r.contratista)}${r.nota ? ` · ${escapeHtml(r.nota)}` : ''}<br>Registrada por ${escapeHtml(r.registradoPorNombre)}</p>
      <label class="campo" for="iRut">RUT</label>
      <input id="iRut" type="text" inputmode="text" autocomplete="off" autocapitalize="characters" placeholder="12.345.678-5" required>
      <p id="iRutEstado" class="campo-estado" aria-live="polite"></p>
      <div id="iPersona" class="ri-persona" hidden></div>
      <div id="iNueva" class="ri-oculto">
        <label class="campo" for="iNombres">Nombres</label>
        <input id="iNombres" type="text" autocomplete="off" autocapitalize="words" placeholder="Juan Andrés">
        <label class="campo" for="iApellidos">Apellidos</label>
        <input id="iApellidos" type="text" autocomplete="off" autocapitalize="words" placeholder="Pérez González">
      </div>
      <label class="campo" for="iContratista">Contratista de esta asistencia</label>
      <select id="iContratista">${activos.map(c => `<option value="${escapeHtml(c.id)}" ${c.id === r.contratistaId ? 'selected' : ''}>${escapeHtml(c.nombre)}</option>`).join('')}</select>
      <label class="ri-check" id="iCambiarContFila" hidden><input id="iCambiarCont" type="checkbox" checked> <span id="iCambiarContTxt"></span></label>
      ${r.blob ? `<label class="campo" for="iGuardarFoto">Guardar la foto en sus documentos</label>
      <select id="iGuardarFoto"><option value="">No (no es un documento)</option><option value="CARNET_FRENTE">Sí: carnet (frente)</option>
        <option value="CARNET_REVERSO">Sí: carnet (reverso)</option><option value="OTRO">Sí: otro documento</option></select>` : ''}
      <p id="iError" class="nuevo-error" role="alert" hidden></p>
      <button id="iGuardar" class="btn-grande" type="submit">Identificar</button>
      <button type="button" class="btn-sec" data-volver-rapidas>Volver a la lista</button>
    </form>`;
  setTimeout(() => $('iRut').focus(), 50);
  // Si la foto es el reverso del carnet, el RUT se lee solo
  if (r.blob) rutDesdeFoto(r.blob).then(rut => {
    if (!rut || estado.rapidaActual?.id !== r.id || $('iRut').value) return;
    const v = validarRut(rut);
    if (v.ok) { $('iRut').value = v.formateado; revisarRutRapida(); toast('RUT leído desde la foto. Revisa que coincida.'); }
  });
}

/** Revisa el RUT escrito: persona ya registrada (muestra su nombre) o nueva (pide nombres). */
function revisarRutRapida() {
  const val = $('iRut').value, est = $('iRutEstado'), caja = $('iPersona');
  caja.hidden = true; caja.className = 'ri-persona';
  $('iNueva').className = 'ri-oculto';
  $('iCambiarContFila').hidden = true;
  $('iGuardar').textContent = 'Identificar';
  if (compactar(val).length < 7) { est.textContent = ''; est.className = 'campo-estado'; return null; }
  const v = validarRut(val);
  if (!v.ok) { est.textContent = /-\s*$/.test(val) ? 'Escribe el dígito verificador.' : v.error; est.className = 'campo-estado error'; return null; }
  const t = estado.todosTrabajadores.find(x => compactar(x.rut) === v.compacto);
  const r = estado.rapidaActual;
  if (!t) {
    est.textContent = `✓ RUT válido: ${v.formateado} · persona nueva`; est.className = 'campo-estado ok';
    $('iNueva').className = '';
    $('iGuardar').textContent = 'Crear persona y dejarla presente';
    return { v, t: null };
  }
  est.textContent = ''; est.className = 'campo-estado';
  const cont = estado.contratistas.get(t.contratistaId);
  const ya = estado.asistenciasHoy.get(t.id);
  caja.hidden = false;
  if (t.estado === 'BLOQUEADO' || t.estado === 'FUSIONADA') {
    caja.className = 'ri-persona error';
    caja.innerHTML = `<strong>${escapeHtml(t.nombre)}</strong><br>${t.estado === 'BLOQUEADO' ? `Está bloqueada: ${escapeHtml(t.motivoEstado || 'por administración')}. Habla con el administrador.` : 'Esta ficha fue fusionada con otra: usa el RUT correcto.'}`;
    $('iGuardar').textContent = 'No se puede identificar';
    return { v, t, bloqueada: true };
  }
  caja.innerHTML = `<strong>✓ ${escapeHtml(t.nombre)}</strong> (ya registrada)<br>${escapeHtml(cont ? cont.nombre : 'Sin contratista')}` +
    (!habilitadoEn(t, r.empresaId) ? `<br>Se habilitará también en ${escapeHtml(nombreEmpresa(r.empresaId))}.` : '') +
    (ya && r.fecha === estado.fechaHoy ? `<br><strong>Ya está presente hoy (${escapeHtml(ya.hora.slice(0, 5))}):</strong> no se duplicará la asistencia.` : '');
  $('iGuardar').textContent = `Identificar como ${t.nombre.split(' ')[0]}`;
  actualizarCambioContratista(t);
  return { v, t };
}

function actualizarCambioContratista(t) {
  const fila = $('iCambiarContFila');
  const elegido = $('iContratista').value;
  if (!t || !elegido || t.contratistaId === elegido) { fila.hidden = true; return; }
  fila.hidden = false;
  $('iCambiarContTxt').textContent = `Cambiar también su contratista de ahora en adelante a ${estado.contratistas.get(elegido)?.nombre || 'este'} (hoy tiene ${estado.contratistas.get(t.contratistaId)?.nombre || 'ninguno'})`;
}

async function onIdentificar(ev) {
  ev.preventDefault();
  const r = estado.rapidaActual; if (!r) return;
  const err = (m, campo) => { $('iError').textContent = m; $('iError').hidden = false; if (campo) $(campo).focus(); };
  $('iError').hidden = true;
  const rev = revisarRutRapida();
  if (!rev) return err('Escribe un RUT válido.', 'iRut');
  if (rev.bloqueada) return err('Esta persona no se puede marcar.');
  const cont = estado.contratistas.get($('iContratista').value) || { id: r.contratistaId, nombre: r.contratista };
  const btn = $('iGuardar'); btn.disabled = true;
  try {
    let t = rev.t;
    if (!t) {
      const c = await crearTrabajador({ rut: rev.v.formateado, nombres: $('iNombres').value, apellidos: $('iApellidos').value, contratistaId: cont.id, empresas: [r.empresaId] }, estado.usuarioActual);
      if (!c.ok) return err(c.error, { nombres: 'iNombres', apellidos: 'iApellidos', rut: 'iRut' }[c.campo]);
      t = c.trabajador;
    } else {
      if (!habilitadoEn(t, r.empresaId)) t = await habilitarEnEmpresa(t.id, r.empresaId);
      const cambios = {};
      if (t.activo === false) cambios.activo = true; // llegó a trabajar: se reactiva
      if (!$('iCambiarContFila').hidden && $('iCambiarCont').checked) cambios.contratistaId = cont.id;
      if (Object.keys(cambios).length) t = await actualizarTrabajador(t.id, cambios);
    }
    const res = await identificarRapida(r, { trabajador: t, contratista: cont }, estado.usuarioActual);
    const tipoFoto = $('iGuardarFoto')?.value;
    if (tipoFoto && r.blob) {
      await guardarDocumento(crearRegistroDocumento({ foto: { blob: r.blob, miniatura: r.miniatura, tipoMime: 'image/jpeg', ancho: r.ancho, alto: r.alto, bytes: r.fotoBytes || r.blob.size, sha256: r.sha256 },
        tipo: tipoFoto, trabajadorId: t.id, usuario: estado.usuarioActual, dispositivoId: estado.dispositivoId }));
      estado.resumenDocs = await resumenDocumentos();
    }
    await cargarMaestros();
    await cargarAsistenciasHoy();
    await cargarRapidas();
    renderTodo();
    canal?.postMessage({ tipo: 'maestro' });
    actualizarPendientes();
    programarEnvio();
    navigator.vibrate?.(60);
    if (res.resultado === 'YA_TENIA_MARCA') toast(`${t.nombre} ya estaba presente ese día: quedó identificada sin duplicar la asistencia.`, 'aviso');
    else confirmar(t.nombre, `Presente ${String(r.hora).slice(0, 5)}${r.fecha !== estado.fechaHoy ? ` del ${formatearFecha(r.fecha)}` : ''} · asistencia rápida`);
    if (estado.rapidasPend.length) abrirListaRapidas(); else { estado.rapidaActual = null; $('dlgRapidas').close(); }
  } catch (e) { err(`No se pudo identificar: ${e.message}`); }
  finally { btn.disabled = false; }
}

function configurarRapidas() {
  $('btnRapida').addEventListener('click', () => abrirRapida());
  $('avisoRapidas').addEventListener('click', abrirListaRapidas);
  $('formRapida').addEventListener('submit', (e) => { e.preventDefault(); guardarRapida(true); });
  $('rGuardar').addEventListener('click', () => guardarRapida(false));
  $('rCancelar').addEventListener('click', () => $('dlgRapida').close());
  $('rFoto').addEventListener('click', (e) => { if (e.target.closest('[data-rapida-foto]')) capturar('rapida', 'RAPIDA'); });
  $('dlgRapida').addEventListener('close', () => { estado.fotoRapida = null; estado.rapidaBusId = null; renderFotoRapida(); });
  const cuerpo = $('rapidasCuerpo');
  cuerpo.addEventListener('click', (e) => {
    const c = e.target.closest('[data-completar]'); if (c) return completarRapida(c.dataset.completar);
    if (e.target.closest('[data-volver-rapidas]')) abrirListaRapidas();
  });
  cuerpo.addEventListener('submit', (e) => { if (e.target.id === 'formIdentificar') onIdentificar(e); });
  cuerpo.addEventListener('input', (e) => { if (e.target.id === 'iRut') revisarRutRapida(); });
  cuerpo.addEventListener('change', (e) => {
    if (e.target.id === 'iContratista') actualizarCambioContratista(revisarRutRapida()?.t || null);
  });
  cuerpo.addEventListener('focusout', (e) => { if (e.target.id === 'iRut') { const v = validarRut(e.target.value); if (v.ok) e.target.value = v.formateado; } });
  $('dlgRapidas').addEventListener('click', (e) => { if (e.target.closest('[data-cerrar-rapidas]')) $('dlgRapidas').close(); });
  $('dlgRapidas').addEventListener('close', () => { estado.rapidaActual = null; liberarUrlsRapidas(); });
}

/* ---------- Ficha rápida de la persona: tocar el nombre en la lista para cambiar su contratista ---------- */
function abrirFichaPersona(id) {
  const t = estado.trabajadores.find(x => x.id === id);
  if (!t) return;
  estado.personaFicha = id;
  const cont = estado.contratistas.get(t.contratistaId);
  $('perTitulo').textContent = t.nombre;
  $('perDatos').textContent = `${t.rut} · ${nombreEmpresa(estado.empresaActiva.id)}`;
  const opciones = estado.contratistasEmpresa.filter(c => c.activo !== false || c.id === t.contratistaId).sort((a, b) => a.nombre.localeCompare(b.nombre, 'es'));
  $('perContratista').innerHTML = (t.contratistaId ? '' : '<option value="">Sin contratista</option>') +
    opciones.map(c => `<option value="${escapeHtml(c.id)}" ${c.id === t.contratistaId ? 'selected' : ''}>${escapeHtml(c.nombre)}${c.activo === false ? ' (inactivo)' : ''}</option>`).join('');
  const a = estado.asistenciasHoy.get(t.id);
  $('perNota').textContent = a
    ? `Ya está presente hoy (${a.hora.slice(0, 5)}) con ${a.contratista}. El cambio rige desde ahora: esa marca de hoy conserva el contratista con que se marcó.`
    : 'El cambio rige desde ahora: las asistencias anteriores conservan el contratista que tenían.';
  $('perGuardar').disabled = true;
  $('perDocs').hidden = false;
  $('dlgPersona').showModal();
}

async function guardarFichaPersona() {
  const id = estado.personaFicha, nuevo = $('perContratista').value;
  const t = estado.trabajadores.find(x => x.id === id);
  if (!t || !nuevo || nuevo === t.contratistaId) { $('dlgPersona').close(); return; }
  $('perGuardar').disabled = true;
  await guardarCambioMaestro(id, { contratistaId: nuevo }, `${t.nombre}: ahora con ${estado.contratistas.get(nuevo)?.nombre || 'el contratista elegido'}.`);
  actualizarPendientes();
  $('dlgPersona').close();
}

function configurarFichaPersona() {
  const abrir = (e) => {
    if (e.target.closest('[data-docs],[data-pasar],button')) return; // los botones de la fila hacen lo suyo
    const f = e.target.closest('[data-persona]'); if (f) abrirFichaPersona(f.dataset.persona);
  };
  $('listaTrabajadores').addEventListener('click', abrir);
  $('listaTrabajadores').addEventListener('keydown', (e) => {
    if ((e.key === 'Enter' || e.key === ' ') && e.target.matches('[data-persona]')) { e.preventDefault(); abrirFichaPersona(e.target.dataset.persona); }
  });
  $('perContratista').addEventListener('change', () => {
    const t = estado.trabajadores.find(x => x.id === estado.personaFicha);
    $('perGuardar').disabled = !t || $('perContratista').value === (t.contratistaId || '');
  });
  $('perGuardar').addEventListener('click', guardarFichaPersona);
  $('perDocs').addEventListener('click', () => { $('dlgPersona').close(); abrirDocumentos(estado.personaFicha); });
  $('perCerrar').addEventListener('click', () => $('dlgPersona').close());
}

/* ---------- QR de autoservicio: el capataz muestra el QR del día; cada trabajador marca desde su celular ---------- */
let qrIntervalo = null, qrWake = null;
async function tokenQrDeHoy() {
  const u = estado.usuarioActual, emp = estado.empresaActiva;
  const clave = `qr.${emp.id}.${estado.fechaHoy}.${u.id}`;
  const guardado = await getMeta(clave).catch(() => null);
  if (guardado) return guardado; // ya se pidió hoy: sirve sin señal
  if (!navigator.onLine || !backendConfigurado()) throw new Error('Para el primer QR del día se necesita señal. Después funciona sin señal.');
  const r = await fetch(`${CONFIG.apiBase}/v2/qr/token`, { method: 'POST', credentials: 'include', cache: 'no-store', headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ empresaId: emp.id, capatazId: u.id, capatazNombre: u.nombre }) });
  const d = await r.json().catch(() => ({}));
  if (!r.ok) throw new Error(d.motivo || `Error ${r.status}`);
  if (d.fecha !== estado.fechaHoy) throw new Error('La fecha del teléfono no coincide con la de hoy: revisa la hora del teléfono.');
  await setMeta(clave, d.token);
  return d.token;
}

async function abrirQr() {
  if (!estado.usuarioActual) { mostrarPantallaSesion('sin-sesion'); return; }
  const emp = estado.empresaActiva;
  $('qrEmpresa').textContent = `${emp.nombre} · ${fechaLarga(new Date(`${estado.fechaHoy}T12:00:00`))}`;
  $('qrCodigo').innerHTML = '<p class="qr-msg">Generando el QR de hoy…</p>';
  $('qrEstado').textContent = '';
  $('dlgQr').showModal();
  try {
    const token = await tokenQrDeHoy();
    const url = `${new URL('./marcar.html', location.href).href}#t=${token}`;
    const qr = qrcode(0, 'M'); qr.addData(url); qr.make();
    $('qrCodigo').innerHTML = qr.createSvgTag({ cellSize: 6, margin: 2, scalable: true });
    $('qrCodigo').dataset.url = url;
    $('qrEstado').textContent = navigator.onLine ? 'Mantén la pantalla encendida mientras marcan.' : 'Sin señal en este teléfono: el QR sirve igual (los trabajadores usan su internet).';
  } catch (e) { $('qrCodigo').innerHTML = `<p class="qr-msg">${escapeHtml(e.message)}</p>`; }
  try { qrWake = await navigator.wakeLock?.request('screen'); } catch { qrWake = null; }
  renderMarcasQr();
  clearInterval(qrIntervalo);
  qrIntervalo = setInterval(async () => { await refrescarMarcasRemotas(); renderMarcasQr(); }, 15000);
}

function renderMarcasQr() {
  const l = [...estado.asistenciasHoy.values()].filter(a => a.metodo === 'QR').sort((a, b) => String(b.hora).localeCompare(String(a.hora)));
  $('qrCuenta').textContent = l.length;
  $('qrLista').innerHTML = l.slice(0, 50).map(a => `<li><span>${escapeHtml(a.nombre)}</span><span>${escapeHtml(String(a.hora).slice(0, 5))}</span></li>`).join('')
    || '<li class="nota">Todavía nadie.</li>';
}

function cerrarQr() {
  clearInterval(qrIntervalo); qrIntervalo = null;
  qrWake?.release?.().catch(() => {}); qrWake = null;
}

/* ---------- Recargar: primero envía lo pendiente y busca versión nueva; los datos del teléfono no se pierden ---------- */
async function recargarApp() {
  const b = $('btnRecargar');
  b.disabled = true; b.classList.add('girando');
  toast('Recargando…');
  try {
    if (navigator.onLine && backendConfigurado()) {
      await Promise.race([enviarAhora(), new Promise(r => setTimeout(r, 8000))]); // no esperar más de 8 s
      const reg = await navigator.serviceWorker?.getRegistration?.();
      await Promise.race([reg?.update?.(), new Promise(r => setTimeout(r, 4000))]).catch(() => {});
    }
  } catch (e) { console.warn(e); }
  location.reload();
}

/* ---------- Avisos ---------- */
let toastTimer;
function toast(msg, tipo = 'ok') {
  const t = $('toast');
  t.textContent = msg;
  t.className = `toast visible ${tipo}`;
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => { t.className = 'toast'; }, 3600);
}

/* ---------- Service Worker ---------- */
function registrarServiceWorker() {
  if (!('serviceWorker' in navigator) || location.protocol === 'file:') return;
  navigator.serviceWorker.register('./service-worker.js').catch(err => console.warn('Service Worker no registrado:', err));
}

init();
