> **Implementación lista:** la API descrita aquí ya está programada en `api/` (Table Storage + Blob).
> Pasos de publicación en `DESPLIEGUE_AZURE.md`.

# Integración con la plataforma y la base Azure

Este documento es para el equipo de TI que conecte la app de asistencia con la plataforma
existente (inicio de sesión) y con la base de datos Azure de la empresa.

## Principio clave

El teléfono **siempre guarda primero en su base local** (IndexedDB) y después envía a Azure.
Así una falta de señal nunca pierde registros. Por eso el servidor debe ser **idempotente**:
recibir dos veces el mismo registro no debe crear dos filas.

---

## 1. Inicio de sesión (js/auth.js)

1. Cambiar `AUTH_CONFIG.modo` a `'plataforma'`.
2. La plataforma debe exponer un endpoint (por defecto `GET /api/me`) que, con la cookie o
   token de sesión, responda:

```json
{
  "id": "USR-004",
  "nombre": "Pedro González",
  "email": "pedro.gonzalez@agricola.cl",
  "roles": ["Capataz"],
  "token": "eyJ...",              
  "tokenExpira": "2026-10-24T18:00:00Z"
}
```

`token` y `tokenExpira` son opcionales: si la API de asistencia usa la misma cookie de sesión
(mismo dominio), basta con la cookie. Si no hay sesión, responder **401**.

3. Alternativa: si la app se abre dentro de la plataforma en un iframe, configurar
   `origenPlataforma`. La app envía `{ tipo: 'solicitar-sesion' }` por `postMessage` y la
   plataforma responde `{ tipo: 'sesion', usuario: { ...mismo formato... } }`.

4. Sin conexión: la app usa la última sesión válida guardada en el teléfono durante
   `diasMaxSinConexion` días (por defecto 7). La primera vez en cada teléfono se necesita Internet.

5. Permisos: `rolesAgregarTrabajadores` limita quién puede agregar personas nuevas y
   `rolesGestionarContratistas` quién puede crear o editar contratistas (vacío = todos).

> Si la plataforma usa inicio de sesión con cuentas Microsoft (Microsoft Entra ID), el
> endpoint `/api/me` puede validar ese token y devolver el formato anterior.

---

## 2. API de sincronización (js/sync.js)

Configurar `apiBase` en `web/js/config.js`. Con Azure Static Web Apps (ya preparado en `api/`) es `'/api'`.

La app envía, **en este orden**:

| Paso | Método y ruta | Cuerpo |
|---|---|---|
| 1 | `POST /contratistas/lote` | `{ "contratistas": [ ... ] }` (nuevos o modificados en terreno) |
| 2 | `POST /trabajadores/lote` | `{ "trabajadores": [ ... ] }` (nuevos o modificados en terreno) |
| 3 | `POST /asistencias/lote` | `{ "registros": [ ... ] }` |
| 4 | `POST /documentos` | `multipart/form-data`: campo `metadatos` (JSON) + campo `archivo` (JPEG). **Una foto por petición.** |

Cabeceras: `Content-Type: application/json` y, si existe, `Authorization: Bearer <token>`.

Respuesta esperada en ambos casos (HTTP 200):

```json
{
  "aceptados": ["uuid-1", "uuid-2"],
  "rechazados": [{ "id": "uuid-3", "motivo": "Ya registrado por otro dispositivo" }]
}
```

- **aceptados**: incluye los que ya existían con ese mismo `id` (reenvío). La app los marca `SYNCED`.
- **rechazados**: la app los marca `ERROR` y muestra el motivo en el historial.
- **401/403**: la app deja todo pendiente hasta que el usuario vuelva a iniciar sesión.
- Errores de red o 5xx: todo queda pendiente y se reintenta.

---

### Fotos de documentos (`POST /documentos`)

- Guardar la imagen en **Azure Blob Storage** (contenedor privado, ej. `documentos-trabajadores`),
  con nombre `<trabajadorId>/<id>.jpg`. En la tabla `Documentos` se guarda solo la referencia.
- Idempotencia: si ya existe un documento con ese `id`, responder **409** o **200** sin volver a guardarlo.
  La app considera ambos como "recibido".
- `metadatos.sha256` es la huella de la imagen calculada en el teléfono: el servidor puede recalcularla
  para comprobar que la foto llegó sin alteraciones.
- Las fotos se envían después de las asistencias para que una señal débil no atrase lo más importante.
- Tamaño típico: 150–450 KB por foto (el teléfono las reduce a 1800 px y JPEG 75 %).
- 7 días después de recibidas, la app borra la foto completa del teléfono y conserva una miniatura.

## 3. Almacenamiento

Los datos se guardan en **Azure Table Storage** y las fotos en **Blob Storage** (misma cuenta),
porque la suscripción no tiene habilitado Azure SQL. El diseño de claves y lo que garantiza cada
tabla está en `DESPLIEGUE_AZURE.md`. El código está en `api/src/lib/tablas.js`.

## 4. Casos de terreno que el servidor debe resolver

**Dos supervisores marcan a la misma persona el mismo día, ambos sin señal.**
Cada teléfono solo puede impedir duplicados en sus propios datos. El primero que sincroniza
queda aceptado; el segundo se rechaza con motivo "Ya registrado por otro dispositivo" y
queda visible en el historial con estado Error.

**La misma persona nueva se agrega en dos teléfonos sin señal (mismo RUT, distinto id).**
Al recibir el segundo trabajador, si el RUT ya existe: aceptarlo, guardarlo con
`FusionadoConId = <id existente>` y tratar sus asistencias como del trabajador existente
(las asistencias también traen el RUT, lo que permite resolverlo). Así no se pierde ninguna marca.

**El mismo contratista se crea en dos teléfonos sin señal.**
Misma regla que con trabajadores: si el RUT (o el nombre, si no trae RUT) ya existe, aceptar el
segundo y guardarlo con `FusionadoConId` apuntando al existente.

**Cambio de contratista o nombre.**
Las asistencias guardan una copia de nombre y contratista. Nunca actualizar esas columnas
desde la tabla de trabajadores: los reportes de pago por contratista deben usar la columna
`Contratista` de cada asistencia.

---

## 5. Asistencia diaria

Cada día es independiente: la app permite marcar a cada persona **una vez por fecha calendario
local** del teléfono (no por 24 horas). Mañana vuelve a aparecer disponible automáticamente.
En el servidor, la tabla `Asistencias` usa la clave (fecha, trabajador), que replica esa regla de forma atómica.

## 6. Panel web

`/panel.html` muestra la asistencia de todos los teléfonos (`GET /api/asistencias?desde&hasta`),
la tabla por contratista y día, los trabajadores y sus fotos (`GET /api/documentos`, imagen en
`GET /api/documentos/{trabajadorId}/{id}`), con exportación a CSV.

## 7. Descarga de datos maestros

Para que el teléfono tenga la lista vigente, exponer por ejemplo `GET /trabajadores`,
`GET /contratistas`, y en la app llamar a `guardarTrabajadoresDescargados(lista)` y
`guardarContratistasDescargados(lista)` al iniciar con conexión. Esa función no pisa
trabajadores con cambios locales aún no enviados.
