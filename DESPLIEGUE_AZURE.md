# Versión 3.5.0 — Modo Bus y credenciales con QR (11 de diciembre de 2026)

Para que la asistencia se tome **en la bajada del bus**, sin escribir y sin que nadie se salte el registro.

## Cómo se usa
1. **Panel → Personas** (filtrar por contratista) **→ 🪪 Credenciales → Generar e imprimir.** Salen 8 por hoja, tamaño
   tarjeta de crédito, con nombre, RUT, contratista y un QR. También desde la ficha del contratista (🪪 Credenciales) o
   desde la ficha de una persona (reimprimir con el mismo código, o **reemitir** si la perdió: la anterior deja de servir).
2. **Teléfono → 🚌 Modo Bus →** tocar el contratista del bus (y la patente, si se quiere).
3. La cámara queda abierta: cada persona muestra su credencial al bajar → **bip, vibración y su nombre en grande**.
   También lee el QR de la cédula. Quien no la trae: se escriben 2 o 3 letras en la lista de su gente de siempre
   (los que más vienen arriba), o **Sin credencial** (foto). Todo queda con el contratista y el número del bus.
4. **Cerrar bus:** se escribe cuántas personas bajaron. La app dice si cuadra o cuántos faltan; la diferencia queda anotada.
5. **Panel → Buses:** cada llegada con su conteo contra las marcas hechas en ese bus. Si se eligió mal el contratista
   del bus, desde el detalle se corrige el contratista de todas sus marcas de una vez (con motivo, queda en Auditoría).
   En **Inicio** aparece una alerta si un bus no cuadra o quedó abierto.

## Qué cambia y qué no
- Las marcas del Modo Bus son marcas normales (mismas reglas: una por persona, día y empresa). Llevan el método
  (CREDENCIAL, CARNET o MANUAL) y el bus en que se hicieron. Lo anterior no cambia.
- Si la app ve que casi todos los registrados venían con otro contratista, pregunta si el bus es de ese contratista.
- Funciona sin señal (también el lector de QR). Los buses se envían solos con lo demás.
- iPhone y teléfonos sin lector integrado usan un lector incluido en la app (jsQR); en Chrome de Android se usa el del teléfono.

## Datos nuevos (solo se agregan; las tablas se crean solas)
- Tabla **Buses** (PK `empresa_AAAAMM`, RK `fecha_id`): llegada, contratista, patente, quién registró, conteo y estado.
- Tabla **Credenciales** (PK `K`, RK código): garantiza que cada código sea único y guarda las reemplazadas (revocadas).
- En **Personas**: `credencial`, `credencialVersion`, `credencialEmitidaEn`. En **AsistenciasV2** y **AsistenciasRapidas**: `busId`.
- Rutas: `POST /api/v2/buses/lote`, `GET /api/v2/buses`, `GET /api/v2/frecuentes`, `POST /api/v2/credenciales/emitir` (con sesión).

## Prueba en terreno
- Imprimir las credenciales de un contratista y plastificarlas. Probar un bus completo: escanear, buscar a uno sin
  credencial, una "Sin credencial" y cerrar con el conteo. Revisar el bus en **Panel → Buses**.

# Versión 3.4.1 — Corregir el contratista de marcas ya hechas (2 de diciembre de 2026)

## Cómo se usa
- Panel → Asistencia → Lista detallada (con sesión @monfrut.cl).
- Una marca: «Detalle» → «Corregir contratista…».
- Varias: marcar las casillas de la izquierda (o la del encabezado para todas las visibles) → «Corregir contratista…».
- Elegir el contratista correcto y escribir el motivo → «Guardar corrección».

## Qué cambia y qué no
- Solo cambia el contratista de la marca. Hora, método, quién marcó y dispositivo se mantienen.
- La primera vez se guarda el contratista original en la misma fila (`contratistaOriginalId`, `contratistaOriginal`) y nunca se pisa en correcciones siguientes.
- Cada marca corregida deja un evento `ASISTENCIA_CONTRATISTA` en la Auditoría con antes, después, motivo y quién.
- La lista muestra «✎ corregido» (con el original al pasar el mouse), el detalle muestra el original y la exportación a Excel agrega la columna «Contratista original».
- También se actualiza el índice `AsistenciaPersona` (ficha 360). Un reenvío del teléfono no deshace la corrección. Las anuladas no se corrigen.
- API: `POST /api/v2/asistencias/contratista { marcas: [{empresaId, fecha, rutK}], contratistaId, motivo }` (máx. 500 marcas; exige sesión y rol con escritura).

# Versión 3.4.0 — QR de autoservicio (Fase 4)

## Cómo se usa
- **Capataz:** en Asistencia toca **▦ QR**. Aparece el QR de HOY de su empresa (la pantalla queda encendida). Sirve todo el día;
  mañana el teléfono genera otro (el primero del día necesita señal; después funciona sin señal).
- **Trabajador:** escanea con la cámara de su celular → se abre "Marcar mi asistencia" → RUT + últimos 4 del **N° de documento**
  de su cédula → **✓ Presente**. El celular recuerda su RUT para la próxima vez. Necesita internet en su celular.
