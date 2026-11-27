// instalar.js — Botón "Instalar app": deja la app en la pantalla de inicio del celular (funciona sin señal, a pantalla completa).
// Android/Chrome/Edge: usa el aviso de instalación del navegador. iPhone/iPad: Safari no lo permite por código,
// así que se muestran los pasos (Compartir → Agregar a inicio). Si ya está instalada, el botón no aparece.
let aviso = null; // evento beforeinstallprompt guardado

export const esIOS = () => /iphone|ipad|ipod/i.test(navigator.userAgent) || (navigator.platform === 'MacIntel' && navigator.maxTouchPoints > 1);
export const esAndroid = () => /android/i.test(navigator.userAgent);
export const instalada = () => matchMedia('(display-mode: standalone)').matches || matchMedia('(display-mode: fullscreen)').matches || navigator.standalone === true;

/** Pasos para instalar a mano, según el teléfono. */
export function pasosInstalar({ ios = esIOS(), android = esAndroid() } = {}) {
  if (ios) return [
    'Abre la app en <strong>Safari</strong> (en otro navegador del iPhone no se puede instalar).',
    'Toca el botón <strong>Compartir</strong> (el cuadrado con la flecha hacia arriba ⬆️).',
    'Elige <strong>«Agregar a inicio»</strong> y luego <strong>Agregar</strong>.',
    'Queda el ícono <strong>Asistencia</strong> en la pantalla de inicio: ábrela siempre desde ahí.',
  ];
  if (android) return [
    'Abre la app en <strong>Chrome</strong>.',
    'Toca el menú <strong>⋮</strong> (arriba a la derecha).',
    'Elige <strong>«Instalar app»</strong> o <strong>«Agregar a la pantalla principal»</strong> y confirma.',
    'Queda el ícono <strong>Asistencia</strong> en la pantalla de inicio: ábrela siempre desde ahí.',
  ];
  return [
    'En Chrome o Edge, toca el ícono de instalar en la barra de direcciones (o el menú ⋮ → «Instalar app»).',
    'En el celular: Android con Chrome (menú ⋮ → «Instalar app») o iPhone con Safari (Compartir → «Agregar a inicio»).',
  ];
}

/**
 * Conecta el botón. alInstalar(): aviso cuando quedó instalada. mostrarPasos(htmlPasos): cuando hay que hacerlo a mano.
 */
export function iniciarInstalacion(boton, { alInstalar = () => {}, mostrarPasos = () => {} } = {}) {
  const actualizar = () => { boton.hidden = instalada(); };
  window.addEventListener('beforeinstallprompt', (ev) => { ev.preventDefault(); aviso = ev; actualizar(); });
  window.addEventListener('appinstalled', () => { aviso = null; boton.hidden = true; alInstalar(); });
  matchMedia('(display-mode: standalone)').addEventListener?.('change', actualizar);
  boton.addEventListener('click', async () => {
    if (aviso) {
      const ev = aviso; aviso = null;
      ev.prompt();
      const r = await ev.userChoice.catch(() => null);
      if (r?.outcome === 'accepted') { boton.hidden = true; alInstalar(); }
      return;
    }
    mostrarPasos(pasosInstalar());
  });
  actualizar();
}
