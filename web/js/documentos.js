// documentos.js — Fotos de documentos (carnet, contrato, etc.).
// La foto se toma con la cámara del teléfono, se comprime en el mismo teléfono
// y se guarda en IndexedDB. Funciona sin conexión; se envía al sincronizar.
import { STORES, getAllByIndex, get, put, insertarDocumento, eliminar } from './db.js';
import { generarUUID } from './utils.js';
import { rutDesdeCodigo } from './search.js';

export const TIPOS_DOCUMENTO = [
  { id: 'CARNET_FRENTE', nombre: 'Carnet (frente)', obligatorio: true },
  { id: 'CARNET_REVERSO', nombre: 'Carnet (reverso)', obligatorio: true },
  { id: 'CONTRATO', nombre: 'Contrato firmado', obligatorio: false },
  { id: 'OTRO', nombre: 'Otro documento', obligatorio: false, multiple: true },
];

export const FOTO_CONFIG = {
  ladoMax: 1600,          // px del lado mayor: legible para leer un carnet o un contrato
  calidad: 0.75,          // JPEG; si la foto queda sobre objetivoBytes se baja la calidad (mínimo calidadMin)
  objetivoBytes: 220 * 1024, // ~200 KB por foto
  calidadMin: 0.5,
  ladoMiniatura: 360,
  calidadMiniatura: 0.6,  // ~20–30 KB, se conserva siempre en el teléfono
  diasConservarTrasEnvio: 7, // después, se borra la foto completa del teléfono (queda en Azure y la miniatura)
};

export const nombreTipo = (id) => TIPOS_DOCUMENTO.find(t => t.id === id)?.nombre || id;

/** Lee la foto, corrige la orientación, la reduce y calcula su huella SHA-256. */
export async function procesarFoto(archivo) {
  if (!archivo || !String(archivo.type).startsWith('image/')) throw new Error('El archivo no es una imagen.');
  const img = await cargarImagen(archivo);
  try {
    let completa = await reducir(img, FOTO_CONFIG.ladoMax, FOTO_CONFIG.calidad);
    // Compresión automática: bajar calidad de a poco hasta ~200 KB, sin perder legibilidad (no baja de calidadMin)
    for (let q = FOTO_CONFIG.calidad - 0.08; completa.blob.size > FOTO_CONFIG.objetivoBytes && q >= FOTO_CONFIG.calidadMin - 1e-9; q -= 0.08) {
      completa = await reducir(img, FOTO_CONFIG.ladoMax, q);
    }
    const mini = await reducir(img, FOTO_CONFIG.ladoMiniatura, FOTO_CONFIG.calidadMiniatura);
    return {
      blob: completa.blob, ancho: completa.ancho, alto: completa.alto, bytes: completa.blob.size,
      miniatura: mini.blob, tipoMime: 'image/jpeg', bytesOriginal: archivo.size,
      sha256: await sha256(completa.blob),
    };
  } finally { img.close?.(); }
}

async function cargarImagen(archivo) {
  if ('createImageBitmap' in window) {
    try { return await createImageBitmap(archivo, { imageOrientation: 'from-image' }); } catch { /* usar <img> */ }
  }
  const url = URL.createObjectURL(archivo);
  try {
    const img = new Image();
    img.src = url;
    await img.decode();
    return img;
  } finally { URL.revokeObjectURL(url); }
}

function reducir(src, lado, calidad) {
  const w = src.width, h = src.height;
  const k = Math.min(1, lado / Math.max(w, h));
  const cw = Math.round(w * k), ch = Math.round(h * k);
  const canvas = document.createElement('canvas');
  canvas.width = cw; canvas.height = ch;
  const ctx = canvas.getContext('2d');
  ctx.fillStyle = '#fff';
  ctx.fillRect(0, 0, cw, ch);
  ctx.imageSmoothingQuality = 'high';
  ctx.drawImage(src, 0, 0, cw, ch);
  return new Promise((res, rej) => canvas.toBlob(
    b => b ? res({ blob: b, ancho: cw, alto: ch }) : rej(new Error('No se pudo procesar la foto.')), 'image/jpeg', calidad));
}