- **Primera vez:** esos 4 caracteres quedan registrados (solo una huella cifrada; el dato no se guarda ni se muestra). Después deben coincidir.
- **5 intentos fallidos** en el día bloquean su autoservicio hasta mañana (el capataz lo marca normal).
- **Panel:** las marcas llegan como "QR autoservicio" con quién mostró el QR ("QR de Mario"). Quedan con **⚠ revisar** si fue
  la primera vez con QR o si un mismo celular marcó a más de una persona; el Inicio muestra la alerta.
  En la ficha de la persona: estado de su cédula para el QR y botón **Reiniciar cédula del QR**.

## Seguridad
- El QR va firmado (HMAC con una clave derivada de la del almacenamiento, o QR_SECRETO si se define): no se puede inventar, ni cambiar fecha/empresa.
- Un QR de otro día se rechaza. No se exige ubicación (decisión de Alvaro).
- Riesgo conocido: alguien que tenga el QR del día y los 4 caracteres de otro podría marcarlo desde lejos. Lo cubren la alerta "mismo celular" y la revisión en el panel.

## Datos nuevos (solo se agregan)
- Tabla **QrCelulares** (PK día, RK celular_rut). Campos nuevos en Personas: qrDocHuella, qrDocDesde, qrFallos, qrFallosDia. Campo alertaQr en AsistenciasV2.

## Prueba en terreno
1. Capataz: ▦ QR. 2. Trabajador escanea, marca con RUT + 4 caracteres: ✓. 3. Repetir: "Ya estabas presente".
4. Con otros 4 caracteres: avisa intentos. 5. El capataz ve la lista de quién marcó (se actualiza sola).
6. Panel: alerta "marcas con QR para revisar" y "⚠ revisar" en la lista.

# Versión 3.3.0 — Asistencia rápida y cambio de contratista en terreno

## Qué trae
- **📷 Rápida** (teléfono, al lado de "+ Persona nueva"): cuando llega mucha gente se saca una foto (cédula, cara o lista),
  se elige el contratista y listo. "Guardar y sacar otra" deja el contratista puesto y abre la cámara de nuevo.
  Funciona sin señal y se envía sola (los datos primero; la foto después).
- La persona queda **sin identificar**: ya cuenta como presente (aparte, en el Inicio del panel: "más N sin identificar").
- **Completar** desde el teléfono (aviso azul en Asistencia) o desde el panel (Asistencia → "Identificar", o la alerta del Inicio):
  se escribe el RUT; si la persona existe se muestra su nombre, si es nueva se piden nombres y apellidos. Al identificar se crea
  la asistencia normal con la **fecha y hora de la foto** (método "Asistencia rápida (foto)"). Si la foto era la cédula se puede
  guardar en sus documentos. Si la persona ya tenía marca ese día, no se duplica.
- Si la foto es el reverso del carnet, el teléfono intenta leer el RUT solo.
- **Descartar** (solo panel, con sesión y motivo): foto repetida, persona que se fue, etc. Nunca se borra: queda con motivo, quién y cuándo.
- **Tocar el nombre** de una persona en la lista de Asistencia abre su ficha rápida para **cambiar el contratista** (rige desde ahora;
  las marcas ya hechas conservan el contratista con que se marcaron).
- Bitácora: "Asistencia rápida (sin identificar)", "… identificada", "… descartada".

## Modelo de datos nuevo (solo se agrega; no hay migración)
- Tabla **AsistenciasRapidas**: PK `empresa_AAAAMM`, RK `AAAA-MM-DD_id`. Estados PENDIENTE → IDENTIFICADA | DESCARTADA.
- Fotos en el mismo contenedor privado: `rapidas/{empresa}/{fecha}/{id}.jpg`. Verlas exige sesión @monfrut.cl (pueden ser cédulas).
- La tabla se crea sola en el primer uso. Teléfono: base local v7 (almacén `rapidas`), se actualiza sola.

## Pasos
- Publicación automática: al subir el cambio al repositorio se prueban las 54 pruebas del servidor y se publica.
- Los teléfonos toman la versión 3.3.0 al abrir la app con señal.

## Prueba en terreno (checklist)
1. 📷 Rápida → foto → contratista → "Guardar y sacar otra" ×3. El aviso azul dice "3 personas sin identificar".
2. Modo avión: 1 rápida más. Aviso amarillo "1 asistencia rápida" pendiente. Quitar modo avión: se envía sola.
3. Panel → Inicio: KPI "Sin identificar" y alerta. Asistencia → Identificar: se ven las fotos.
4. Completar una en el teléfono con RUT nuevo (pide nombre) y otra con RUT existente (muestra el nombre).
5. Completar una en el panel. Descartar otra con motivo. En el teléfono desaparecen al refrescar.
6. Asistencia del panel, filtro Método = "Asistencia rápida (foto)": están con la hora de la foto.
7. En la lista del teléfono tocar un nombre → cambiar contratista → la fila muestra el nuevo.

