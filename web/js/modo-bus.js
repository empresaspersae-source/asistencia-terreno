// modo-bus.js — Modo Bus (pantalla): pasar asistencia en la bajada del bus, sin escribir.
//   1. Elegir el contratista del bus (y la patente, si se quiere). Arriba salen los contratistas que más gente traen.
//   2. Registrar: la cámara queda abierta y lee las credenciales (y el QR de la cédula) una tras otra: bip, vibración
//      y el nombre en grande. Quien no trae credencial se toca en la lista de su gente de siempre (con 2 o 3 letras
//      basta) o va con "Sin credencial" (foto). Todo queda con el contratista del bus y el número del bus.
//   3. Cerrar: se anota cuántas personas bajaron y la app dice si cuadra o cuántos faltan.
// Funciona sin señal. Las marcas usan las mismas reglas de siempre (una por persona, día y empresa; nunca se pisan).
import { abrirBus, cerrarBus, cambiarContratistaBus, busesDelDia, busAbierto, busPorId, descargarFrecuentes, leerFrecuentes,
  codigoDeCredencial, ESTADO_BUS, DIAS_FRECUENTES } from './bus.js';
import { crearEscaner, camaraDisponible } from './escaner-continuo.js';
import { crearIndice, buscar, resaltar, resaltarRut, rutDesdeCodigo } from './search.js';
import { asistenciasDelDia } from './attendance.js';
import { habilitadoEn } from './empresas.js';
import { escapeHtml, compactar, normalizar, formatearRut } from './utils.js';

const PREF_SONIDO = 'asistencia.bus.sonido';
const MAX_FILAS = 60;
const ESPERA_MISMO_CODIGO = 3000; // la misma credencial frente a la cámara no se vuelve a procesar por 3 s

/**
 * @param {object} ctx  lo que la pantalla principal le presta al Modo Bus:
 *   estado, toast(msg, tipo), preguntar(opts), marcar({trabajador, contratista, metodo, busId}),
 *   habilitar(t) → t|null, reactivar(t) → t, abrirRapida({contratistaId, busId}), abrirNuevo(prefill, {bus}), alCambiarBus()
 */
