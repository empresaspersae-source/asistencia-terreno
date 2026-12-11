// panel-inicio.js — Dashboard: indicadores del día, comparaciones, gráficos y alertas.
import {
  $, e, TODAS, asistencias, nav, fechaLocal, sumarDias, diasEntre, num, pct, fechaCorta, diaSemana, escapeHtml,
  nombreContratista, nombreEmpresa, docsDePersona, docsDeContratista, estadoVencimiento, gruposDuplicados, formatearFecha,
  conServidor, fuente, llenarSelectContratistasConDatos,
} from './panel-base.js';
import { barrasH, columnas, variacion } from './panel-graficos.js';
import { faltantes } from './documentos.js';
import { alertasTelefono, espacioNube, tileEspacio, nivelEspacio } from './panel-salud.js';
import { pendientesRapidas } from './panel-rapidas.js';
import { resumenBus } from './panel-buses.js';

const presentesDe = (lista) => new Set(lista.map(a => a.rutK));

export function iniciarInicio() {
  $('iDia').value = fechaLocal();
  $('iDia').max = fechaLocal();
  $('iDia').addEventListener('change', renderInicio);
  $('iCont').addEventListener('change', renderInicio);
  document.querySelectorAll('[data-idia]').forEach(b => b.addEventListener('click', () => {
    $('iDia').value = b.dataset.idia === 'ayer' ? sumarDias(fechaLocal(), -1) : fechaLocal();
    renderInicio();
  }));
  $('iKpis').addEventListener('click', (ev) => { if (ev.target.closest('[data-ir-salud]')) nav.ir('salud'); });
  $('iAlertas').addEventListener('click', (ev) => {
    const b = ev.target.closest('[data-ir]'); if (!b) return;
    nav.ir(b.dataset.ir, { filtro: b.dataset.filtro });
  });
}

export function llenarContratistasInicio(lista = []) {
  llenarSelectContratistasConDatos($('iCont'), lista, { todos: 'Todos los contratistas' });
}

