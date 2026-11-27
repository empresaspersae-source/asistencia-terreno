// config.js — ÚNICO archivo que hay que editar para pasar de la demo a producción en Azure.
export const CONFIG = {
  // 'demo'  → datos de ejemplo e inicio de sesión simulado (para probar)
  // 'azure' → inicio de sesión con la cuenta Microsoft de la empresa (Azure Static Web Apps)
  // 'plataforma' → el usuario lo entrega la plataforma existente (ver js/auth.js)
  // 'abierto' → sin claves: quien usa el teléfono escribe su nombre la primera vez
  modoSesion: 'abierto',

  // URL de la API. En Azure Static Web Apps es '/api'. null = sin servidor (todo queda en el teléfono).
  apiBase: '/api',

  // Solo estas cuentas pueden usar la app y el panel (el servidor también lo verifica)
  dominiosPermitidos: ['monfrut.cl'],

  // Versión de la app (se informa al panel en "Salud" para saber qué teléfonos están desactualizados)
  version: '3.2.0',
};