## Riesgos y cómo se cubren
- *Dos fotos de la misma persona*: al identificar la segunda con el mismo RUT no se duplica la asistencia ("ya tenía marca").
- *Se identifica en el teléfono y en el panel a la vez*: gana la primera; la otra queda como "ya tenía marca" o rechazada, sin duplicar.
- *Quedan sin identificar*: siguen en el aviso del teléfono y en la alerta del Inicio (60 días hacia atrás) hasta resolverlas.
- *Las rápidas no entran a días-hombre ni a los Excel* hasta identificarlas (no tienen RUT).

# Fase 3 — Auditoría, almacenamiento y salud del sistema

> Se publica igual que las fases anteriores (zip → `2_publicar_app.sh`). **No requiere migración** ni
> variables nuevas. Crea dos tablas solas al primer uso: `Auditoria` y `Dispositivos`.
> Opcional: `CUOTA_ALMACENAMIENTO_GB` (por defecto 5) define contra qué cuota se calcula la proyección.

## Qué trae

**En el teléfono (versión 3.2.0)**
- **Envío inmediato:** con señal, cada marca llega a Azure unos 2 segundos después. Si algo queda pendiente,
  se reintenta cada minuto, al volver a la app o al tocar el aviso amarillo.
- **Marcas de otros teléfonos:** al abrir la app y cada 3 minutos se descargan las marcas del día. Quien ya
  fue marcado en otro teléfono, o en el sistema anterior si se carga su historial, aparece como presente
  ("Pasado por …") y no se puede marcar de nuevo.
- **Estado del teléfono** (tocar el indicador "Conectado / Sin conexión"):
  - último envío y cola visible de lo pendiente, con el motivo de cada error y "Enviar ahora";
  - espacio usado con barra y alertas al 70 % y al 90 %;
  - "Proteger el almacenamiento";
  - **liberar fotos ya enviadas**: se conserva la miniatura y las fotos pendientes nunca se tocan.
- **Fotos más livianas:** máximo 1.600 px y alrededor de 200 KB (antes 250–450 KB). Si cuesta, baja la calidad
  de a poco, sin pasar de un mínimo legible.
- **Bitácora:** el teléfono anota inicio y cierre de sesión, cambios de empresa y errores de envío, y los
  manda cuando hay señal.

**En el panel**
- **Auditoría:** bitácora inmutable con quién, qué, cuándo, desde qué dispositivo, y el valor anterior y el nuevo.
  - Registra marcas, rechazos (por ejemplo, duplicadas), anulaciones, altas y cambios de personas y contratistas,
    estados, fusiones, documentos y vencimientos.
  - También inicios de sesión (teléfono y panel), cambios de empresa, sincronizaciones, errores, la migración
    y la importación.
  - Se filtra por fechas, tipo de evento, usuario y texto (persona, RUT, dispositivo), y se exporta a Excel.
  - Exige sesión @monfrut.cl.
- **Anular una asistencia:** Asistencia → Detalle → "Anular", con motivo obligatorio y sesión.
  - **No se borra:** queda archivada como anulada, con motivo, quién y cuándo, y se ve con "Mostrar anuladas".
  - Deja de contar en días-hombre, matriz y fichas.
  - La persona se puede volver a marcar ese día y el teléfono se entera solo.
- **Salud:**
  - Espacio usado en Azure: fotos exactas, tablas aproximadas, % de la cuota, crecimiento mensual y
    **"a este ritmo queda espacio para N meses"**.
  - Asistencias por mes y detalle por tabla.
  - **Teléfonos:** última conexión, versión, pendientes, rechazadas, último envío correcto, espacio y alertas.
- **Inicio:** alerta si algún teléfono tiene pendientes sin enviar hace más de 2 h, poco espacio o una versión antigua.

## Modelo de datos nuevo

| Tabla | PartitionKey | RowKey | Para qué |
|---|---|---|---|
| `Auditoria` | día en Chile `AAAA-MM-DD` | `fechaUTC_id` | Bitácora. Consultar un rango lee solo esos días; solo se agregan filas. |
| `Dispositivos` | `D` | id del teléfono | Último estado que informó cada teléfono. |
| `AsistenciasV2` (anuladas) | `empresa_AAAAMM` | `fecha_RUT_ANULADA_id` | La marca anulada queda archivada en la misma partición. |

## Pasos

```bash
cd ~ && rm -rf asistencia-terreno && unzip -oq asistencia-terreno.zip && cd asistencia-terreno
bash scripts/2_publicar_app.sh
```
Los teléfonos se actualizan solos la próxima vez que abran la app con señal (versión 3.2.0 en Salud).

## Prueba en terreno (checklist Fase 3)

- [ ] Abrir la app con señal. Marcar a una persona: el aviso amarillo desaparece en unos segundos.
- [ ] En un **segundo teléfono**, buscar a esa persona: aparece presente ("Pasado por …") y no deja marcarla.
- [ ] **Modo avión** en el segundo teléfono. Marcar a otra persona y tocar el indicador "Sin conexión": la cola
  muestra 1 pendiente. Quitar modo avión: se envía sola.
