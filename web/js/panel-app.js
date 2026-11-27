// panel-app.js — Botón "Instalar app" del panel: muestra un QR con la dirección de la app del teléfono
// y los pasos para dejarla en la pantalla de inicio (Android e iPhone).
import { $, aviso } from './panel-base.js';
import { pasosInstalar } from './instalar.js';
import qrcode from './vendor/qrcode.js';

export function iniciarAppCelular() {
  $('btnAppCel').addEventListener('click', abrir);
  $('acCopiar').addEventListener('click', async () => {
    try { await navigator.clipboard.writeText(urlApp()); aviso('Enlace copiado.'); }
    catch { aviso('No se pudo copiar: mantén presionado el enlace para copiarlo.', 'error'); }
  });
}

const urlApp = () => new URL('./', location.href).href; // la app del teléfono está en la raíz del sitio

function abrir() {
  const url = urlApp();
  const qr = qrcode(0, 'M');
  qr.addData(url); qr.make();
  $('acQr').innerHTML = qr.createSvgTag({ cellSize: 6, margin: 3, scalable: true });
  $('acLink').href = url; $('acLink').textContent = url.replace(/^https?:\/\//, '').replace(/\/$/, '');
  const li = (l) => l.map(p => `<li>${p}</li>`).join('');
  $('acAndroid').innerHTML = li(pasosInstalar({ android: true, ios: false }).slice(1));
  $('acIphone').innerHTML = li(pasosInstalar({ ios: true, android: false }).slice(1));
  $('dlgAppCel').showModal();
}
