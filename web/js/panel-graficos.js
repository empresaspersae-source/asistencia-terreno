// panel-graficos.js — Gráficos del panel en SVG/HTML, sin librerías.
// Reglas: una sola serie por gráfico (un color), barras delgadas (máx. 24 px) con punta redondeada,
// cuadrícula tenue, etiquetas de valor selectivas y detalle al pasar el mouse (data-tip).
import { escapeHtml, num, fechaCorta, diaSemana, nombreMes } from './panel-base.js';

/** Barras horizontales: [{ etiqueta, valor, tip }]. Ordena de mayor a menor. */
export function barrasH(datos, { max = 12, vacio = 'Sin datos' } = {}) {
  if (!datos.length) return `<p class="g-vacio">${vacio}</p>`;
  const orden = [...datos].sort((a, b) => b.valor - a.valor);
  const visibles = orden.slice(0, max);
  const resto = orden.slice(max);
  if (resto.length) visibles.push({ etiqueta: `Otros (${resto.length})`, valor: resto.reduce((s, x) => s + x.valor, 0), tip: `${resto.length} contratistas más` });
  const tope = Math.max(1, ...visibles.map(x => x.valor));
  return `<div class="g-barrasH" role="list">${visibles.map(x => `
    <div class="g-fila" role="listitem" tabindex="0" data-tip="${escapeHtml(x.tip || `<strong>${escapeHtml(x.etiqueta)}</strong><br>${num(x.valor)}`)}">
      <span class="g-etq" title="${escapeHtml(x.etiqueta)}">${escapeHtml(x.etiqueta)}</span>
      <span class="g-pista"><span class="g-barra" style="width:${Math.max(x.valor ? 1.5 : 0, (x.valor / tope) * 100)}%"></span></span>
      <span class="g-val">${num(x.valor)}</span>
    </div>`).join('')}</div>`;
}

/** Columnas verticales: [{ etiqueta, valor, tip, destacada }]. Etiquetas de valor solo si caben. */
export function columnas(datos, { alto = 200, vacio = 'Sin datos', rotulos = true } = {}) {
  if (!datos.length || datos.every(d => !d.valor)) return `<p class="g-vacio">${vacio}</p>`;
  const W = Math.max(320, datos.length * (datos.length <= 10 ? 64 : 34)), H = alto, mIzq = 34, mInf = 34, mSup = 18;
  const ancho = W - mIzq - 8, altoU = H - mInf - mSup;
  const tope = niceMax(Math.max(...datos.map(d => d.valor)));
  const banda = ancho / datos.length, grosor = Math.min(24, banda * 0.62);
  const y = (v) => mSup + altoU - (v / tope) * altoU;
  const marcas = [0, tope / 2, tope].map(v => Math.round(v));
  const mostrarValores = rotulos && datos.length <= 16;
  const saltoEtq = Math.ceil(datos.length / 16);
  const r = 4;
  const barra = (x, top, w) => { // punta redondeada arriba, recta en la base
    const h = mSup + altoU - top; if (h <= 0) return '';
    const rr = Math.min(r, h, w / 2);
    return `M${x},${mSup + altoU} V${top + rr} Q${x},${top} ${x + rr},${top} H${x + w - rr} Q${x + w},${top} ${x + w},${top + rr} V${mSup + altoU} Z`;
  };
  return `<svg class="g-col" viewBox="0 0 ${W} ${H}" preserveAspectRatio="xMidYMid meet" role="img" aria-label="Gráfico de columnas">
    ${marcas.map(v => `<g><line x1="${mIzq}" x2="${W - 8}" y1="${y(v)}" y2="${y(v)}" class="g-linea${v === 0 ? ' g-base' : ''}"/>
      <text x="${mIzq - 6}" y="${y(v) + 4}" class="g-eje" text-anchor="end">${num(v)}</text></g>`).join('')}
    ${datos.map((d, i) => {
      const x = mIzq + i * banda + (banda - grosor) / 2, top = y(d.valor);
      return `<g class="g-item" tabindex="0" data-tip="${escapeHtml(d.tip || `<strong>${escapeHtml(d.etiqueta)}</strong><br>${num(d.valor)}`)}">
        <rect x="${mIzq + i * banda}" y="${mSup}" width="${banda}" height="${altoU + mInf}" class="g-hit"/>
        <path d="${barra(x, top, grosor)}" class="g-marca${d.destacada ? ' g-destacada' : ''}"/>
        ${mostrarValores && d.valor ? `<text x="${x + grosor / 2}" y="${top - 5}" class="g-valor" text-anchor="middle">${num(d.valor)}</text>` : ''}
        ${i % saltoEtq === 0 ? `<text x="${x + grosor / 2}" y="${H - mInf + 16}" class="g-eje" text-anchor="middle">${escapeHtml(d.etiqueta)}</text>` : ''}
      </g>`;
    }).join('')}
  </svg>`;
}