export async function renderInicio() {
  const dia = $('iDia').value || fechaLocal();
  document.querySelectorAll('[data-idia]').forEach(b => b.setAttribute('aria-pressed',
    String(dia === (b.dataset.idia === 'ayer' ? sumarDias(fechaLocal(), -1) : fechaLocal()))));
  const cont = $('iCont').value;
  const iniMes = `${dia.slice(0, 7)}-01`;
  const desde = [iniMes, sumarDias(dia, -7)].sort()[0];
  $('iEstado').textContent = 'Cargando…';
  let todas;
  try { todas = await asistencias(desde, dia); }
  catch (err) { $('iEstado').textContent = `No se pudo cargar: ${err.message}`; return; }
  $('iEstado').textContent = '';
  llenarContratistasInicio(todas.filter(a => a.fecha === dia)); // solo los que tienen asistencia ese día
  const lista = cont ? todas.filter(a => a.contratistaId === cont) : todas;
  const delDia = (f) => lista.filter(a => a.fecha === f);
  const hoy = delDia(dia);
  const presentes = presentesDe(hoy);

  // Esperados: personas vigentes que vinieron al menos una vez en los 7 días anteriores
  const vigente = (k) => { const p = e.porRutK.get(k); return !p || p.estado === 'ACTIVO'; };
  const semana = lista.filter(a => a.fecha >= sumarDias(dia, -7) && a.fecha < dia);
  const esperados = new Set([...presentesDe(semana)].filter(vigente));
  const llegaron = [...esperados].filter(k => presentes.has(k)).length;
  const ausentes = esperados.size - llegaron;
  const nuevos = e.personas.filter(p => p.creadoEn && fechaLocal(new Date(p.creadoEn)) === dia && (!cont || p.contratistaId === cont));
  const sinSenal = hoy.filter(a => a.creadoSinConexion).length;
  // Asistencia rápida: presentes con foto y contratista, aún sin RUT (cuentan aparte)
  const rapidasPend = cont ? [] : await pendientesRapidas();
  const rapidasDia = (cont ? [] : rapidasPend).filter(x => x.fecha === dia).length;

  // Comparaciones
  const nAyer = presentesDe(delDia(sumarDias(dia, -1))).size;
  const nSemana = presentesDe(delDia(sumarDias(dia, -7))).size;
  const diasMes = diasEntre(iniMes, sumarDias(dia, -1)).map(f => presentesDe(delDia(f)).size).filter(n => n > 0);
  const promMes = diasMes.length ? diasMes.reduce((s, n) => s + n, 0) / diasMes.length : null;

  const esHoy = dia === fechaLocal();
  $('iTitulo').textContent = esHoy ? 'Hoy' : `${diaSemana(dia)} ${formatearFecha(dia)}`;
  $('iKpis').innerHTML = [
    tile('Presentes', num(presentes.size), `${esHoy ? 'hoy' : formatearFecha(dia)}${cont ? ` · ${escapeHtml(nombreContratista(cont))}` : ''}${rapidasDia ? ` · más ${num(rapidasDia)} sin identificar` : ''}`, 'principal'),
    ...(rapidasDia ? [tile('Sin identificar', num(rapidasDia), 'asistencia rápida: falta RUT y nombre', 'atencion')] : []),
    tile('Esperados', num(esperados.size), 'vinieron en los 7 días anteriores'),
    tile('Ausentes', num(ausentes), ausentes ? 'esperados que no han marcado' : 'ninguno', ausentes ? 'atencion' : ''),
    tile('% asistencia', esperados.size ? `${pct(llegaron, esperados.size)}%` : '—', `${num(llegaron)} de ${num(esperados.size)} esperados`),
    tile('Ingresos nuevos', num(nuevos.length), 'personas agregadas ese día'),
    tile('Marcadas sin señal', num(sinSenal), 'se guardaron offline y ya llegaron'),
  ].join('') + '<div id="iEspacio" class="kpi-hueco"></div>';
  const pEspacio = espacioNube().then(s => { const h = $('iEspacio'); if (h) h.outerHTML = tileEspacio(s, { enlace: !!s }); e.espacio = s; });
  $('iComparar').innerHTML = [
    variacion(presentes.size, nAyer, 'vs. ayer'),
    variacion(presentes.size, nSemana, `vs. ${diaSemana(sumarDias(dia, -7))} pasado`),
    variacion(presentes.size, promMes, 'vs. promedio del mes'),
  ].join('');

  // Por contratista (con la "foto" del contratista al momento de marcar)
  const porCont = new Map();
  for (const a of hoy) {
    const k = a.contratistaId || a.contratista || '—';
    if (!porCont.has(k)) porCont.set(k, { nombre: a.contratista || nombreContratista(a.contratistaId), ruts: new Set() });
    porCont.get(k).ruts.add(a.rutK);
  }
  const ayerPorCont = new Map();
  for (const a of delDia(sumarDias(dia, -1))) { const k = a.contratistaId || a.contratista || '—'; ayerPorCont.set(k, (ayerPorCont.get(k) || new Set()).add(a.rutK)); }
  $('iPorCont').innerHTML = barrasH([...porCont.entries()].map(([k, v]) => ({
    etiqueta: v.nombre, valor: v.ruts.size,
    tip: `<strong>${escapeHtml(v.nombre)}</strong><br>${num(v.ruts.size)} presentes (${pct(v.ruts.size, presentes.size)}% del total)<br>Ayer: ${num(ayerPorCont.get(k)?.size || 0)}`,
  })), { vacio: 'Nadie ha marcado este día.' });
  $('iPorContTabla').innerHTML = [...porCont.values()].sort((a, b) => b.ruts.size - a.ruts.size)
    .map(v => `<tr><td>${escapeHtml(v.nombre)}</td><td class="num">${num(v.ruts.size)}</td></tr>`).join('') || '<tr><td colspan="2" class="p-vacio">Sin datos</td></tr>';

  // Llegadas por hora
  const porHora = new Map();
  const primera = new Map(); // primera marca de cada persona en el día
  for (const a of hoy) if (!primera.has(a.rutK) || a.hora < primera.get(a.rutK)) primera.set(a.rutK, a.hora);
  for (const h of primera.values()) { const k = Number(h.slice(0, 2)); porHora.set(k, (porHora.get(k) || 0) + 1); }
  const horas = porHora.size ? [...porHora.keys()] : [];
  const hMin = Math.min(...horas, 7), hMax = Math.max(...horas, 9);
  let acum = 0;
  $('iHoras').innerHTML = columnas(Array.from({ length: hMax - hMin + 1 }, (_, i) => {
    const h = hMin + i, v = porHora.get(h) || 0; acum += v;
    return { etiqueta: `${String(h).padStart(2, '0')}h`, valor: v,
      tip: `<strong>${String(h).padStart(2, '0')}:00 – ${String(h).padStart(2, '0')}:59</strong><br>${num(v)} llegadas<br>${num(acum)} acumuladas (${pct(acum, presentes.size)}%)` };
  }), { vacio: 'Sin llegadas registradas.' });

  // Últimos 8 días
  $('iSemana').innerHTML = columnas(diasEntre(sumarDias(dia, -7), dia).map(f => {
    const n = presentesDe(delDia(f)).size;
    return { etiqueta: `${diaSemana(f)} ${fechaCorta(f).slice(0, 2)}`, valor: n, destacada: f === dia,
      tip: `<strong>${diaSemana(f)} ${formatearFecha(f)}</strong><br>${num(n)} presentes` };
  }), { vacio: 'Sin asistencia en estos días.' });

  // Modo Bus: buses del día que no cuadran o que siguen abiertos
  const busesDia = await fuente.buses(e.empresa, dia, dia).catch(() => []);
  const marcasDia = todas.filter(a => a.fecha === dia);
  const buses = busesDia.map(b => ({ b, r: resumenBus(b, marcasDia, rapidasPend) }));

  await Promise.all([cargarTelefonos(), pEspacio]);
  renderAlertas(dia, hoy, rapidasPend, buses);
}

