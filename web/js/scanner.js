// scanner.js — Lectura del carnet con la cámara (QR de cédula nueva, PDF417 de cédula antigua).
// Usa BarcodeDetector, integrado en Chrome para Android. Funciona sin Internet.

let flujo = null, activo = false;

export function escanerDisponible() {
  return 'BarcodeDetector' in window && !!navigator.mediaDevices?.getUserMedia;
}

/**
 * Abre la cámara en el <video> indicado y llama onCodigo(texto) con la primera lectura.
 * Devuelve una función para detener.
 */
export async function iniciarEscaner(video, onCodigo) {
  const formatosSoportados = await window.BarcodeDetector.getSupportedFormats();
  const formatos = ['qr_code', 'pdf417'].filter(f => formatosSoportados.includes(f));
  const detector = new window.BarcodeDetector({ formats: formatos.length ? formatos : undefined });
  flujo = await navigator.mediaDevices.getUserMedia({ video: { facingMode: 'environment' }, audio: false });
  video.srcObject = flujo;
  await video.play();
  activo = true;

  const ciclo = async () => {
    if (!activo) return;
    try {
      const codigos = await detector.detect(video);
      if (codigos.length) { onCodigo(codigos[0].rawValue); return; }
    } catch { /* cuadro no listo */ }
    setTimeout(ciclo, 200);
  };
  ciclo();
  return detenerEscaner;
}

export function detenerEscaner() {
  activo = false;
  if (flujo) flujo.getTracks().forEach(t => t.stop());
  flujo = null;
}