function niceMax(v) {
  if (v <= 4) return 4;
  const p = 10 ** Math.floor(Math.log10(v)), n = v / p;
  return (n <= 1 ? 1 : n <= 2 ? 2 : n <= 5 ? 5 : 10) * p;
}

/**
 * Calendario tipo mapa de calor (semanas × días). valores: Map fecha → { n, tip }.
 * n = 0 sin asistencia, 1 una empresa, 2 dos empresas ese día.
 */
export function calendario(valores, desde, hasta) {
  const ini = new Date(`${desde}T12:00:00`); ini.setDate(ini.getDate() - ((ini.getDay() + 6) % 7)); // lunes
  const fin = new Date(`${hasta}T12:00:00`);
  const celda = 15, gap = 3, mIzq = 30, mSup = 18;
  const semanas = [];
  for (let d = new Date(ini); d <= fin; d.setDate(d.getDate() + 7)) semanas.push(new Date(d));
  const W = mIzq + semanas.length * (celda + gap), H = mSup + 7 * (celda + gap);
  const iso = (d) => `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
  let meses = '', celdas = '', mesPrevio = -1;
  semanas.forEach((s, i) => {
    if (s.getMonth() !== mesPrevio && s.getDate() <= 7) {
      meses += `<text x="${mIzq + i * (celda + gap)}" y="11" class="g-eje">${nombreMes(iso(s).slice(0, 7)).slice(0, 3)}</text>`;
      mesPrevio = s.getMonth();
    }
    for (let k = 0; k < 7; k++) {
      const d = new Date(s); d.setDate(d.getDate() + k);
      const f = iso(d);
      if (f < desde || f > hasta) continue;
      const v = valores.get(f);
      const nivel = !v ? 0 : Math.min(2, v.n);
      celdas += `<rect x="${mIzq + i * (celda + gap)}" y="${mSup + k * (celda + gap)}" width="${celda}" height="${celda}" rx="2"
        class="g-cal n${nivel}" tabindex="-1" data-tip="${escapeHtml(v?.tip || `<strong>${diaSemana(f)} ${fechaCorta(f)}</strong><br>Sin asistencia`)}"/>`;
    }
  });
  const nombresDia = ['lun', '', 'mié', '', 'vie', '', ''].map((n, k) => n ? `<text x="0" y="${mSup + k * (celda + gap) + 10}" class="g-eje">${n}</text>` : '').join('');
  return `<div class="g-cal-wrap"><svg class="g-calendario" viewBox="0 0 ${W} ${H}" width="${W}" height="${H}" role="img" aria-label="Calendario de asistencia">
    ${meses}${nombresDia}${celdas}</svg>
    <p class="g-leyenda"><span class="g-cuadro n0"></span> Sin marca <span class="g-cuadro n1"></span> Presente <span class="g-cuadro n2"></span> Presente en las dos empresas</p></div>`;
}

/** Variación con flecha y texto (el color nunca va solo). */
export function variacion(actual, base, etiqueta) {
  if (base === null || base === undefined) return `<span class="g-var neutra">${etiqueta}: sin datos</span>`;
  const d = Math.round(actual - base);
  const p = base ? Math.round((d / base) * 100) : null;
  const signo = d > 0 ? 'sube' : d < 0 ? 'baja' : 'igual';
  const flecha = d > 0 ? '▲' : d < 0 ? '▼' : '＝';
  return `<span class="g-var ${signo}"><span aria-hidden="true">${flecha}</span> ${d > 0 ? '+' : ''}${num(d)}${p !== null && d ? ` (${p > 0 ? '+' : ''}${p}%)` : ''} <span class="g-var-etq">${etiqueta} (${num(Math.round(base))})</span></span>`;
}