async function sha256(blob) {
  try {
    if (!crypto?.subtle) return null; // requiere HTTPS
    const h = await crypto.subtle.digest('SHA-256', await blob.arrayBuffer());
    return [...new Uint8Array(h)].map(b => b.toString(16).padStart(2, '0')).join('');
  } catch { return null; }
}

/** Arma el registro (sin guardar). trabajadorId puede quedar vacío si la persona aún no se crea. */
export function crearRegistroDocumento({ foto, tipo, trabajadorId = null, usuario, dispositivoId }) {
  return {
    id: generarUUID(),
    trabajadorId,
    tipo,
    tipoNombre: nombreTipo(tipo),
    blob: foto.blob,
    miniatura: foto.miniatura,
    tipoMime: foto.tipoMime,
    ancho: foto.ancho,
    alto: foto.alto,
    bytes: foto.bytes,
    sha256: foto.sha256,
    tomadoEn: new Date().toISOString(),
    tomadoPorId: usuario.id,
    tomadoPorNombre: usuario.nombre,
    dispositivoId: dispositivoId || null,
    archivoEnDispositivo: true,
    syncStatus: 'PENDING',
  };
}

export async function guardarDocumento(doc) {
  if (!doc.trabajadorId) throw new Error('Falta el trabajador del documento.');
  await insertarDocumento(doc);
  return doc;
}

export async function documentosDe(trabajadorId) {
  const l = await getAllByIndex(STORES.DOCS, 'trabajadorId', trabajadorId);
  const orden = TIPOS_DOCUMENTO.map(t => t.id);
  return l.sort((a, b) => orden.indexOf(a.tipo) - orden.indexOf(b.tipo) || a.tomadoEn.localeCompare(b.tomadoEn));
}

/** Solo se puede quitar una foto que aún no se envía (ej: salió borrosa). */
export async function eliminarDocumentoPendiente(id) {
  const d = await get(STORES.DOCS, id);
  if (!d) return;
  if (d.syncStatus === 'SYNCED') throw new Error('La foto ya fue enviada a la base central; no se puede quitar desde el teléfono.');
  await eliminar(STORES.DOCS, id);
}

export function faltantes(tiposPresentes) {
  const set = tiposPresentes instanceof Set ? tiposPresentes : new Set(tiposPresentes || []);
  return TIPOS_DOCUMENTO.filter(t => t.obligatorio && !set.has(t.id));
}

/** Libera espacio: borra la foto completa de documentos ya enviados hace más de N días (queda la miniatura). */
export async function liberarEspacio() {
  const limite = Date.now() - FOTO_CONFIG.diasConservarTrasEnvio * 86400000;
  const enviados = await getAllByIndex(STORES.DOCS, 'syncStatus', 'SYNCED');
  let liberados = 0;
  for (const d of enviados) {
    if (!d.archivoEnDispositivo || !d.syncActualizadoEn) continue;
    if (new Date(d.syncActualizadoEn).getTime() > limite) continue;
    await put(STORES.DOCS, { ...d, blob: null, archivoEnDispositivo: false });
    liberados++;
  }
  return liberados;
}

/** Intenta leer el RUT desde la foto del reverso del carnet (código QR / PDF417). */
export async function rutDesdeFoto(blob) {
  try {
    if (!('BarcodeDetector' in window)) return null;
    const det = new window.BarcodeDetector({ formats: ['qr_code', 'pdf417'] });
    const bmp = await createImageBitmap(blob);
    const codigos = await det.detect(bmp);
    bmp.close?.();
    for (const c of codigos) { const r = rutDesdeCodigo(c.rawValue); if (r) return r; }
  } catch { /* sin lector */ }
  return null;
}
