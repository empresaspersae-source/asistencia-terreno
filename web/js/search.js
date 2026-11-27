// search.js — Búsqueda rápida para cientos de trabajadores.
// - Varias palabras en cualquier orden: "per jua" encuentra "Juan Pérez".
// - Sin tildes ni mayúsculas.
// - RUT parcial, con o sin puntos/guion: "12345", "345678", "12.345.678-5".
import { normalizar, compactar, calcularDV, escapeHtml } from './utils.js';

export function crearIndice(trabajadores, contratistas) {
  return trabajadores.map(t => ({
    t,
    palabras: normalizar(t.nombre).split(/\s+/),
    nombre: normalizar(t.nombre),
    rut: compactar(t.rut),
    cont: normalizar(contratistas.get(t.contratistaId)?.nombre || ''),
  }));
}

export function tokens(texto) {
  return normalizar(texto).split(/\s+/).map(x => x.replace(/[.\-]/g, '')).filter(Boolean);
}

/** Devuelve [{t, puntaje}] ordenado por relevancia. */
export function buscar(indice, texto) {
  const toks = tokens(texto);
  if (!toks.length) return indice.map(i => ({ t: i.t, puntaje: 0 }));
  const out = [];
  for (const i of indice) {
    let puntaje = 0, ok = true;
    for (const tok of toks) {
      if (/^\d+k?$/.test(tok)) {               // número: buscar en RUT
        const pos = i.rut.indexOf(tok);
        if (pos < 0) { ok = false; break; }
        puntaje += pos === 0 ? 4 : 2;
      } else if (i.palabras.some(w => w.startsWith(tok))) {
        puntaje += 3;
      } else if (i.nombre.includes(tok) || i.cont.includes(tok)) {
        puntaje += 1;
      } else { ok = false; break; }
    }
    if (ok) out.push({ t: i.t, puntaje });
  }
  return out.sort((a, b) => b.puntaje - a.puntaje || a.t.nombre.localeCompare(b.t.nombre, 'es'));
}

/** Nombre con el inicio de las palabras buscadas resaltado. */
export function resaltar(nombre, texto) {
  const toks = tokens(texto).filter(t => !/^\d/.test(t));
  if (!toks.length) return escapeHtml(nombre);
  return nombre.split(' ').map(w => {
    const n = normalizar(w);
    const tok = toks.find(t => n.startsWith(t));
    return tok ? `<mark>${escapeHtml(w.slice(0, tok.length))}</mark>${escapeHtml(w.slice(tok.length))}` : escapeHtml(w);
  }).join(' ');
}

/** RUT con los dígitos buscados resaltados. */
export function resaltarRut(rut, texto) {
  const tok = tokens(texto).find(t => /^\d/.test(t));
  if (!tok) return escapeHtml(rut);
  // recorrer el RUT formateado marcando los caracteres que forman la coincidencia compacta
  const compacto = compactar(rut);
  const ini = compacto.indexOf(tok);
  if (ini < 0) return escapeHtml(rut);
  let k = 0, html = '';
  for (const ch of rut) {
    const esDig = /[0-9kK]/.test(ch);
    const dentro = esDig ? (k >= ini && k < ini + tok.length) : (k > ini && k < ini + tok.length);
    html += dentro ? `<mark>${escapeHtml(ch)}</mark>` : escapeHtml(ch);
    if (esDig) k++;
  }
  return html.replace(/<\/mark><mark>/g, '');
}

/**
 * Extrae un RUT válido desde el código del carnet chileno.
 * Cédula nueva (QR): URL con "RUN=12345678-5". Cédula antigua (PDF417): comienza con el RUN.
 * Se valida el dígito verificador para evitar lecturas erróneas.
 */
export function rutDesdeCodigo(texto) {
  const s = String(texto || '');
  const candidatos = [];
  const m1 = s.match(/RUN=([0-9.]{7,10}-?[0-9kK])/i);
  if (m1) candidatos.push(m1[1]);
  const m2 = s.match(/\b(\d{1,2}\.?\d{3}\.?\d{3}-[0-9kK])\b/);
  if (m2) candidatos.push(m2[1]);
  const m3 = s.match(/^(\d{7,8}[0-9kK])/);
  if (m3) candidatos.push(m3[1]);
  for (const c of candidatos) {
    const limpio = compactar(c);
    const cuerpo = limpio.slice(0, -1), dv = limpio.slice(-1).toUpperCase();
    if (cuerpo.length >= 7 && calcularDV(cuerpo) === dv) return limpio.toLowerCase();
  }
  return null;
}
