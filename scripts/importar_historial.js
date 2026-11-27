// importar_historial.js — Carga en Azure lo que generó convertir_excel.py (contratistas, personas y asistencia
// del sistema anterior). SIMULA por defecto: muestra qué haría sin escribir nada. Con --real, escribe.
//
//   node scripts/importar_historial.js datos/importacion.json.gz            → simulación
//   node scripts/importar_historial.js datos/importacion.json.gz --real     → carga real
//
// Reglas:
//   - Nunca borra ni modifica asistencias existentes. Si una persona ya tiene marca ese día en esa empresa
//     (por ejemplo, hecha con la app nueva), se deja la que estaba y la importada se informa como conflicto.
//   - Contratistas: se reconocen por RUT o por nombre; si el existente no tiene RUT, se le completa.
//   - Personas: las que ya existen solo suman la empresa; no se pisa nombre, contratista ni estado.
//   - Se puede repetir con una exportación más nueva: solo agrega lo que falta (ID deterministas).
const fs = require('node:fs');
const zlib = require('node:zlib');
const path = require('node:path');
const API = path.join(__dirname, '..', 'api', 'src', 'lib');
const { NOMBRES, tabla, listar, odata, asegurarTablas } = require(path.join(API, 'tablas'));
const { recibirPersonas } = require(path.join(API, 'personas'));
const { recibirContratistas } = require(path.join(API, 'contratistas'));
const { validarAsistencia, entidad, guardarUna, pkMes } = require(path.join(API, 'asistencias'));
const { empresaExiste, aLista, aTexto } = require(path.join(API, 'empresas'));
const { auditar } = require(path.join(API, 'auditoria'));

const archivo = process.argv[2];
const real = process.argv.includes('--real');
if (!process.env.STORAGE_CONNECTION_STRING || !archivo) {
  console.error('Uso: STORAGE_CONNECTION_STRING=... node scripts/importar_historial.js datos/importacion.json.gz [--real]');
  process.exit(1);
}
const ANTIGUO = '2000-01-01T00:00:00.000Z'; // fecha antigua: nunca gana sobre un cambio hecho en terreno o en el panel
const ADMIN = { usuario: { id: 'importacion', email: 'importacion' }, nombre: 'Importación sistema anterior', rol: 'ADMIN', empresas: [], conSesion: true };
const norm = (s) => String(s || '').normalize('NFD').replace(/[̀-ͯ]/g, '').toLowerCase().replace(/\s+/g, ' ').trim();
const progreso = (txt) => process.stdout.write(`\r  ${txt}                    `);

async function enParalelo(lista, n, fn) {
  let i = 0;
  await Promise.all(Array.from({ length: n }, async () => { while (i < lista.length) { const k = i++; await fn(lista[k], k); } }));
}

