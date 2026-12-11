// escaner-continuo.js — Cámara que lee códigos sin parar (Modo Bus): una credencial tras otra, sin tocar la pantalla.
// - Chrome en Android: BarcodeDetector (integrado, rápido). Lee el QR de la credencial y también el de la cédula
//   (QR de la nueva y PDF417 de la antigua).
// - iPhone y otros navegadores: jsQR, incluido en la app (se carga solo si hace falta y funciona sin señal). Lee QR.
// La cámara se apaga sola si la app queda en segundo plano y se vuelve a encender al volver.

let cargaJsQR = null;
function cargarJsQR() {
  if (window.jsQR) return Promise.resolve(window.jsQR);
  if (!cargaJsQR) {
    cargaJsQR = new Promise((resolve, reject) => {
      const s = document.createElement('script');
      s.src = new URL('./vendor/jsQR.min.js', import.meta.url).href;
      s.onload = () => (window.jsQR ? resolve(window.jsQR) : reject(new Error('Lector de QR no disponible')));
      s.onerror = () => { cargaJsQR = null; reject(new Error('No se pudo cargar el lector de QR')); };
      document.head.appendChild(s);
    });
  }
  return cargaJsQR;
}

export const camaraDisponible = () => !!navigator.mediaDevices?.getUserMedia;

/**
 * @param {HTMLVideoElement} video
 * @param {{ alLeer: (texto: string) => void }} opciones  alLeer se llama con CADA lectura (el que llama filtra repetidas)
 */
export function crearEscaner(video, { alLeer }) {
  let flujo = null, activo = false, timer = null, detector = null, lector = null, lienzo = null, ctx = null, pausado = false;

  async function prepararMotor() {
    if (detector || lector) return;
    if ('BarcodeDetector' in window) {
      try {
        const soportados = await window.BarcodeDetector.getSupportedFormats();
        const formatos = ['qr_code', 'pdf417'].filter(f => soportados.includes(f));
        if (formatos.includes('qr_code')) detector = new window.BarcodeDetector({ formats: formatos });
      } catch { detector = null; }
    }
    if (!detector) lector = await cargarJsQR();
  }

  async function iniciar() {
    if (activo) return;
    await prepararMotor();
    flujo = await navigator.mediaDevices.getUserMedia({
      audio: false,
      video: { facingMode: { ideal: 'environment' }, width: { ideal: 1280 }, height: { ideal: 720 } },
    });
    video.setAttribute('playsinline', ''); video.muted = true;
    video.srcObject = flujo;
    await video.play().catch(() => {});
    activo = true; pausado = false;
    ciclo();
  }

  async function leerCuadro() {
    if (video.readyState < 2 || !video.videoWidth) return null;
    if (detector) {
      const c = await detector.detect(video);
      return c.length ? c[0].rawValue : null;
    }
    // jsQR: se analiza una copia reducida del cuadro (más rápido en teléfonos modestos)
    const escala = Math.min(1, 720 / Math.max(video.videoWidth, video.videoHeight));
    const w = Math.round(video.videoWidth * escala), h = Math.round(video.videoHeight * escala);
    if (!lienzo) { lienzo = document.createElement('canvas'); ctx = lienzo.getContext('2d', { willReadFrequently: true }); }
    if (lienzo.width !== w || lienzo.height !== h) { lienzo.width = w; lienzo.height = h; }
    ctx.drawImage(video, 0, 0, w, h);
    const r = lector(ctx.getImageData(0, 0, w, h).data, w, h, { inversionAttempts: 'dontInvert' });
    return r?.data || null;
  }

  async function ciclo() {
    if (!activo) return;
    if (!pausado) {
      let texto = null;
      try { texto = await leerCuadro(); } catch { /* cuadro no listo */ }
      if (texto && activo) { try { alLeer(texto); } catch (e) { console.error(e); } }
    }
    timer = setTimeout(ciclo, detector ? 110 : 150);
  }

  function detener() {
    activo = false;
    clearTimeout(timer);
    if (flujo) flujo.getTracks().forEach(t => t.stop());
    flujo = null;
    try { video.pause(); video.srcObject = null; } catch { /* */ }
  }

  const pista = () => flujo?.getVideoTracks?.()[0] || null;
  const tieneLinterna = () => { try { return !!pista()?.getCapabilities?.()?.torch; } catch { return false; } };
  async function linterna(encender) {
    if (!tieneLinterna()) return false;
    try { await pista().applyConstraints({ advanced: [{ torch: !!encender }] }); return true; } catch { return false; }
  }

  return {
    iniciar, detener, linterna, tieneLinterna,
    pausar: (v) => { pausado = !!v; },       // deja de leer sin apagar la cámara (mientras se responde una pregunta)
    get activo() { return activo; },
    get motor() { return detector ? 'nativo' : lector ? 'jsqr' : ''; },
  };
}
