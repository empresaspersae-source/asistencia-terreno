# Asistencia en terreno — v1 offline-first

## Cómo probarla
El Service Worker NO funciona abriendo `index.html` con doble clic (file://).
Hay que servir la carpeta:

- En el PC: `python -m http.server 8000` dentro de la carpeta `web/` y abrir http://localhost:8000
- En celulares: publicar la carpeta en un hosting con HTTPS (Netlify, GitHub Pages, Vercel, etc.).
  Abrir la URL UNA vez con Internet; desde ahí abre sin conexión. En Chrome: menú → "Instalar app".

## Estructura
- `index.html`, `css/styles.css` — interfaz
- `js/db.js` — IndexedDB (índice único trabajadorId+fecha, sin sobrescribir asistencias)
- `js/attendance.js` — creación de asistencias (snapshot inmutable), historial, CSV
- `js/sync.js` — estado de conexión y sincronización futura (desactivada: `endpoint: null`)
- `js/trabajadores.js`, `js/contratistas.js`, `js/usuarios.js` — datos maestros (hoy datos de ejemplo)
- `js/search.js` — búsqueda rápida (palabras en cualquier orden, RUT parcial) y lectura de RUT del carnet
- `js/scanner.js` — cámara para leer el QR/PDF417 del carnet (Chrome Android)
- `js/contratistas.js` — también permite crear contratistas en terreno
- `js/documentos.js` — fotos de documentos: cámara, compresión, guardado sin conexión y envío
- `js/auth.js` — sesión que entrega la plataforma (guardada para uso sin conexión)
- `js/utils.js` — fechas locales, UUID, validación de RUT, texto
- `service-worker.js`, `manifest.json`, `icons/` — PWA
- `panel.html` + `js/panel*.js` — panel web de la oficina (Fase 2): Inicio (indicadores y alertas), Asistencia
  (consultas, matriz mensual), Personas (ficha 360°, estados, duplicados, importación) y Contratistas (ficha, días-hombre, reportes)
- `js/xlsx.js` — genera archivos Excel (.xlsx) en el navegador sin librerías externas
- **Modo Bus (v3.5):** `js/modo-bus.js` (pantalla: elegir contratista, escaneo continuo, lista, cierre con conteo),
  `js/bus.js` (datos: buses, envío, "los que vienen seguido"), `js/escaner-continuo.js` (cámara que lee sin parar:
  BarcodeDetector o `js/vendor/jsQR.min.js`), `js/panel-buses.js` (panel: Buses) y `js/panel-credenciales.js`
  (credenciales con QR para imprimir). Servidor: `api/src/lib/buses.js`, `api/src/lib/credenciales.js`, `api/src/functions/buses.js`
- `scripts/convertir_excel.py` + `scripts/importar_historial.js` (`4_importar_historial.sh`) — carga del historial del sistema anterior
- `api/src/lib/fichas.js`, `api/src/functions/fichas.js` — servidor de las fichas 360°, estados, fusión y documentos de contratistas

## Al publicar una versión nueva
Cambiar `CACHE_VERSION` en `service-worker.js`.

## Integración con la plataforma y Azure
1. En `js/auth.js` cambiar `modo: 'demo'` por `modo: 'plataforma'` y configurar el endpoint de sesión.
2. En `js/sync.js` poner la URL de la API en `apiBase`.
3. Detalle completo (contrato de la API, almacenamiento, casos de terreno): ver INTEGRACION_AZURE.md.


## Publicación en Azure
Ver **DESPLIEGUE_AZURE.md** (grupo de recursos `rg-contratistas-monfrut`). La app está en `web/`,
el panel web en `web/panel.html`, el servidor en `api/` y la infraestructura en `infra/`.
Para producción solo se edita `web/js/config.js`.