(async () => {
  const datos = JSON.parse(zlib.gunzipSync(fs.readFileSync(archivo)).toString('utf8'));
  const empresa = datos.empresa;
  if (typeof asegurarTablas === 'function') await asegurarTablas();
  if (!(await empresaExiste(empresa))) throw new Error(`La empresa ${empresa} no existe`);
  console.log(`${real ? 'CARGA REAL' : 'SIMULACIÓN (no escribe nada)'} — ${datos.archivo}, generado ${datos.generado}`);
  console.log(`Empresa: ${empresa} · ${datos.contratistas.length} contratistas · ${datos.personas.length} personas · ${datos.asistencias.length} marcas\n`);

  /* ---------- 1. Contratistas ---------- */
  const tC = await tabla(NOMBRES.CONT);
  const existentes = (await listar(tC)).filter(c => !c.fusionadoConId);
  const idFinal = new Map();
  const nuevosC = [], completarRut = [], habilitar = [];
  for (const c of datos.contratistas) {
    const ex = existentes.find(x => x.rowKey === c.id) || (c.rut && existentes.find(x => x.rut === c.rut)) || existentes.find(x => norm(x.nombre) === norm(c.nombre));
    if (!ex) { nuevosC.push(c); idFinal.set(c.id, c.id); continue; }
    idFinal.set(c.id, ex.rowKey);
    if (c.rut && !ex.rut) completarRut.push({ ex, rut: c.rut });
    if (!aLista(ex.empresas || 'SANTA_ANA').includes(empresa)) habilitar.push(ex);
  }
  console.log(`Contratistas: ${nuevosC.length} nuevos · ${datos.contratistas.length - nuevosC.length} ya existían (${completarRut.length} se les completa el RUT, ${habilitar.length} se habilitan en ${empresa})`);
  if (real) {
    for (let i = 0; i < nuevosC.length; i += 100) {
      const r = await recibirContratistas(nuevosC.slice(i, i + 100).map(c => ({ id: c.id, nombre: c.nombre, rut: c.rut || undefined,
        empresas: [empresa], origen: 'PLATAFORMA', activo: true, actualizadoEn: ANTIGUO })), ADMIN, { auditar: false });
      if (r.rechazados.length) console.log('\n  Contratistas rechazados:', r.rechazados.map(x => `${x.id}: ${x.motivo}`).join('; '));
    }
    for (const { ex, rut } of completarRut) await tC.updateEntity({ partitionKey: 'C', rowKey: ex.rowKey, rut }, 'Merge');
    for (const ex of habilitar) await tC.updateEntity({ partitionKey: 'C', rowKey: ex.rowKey, empresas: aTexto([...aLista(ex.empresas || 'SANTA_ANA'), empresa]) }, 'Merge');
  }

  /* ---------- 2. Personas ---------- */
  const yaP = new Set((await listar(await tabla(NOMBRES.PER), odata`PartitionKey eq ${'P'}`, ['RowKey'])).map(p => p.rowKey));
  const rk = (p) => p.id.slice(2);
  const nuevasP = datos.personas.filter(p => !yaP.has(rk(p))).length;
  console.log(`Personas: ${nuevasP} nuevas · ${datos.personas.length - nuevasP} ya existían (solo se les suma ${empresa})`);
  // Fecha de alta = su primera asistencia en el sistema anterior (no la fecha de hoy)
  const primera = new Map();
  for (const a of datos.asistencias) if (!primera.has(a.rutK)) primera.set(a.rutK, a.timestamp);
  if (real) {
    let rech = [];
    const L = []; for (let i = 0; i < datos.personas.length; i += 25) L.push(i); await enParalelo(L, 24, async (i) => {
      const lote = datos.personas.slice(i, i + 25).map(p => ({ id: p.id, rut: p.rut, nombre: p.nombre, contratistaId: idFinal.get(p.contratistaId) || '',
        empresas: [empresa], origen: 'PLATAFORMA', activo: true, actualizadoEn: ANTIGUO,
        creadoEn: primera.has(rk(p)) ? new Date(primera.get(rk(p))).toISOString() : ANTIGUO, creadoPorNombre: 'Sistema anterior' }));
      rech = rech.concat((await recibirPersonas(lote, ADMIN, { auditar: false })).rechazados); // la importación queda como 1 evento
      progreso(`personas ${Math.min(i + 25, datos.personas.length)}/${datos.personas.length}`);
    });
    console.log(rech.length ? `\n  ${rech.length} personas rechazadas: ${rech.slice(0, 10).map(x => `${x.id}: ${x.motivo}`).join('; ')}` : '');
  }

  /* ---------- 3. Asistencias ---------- */
  const meses = [...new Set(datos.asistencias.map(a => a.fecha.slice(0, 7)))];
  const tA = await tabla(NOMBRES.ASIS2);
  const existentesA = new Map();
  for (const m of meses) {
    for (const e of await listar(tA, odata`PartitionKey eq ${pkMes(empresa, m + '-01')}`, ['RowKey', 'asistenciaId', 'registradoPorNombre'])) existentesA.set(e.rowKey.split('_ANULADA_')[0], e); // una anulada cuenta como existente: no se vuelve a cargar
    progreso(`leyendo lo ya cargado: ${m}`);
  }
  const porCargar = [], yaEstaban = [], conflictos = [];
  for (const a of datos.asistencias) {
    const ya = existentesA.get(`${a.fecha}_${a.rutK}`);
    if (!ya) porCargar.push(a);
    else if (ya.asistenciaId === a.id) yaEstaban.push(a);
    else conflictos.push({ a, ya });
  }
  console.log(`\nAsistencias: ${porCargar.length} por cargar · ${yaEstaban.length} ya estaban cargadas · ${conflictos.length} conflictos (la persona ya tenía marca ese día: se deja la existente)`);
  for (const { a, ya } of conflictos.slice(0, 10)) console.log(`  conflicto ${a.fecha} ${a.rut} ${a.nombre}: ya marcado por ${ya.registradoPorNombre}`);
  let ok = 0, rech = [];
  if (real) {
    const inicio = Date.now();
    await enParalelo(porCargar, 48, async (a) => {
      const reg = {
        id: a.id, trabajadorId: a.id && `P-${a.rutK}`, rut: a.rut, nombre: a.nombre, contratistaId: idFinal.get(a.contratistaId) || '',
        contratista: a.contratista, empresaId: empresa, fecha: a.fecha, hora: a.hora, timestamp: a.timestamp,
        timestampUTC: new Date(a.timestamp).toISOString(), estado: 'PRESENTE', metodo: 'IMPORTADO',
        registradoPorId: 'SISTEMA-ANTERIOR', registradoPorNombre: 'Sistema anterior', registradoPorEmail: '',
        dispositivoId: 'SISTEMA-ANTERIOR', creadoSinConexion: false, idAnterior: a.origenId,
      };
      const inval = validarAsistencia(reg);
      if (inval) { rech.push({ a, motivo: inval }); return; }
      const r = await guardarUna(entidad(reg, empresa, 'importacion'));
      if (r?.duplicado) rech.push({ a, motivo: r.duplicado }); else ok++;
      if ((ok + rech.length) % 250 === 0) {
        const n = ok + rech.length, s = (Date.now() - inicio) / 1000;
        progreso(`asistencias ${n}/${porCargar.length} (${Math.round(n / s)} por segundo)`);
      }
    });
    console.log(`\nListo: ${ok} asistencias cargadas${rech.length ? `, ${rech.length} rechazadas` : ''}.`);
    await auditar({ tipo: 'IMPORTACION', usuario: { id: 'importacion', nombre: 'Importación sistema anterior', conSesion: false }, empresaId: empresa, entidad: 'SISTEMA',
      resumen: `${datos.archivo}: ${nuevosC.length} contratistas nuevos, ${nuevasP} personas nuevas, ${ok} asistencias cargadas, ${conflictos.length} conflictos, ${rech.length} rechazadas`,
      despues: { archivo: datos.archivo, generado: datos.generado, contratistas: nuevosC.length, personas: nuevasP, asistencias: ok, conflictos: conflictos.length, rechazadas: rech.length } });
    for (const r of rech.slice(0, 15)) console.log(`  rechazada ${r.a.fecha} ${r.a.rut}: ${r.motivo}`);
  } else {
    console.log('\nNada se escribió. Para cargar de verdad, repite el comando agregando --real.');
  }
})().catch(e => { console.error('\nError:', e.message); process.exit(1); });
