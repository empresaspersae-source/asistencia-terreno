// utils.js — Utilidades puras (fechas locales, UUID, RUT, texto). Sin dependencias.

const pad = (n, l = 2) => String(n).padStart(l, '0');

/** Fecha calendario LOCAL del dispositivo (YYYY-MM-DD). Nunca UTC. */
export function fechaLocal(d = new Date()) {
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
}

/** Hora local exacta HH:MM:SS */
export function horaLocal(d = new Date()) {
  return `${pad(d.getHours())}:${pad(d.getMinutes())}:${pad(d.getSeconds())}`;
}

/** Timestamp ISO 8601 con offset local, ej: 2026-10-12T08:32:15-03:00 */
export function timestampLocal(d = new Date()) {
  const off = -d.getTimezoneOffset();
  const signo = off >= 0 ? '+' : '-';
  const abs = Math.abs(off);
  return `${fechaLocal(d)}T${horaLocal(d)}${signo}${pad(Math.floor(abs / 60))}:${pad(abs % 60)}`;
}

/** YYYY-MM-DD -> DD/MM/YYYY */
export function formatearFecha(iso) {
  if (!iso) return '';
  const [a, m, d] = iso.split('-');
  return `${d}/${m}/${a}`;
}

export function fechaLarga(d = new Date()) {
  const t = d.toLocaleDateString('es-CL', { weekday: 'long', day: 'numeric', month: 'long', year: 'numeric' });
  return t.charAt(0).toUpperCase() + t.slice(1);
}

/**
 * UUID v4. Usa crypto.randomUUID() si existe (requiere contexto seguro).
 * Fallback seguro: crypto.getRandomValues() (disponible incluso sin HTTPS).
 * Si no hay generador criptográfico, se lanza error en vez de usar Math.random().
 */
export function generarUUID() {
  const c = globalThis.crypto;
  if (c && typeof c.randomUUID === 'function') return c.randomUUID();
  if (c && typeof c.getRandomValues === 'function') {
    const b = new Uint8Array(16);
    c.getRandomValues(b);
    b[6] = (b[6] & 0x0f) | 0x40; // versión 4
    b[8] = (b[8] & 0x3f) | 0x80; // variante RFC 4122
    const h = [...b].map(x => x.toString(16).padStart(2, '0')).join('');
    return `${h.slice(0, 8)}-${h.slice(8, 12)}-${h.slice(12, 16)}-${h.slice(16, 20)}-${h.slice(20)}`;
  }
  throw new Error('Este navegador no tiene un generador aleatorio seguro.');
}

/** Dígito verificador de RUT chileno (módulo 11). */
export function calcularDV(numero) {
  let suma = 0, mult = 2;
  for (const d of String(numero).split('').reverse()) {
    suma += Number(d) * mult;
    mult = mult === 7 ? 2 : mult + 1;
  }
  const r = 11 - (suma % 11);
  return r === 11 ? '0' : r === 10 ? 'K' : String(r);
}

export function formatearRut(numero) {
  const cuerpo = String(numero).replace(/\B(?=(\d{3})+(?!\d))/g, '.');
  return `${cuerpo}-${calcularDV(numero)}`;
}

/** Minúsculas y sin tildes, para búsquedas. */
export function normalizar(s) {
  return String(s ?? '').normalize('NFD').replace(/[\u0300-\u036f]/g, '').toLowerCase().trim();
}

/** Versión compacta (sin puntos, guiones ni espacios) para buscar RUT/ID. */
export function compactar(s) {
  return normalizar(s).replace(/[.\-\s]/g, '');
}

export function coincide(texto, consulta) {
  if (!consulta) return true;
  const c = compactar(consulta);
  return normalizar(texto).includes(normalizar(consulta)) || (c.length > 0 && compactar(texto).includes(c));
}

export function escapeHtml(s) {
  return String(s ?? '').replace(/[&<>"']/g, ch =>
    ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[ch]));
}

/**
 * Valida un RUT escrito de cualquier forma: "12345678-5", "12.345.678-5", "123456785".
 * @returns {{ok:true, formateado, compacto} | {ok:false, error}}
 */
export function validarRut(entrada) {
  const l = String(entrada || '').replace(/[^0-9kK]/g, '').toUpperCase();
  if (l.length < 7 || l.length > 9) return { ok: false, error: 'Escribe el RUT completo, con dígito verificador.' };
  const cuerpo = l.slice(0, -1), dv = l.slice(-1);
  if (!/^\d+$/.test(cuerpo)) return { ok: false, error: 'El RUT solo puede tener números y K al final.' };
  // No se muestra el dígito "correcto": si hay un error en otro número, sugerirlo haría aceptar un RUT equivocado
  if (calcularDV(cuerpo) !== dv) return { ok: false, error: 'RUT no válido: revisa los números y el dígito verificador.' };
  return { ok: true, formateado: formatearRut(Number(cuerpo)), compacto: (cuerpo + dv).toLowerCase() };
}

/** "juan PEREZ de la fuente" -> "Juan Perez de la Fuente" (respeta tildes escritas). */
export function nombrePropio(s) {
  const menores = new Set(['de', 'del', 'la', 'las', 'los', 'y']);
  return String(s || '').trim().replace(/\s+/g, ' ').toLowerCase().split(' ')
    .map((w, i) => (i > 0 && menores.has(w)) ? w : w.charAt(0).toUpperCase() + w.slice(1)).join(' ');
}
