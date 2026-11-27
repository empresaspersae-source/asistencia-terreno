// validar.js — Validaciones compartidas (el servidor NO confía en lo que envía el teléfono).
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
const FECHA = /^\d{4}-\d{2}-\d{2}$/;
const HORA = /^\d{2}:\d{2}:\d{2}$/;
const TS_LOCAL = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}[+-]\d{2}:\d{2}$/;

function calcularDV(numero) {
  let suma = 0, mult = 2;
  for (const d of String(numero).split('').reverse()) { suma += Number(d) * mult; mult = mult === 7 ? 2 : mult + 1; }
  const r = 11 - (suma % 11);
  return r === 11 ? '0' : r === 10 ? 'K' : String(r);
}

/** "12.345.678-5" / "123456785" -> "12.345.678-5" o null si no es válido. */
function normalizarRut(rut) {
  const l = String(rut || '').replace(/[^0-9kK]/g, '').toUpperCase();
  if (l.length < 7 || l.length > 9) return null;
  const cuerpo = l.slice(0, -1), dv = l.slice(-1);
  if (!/^\d+$/.test(cuerpo) || calcularDV(cuerpo) !== dv) return null;
  return `${cuerpo.replace(/\B(?=(\d{3})+(?!\d))/g, '.')}-${dv}`;
}

const texto = (v, max) => (typeof v === 'string' && v.trim() && v.length <= max) ? v.trim() : null;
// Ids: sin caracteres prohibidos en claves de Table Storage
const idValido = (v) => typeof v === 'string' && v.length > 0 && v.length <= 64 && !/[\/\\#?\u0000-\u001f\u007f-\u009f]/.test(v);

function lote(body, clave, max = 200) {
  const l = body?.[clave];
  if (!Array.isArray(l)) return { error: `Falta el arreglo "${clave}".` };
  if (l.length > max) return { error: `Máximo ${max} elementos por lote.` };
  return { lista: l };
}

/** "12.345.678-5" -> "123456785" (para usar como clave) */
const rutClave = (rutFormateado) => String(rutFormateado).replace(/[^0-9K]/gi, '').toUpperCase();

module.exports = { UUID, FECHA, HORA, TS_LOCAL, normalizarRut, rutClave, texto, idValido, lote };