- [ ] Tocar el indicador de conexión → ver espacio usado, "Proteger el almacenamiento" y "Liberar fotos ya enviadas".
- [ ] Sacar una foto de carnet a una persona nueva. Debe pesar ~200 KB y seguir legible.
- [ ] Panel → **Auditoría → Hoy**: aparecen las marcas con el nombre de quien marcó, el dispositivo y "sin conexión"
  cuando corresponde, además del inicio de sesión y los cambios de empresa.
- [ ] Panel → Asistencia → Hoy → Detalle → **Anular** con motivo. Con "Mostrar anuladas" aparece tachada; en el
  teléfono deja de estar presente y se puede volver a marcar.
- [ ] Panel → **Salud**: los teléfonos usados hoy aparecen con versión 3.2.0, 0 pendientes y su espacio.

## Riesgos y cómo se cubren

| Riesgo | Mitigación |
|---|---|
| La bitácora crece mucho | Una fila por evento (~0,8 KB). 500 marcas al día son unos 12 MB al año. Se ve en Salud. |
| Si la bitácora falla, ¿se pierde una marca? | No. La bitácora nunca hace fallar la operación principal; el error queda en el log de Azure. |
| Anular por error | Exige sesión y motivo. Queda en Auditoría con quién y cuándo, y la marca original queda archivada. |
| Un reenvío del teléfono "revive" una anulada | El servidor reconoce la marca anulada por su id y no la vuelve a crear (probado). |
| Datos de otros teléfonos en cada teléfono | Solo se descargan las marcas de hoy de la empresa activa, en modo lectura. Nunca pisan una marca propia. |
| Espacio del teléfono | Alertas al 70 % y al 90 %, fotos más livianas, limpieza segura de fotos enviadas y almacenamiento protegido. |
| Proyección engañosa | Se calcula contra una cuota definida por ustedes (no es un límite de Azure) y con el promedio de 3 meses. |

---

# Carga del historial del sistema anterior (ASISTENCIA_CONTRATISTAS.xlsx)

Se hace **después** de publicar y migrar (Fases 1 y 2). Todo queda en **SANTA ANA**. Los datos ya
vienen convertidos y revisados en `datos/importacion.json.gz`; la carpeta `datos/` **no** se publica
en la web.

| Se carga | Cantidad |
|---|---|
| Contratistas (3 no estaban en la hoja y se crean sin RUT) | 59 |
| Personas: las de la hoja "personal" más 1.501 que solo aparecen en la asistencia | 6.280 |
| Asistencias del 01/09/2025 al 27/11/2026 | 28.524 |
| **No se carga** (RUT con dígito verificador malo, sin RUT o un RUT con dos nombres) | 133 personas · 433 marcas |
| Marcas repetidas el mismo día (se deja la primera) | 31 |

El detalle de lo que no se carga está en `revision_importacion.xlsx`, para corregirlo. Los
"contratistas" que son motivos de bloqueo (VETADO…, RUT PRESTADO, etc.) se cargan como contratistas
normales, igual que en el sistema actual.

```bash
bash scripts/4_importar_historial.sh          # simulación: muestra qué haría, no escribe nada
bash scripts/4_importar_historial.sh --real   # carga real (pide escribir SI). Unos minutos.
```

- Las marcas quedan con método **"Sistema anterior"** y registradas por "Sistema anterior".
- Si una persona ya tiene marca ese día (hecha con la app nueva), **se deja la existente**.
- Las personas que ya existen no cambian su nombre, contratista ni estado; solo se les suma la empresa.
- **Mientras se usen los dos sistemas**, se puede exportar el Excel de nuevo y repetir:
  `bash scripts/4_importar_historial.sh --excel ASISTENCIA_CONTRATISTAS.xlsx`. Solo agrega los días nuevos.

**Riesgo:** con 6.280 personas, cada teléfono descarga unos 2,7 MB al abrir la app con señal.
Funciona bien con 4G (búsqueda en 0,1 s). En la Fase 5 la descarga pasa a ser solo de los cambios.

---

# Fase 2 — Panel: dashboard, consultas y fichas 360°

> Se publica con el mismo zip y los mismos pasos de la Fase 1 (más abajo). Si la Fase 1 todavía no
> está publicada, este zip trae las dos: se hace una sola publicación y una sola migración.
> **No agrega recursos, tablas ni variables nuevas** (solo Microsoft.Web y Microsoft.Storage).

## Qué trae

**Panel web (`/panel.html`)**, con cuatro secciones y el selector de empresa arriba:

- **Inicio:** presentes, esperados (vinieron en los 7 días anteriores), ausentes, % de asistencia,
  ingresos nuevos y marcas hechas sin señal. Lo compara con ayer, con el mismo día de la semana pasada
  y con el promedio del mes. Incluye gráficos por contratista, llegadas por hora y los últimos 8 días,
  y alertas (fotos de carnet faltantes, posibles duplicados, documentos vencidos o por vencer,
  contratistas sin RUT, personas bloqueadas con marca y doble empresa).