export function iniciarModoBus(ctx) {
  const { estado } = ctx;
  const $ = (id) => document.getElementById(id);
  const dlg = $('dlgBus');
  const m = {
    bus: null, paso: 'elegir', escaner: null, camara: true, linterna: false, sonido: pref(PREF_SONIDO) !== 'no',
    ultimo: { codigo: '', t: 0 }, ocupado: false, frecuentes: new Map(), ver: 'faltan', filtro: '', limite: MAX_FILAS,
    marcasBus: [], rapidasBus: [], audio: null, wake: null, flashTimer: null, revisadas: 0, otros: new Map(), avisoVisto: false,
    pausaPorDialogo: false,
  };

  /* ---------------- Utilidades ---------------- */
  // Los avisos de la pantalla principal quedan detrás del Modo Bus (pantalla completa): aquí se muestran adentro
  let avisoTimer;
  function aviso(msg, tipo = 'ok') {
    if (!dlg.open) return ctx.toast(msg, tipo);
    const t = $('busToast');
    t.textContent = msg; t.className = `toast bus-toast visible ${tipo}`;
    clearTimeout(avisoTimer); avisoTimer = setTimeout(() => { t.className = 'toast bus-toast'; }, 4200);
  }
  function pref(k, v) { try { if (v === undefined) return localStorage.getItem(k); localStorage.setItem(k, v); } catch { return null; } return null; }
  const rutK = (t) => t.rutCompacto || compactar(t.rut);
  const contBus = () => estado.contratistas.get(m.bus?.contratistaId) || { id: m.bus?.contratistaId, nombre: m.bus?.contratista || '' };
  const nombreCont = (id) => estado.contratistas.get(id)?.nombre || '';
  const hhmm = (h) => String(h || '').slice(0, 5);
  const rutBonito = (k) => { const s = String(k || ''); return /^\d{7,9}[0-9kK]$/.test(s) ? formatearRut(Number(s.slice(0, -1))) : s; };

  function sonar(tipo) {
    navigator.vibrate?.(tipo === 'ok' ? 70 : tipo === 'ya' ? [60, 60, 60] : [180, 80, 180]);
    if (!m.sonido) return;
    try {
      m.audio = m.audio || new (window.AudioContext || window.webkitAudioContext)();
      const a = m.audio;
      if (a.state === 'suspended') a.resume();
      const tonos = tipo === 'ok' ? [[1175, 0, 0.13]] : tipo === 'ya' ? [[660, 0, 0.1], [660, 0.16, 0.1]] : [[196, 0, 0.42]];
      for (const [f, ini, dur] of tonos) {
        const o = a.createOscillator(), g = a.createGain(), t0 = a.currentTime + ini;
        o.type = tipo === 'error' ? 'square' : 'sine'; o.frequency.value = f;
        g.gain.setValueAtTime(0.0001, t0); g.gain.exponentialRampToValueAtTime(tipo === 'error' ? 0.18 : 0.4, t0 + 0.012);
        g.gain.exponentialRampToValueAtTime(0.0001, t0 + dur);
        o.connect(g).connect(a.destination); o.start(t0); o.stop(t0 + dur + 0.03);
      }
    } catch { /* sin audio */ }
  }

  /** Aviso grande sobre la cámara: verde (registrado), ámbar (ya estaba) o rojo (no se pudo). */
  function flash(tipo, titulo, detalle = '') {
    const f = $('busFlash');
    f.className = `bus-flash visible ${tipo}`;
    f.innerHTML = `<span class="bf-i" aria-hidden="true">${tipo === 'ok' ? '✓' : tipo === 'ya' ? '↺' : '✕'}</span>
      <strong class="bf-n">${escapeHtml(titulo)}</strong>${detalle ? `<span class="bf-d">${escapeHtml(detalle)}</span>` : ''}`;
    sonar(tipo);
    clearTimeout(m.flashTimer);
    m.flashTimer = setTimeout(() => { f.className = 'bus-flash'; }, tipo === 'ok' ? 1400 : 2600);
  }

  async function mantenerPantalla(encendida) {
    try {
      if (encendida && !m.wake && navigator.wakeLock) m.wake = await navigator.wakeLock.request('screen');
      if (!encendida && m.wake) { await m.wake.release(); m.wake = null; }
    } catch { m.wake = null; }
  }

  /* ---------------- Navegación entre pasos ---------------- */
  function mostrarPaso(p) {
    m.paso = p;
    $('busElegir').hidden = p !== 'elegir';
    $('busRegistrar').hidden = p !== 'registrar';
    $('busCierre').hidden = p !== 'cierre';
    if (p === 'registrar') { encenderCamara(); mantenerPantalla(true); } else { apagarCamara(); }
    if (p !== 'registrar') mantenerPantalla(p === 'cierre');
  }

  /** El navegador solo deja sonar después de un toque: se prepara el audio al abrir (que siempre es un toque). */
  function prepararAudio() {
    if (!m.sonido) return;
    try { m.audio = m.audio || new (window.AudioContext || window.webkitAudioContext)(); if (m.audio.state === 'suspended') m.audio.resume(); } catch { /* sin audio */ }
  }

  /** Abre el Modo Bus: si hay un bus abierto hoy en este teléfono, vuelve a él. */
  async function abrir() {
    prepararAudio();
    if (!estado.usuarioActual) { ctx.toast('Primero indica quién pasa asistencia.', 'aviso'); return; }
    if (!estado.empresaElegida) { ctx.toast('Primero elige la empresa.', 'aviso'); return; }
    m.filtro = ''; $('busBuscar').value = ''; m.ver = 'faltan'; m.limite = MAX_FILAS;
    if (!dlg.open) dlg.showModal();
    m.bus = await busAbierto(estado.empresaActiva.id, estado.fechaHoy);
    await cargarFrecuentes(false);
    if (m.bus) { prepararBus(); mostrarPaso('registrar'); await refrescarBus(); }
    else { $('busEtiqueta').value = ''; $('busContBuscar').value = ''; await renderElegir(); mostrarPaso('elegir'); }
    // Con señal se actualiza en segundo plano quiénes vienen seguido (para ordenar la lista)
    if (navigator.onLine) descargarFrecuentes(estado.empresaActiva.id).then(() => cargarFrecuentes(true)).catch(() => {});
  }

  async function cargarFrecuentes(redibujar) {
    m.frecuentes = await leerFrecuentes(estado.empresaActiva.id, estado.fechaHoy).catch(() => new Map());
    if (redibujar && dlg.open) { if (m.paso === 'elegir') renderElegir(); if (m.paso === 'registrar') renderLista(); }
  }

  function salir() {
    apagarCamara(); mantenerPantalla(false);
    if (dlg.open) dlg.close();
    ctx.alCambiarBus();
  }

  /* ---------------- Paso 1: elegir contratista ---------------- */
  async function renderElegir() {
    // Cuánta gente suele traer cada contratista (según la última marca de cada persona): los de siempre van arriba
    const gente = new Map();
    for (const x of m.frecuentes.values()) if (x.contratistaId) gente.set(x.contratistaId, (gente.get(x.contratistaId) || 0) + 1);
    const q = normalizar($('busContBuscar').value);
    const lista = estado.contratistasEmpresa.filter(c => c.activo !== false && (!q || normalizar(c.nombre).includes(q) || compactar(c.rut || '').includes(compactar(q))))
      .sort((a, b) => (gente.get(b.id) || 0) - (gente.get(a.id) || 0) || a.nombre.localeCompare(b.nombre, 'es'));
    $('busContLista').innerHTML = lista.length ? lista.map(c => `
      <li><button type="button" class="bus-cont" data-bus-cont="${escapeHtml(c.id)}">
        <strong>${escapeHtml(c.nombre)}</strong>
        <span>${gente.get(c.id) ? `${gente.get(c.id)} ${gente.get(c.id) === 1 ? 'persona' : 'personas'} en los últimos ${DIAS_FRECUENTES} días` : 'Sin marcas recientes'}</span>
      </button></li>`).join('')
      : '<li class="vacio">No hay contratistas con ese nombre en esta empresa.</li>';
    const hoy = await busesDelDia(estado.empresaActiva.id, estado.fechaHoy);
    $('busHoy').innerHTML = hoy.length ? `<h3 class="bus-h3">Buses de hoy en este teléfono</h3><ul class="bus-hoy">${hoy.map(b => {
      const dif = b.estado === ESTADO_BUS.CERRADO ? (b.conteo ?? 0) - (b.registrados ?? 0) : null;
      return `<li><button type="button" class="bus-hoy-b" ${b.estado === ESTADO_BUS.ABIERTO ? `data-bus-seguir="${escapeHtml(b.id)}"` : 'disabled'}>
        <span class="bh-h">${escapeHtml(hhmm(b.horaLlegada))}</span>
        <span class="bh-c">${escapeHtml(b.contratista)}${b.etiqueta ? ` · ${escapeHtml(b.etiqueta)}` : ''}</span>
        <span class="bh-e ${b.estado === ESTADO_BUS.ABIERTO ? 'abierto' : dif === 0 ? 'ok' : 'dif'}">${b.estado === ESTADO_BUS.ABIERTO ? 'Abierto · seguir'
          : dif === 0 ? `✓ ${b.registrados}/${b.conteo}` : dif > 0 ? `${b.registrados}/${b.conteo} · faltan ${dif}` : `${b.registrados}/${b.conteo} · ${-dif} de más`}</span>
      </button></li>`;
    }).join('')}</ul>` : '';
  }

  async function empezarBus(contratistaId) {
    const c = estado.contratistas.get(contratistaId);
    if (!c) return;
    try {
      m.bus = await abrirBus({ empresa: estado.empresaActiva, contratista: c, etiqueta: $('busEtiqueta').value, usuario: estado.usuarioActual, dispositivoId: estado.dispositivoId });
    } catch (e) { aviso(e.message, 'error'); return; }
    sonar('ok');
    prepararBus();
    mostrarPaso('registrar');
    await refrescarBus();
    ctx.alCambiarBus({ enviar: true });
  }

  async function seguirBus(id) {
    const b = await busPorId(id);
    if (!b || b.estado !== ESTADO_BUS.ABIERTO) return;
    m.bus = b; prepararBus(); mostrarPaso('registrar'); await refrescarBus();
  }

  function prepararBus() {
    m.revisadas = 0; m.otros = new Map(); m.avisoVisto = false; m.ultimo = { codigo: '', t: 0 };
    $('busAviso').hidden = true;
    $('busUltimo').textContent = '';
    $('busFlash').className = 'bus-flash';
  }

  /* ---------------- Paso 2: registrar ---------------- */
  async function encenderCamara() {
    $('busCamara').setAttribute('aria-pressed', String(m.camara));
    $('busCamara').setAttribute('aria-label', m.camara ? 'Apagar cámara' : 'Encender cámara');
    $('busVisor').classList.toggle('apagada', !m.camara);
    if (!m.camara) { apagarCamara(); mensajeCamara('Cámara apagada. Toca 📷 para encenderla, o usa la lista.'); return; }
    if (!camaraDisponible()) { mensajeCamara('Este navegador no deja usar la cámara. Usa la lista o "Sin credencial".'); return; }
    if (!m.escaner) m.escaner = crearEscaner($('busVideo'), { alLeer: onCodigo });
    if (m.escaner.activo) return;
    mensajeCamara('Abriendo cámara…');
    try {
      await m.escaner.iniciar();
      if (m.paso !== 'registrar' || !dlg.open) { apagarCamara(); return; } // se cerró mientras abría
      mensajeCamara('');
      $('busLinterna').hidden = !m.escaner.tieneLinterna();
      m.linterna = false; $('busLinterna').setAttribute('aria-pressed', 'false');
    } catch (e) {
      console.warn(e);
      mensajeCamara(e?.name === 'NotAllowedError' ? 'Sin permiso para usar la cámara: actívalo en el candado de la barra de dirección (o en Ajustes). Mientras, usa la lista.'
        : 'No se pudo abrir la cámara. Puedes seguir con la lista o "Sin credencial".');
    }
  }
  function apagarCamara() { m.escaner?.detener(); }
  function mensajeCamara(t) { const el = $('busCamMsg'); el.textContent = t; el.hidden = !t; }

  /** Lectura de la cámara. La misma credencial frente al lente no se procesa dos veces. */
  function onCodigo(texto) {
    const ahora = Date.now();
    if (m.ocupado || m.pausaPorDialogo) return;
    if (texto === m.ultimo.codigo && ahora - m.ultimo.t < ESPERA_MISMO_CODIGO) return;
    m.ultimo = { codigo: texto, t: ahora };
    const cod = codigoDeCredencial(texto);
    if (cod) {
      const t = estado.porCredencial.get(cod);
      if (!t) return flash('error', 'Credencial no reconocida', 'Puede ser una credencial antigua (reemplazada). Búscalo por nombre.');
      return registrar(t, 'CREDENCIAL', texto);
    }
    const rut = rutDesdeCodigo(texto); // QR o PDF417 de la cédula
    if (rut) {
      const t = estado.porRut.get(rut) || estado.todosTrabajadores.find(x => compactar(x.rut) === rut);
      if (!t) return flash('error', `RUT ${rutBonito(rut)}`, 'No está en la lista: agrégalo con "Persona nueva" (escribe el RUT abajo) o usa "Sin credencial".');
      return registrar(t, 'CARNET', texto);
    }
    flash('error', 'Código no reconocido', 'Apunta a la credencial o al código de la cédula.');
  }

  /** Registra a una persona en el bus abierto. */
  async function registrar(t0, metodo, codigo = '') {
    if (!m.bus || m.ocupado) return;
    m.ocupado = true;
    let t = t0;
    try {
      if (!habilitadoEn(t, estado.empresaActiva.id)) {
        m.pausaPorDialogo = true;
        t = await ctx.habilitar(t);
        m.pausaPorDialogo = false;
        if (!t) { flash('error', t0.nombre, `No se registró: es de otra empresa.`); return; }
      }
      if (t.estado === 'FUSIONADA') { flash('error', t.nombre, 'Ficha fusionada con otra: búscalo por su RUT correcto.'); return; }
      if (t.estado === 'BLOQUEADO') { flash('error', t.nombre, `Bloqueado: ${t.motivoEstado || 'por administración'}. No se registró.`); return; }
      if (t.activo === false) t = await ctx.reactivar(t); // llegó a trabajar: se reactiva
      const ya = estado.asistenciasHoy.get(t.id);
      if (ya) { flash('ya', t.nombre, `Ya estaba registrado ${hhmm(ya.hora)}${ya.busId === m.bus.id ? ' en este bus' : ya.registradoPorNombre ? ` (${ya.registradoPorNombre})` : ''}.`); return; }
      m.pausaPorDialogo = true;
      const r = await ctx.marcar({ trabajador: t, contratista: contBus(), metodo, busId: m.bus.id });
      m.pausaPorDialogo = false;
      if (r?.ok) {
        const habitual = m.frecuentes.get(rutK(t))?.contratistaId || t.contratistaId || '';
        const otro = habitual && habitual !== m.bus.contratistaId ? habitual : '';
        flash('ok', t.nombre, `${hhmm(r.registro.hora)}${otro ? ` · venía con ${nombreCont(otro) || 'otro contratista'}` : ''}`);
        $('busUltimo').innerHTML = `Último: <strong>${escapeHtml(t.nombre)}</strong> · ${escapeHtml(hhmm(r.registro.hora))} ✓`;
        if (codigo) m.ultimo = { codigo, t: Date.now() + 10000 }; // si sigue mostrando la credencial, no se le avisa "ya estaba"
        revisarContratista(otro);
      } else if (r?.duplicado) {
        const ex = r.existente;
        flash('ya', t.nombre, `Ya estaba registrado${ex ? ` ${hhmm(ex.hora)}${ex.registradoPorNombre ? ` (${ex.registradoPorNombre})` : ''}` : ''}.`);
      } else if (r?.cancelado) {
        flash('error', t.nombre, 'No se registró.');
      }
    } catch (e) {
      console.error(e);
      flash('error', t?.nombre || 'No se registró', e.message);
    } finally {
      m.ocupado = false; m.pausaPorDialogo = false;
      await refrescarBus();
    }
  }

  /** Si casi todos los registrados venían con OTRO contratista, quizás se eligió mal el del bus. */
  function revisarContratista(otro) {
    m.revisadas++;
    if (otro) m.otros.set(otro, (m.otros.get(otro) || 0) + 1);
    if (m.avisoVisto || m.revisadas < 4) return;
    const [masComun, n] = [...m.otros.entries()].sort((a, b) => b[1] - a[1])[0] || [];
    if (!masComun || n / m.revisadas < 0.6) return;
    m.avisoVisto = true;
    const el = $('busAviso');
    el.innerHTML = `<p>⚠ ${n} de ${m.revisadas} venían con <strong>${escapeHtml(nombreCont(masComun))}</strong>. ¿El bus es de ese contratista?</p>
      <div class="bus-aviso-b"><button type="button" class="btn-sec" data-bus-cambiar-a="${escapeHtml(masComun)}">Sí, cambiar el bus</button>
      <button type="button" class="btn-sec" data-bus-aviso-ok>No</button></div>`;
    el.hidden = false;
    sonar('ya');
  }

  async function cambiarContratista(id) {
    const c = estado.contratistas.get(id);
    if (!c || !m.bus || id === m.bus.contratistaId) return;
    const anterior = m.bus.contratista;
    const hechas = m.marcasBus.length;
    m.bus = await cambiarContratistaBus(m.bus.id, c);
    $('busAviso').hidden = true;
    renderCabecera(); renderLista();
    aviso(hechas ? `Desde ahora queda con ${c.nombre}. Las ${hechas} ya registradas quedaron con ${anterior}: se corrigen en el panel (Buses).` : `Bus cambiado a ${c.nombre}.`, hechas ? 'aviso' : 'ok');
    ctx.alCambiarBus({ enviar: true });
  }

  async function elegirOtroContratista() {
    const opciones = estado.contratistasEmpresa.filter(c => c.activo !== false && c.id !== m.bus.contratistaId).sort((a, b) => a.nombre.localeCompare(b.nombre, 'es'));
    const sel = $('busCambiarSel');
    sel.innerHTML = '<option value="">Elegir contratista…</option>' + opciones.map(c => `<option value="${escapeHtml(c.id)}">${escapeHtml(c.nombre)}</option>`).join('');
    $('busCambiar').hidden = false;
    sel.focus();
  }

  /** Marcas (y rápidas) hechas en este bus: se leen de la base del teléfono. */
  async function refrescarBus() {
    if (!m.bus) return;
    const del = await asistenciasDelDia(m.bus.fecha, m.bus.empresaId).catch(() => []);
    m.marcasBus = del.filter(a => a.busId === m.bus.id).sort((a, b) => String(b.timestamp).localeCompare(String(a.timestamp)));
    m.rapidasBus = (estado.rapidasPend || []).filter(r => r.busId === m.bus.id);
    renderCabecera(); renderLista();
  }

  const totalBus = () => m.marcasBus.length + m.rapidasBus.length;

  function renderCabecera() {
    if (!m.bus) return;
    $('busCont').textContent = m.bus.contratista;
    $('busSub').textContent = `${m.bus.etiqueta ? `${m.bus.etiqueta} · ` : ''}llegó ${hhmm(m.bus.horaLlegada)}`;
    $('busCuenta').textContent = totalBus();
  }

  /** Su gente de siempre: tiene este contratista en su ficha o vino con él la última vez. */
  function gente() {
    const cont = m.bus.contratistaId;
    return estado.indice.map(i => i.t).filter(t => t.contratistaId === cont || m.frecuentes.get(rutK(t))?.contratistaId === cont);
  }

  function filaPersona(t, texto) {
    const a = estado.asistenciasHoy.get(t.id);
    const f = m.frecuentes.get(rutK(t));
    const bloqueado = t.estado === 'BLOQUEADO';
    const derecha = a ? `<div class="f-presente"><span class="f-check">✓</span><span class="f-hora">${escapeHtml(hhmm(a.hora))}</span></div>`
      : bloqueado ? '<div class="f-bloqueado" role="note">Bloqueado</div>'
      : `<button class="btn-marcar" type="button" data-bus-marcar="${escapeHtml(t.id)}" aria-label="Registrar a ${escapeHtml(t.nombre)} en este bus">Registrar</button>`;
    const otroCont = t.contratistaId && t.contratistaId !== m.bus.contratistaId ? nombreCont(t.contratistaId) : '';
    return `<li class="fila ${a ? 'es-presente' : ''} ${bloqueado ? 'es-bloqueado' : ''}">
      <div class="f-info"><div class="f-nombre">${resaltar(t.nombre, texto)}</div>
        <div class="f-meta"><span class="f-rut">${resaltarRut(t.rut, texto)}</span>
          ${f ? `<span>vino ${f.dias} de ${DIAS_FRECUENTES} días</span>` : '<span>sin marcas recientes</span>'}
          ${otroCont ? `<span class="bus-otro">ficha: ${escapeHtml(otroCont)}</span>` : ''}</div>
        ${a && a.busId !== m.bus.id ? `<div class="f-por">Registrado ${a.busId ? 'en otro bus' : 'fuera del bus'} por ${escapeHtml(a.registradoPorNombre || '')}</div>` : ''}
      </div>${derecha}</li>`;
  }

  function renderLista() {
    if (!m.bus) return;
    const texto = m.filtro;
    const propios = gente();
    const faltan = propios.filter(t => !estado.asistenciasHoy.has(t.id));
    $('busNFaltan').textContent = `(${faltan.length})`;
    $('busNReg').textContent = `(${totalBus()})`;
    document.querySelectorAll('[data-bus-ver]').forEach(b => b.setAttribute('aria-pressed', String(b.dataset.busVer === m.ver)));
    const ul = $('busLista');

    if (texto) {
      // Buscando: primero su gente (de este contratista), después el resto de la empresa
      const enGente = buscar(crearIndice(propios, estado.contratistas), texto).map(r => r.t);
      const ids = new Set(enGente.map(t => t.id));
      const otros = buscar(estado.indice, texto).map(r => r.t).filter(t => !ids.has(t.id)).slice(0, 25);
      const total = enGente.length + otros.length;
      ul.innerHTML = total ? [
        ...enGente.slice(0, MAX_FILAS).map(t => filaPersona(t, texto)),
        otros.length ? `<li class="bus-sep">De otros contratistas (quedarán con ${escapeHtml(m.bus.contratista)})</li>` : '',
        ...otros.map(t => filaPersona(t, texto)),
      ].join('') : `<li class="vacio"><strong>No aparece en ${escapeHtml(estado.empresaActiva.nombre)}.</strong><br>Si no tiene credencial ni está en la lista:
          <button type="button" class="btn-grande btn-agregar-vacio" data-bus-nuevo>+ Persona nueva</button>
          <button type="button" class="btn-sec bus-sin-cred" data-bus-rapida>📷 Sin credencial (foto)</button></li>`;
      return;
    }

    if (m.ver === 'registrados') {
      const filas = [
        ...m.rapidasBus.map(r => `<li class="fila es-rapida"><div class="f-info"><div class="f-nombre">Sin identificar (foto)</div>
          <div class="f-meta"><span>${escapeHtml(hhmm(r.hora))}</span>${r.nota ? `<span>${escapeHtml(r.nota)}</span>` : ''}<span>falta RUT y nombre</span></div></div>
          <div class="f-presente"><span class="f-check">📷</span><span class="f-hora">${escapeHtml(hhmm(r.hora))}</span></div></li>`),
        ...m.marcasBus.map(a => `<li class="fila es-presente"><div class="f-info"><div class="f-nombre">${escapeHtml(a.nombre)}</div>
          <div class="f-meta"><span class="f-rut">${escapeHtml(a.rut)}</span><span>${a.metodo === 'CREDENCIAL' ? 'credencial' : a.metodo === 'CARNET' ? 'cédula' : a.metodo === 'RAPIDA' ? 'foto, identificada' : 'lista'}</span></div></div>
          <div class="f-presente"><span class="f-check">✓</span><span class="f-hora">${escapeHtml(hhmm(a.hora))}</span></div></li>`),
      ];
      ul.innerHTML = filas.join('') || '<li class="vacio">Todavía no hay nadie registrado en este bus. Apunta la cámara a la primera credencial.</li>';
      return;
    }

    // Sin registrar: los que más vienen arriba
    const fr = (t) => m.frecuentes.get(rutK(t))?.dias || 0;
    const orden = faltan.sort((a, b) => fr(b) - fr(a) || a.nombre.localeCompare(b.nombre, 'es'));
    ul.innerHTML = orden.length
      ? orden.slice(0, m.limite).map(t => filaPersona(t, '')).join('') +
        (orden.length > m.limite ? `<li><button type="button" class="btn-sec btn-ver-mas" data-bus-mas>Ver ${Math.min(MAX_FILAS, orden.length - m.limite)} más (quedan ${orden.length - m.limite})</button></li>` : '')
      : `<li class="vacio">${propios.length ? '✓ Toda la gente habitual de este contratista ya está registrada.' : `No hay personas con ${escapeHtml(m.bus.contratista)} en sus fichas ni en las marcas de los últimos ${DIAS_FRECUENTES} días. Escanea las credenciales o búscalas por nombre.`}</li>`;
  }

  /* ---------------- Paso 3: cerrar con conteo ---------------- */
  function abrirCierre() {
    const cred = m.marcasBus.filter(a => a.metodo === 'CREDENCIAL').length;
    const ced = m.marcasBus.filter(a => a.metodo === 'CARNET').length;
    const lista = m.marcasBus.length - cred - ced;
    $('busCierreTitulo').textContent = `Cerrar bus de ${m.bus.contratista}`;
    $('busCierreDatos').innerHTML = `Registrados en este bus: <strong>${totalBus()}</strong><br>
      <span class="nota">${cred} con credencial · ${ced} con cédula · ${lista} de la lista${m.rapidasBus.length ? ` · ${m.rapidasBus.length} sin identificar (foto)` : ''}</span>`;
    $('busConteo').value = '';
    $('busDif').textContent = 'Cuenta a la gente al bajar (o pregúntale al chofer) y escribe el número.';
    $('busDif').className = 'bus-dif';
    mostrarPaso('cierre');
    setTimeout(() => $('busConteo').focus(), 60);
  }

  function leerConteo() {
    const v = $('busConteo').value.trim();
    return /^\d{1,3}$/.test(v) ? Number(v) : null;
  }

  function renderDiferencia() {
    const n = leerConteo(), r = totalBus(), el = $('busDif');
    if (n === null) { el.textContent = 'Escribe cuántas personas bajaron.'; el.className = 'bus-dif'; return; }
    const d = n - r;
    el.className = `bus-dif ${d === 0 ? 'ok' : d > 0 ? 'falta' : 'sobra'}`;
    el.innerHTML = d === 0 ? `✓ Cuadra: bajaron ${n} y hay ${r} registrados.`
      : d > 0 ? `Faltan <strong>${d}</strong> por registrar (bajaron ${n}, hay ${r}). Revisa la lista "Sin registrar" o usa "Sin credencial" antes de cerrar.`
      : `Hay <strong>${-d}</strong> ${-d === 1 ? 'registrado' : 'registrados'} de más (bajaron ${n}, hay ${r}). Revisa el conteo.`;
  }

  async function guardarCierre() {
    const n = leerConteo();
    if (n === null) { renderDiferencia(); $('busConteo').focus(); return; }
    const d = n - totalBus();
    if (d !== 0) {
      const ok = await ctx.preguntar({
        titulo: d > 0 ? `Faltan ${d} por registrar` : `Hay ${-d} de más`,
        texto: d > 0 ? 'Si cierras así, el bus queda con la diferencia anotada para que la oficina la revise. ¿Cerrar igual?'
          : 'El conteo es menor que los registrados. Si estás seguro del número, ciérralo y la oficina lo revisará. ¿Cerrar igual?',
        si: 'Cerrar igual', no: 'Volver', peligro: true,
      });
      if (!ok) return;
    }
    const btn = $('busGuardarCierre'); btn.disabled = true;
    try {
      const b = await cerrarBus(m.bus.id, { conteo: n, registrados: totalBus() });
      sonar(d === 0 ? 'ok' : 'ya');
      aviso(d === 0 ? `Bus de ${b.contratista} cerrado: cuadra ✓ (${n}).` : `Bus de ${b.contratista} cerrado con ${n} personas: ${d > 0 ? `faltan ${d}` : `${-d} de más`} (quedó anotado).`, d === 0 ? 'ok' : 'aviso');
      m.bus = null;
      $('busEtiqueta').value = ''; $('busContBuscar').value = '';
      await renderElegir();
      mostrarPaso('elegir');
      ctx.alCambiarBus({ enviar: true });
    } catch (e) { aviso(`No se cerró: ${e.message}`, 'error'); }
    finally { btn.disabled = false; }
  }

  /* ---------------- Eventos ---------------- */
  $('busContLista').addEventListener('click', (e) => { const b = e.target.closest('[data-bus-cont]'); if (b) empezarBus(b.dataset.busCont); });
  $('busHoy').addEventListener('click', (e) => { const b = e.target.closest('[data-bus-seguir]'); if (b) seguirBus(b.dataset.busSeguir); });
  $('busContBuscar').addEventListener('input', renderElegir);
  dlg.addEventListener('click', (e) => {
    if (e.target.closest('[data-bus-salir]')) return salir();
    const mk = e.target.closest('[data-bus-marcar]');
    if (mk) { const t = estado.trabajadores.find(x => x.id === mk.dataset.busMarcar); if (t) registrar(t, 'MANUAL'); return; }
    const v = e.target.closest('[data-bus-ver]');
    if (v) { m.ver = v.dataset.busVer; m.limite = MAX_FILAS; renderLista(); return; }
    if (e.target.closest('[data-bus-mas]')) { m.limite += MAX_FILAS; renderLista(); return; }
    if (e.target.closest('[data-bus-nuevo]')) return abrirNuevoDesdeBus();
    if (e.target.closest('[data-bus-rapida]')) return abrirRapidaDesdeBus();
    const ca = e.target.closest('[data-bus-cambiar-a]');
    if (ca) return cambiarContratista(ca.dataset.busCambiarA);
    if (e.target.closest('[data-bus-aviso-ok]')) { $('busAviso').hidden = true; return; }
  });
  $('busBuscar').addEventListener('input', (e) => { m.filtro = e.target.value.trim(); renderLista(); });
  $('busBuscar').addEventListener('keydown', (e) => {
    if (e.key !== 'Enter') return;
    e.preventDefault();
    if (!m.filtro) return;
    const cand = buscar(crearIndice(gente(), estado.contratistas), m.filtro).map(r => r.t).filter(t => !estado.asistenciasHoy.has(t.id));
    const todos = cand.length ? cand : buscar(estado.indice, m.filtro).map(r => r.t).filter(t => !estado.asistenciasHoy.has(t.id));
    if (todos.length === 1) { registrar(todos[0], 'MANUAL'); $('busBuscar').value = ''; m.filtro = ''; }
  });
  $('busLimpiar').addEventListener('click', () => { $('busBuscar').value = ''; m.filtro = ''; renderLista(); });
  $('busCerrar').addEventListener('click', abrirCierre);
  $('busRapida').addEventListener('click', abrirRapidaDesdeBus);
  $('busVolver').addEventListener('click', () => { mostrarPaso('registrar'); renderLista(); });
  $('busConteo').addEventListener('input', renderDiferencia);
  $('busConteo').addEventListener('keydown', (e) => { if (e.key === 'Enter') { e.preventDefault(); guardarCierre(); } });
  $('busGuardarCierre').addEventListener('click', guardarCierre);
  $('busCambiarCont').addEventListener('click', elegirOtroContratista);
  $('busCambiarSel').addEventListener('change', async (e) => { const id = e.target.value; $('busCambiar').hidden = true; if (id) await cambiarContratista(id); });
  $('busCambiarNo').addEventListener('click', () => { $('busCambiar').hidden = true; });
  $('busSonido').addEventListener('click', () => {
    m.sonido = !m.sonido; pref(PREF_SONIDO, m.sonido ? 'si' : 'no');
    $('busSonido').setAttribute('aria-pressed', String(m.sonido)); $('busSonido').textContent = m.sonido ? '🔊' : '🔇';
    if (m.sonido) sonar('ok');
  });
  $('busSonido').setAttribute('aria-pressed', String(m.sonido)); $('busSonido').textContent = m.sonido ? '🔊' : '🔇';
  $('busCamara').addEventListener('click', () => { m.camara = !m.camara; encenderCamara(); });
  $('busLinterna').addEventListener('click', async () => {
    const ok = await m.escaner?.linterna(!m.linterna);
    if (ok) { m.linterna = !m.linterna; $('busLinterna').setAttribute('aria-pressed', String(m.linterna)); }
  });
  // Atrás en Android (Escape): sale del Modo Bus sin cerrar el bus
  dlg.addEventListener('cancel', (e) => { e.preventDefault(); if (m.paso === 'cierre') { mostrarPaso('registrar'); renderLista(); } else salir(); });
  dlg.addEventListener('close', () => { apagarCamara(); mantenerPantalla(false); });
  document.addEventListener('visibilitychange', () => {
    if (!dlg.open || m.paso !== 'registrar') return;
    if (document.hidden) { apagarCamara(); mantenerPantalla(false); } else { encenderCamara(); mantenerPantalla(true); refrescarBus(); }
  });

  /* "Sin credencial" (foto) y "Persona nueva": la cámara del Modo Bus se apaga mientras tanto (el teléfono usa su cámara) */
  function pausarParaDialogo(id) {
    apagarCamara();
    const d = $(id);
    const volver = () => { d.removeEventListener('close', volver); if (dlg.open && m.paso === 'registrar') { encenderCamara(); refrescarBus(); } };
    d.addEventListener('close', volver);
  }
  function abrirRapidaDesdeBus() {
    if (!m.bus) return;
    pausarParaDialogo('dlgRapida');
    ctx.abrirRapida({ contratistaId: m.bus.contratistaId, busId: m.bus.id });
  }
  function abrirNuevoDesdeBus() {
    if (!m.bus) return;
    pausarParaDialogo('dlgNuevo');
    ctx.abrirNuevo(m.filtro, { bus: m.bus });
    $('busBuscar').value = ''; m.filtro = '';
  }

  return {
    abrir,
    /** Para "Persona nueva" creada desde el bus: registrarla en el bus apenas se guarda. */
    async registrarPorId(id) {
      const t = estado.trabajadores.find(x => x.id === id);
      if (t && m.bus) { await registrar(t, 'MANUAL'); return true; }
      return false;
    },
    /** La pantalla principal avisa cambios (marcas de otros teléfonos, rápidas, maestros). */
    async refrescar() { if (dlg.open && m.paso === 'registrar') await refrescarBus(); },
    get abierto() { return dlg.open; },
    reiniciar() { if (dlg.open) salir(); m.bus = null; },
  };
}