/** Estado de los teléfonos para las alertas (solo con sesión; se refresca cada 2 minutos). */
async function cargarTelefonos() {
  if (conServidor && !e.usuario) { e.telefonos = []; return; }
  if (e.telefonos && Date.now() - (e.telefonosEn || 0) < 120000) return;
  try { e.telefonos = await fuente.dispositivos(); e.telefonosEn = Date.now(); } catch { e.telefonos = []; }
}

function tile(titulo, valor, detalle, clase = '') {
  return `<div class="kpi ${clase}"><span class="kpi-t">${titulo}</span><strong class="kpi-v">${valor}</strong><span class="kpi-d">${detalle}</span></div>`;
}

function renderAlertas(dia, hoy, rapidas = [], buses = []) {
  const alertas = [];
  const noCuadran = buses.filter(x => x.b.estado === 'CERRADO' && x.r.dif);
  if (noCuadran.length) {
    const faltan = noCuadran.reduce((s, x) => s + Math.max(0, x.r.dif), 0);
    alertas.push(['serious', '🚌', `${num(noCuadran.length)} ${noCuadran.length === 1 ? 'bus no cuadra' : 'buses no cuadran'} (bajaron más o menos personas de las registradas${faltan ? `: faltan ${num(faltan)}` : ''})`, 'buses', '']);
  }
  const hace = (b) => (Date.now() - Date.parse(b.abiertoEn)) / 60000;
  const sinCerrar = buses.filter(x => x.b.estado !== 'CERRADO' && (dia < fechaLocal() || hace(x.b) > 90));
  if (sinCerrar.length) alertas.push(['warning', '🚌', `${num(sinCerrar.length)} ${sinCerrar.length === 1 ? 'bus sigue abierto' : 'buses siguen abiertos'} sin conteo (más de 1 hora y media)`, 'buses', '']);
  const qrRevisar = hoy.filter(a => a.alertaQr && !a.anulada);
  if (qrRevisar.length) alertas.push(['warning', '▦', `${num(qrRevisar.length)} ${qrRevisar.length === 1 ? 'marca' : 'marcas'} con QR para revisar (primera vez con QR o mismo celular que otra persona)`, 'asistencia', 'qr-revisar']);
  if (rapidas.length) alertas.push(['serious', '📷', `${num(rapidas.length)} ${rapidas.length === 1 ? 'persona marcada' : 'personas marcadas'} con asistencia rápida sin identificar (falta RUT y nombre)`, 'asistencia', 'rapidas']);
  const faltan = e.personas.filter(p => p.estado === 'ACTIVO' && p.origen === 'TERRENO' && faltantes(new Set(docsDePersona(p).map(d => d.tipo))).length);
  if (faltan.length) alertas.push(['serious', '📷', `${num(faltan.length)} ${faltan.length === 1 ? 'persona ingresada' : 'personas ingresadas'} en terreno sin fotos obligatorias del carnet`, 'personas', 'faltan']);

  const dups = gruposDuplicados().length;
  if (dups) alertas.push(['warning', '👥', `${num(dups)} ${dups === 1 ? 'posible persona duplicada' : 'posibles personas duplicadas'} (mismo nombre, distinto RUT)`, 'personas', 'duplicados']);

  let vencidos = 0, porVencer = 0;
  const contar = (d) => { const s = estadoVencimiento(d.vence, dia); if (s === 'vencido') vencidos++; else if (s === 'porVencer') porVencer++; };
  e.personas.forEach(p => docsDePersona(p).forEach(contar));
  [...e.contratistas.keys()].forEach(id => docsDeContratista(id).forEach(contar));
  if (vencidos) alertas.push(['critical', '⛔', `${num(vencidos)} ${vencidos === 1 ? 'documento vencido' : 'documentos vencidos'}`, 'personas', 'vencidos']);
  if (porVencer) alertas.push(['warning', '⏰', `${num(porVencer)} ${porVencer === 1 ? 'documento vence' : 'documentos vencen'} en los próximos 30 días`, 'personas', 'vencidos']);

  const sinRut = [...e.contratistas.values()].filter(c => c.activo !== false && !c.rut).length;
  if (sinRut) alertas.push(['warning', '🏢', `${num(sinRut)} ${sinRut === 1 ? 'contratista sin RUT' : 'contratistas sin RUT'} (necesario para cuadrar pagos)`, 'contratistas', 'sinRut']);

  const bloqueadosHoy = [...presentesDe(hoy)].filter(k => e.porRutK.get(k)?.estado === 'BLOQUEADO').length;
  if (bloqueadosHoy) alertas.push(['critical', '🚫', `${num(bloqueadosHoy)} ${bloqueadosHoy === 1 ? 'persona bloqueada tiene' : 'personas bloqueadas tienen'} marca este día (marcada antes del bloqueo)`, 'personas', 'bloqueados']);

  const esp = e.espacio && nivelEspacio(e.espacio);
  if (esp && esp !== 'ok') alertas.push([esp === 'critico' ? 'critical' : 'warning', '💾', `Almacenamiento en la nube ${esp === 'critico' ? 'casi lleno' : 'sobre el 70 %'}: quedan ${Math.round((1 - e.espacio.porcentaje) * 100)} % libre`, 'salud', '']);
  const telAlerta = (e.telefonos || []).filter(d => alertasTelefono(d).length);
  if (telAlerta.length) {
    const grave = telAlerta.some(d => alertasTelefono(d).some(([n]) => n !== 'warning'));
    alertas.push([grave ? 'serious' : 'warning', '📱', `${num(telAlerta.length)} ${telAlerta.length === 1 ? 'teléfono con alertas' : 'teléfonos con alertas'} (pendientes sin enviar, espacio o versión antigua)`, 'salud', '']);
  }

  if (e.empresa === TODAS) {
    const porRut = new Map();
    for (const a of hoy) porRut.set(a.rutK, (porRut.get(a.rutK) || new Set()).add(a.empresaId));
    const dobles = [...porRut.values()].filter(s => s.size > 1).length;
    if (dobles) alertas.push(['serious', '⚠️', `${num(dobles)} ${dobles === 1 ? 'persona marcada' : 'personas marcadas'} en ${e.empresas.map(x => nombreEmpresa(x.id)).join(' y ')} el mismo día`, 'asistencia', 'dobles']);
  }

  $('iAlertas').innerHTML = alertas.length
    ? alertas.map(([nivel, icono, texto, ir, filtro]) => `<li class="alerta ${nivel}"><span class="alerta-i" aria-hidden="true">${icono}</span>
        <span class="alerta-t">${texto}</span><button type="button" class="btn-sec" data-ir="${ir}" data-filtro="${filtro}">Ver</button></li>`).join('')
    : '<li class="alerta good"><span class="alerta-i" aria-hidden="true">✓</span><span class="alerta-t">Sin alertas. Todo en orden.</span></li>';
}