- **Asistencia:** consultas por Hoy, Ayer, Esta semana, Este mes, Mes anterior o un rango. Tiene
  cuatro vistas: lista, por contratista (con días-hombre), por persona y la **matriz mensual
  personas × días con ✓** para la planilla de pago. Se filtra por contratista, persona, quién marcó y
  método, y se exporta a **Excel (.xlsx)** o CSV.
- **Personas:** buscador por nombre o RUT (avisa si el dígito verificador no cuadra) y **ficha 360°**:
  - empresas y contratista;
  - calendario de los últimos 6 meses y días trabajados por mes;
  - primera y última asistencia;
  - historial de cambios y documentos con vencimiento.
  
  Además permite:
  - cambiar el **estado** (activo, inactivo o bloqueado con motivo);
  - revisar **posibles duplicados**, con fusión reversible o "no son la misma persona";
  - **importar desde Excel/CSV** con vista previa.
- **Contratistas:** ficha con razón social, RUT, contacto y empresas, más **documentos con
  vencimiento** (F30, F30-1, contrato, seguro; PDF o JPG). Muestra **días-hombre**, dotación
  promedio y presentes por día, y genera un **reporte** en Excel, CSV o PDF.

**App del teléfono:** una persona **bloqueada** aparece al buscarla con el motivo, pero no se puede
marcar. Una persona **fusionada** deja de aparecer. Lo demás no cambia.

## Reglas sobre los datos

- **Nada se borra.** La fusión marca la ficha duplicada como FUSIONADA, apuntando a la principal.
  Las asistencias quedan con su RUT original y la ficha principal las muestra juntas. **"Separar"**
  deja todo como estaba.
- Todo cambio (estado, fusión, ficha de contratista, documentos, vencimientos) queda en el historial
  con quién y cuándo.
- **Editar exige iniciar sesión** con una cuenta @monfrut.cl, aunque la app siga en modo abierto.
  **Fusionar o separar** es solo para administradores (`ADMIN_EMAILS`). Ver el panel sigue abierto.
- Un teléfono no puede desbloquear ni "revivir" una ficha fusionada, aunque tenga datos más nuevos.
- La importación nunca pisa nombre, contratista ni estado de una persona que ya existe: solo suma
  empresas.

## Pasos

Los mismos de la Fase 1: cargar el zip, `ADMIN_EMAILS`, `2_publicar_app.sh`, simular la migración
y migrar. Si la Fase 1 ya estaba publicada y migrada, basta con:

```bash
cd ~ && rm -rf asistencia-terreno && unzip -oq asistencia-terreno.zip && cd asistencia-terreno
bash scripts/2_publicar_app.sh
```

## Prueba en terreno (checklist Fase 2)

En el computador (panel):

- [ ] Abrir `/panel.html` **sin** iniciar sesión: se ven los datos, pero al guardar cualquier cambio
  pide iniciar sesión.
- [ ] Iniciar sesión con tu cuenta @monfrut.cl. Aparece "Todas las empresas" en el selector (administrador).
- [ ] **Inicio** cuadra con lo que se ve en los teléfonos (presentes de hoy) y los gráficos muestran el detalle al pasar el mouse.
- [ ] **Asistencia → Este mes → Matriz mensual → Exportar Excel**: el archivo abre en Excel con encabezado fijo y filtros.
- [ ] **Personas →** buscar a alguien por RUT sin puntos → abrir ficha → calendario y días por mes correctos.
- [ ] Bloquear a una persona de prueba con motivo. En el historial queda tu correo.
- [ ] **Contratistas →** abrir uno → completar RUT y contacto → subir un F30 en PDF con vencimiento → "Ver" abre el PDF.
- [ ] Reporte del contratista del **mes anterior** en Excel y en PDF: los días-hombre cuadran con la matriz.

En el teléfono:

- [ ] Abrir la app con señal (se actualiza sola). Buscar a la persona bloqueada: aparece en rojo con el
  motivo y **no** deja marcarla.
- [ ] **Modo avión**: marcar 3 personas, cerrar la app, volver a abrirla. Siguen marcadas.
- [ ] Quitar modo avión. Las 3 se envían y aparecen en el panel (Inicio y Asistencia → Hoy).
- [ ] En el panel, desbloquear a la persona. En el teléfono, tras recargar con señal, ya se puede marcar.

## Riesgos y cómo se cubren

| Riesgo | Mitigación |
|---|---|
| Fusionar a dos personas distintas con el mismo nombre | Solo un administrador. Se pide motivo y se compara el RUT. Es **reversible** ("Separar") y no toca las asistencias. Existe el botón "No son la misma persona". |
| Bloquear por error | Se desbloquea en la ficha. Queda en el historial con quién lo hizo. Las marcas anteriores no se tocan. |
| Cambios desde el panel sin identificar | Toda edición exige sesión @monfrut.cl y queda registrada con el correo. |
| Reportes lentos con rangos largos | El servidor responde en formato compacto y consulta por empresa y mes, sin recorrer tablas completas. La matriz se arma por mes (hasta 31 días). |
| "Esperados" mal interpretados | Definición fija y visible: personas vigentes que vinieron al menos una vez en los 7 días anteriores. |
| Documentos personales | Ver fotos y PDF exige sesión. El listado solo muestra tipo y fechas. |
| Importación masiva con errores | Vista previa fila por fila; las filas con RUT inválido, empresa desconocida o repetidas no se importan. |

