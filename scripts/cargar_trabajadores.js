// Carga inicial de contratistas y personas desde un CSV exportado de la plataforma actual (Fase 1: multiempresa).
// Formato (separador ; o ,), con encabezado:  rut;nombre;contratista;empresa
//   - "contratista" y "empresa" son opcionales.
//   - empresa: SANTA_ANA, BONATERRA o el nombre ("Santa Ana", "Bonaterra"). Si falta, se usa SANTA_ANA.
//     Varias empresas en la misma celda se separan con "|" (ej: SANTA_ANA|BONATERRA).
// Uso en Cloud Shell:
//   cd api && npm ci && cd ..
//   STORAGE_CONNECTION_STRING="$(az storage account show-connection-string -g rg-contratistas-monfrut -n <cuenta> -o tsv)" \
//     node scripts/cargar_trabajadores.js trabajadores.csv
// Es seguro repetirlo: el RUT es único (una persona = una fila en Personas) y los contratistas se reconocen por nombre.
// Por defecto NO pisa cambios hechos en terreno (nombre, contratista): solo crea personas nuevas y suma empresas.
// Con --actualizar, el CSV gana sobre los datos existentes.
const fs = require('node:fs');
const crypto = require('node:crypto');
const { normalizarRut, rutClave } = require('../api/src/lib/validar');
const { recibirPersonas } = require('../api/src/lib/personas');
const { recibirContratistas } = require('../api/src/lib/contratistas');
const { listarEmpresas, EMPRESA_POR_DEFECTO } = require('../api/src/lib/empresas');
const { NOMBRES, tabla, listar, asegurarTablas } = require('../api/src/lib/tablas');

const archivo = process.argv[2];
const actualizar = process.argv.includes('--actualizar');
if (!process.env.STORAGE_CONNECTION_STRING || !archivo) {
  console.error('Uso: STORAGE_CONNECTION_STRING=... node scripts/cargar_trabajadores.js archivo.csv [--actualizar]');
  process.exit(1);
}
const norm = (s) => String(s || '').normalize('NFD').replace(/[̀-ͯ]/g, '').toLowerCase().replace(/\s+/g, ' ').trim();
const ADMIN = { usuario: { id: 'carga-csv', nombre: 'Carga CSV' }, rol: 'ADMIN', empresas: [], conSesion: true };
const LOTE = 100;

(async () => {
  if (typeof asegurarTablas === 'function') await asegurarTablas();
  const empresas = await listarEmpresas();
  const porNombre = new Map();
  for (const e of empresas) { porNombre.set(norm(e.id), e.id); porNombre.set(norm(e.nombre), e.id); porNombre.set(norm(e.id.replace(/_/g, ' ')), e.id); }

  const texto = fs.readFileSync(archivo, 'utf8').replace(/^﻿/, '');
  const lineas = texto.split(/\r?\n/).filter(l => l.trim());
  const sep = lineas[0].includes(';') ? ';' : ',';
  const enc = lineas[0].split(sep).map(h => norm(h.replace(/^"|"$/g, '')));
  const iRut = enc.indexOf('rut'), iNom = enc.indexOf('nombre');
  const iCon = enc.findIndex(h => h.startsWith('contratista')), iEmp = enc.findIndex(h => h.startsWith('empresa'));
  if (iRut < 0 || iNom < 0) { console.error('El CSV debe tener columnas "rut" y "nombre" (opcionales: "contratista", "empresa").'); process.exit(1); }

  // Contratistas existentes (por nombre) para no crear duplicados
  const conts = new Map();
  for (const c of await listar(await tabla(NOMBRES.CONT))) if (!c.fusionadoConId) conts.set(norm(c.nombre), c.rowKey);

  const invalidos = [], contNuevos = new Map(), personas = new Map();
  const ahora = new Date().toISOString();
  for (const [n, l] of lineas.slice(1).entries()) {
    const col = l.split(sep).map(x => x.trim().replace(/^"|"$/g, ''));
    const rut = normalizarRut(col[iRut]), nombre = col[iNom];
    if (!rut || !nombre) { invalidos.push(`${n + 2} (RUT o nombre)`); continue; }
    const emps = iEmp >= 0 && col[iEmp] ? col[iEmp].split('|').map(x => porNombre.get(norm(x))) : [EMPRESA_POR_DEFECTO];
    if (emps.some(x => !x)) { invalidos.push(`${n + 2} (empresa "${col[iEmp]}" no existe)`); continue; }

    let contratistaId = '';
    const contNom = iCon >= 0 ? col[iCon] : '';
    if (contNom) {
      contratistaId = conts.get(norm(contNom));
      if (!contratistaId) {
        // id estable por nombre: repetir la carga no crea contratistas nuevos
        contratistaId = 'CONT-' + crypto.createHash('sha1').update(norm(contNom)).digest('hex').slice(0, 12);
        conts.set(norm(contNom), contratistaId);
      }
      if (!contNuevos.has(contratistaId)) contNuevos.set(contratistaId, { id: contratistaId, nombre: contNom, empresas: new Set() });
      emps.forEach(e => contNuevos.get(contratistaId).empresas.add(e));
    }
    const k = rutClave(rut);
    const previa = personas.get(k);
    personas.set(k, {
      id: `P-${k}`, rut, nombre, contratistaId, origen: 'PLATAFORMA', activo: true,
      empresas: [...new Set([...(previa?.empresas || []), ...emps])],
      // Sin --actualizar la fecha es antigua: nunca gana sobre un cambio hecho en terreno
      actualizadoEn: actualizar ? ahora : '2000-01-01T00:00:00.000Z',
    });
  }

  const listaC = [...contNuevos.values()].map(c => ({ id: c.id, nombre: c.nombre, empresas: [...c.empresas], origen: 'PLATAFORMA', actualizadoEn: actualizar ? ahora : '2000-01-01T00:00:00.000Z' }));
  let rechC = [];
  for (let i = 0; i < listaC.length; i += LOTE) rechC = rechC.concat((await recibirContratistas(listaC.slice(i, i + LOTE), ADMIN)).rechazados);

  const listaP = [...personas.values()];
  let ok = 0, rechP = [];
  for (let i = 0; i < listaP.length; i += LOTE) {
    const r = await recibirPersonas(listaP.slice(i, i + LOTE), ADMIN);
    ok += r.aceptados.length; rechP = rechP.concat(r.rechazados);
    process.stdout.write(`\r  personas procesadas: ${Math.min(i + LOTE, listaP.length)}/${listaP.length}`);
  }
  console.log(`\nListo: ${ok} personas cargadas o actualizadas, ${listaC.length} contratistas revisados.`);
  if (rechC.length) console.log('Contratistas rechazados:', rechC.map(r => `${r.id}: ${r.motivo}`).join('; '));
  if (rechP.length) console.log('Personas rechazadas:', rechP.map(r => `${r.id}: ${r.motivo}`).join('; '));
  if (invalidos.length) console.log(`Filas con problemas (revisar): ${invalidos.join(', ')}`);
})().catch(e => { console.error('Error:', e.message); process.exit(1); });