**Queda para la Fase 3:** estado de sincronización por teléfono (pendientes y errores), bitácora de
auditoría completa y almacenamiento.

---

# Fase 1 — Multiempresa (SANTA ANA / BONATERRA)

> La web ya está publicada (`asismonfrut-web`). Esta sección actualiza esa misma web; no crea recursos nuevos
> y solo usa **Microsoft.Web** y **Microsoft.Storage**.

## Qué cambia

- Cada asistencia queda asociada a una **empresa** (SANTA ANA o BONATERRA). Una persona puede marcar
  **una vez por día en cada empresa**. Si ya está presente en la otra, la app avisa antes de marcar.
- En el teléfono se elige la empresa al empezar (banda de color arriba: verde Santa Ana, azul Bonaterra).
- Las personas y contratistas se pueden **habilitar** en más de una empresa (nunca se quita la anterior).
- El panel web tiene filtro **Empresa**. "Todas las empresas" solo lo ve un **administrador**.
- Lo que ya existe queda asignado a **SANTA ANA**. El historial antiguo no se modifica.

## Datos: cómo se migra (no destructivo)

| Antes (se mantiene intacto) | Después (tablas nuevas) |
|---|---|
| `Trabajadores` + `TrabajadoresRut` | `Personas` (una fila por RUT) + `HistorialPersona` |
| `Asistencias` | `AsistenciasV2` (por empresa y mes) + `AsistenciaPersona` (índice por RUT) |
| `Contratistas` | misma tabla, con columna `empresas` |
| — | `Empresas`, `Usuarios` |

La migración **solo copia**: conserva el mismo ID de cada asistencia, no borra ni edita las tablas antiguas
y se puede repetir sin duplicar. Borrar las tablas antiguas **no** está incluido y solo se hará con tu
confirmación explícita, más adelante.

## Pasos (Cloud Shell, Bash)

1. **Cargar** `asistencia-terreno.zip` (Administrar archivos → Cargar) y descomprimir:
   ```bash
   cd ~ && rm -rf asistencia-terreno && unzip -oq asistencia-terreno.zip && cd asistencia-terreno
   ```
2. **Administrador** (para ver "Todas las empresas" y la migración por web). Este comando **agrega** la
   variable sin tocar las demás:
   ```bash
   az staticwebapp appsettings set -n asismonfrut-web -g rg-contratistas-monfrut \
     --setting-names ADMIN_EMAILS=alvaro.perez@monfrut.cl
   ```
   > No volver a ejecutar `1_crear_recursos.sh` para esto: el Bicep reemplaza **toda** la configuración
   > de la web y borraría el secreto de inicio de sesión si no se entrega de nuevo.
3. **Publicar** la versión nueva:
   ```bash
   bash scripts/2_publicar_app.sh
   ```
4. **Simular la migración** (no escribe nada). Revisar que diga `¿cuadra?: SÍ` y 0 conflictos:
   ```bash
   bash scripts/3_migrar_fase1.sh
   ```
5. **Migrar de verdad** (pide escribir `SI`). Repetirlo es seguro:
   ```bash
   bash scripts/3_migrar_fase1.sh --real
   ```
6. Abrir el panel → Empresa **Santa Ana** → rango **Este mes**: deben verse las mismas asistencias que antes.

**Orden importante:** publicar (3) y migrar (5) el mismo día, idealmente fuera del horario de marcación.
Los teléfonos que aún tengan la versión anterior siguen funcionando: sus envíos llegan por las rutas
antiguas y quedan en SANTA ANA.

**Carga desde Excel/CSV** (opcional): columnas `rut;nombre;contratista;empresa`.
```bash
STORAGE_CONNECTION_STRING="$(az storage account show-connection-string -g rg-contratistas-monfrut -n asismonfrutstkxmhtcgiyjj -o tsv)" \
  node scripts/cargar_trabajadores.js trabajadores.csv
```
No pisa cambios hechos en terreno; agrega personas nuevas y suma empresas. Con `--actualizar` gana el CSV.

## Prueba en terreno (checklist)

En **un teléfono** antes de repartirla a todos:

- [ ] Abrir la app con señal. Aparece **"¿Para qué empresa vas a pasar asistencia?"**. Elegir Santa Ana.
- [ ] La banda superior es **verde** y dice Santa Ana. Las marcas de hoy hechas antes de actualizar siguen como presentes.
- [ ] Marcar 3 personas. Se ven en **Historial** con la etiqueta Santa Ana.
- [ ] **Modo avión**. Cerrar la app por completo y volver a abrirla: abre igual, con la misma empresa.
- [ ] En modo avión, cambiar a **Bonaterra** (pide confirmar). La banda pasa a **azul**.
- [ ] Buscar a una persona de Santa Ana: aparece en "Registradas en otra empresa" → **Habilitar en Bonaterra**.
- [ ] Marcarla: avisa **"ya está presente hoy en Santa Ana"**. Confirmar: queda marcada en las dos.
- [ ] Intentar marcarla de nuevo en Bonaterra: **no deja** (una vez por día y empresa).
- [ ] Agregar una persona nueva en modo avión, marcando las empresas en las que trabaja.
- [ ] Quitar modo avión → **Sincronizar**. Todo pasa a "Enviado". Ninguno queda en error.
- [ ] En el computador, panel → Empresa Santa Ana y Bonaterra: aparecen las marcas de cada una.
  Como administrador, "Todas las empresas" muestra la columna Empresa. Exportar CSV: trae Empresa y Método.
- [ ] Desde un segundo teléfono, marcar a la misma persona el mismo día y empresa: al sincronizar, el
  servidor la **rechaza** como duplicada (la primera queda).

## Riesgos y cómo se cubren

| Riesgo | Mitigación |
|---|---|
| Marcar en la empresa equivocada | Selección obligatoria, banda de color permanente, confirmación al cambiar y en cada marca. |
| Teléfonos con la versión antigua | Las rutas antiguas siguen activas y guardan en SANTA ANA; la app se actualiza sola al abrir con señal. |
| Pérdida de datos en la migración | Solo copia; tablas antiguas intactas; simulación previa con verificación `cuadra`; idempotente. |
| Dos teléfonos marcan a la vez | La clave de la tabla (empresa+mes / fecha+RUT) rechaza el segundo de forma atómica. |
| Ver datos de otra empresa | El servidor filtra por empresa; "Todas" exige sesión @monfrut.cl con rol ADMIN. |
| Modo abierto (sin claves) | Sigue igual que hoy: cualquiera con la dirección puede ver nombres/RUT y enviar marcas. Fotos de cédula siguen exigiendo sesión. Se cierra en la Fase 5 (roles). |
| Fotos antiguas | Se mantienen con su ID original; el panel las junta por persona (`idsLegacy`). |

## Volver atrás

Publicar de nuevo el zip anterior con `2_publicar_app.sh`. Las tablas antiguas nunca se tocaron, así que la
versión anterior sigue funcionando con sus datos (las marcas hechas solo en la versión nueva quedan en
`AsistenciasV2` y no se pierden).

---

# Publicar en Azure: grupo de recursos `rg-contratistas-monfrut`

Todo está preparado, pero **todavía no hay nada publicado**. Solo usa servicios que ya están
activados en la suscripción MONFRUT CHILE (**Microsoft.Web** y **Microsoft.Storage**), así que
**no hay que pedir autorizaciones** al administrador.

## Qué se crea

| Recurso | Para qué | Costo aprox. mensual* |
|---|---|---|
| Static Web App `asismonfrut-web` (plan **Gratis**) | App del teléfono, panel web, API e inicio de sesión | US$0 |
| Cuenta de almacenamiento `asismonfrutst…` | Datos (Table Storage) y fotos de documentos (Blob privado) | ~US$1–3 |

\* Valores de referencia; confirmar en la calculadora de precios de Azure.

```
Teléfono (app offline) ─┐
                        ├─► Static Web App ─► /api ─► Table Storage (asistencias, trabajadores, contratistas)
Computador (panel web) ─┘                         └─► Blob Storage  (fotos, privado)
```

Dos direcciones quedarán publicadas:
- **App del teléfono:** `https://<sitio>/`
- **Panel web para la oficina:** `https://<sitio>/panel.html`, con la asistencia de todos los
  teléfonos, la tabla por contratista y día, los trabajadores y sus fotos, y la exportación a Excel.

## Paso 1 — Crear los recursos (Cloud Shell)

1. Portal de Azure → ícono **`>_`** → **Bash**.
2. **Administrar archivos → Cargar** → `asistencia-terreno.zip`.
3. Ejecutar:

```bash
unzip -oq asistencia-terreno.zip && cd asistencia-terreno
bash scripts/1_crear_recursos.sh
```

El script revisa que los servicios estén activos, muestra una **vista previa** y pide escribir
`SI` antes de crear nada. Al final muestra `urlWeb` y `urlPanel`.

## Estado actual: modo abierto (sin claves)

Por ahora la app funciona **sin inicio de sesión** (`modoSesion: 'abierto'` en `web/js/config.js` y
`MODO_ACCESO=abierto` en la configuración de la web):
- Quien usa un teléfono escribe su nombre la primera vez; queda en cada asistencia.
- Se puede pasar asistencia, agregar personas y contratistas, sacar fotos y ver el panel sin clave.
- **Ver las fotos de cédula siempre exige** iniciar sesión con una cuenta @monfrut.cl.
- Riesgo: cualquiera con la dirección puede ver nombres y RUT, y enviar asistencias.

**Para volver a exigir inicio de sesión:** `modoSesion: 'azure'` en `config.js`, y en Cloud Shell
`az staticwebapp appsettings set -n asismonfrut-web -g rg-contratistas-monfrut --setting-names MODO_ACCESO=cerrado`,
y volver a publicar.

## Paso 2 — Inicio de sesión

Con el **plan Gratis** no hay que registrar nada: la app usa el inicio de sesión Microsoft que
ya trae Azure (`/.auth/login/aad`). Como con ese plan cualquier cuenta Microsoft podría iniciar
sesión, la app, el panel **y el servidor** solo aceptan correos **@monfrut.cl**
(`DOMINIOS_PERMITIDOS` en la configuración de la web y `dominiosPermitidos` en `web/js/config.js`).

**Más adelante, al pasar a Estándar** (~US$9/mes): cambiar `planWeb` a `Standard` en
`infra/main.parameters.json`, registrar la app en Microsoft Entra ID (solo cuentas de este
directorio, redirección `https://<sitio>/.auth/login/aad/callback`) y agregar en
`web/staticwebapp.config.json` el bloque `auth.identityProviders.azureActiveDirectory` con el
tenant y las variables `AZURE_CLIENT_ID` / `AZURE_CLIENT_SECRET`.

## Paso 3 — Cargar los trabajadores y contratistas actuales

Exportar desde la plataforma actual un CSV con columnas `rut;nombre;contratista` y en Cloud Shell:

```bash
cd ~/asistencia-terreno/api && npm ci && cd ..
CUENTA=$(az storage account list -g rg-contratistas-monfrut --query "[0].name" -o tsv)
STORAGE_CONNECTION_STRING="$(az storage account show-connection-string -g rg-contratistas-monfrut -n $CUENTA -o tsv)" \
  node scripts/cargar_trabajadores.js trabajadores.csv
```

Se puede repetir sin duplicar: el RUT es único. Las filas con RUT inválido se informan al final.

## Paso 4 — Pasar la app de "demo" a producción

Editar **un solo archivo**, `web/js/config.js`:

```js
modoSesion: 'azure',
apiBase: '/api',
```

Al publicar versiones nuevas, subir también `CACHE_VERSION` en `web/service-worker.js`.

## Paso 5 — Publicar

```bash
npm i -g @azure/static-web-apps-cli
bash scripts/2_publicar_app.sh
```

El script se niega a publicar si `config.js` sigue en modo demo. Alternativa: GitHub con el flujo
`.github/workflows/azure-static-web-apps.yml` y el secreto `AZURE_STATIC_WEB_APPS_API_TOKEN`.

## Paso 6 — Prueba en terreno antes de usarla con todos

1. Abrir la URL en Chrome del teléfono, iniciar sesión, **Instalar app**.
2. Modo avión → cerrar y abrir la app → pasar asistencia a 2–3 personas.
3. Quitar modo avión → el aviso de pendientes debe llegar a 0.
4. Abrir el **panel web** en el computador → deben aparecer esas asistencias.
5. Dos teléfonos sin señal marcan a la misma persona → en el historial del segundo debe aparecer
   *Error: Ya registrado ese día por …*.

## Cómo se guardan los datos (Table Storage)

| Tabla | Clave | Lo que garantiza |
|---|---|---|
| `Asistencias` | fecha + trabajador | **Una sola asistencia por persona y día**, aunque dos teléfonos sincronicen a la vez |
| `TrabajadoresRut` | RUT | Un RUT = una persona. Si se ingresa en 2 teléfonos, se fusiona |
| `Trabajadores` | id | Datos actuales de cada persona |
| `Contratistas` | id | Contratistas (fusiona duplicados por RUT o nombre) |
| `Documentos` | trabajador + id | Referencia a cada foto (la imagen está en Blob privado) |

Cada asistencia guarda una **copia** del nombre y del contratista de ese momento. Los reportes de pago
deben usar esa copia; el panel web ya lo hace.

**Power BI:** se conecta directo con *Obtener datos → Azure → Azure Table Storage* (nombre de la
cuenta y clave de acceso).

## Seguridad incluida

- La API y el panel solo responden a usuarios con sesión **y correo @monfrut.cl** (lo verifica el servidor).
- El servidor vuelve a validar todo: RUT, fechas, fechas futuras, formato JPEG y huella SHA-256 de las fotos.
- Fotos en contenedor **privado**, visibles solo a través de la API con sesión; papelera de 30 días.
- Almacenamiento con 3 copias en distintas zonas (ZRS).
- Claves solo en la configuración de Azure, nunca en el código.
- El Service Worker nunca guarda en caché la API ni el inicio de sesión.

## Contenido del proyecto

```
web/            → app del teléfono (index.html) y panel web (panel.html)
  js/config.js  → ÚNICO archivo a editar para producción
api/            → servidor (Azure Functions, Node 20) + pruebas (npm test)
infra/          → definición de recursos de Azure (Bicep)
scripts/        → crear recursos, cargar trabajadores, publicar (no se ejecutan solos)
```
