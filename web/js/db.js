// db.js — Capa de base de datos local (IndexedDB). Única fuente de verdad offline.
import { compactar, normalizar } from './utils.js';

const DB_NAME = 'asistencia_terreno';
const DB_VERSION = 8; // v2: RUT y sync · v3: contratistas en terreno · v4: fotos · v5: multiempresa · v6: eventos (auditoría) · v7: asistencia rápida · v8: Modo Bus

export const STORES = {
  TRAB: 'trabajadores',
  CONT: 'contratistas',
  USR: 'usuarios',
  ASIS: 'asistencias',
  META: 'meta',
  DOCS: 'documentos',
  EMP: 'empresas',
  EVT: 'eventos', // Fase 3: inicio/cierre de sesión, cambio de empresa y errores, para la bitácora central
  RAP: 'rapidas', // asistencia rápida: foto + contratista ahora, RUT y nombre después
  BUS: 'buses',   // Modo Bus: cada llegada de bus (contratista, hora) y cuántas personas bajaron
};

// Los registros anteriores a la Fase 1 pertenecen a esta empresa
export const EMPRESA_POR_DEFECTO = 'SANTA_ANA';

// durability 'strict': el navegador confirma escritura en disco antes de completar
// (Chrome lo respeta; otros navegadores ignoran la opción sin error).
const RW_OPTS = { durability: 'strict' };

let dbPromise = null;

export function openDB() {
  if (dbPromise) return dbPromise;
  dbPromise = new Promise((resolve, reject) => {
    if (!('indexedDB' in globalThis)) {
      reject(new Error('Este navegador no soporta IndexedDB.'));
      return;
    }
    const req = indexedDB.open(DB_NAME, DB_VERSION);

    req.onupgradeneeded = (ev) => {
      const db = req.result;
      const tx = req.transaction;
      if (!db.objectStoreNames.contains(STORES.TRAB)) {
        const s = db.createObjectStore(STORES.TRAB, { keyPath: 'id' });
        s.createIndex('contratistaId', 'contratistaId');
      }
      if (!db.objectStoreNames.contains(STORES.CONT)) db.createObjectStore(STORES.CONT, { keyPath: 'id' });
      if (!db.objectStoreNames.contains(STORES.USR)) db.createObjectStore(STORES.USR, { keyPath: 'id' });
      if (!db.objectStoreNames.contains(STORES.ASIS)) {
        const s = db.createObjectStore(STORES.ASIS, { keyPath: 'id' });
        s.createIndex('fecha', 'fecha');
        s.createIndex('trabajadorId', 'trabajadorId');
        s.createIndex('syncStatus', 'syncStatus');
        // Índice ÚNICO: la propia base de datos impide 2 asistencias del mismo
        // trabajador el mismo día, incluso con doble toque o dos pestañas abiertas.
        s.createIndex('trabajador_fecha', ['trabajadorId', 'fecha'], { unique: true });
      }
      if (!db.objectStoreNames.contains(STORES.META)) db.createObjectStore(STORES.META, { keyPath: 'key' });

      // v2: trabajadores con RUT normalizado (para impedir RUT repetidos) y estado de sincronización
      const trab = tx.objectStore(STORES.TRAB);
      if (!trab.indexNames.contains('rutCompacto')) trab.createIndex('rutCompacto', 'rutCompacto');
      if (!trab.indexNames.contains('syncStatus')) trab.createIndex('syncStatus', 'syncStatus');
      if (ev.oldVersion > 0 && ev.oldVersion < 2) {
        trab.openCursor().onsuccess = (e) => {
          const c = e.target.result;
          if (!c) return;
          const v = c.value;
          v.rutCompacto = v.rutCompacto || compactar(v.rut);
          v.syncStatus = v.syncStatus || 'SYNCED';
          c.update(v);
          c.continue();
        };
      }

      // v3: contratistas con nombre/RUT normalizados (evitar repetidos) y estado de sincronización
      const cont = tx.objectStore(STORES.CONT);
      if (!cont.indexNames.contains('syncStatus')) cont.createIndex('syncStatus', 'syncStatus');
      if (!cont.indexNames.contains('nombreNorm')) cont.createIndex('nombreNorm', 'nombreNorm');
      if (!cont.indexNames.contains('rutCompacto')) cont.createIndex('rutCompacto', 'rutCompacto');
      if (ev.oldVersion > 0 && ev.oldVersion < 3) {
        cont.openCursor().onsuccess = (e) => {
          const c = e.target.result;
          if (!c) return;
          const v = c.value;
          v.nombreNorm = v.nombreNorm || normalizar(v.nombre);
          v.syncStatus = v.syncStatus || 'SYNCED';
          c.update(v);
          c.continue();
        };
      }

      // v4: fotos de documentos (la imagen se guarda como Blob dentro de IndexedDB)
      if (!db.objectStoreNames.contains(STORES.DOCS)) {
        const d = db.createObjectStore(STORES.DOCS, { keyPath: 'id' });
        d.createIndex('trabajadorId', 'trabajadorId');
        d.createIndex('syncStatus', 'syncStatus');
        d.createIndex('trabajador_tipo', ['trabajadorId', 'tipo']);
      }

      // v5: MULTIEMPRESA. Nada se borra: los registros existentes quedan en SANTA ANA.
      if (!db.objectStoreNames.contains(STORES.EMP)) db.createObjectStore(STORES.EMP, { keyPath: 'id' });
      const asis = tx.objectStore(STORES.ASIS);
      // El duplicado ahora es por empresa + RUT + día (una persona puede trabajar en las dos empresas).
      // Se elimina el índice antiguo (no los datos) y el nuevo NO es único a nivel de base para que la
      // actualización nunca falle por datos antiguos; la unicidad la garantiza insertarAsistenciaUnica.
      if (asis.indexNames.contains('trabajador_fecha')) asis.deleteIndex('trabajador_fecha');
      if (!asis.indexNames.contains('empresa_rut_fecha')) asis.createIndex('empresa_rut_fecha', ['empresaId', 'rutK', 'fecha']);
      if (!asis.indexNames.contains('rut_fecha')) asis.createIndex('rut_fecha', ['rutK', 'fecha']);
      if (!asis.indexNames.contains('empresa_fecha')) asis.createIndex('empresa_fecha', ['empresaId', 'fecha']);
      if (!db.objectStoreNames.contains(STORES.EVT)) {
        const s = db.createObjectStore(STORES.EVT, { keyPath: 'id' });
        s.createIndex('syncStatus', 'syncStatus');
      }
      // v7: asistencia rápida (sin RUT todavía). La foto viaja aparte (fotoSync) para no atrasar los datos.
      if (!db.objectStoreNames.contains(STORES.RAP)) {
        const s = db.createObjectStore(STORES.RAP, { keyPath: 'id' });
        s.createIndex('syncStatus', 'syncStatus');
        s.createIndex('fotoSync', 'fotoSync');
        s.createIndex('empresa_estado', ['empresaId', 'estado']);
        s.createIndex('empresa_fecha', ['empresaId', 'fecha']);
      }
      // v8: Modo Bus. Las marcas hechas en un bus llevan busId (campo nuevo; las anteriores no lo tienen).
      if (!db.objectStoreNames.contains(STORES.BUS)) {
        const s = db.createObjectStore(STORES.BUS, { keyPath: 'id' });
        s.createIndex('syncStatus', 'syncStatus');
        s.createIndex('empresa_fecha', ['empresaId', 'fecha']);
      }
      if (ev.oldVersion > 0 && ev.oldVersion < 5) {
        asis.openCursor().onsuccess = (e) => {
          const c = e.target.result;
          if (!c) return;
          const v = c.value;
          if (!v.empresaId || !v.rutK) {
            v.empresaId = v.empresaId || EMPRESA_POR_DEFECTO;
            v.rutK = v.rutK || compactar(v.rut);
            c.update(v); // solo se AGREGAN campos; la copia de los datos del momento no cambia
          }
          c.continue();
        };
        for (const nombre of [STORES.TRAB, STORES.CONT]) {
          tx.objectStore(nombre).openCursor().onsuccess = (e) => {
            const c = e.target.result;
            if (!c) return;
            const v = c.value;
            if (!Array.isArray(v.empresas) || !v.empresas.length) {
              v.empresas = [EMPRESA_POR_DEFECTO];
              if (nombre === STORES.TRAB) v.rutCompacto = v.rutCompacto || compactar(v.rut);
              c.update(v);
            }
            c.continue();
          };
        }
      }
    };

    req.onsuccess = () => {
      const db = req.result;
      db.onversionchange = () => { db.close(); dbPromise = null; };
      resolve(db);
    };
    req.onerror = () => { dbPromise = null; reject(req.error); };
    req.onblocked = () => console.warn('IndexedDB bloqueada por otra pestaña abierta.');
  });
  return dbPromise;
}

function reqP(r) {
  return new Promise((res, rej) => { r.onsuccess = () => res(r.result); r.onerror = () => rej(r.error); });
}

function txDone(tx) {
  return new Promise((res, rej) => {
    tx.oncomplete = () => res();
    tx.onerror = () => rej(tx.error);
    tx.onabort = () => rej(tx.error || new DOMException('Transacción abortada', 'AbortError'));
  });
}

export async function getAll(store) {
  const db = await openDB();
  return reqP(db.transaction(store).objectStore(store).getAll());
}

export async function get(store, key) {
  const db = await openDB();
  return reqP(db.transaction(store).objectStore(store).get(key));
}

export async function getAllByIndex(store, index, query) {
  const db = await openDB();
  return reqP(db.transaction(store).objectStore(store).index(index).getAll(query));
}

export async function countByIndex(store, index, query) {
  const db = await openDB();
  return reqP(db.transaction(store).objectStore(store).index(index).count(query));
}

/** Solo para datos maestros (trabajadores, contratistas, usuarios). Nunca para asistencias. */
export async function put(store, value) {
  if (store === STORES.ASIS) throw new Error('Las asistencias no se sobrescriben.');
  const db = await openDB();
  const tx = db.transaction(store, 'readwrite', RW_OPTS);
  tx.objectStore(store).put(value);
  return txDone(tx);
}

export async function bulkPut(store, items) {
  if (store === STORES.ASIS) throw new Error('Las asistencias no se sobrescriben.');
  const db = await openDB();
  const tx = db.transaction(store, 'readwrite', RW_OPTS);
  const s = tx.objectStore(store);
  items.forEach(i => s.put(i));
  return txDone(tx);
}

export async function getMeta(key) {
  const r = await get(STORES.META, key);
  return r ? r.value : undefined;
}

export async function setMeta(key, value) {
  const db = await openDB();
  const tx = db.transaction(STORES.META, 'readwrite', RW_OPTS);
  tx.objectStore(STORES.META).put({ key, value });
  return txDone(tx);
}

/**
 * Inserta una asistencia SOLO si no existe otra del mismo trabajador en la misma fecha.
 * Verificación + inserción ocurren en UNA transacción atómica.
 * Resuelve recién cuando la transacción se completó (dato guardado).
 * @returns {Promise<{ok:true, registro} | {ok:false, duplicado:true, existente}>}
 */
export async function insertarAsistenciaUnica(registro) {
  const db = await openDB();
  return new Promise((resolve, reject) => {
    // Verificación + inserción en UNA transacción: IndexedDB serializa las transacciones de escritura
    // sobre el mismo almacén, así que es imposible que dos toques (o dos pestañas) inserten el mismo día.
    const tx = db.transaction(STORES.ASIS, 'readwrite', RW_OPTS);
    const store = tx.objectStore(STORES.ASIS);
    let resultado = null;

    const consulta = store.index('empresa_rut_fecha').getAll([registro.empresaId, registro.rutK, registro.fecha]);
    consulta.onsuccess = () => {
      const vigente = (consulta.result || []).find(a => !a.anulada); // una marca anulada no impide volver a marcar
      if (vigente) {
        resultado = { ok: false, duplicado: true, existente: vigente };
        return; // no se inserta nada
      }
      const add = store.add(registro); // add() falla si el id ya existe; nunca sobrescribe
      add.onsuccess = () => { resultado = { ok: true, registro }; };
      add.onerror = (e) => {
        if (add.error && add.error.name === 'ConstraintError') {
          e.preventDefault();
          e.stopPropagation();
          resultado = { ok: false, duplicado: true, existente: null };
        }
      };
    };

    tx.oncomplete = () => resolve(resultado);
    tx.onabort = () => (resultado && !resultado.ok) ? resolve(resultado)
      : reject(tx.error || new Error('No se pudo guardar la asistencia.'));
  });
}

/**
 * Anulación hecha en la oficina: solo se AGREGAN los campos de anulación (motivo, quién, cuándo).
 * Los datos de la marca no se tocan y el registro nunca se borra.
 */
export async function marcarAsistenciaAnulada(id, { motivo = '', porNombre = '', en = '' } = {}) {
  const db = await openDB();
  return new Promise((resolve, reject) => {
    const tx = db.transaction(STORES.ASIS, 'readwrite', RW_OPTS);
    const store = tx.objectStore(STORES.ASIS);
    const g = store.get(id);
    g.onsuccess = () => {
      const r = g.result;
      if (!r || r.anulada) return;
      Object.assign(r, { anulada: true, anuladaMotivo: motivo, anuladaPorNombre: porNombre, anuladaEn: en || new Date().toISOString() });
      store.put(r);
    };
    tx.oncomplete = () => resolve();
    tx.onerror = () => reject(tx.error);
  });
}

/**
 * Único cambio permitido sobre una asistencia existente: su estado de sincronización.
 * Los datos históricos (nombre, contratista, fecha, hora, etc.) nunca se tocan.
 */
export async function actualizarEstadoSync(id, syncStatus, extra = {}, storeName = STORES.ASIS) {
  const db = await openDB();
  return new Promise((resolve, reject) => {
    const tx = db.transaction(storeName, 'readwrite', RW_OPTS);
    const store = tx.objectStore(storeName);
    const g = store.get(id);
    g.onsuccess = () => {
      const r = g.result;
      if (!r) return;
      r.syncStatus = syncStatus;
      r.syncActualizadoEn = new Date().toISOString();
      if ('syncError' in extra) r.syncError = extra.syncError;
      if ('syncAlerta' in extra) r.syncAlerta = extra.syncAlerta; // aviso del servidor (ej: presente en otra empresa)
      if (storeName === STORES.ASIS) r.sincronizado = syncStatus === 'SYNCED';
      else delete r.sincronizado;
      store.put(r);
    };
    tx.oncomplete = () => resolve();
    tx.onerror = () => reject(tx.error);
  });
}

/**
 * Crea un trabajador SOLO si su RUT no existe ya en el dispositivo (verificación atómica).
 * @returns {Promise<{ok:true, trabajador} | {ok:false, existente}>}
 */
export async function insertarTrabajadorUnico(trabajador, documentos = []) {
  const db = await openDB();
  return new Promise((resolve, reject) => {
    // Trabajador y sus fotos se guardan juntos: o queda todo, o no queda nada
    const tx = db.transaction([STORES.TRAB, STORES.DOCS], 'readwrite', RW_OPTS);
    const store = tx.objectStore(STORES.TRAB);
    let resultado = null;
    const g = store.index('rutCompacto').get(trabajador.rutCompacto);
    g.onsuccess = () => {
      if (g.result) { resultado = { ok: false, existente: g.result }; return; }
      store.add(trabajador).onsuccess = () => { resultado = { ok: true, trabajador }; };
      const docs = tx.objectStore(STORES.DOCS);
      documentos.forEach(d => docs.add({ ...d, trabajadorId: trabajador.id }));
    };
    tx.oncomplete = () => resolve(resultado);
    tx.onabort = () => reject(tx.error || new Error('No se pudo guardar el trabajador.'));
  });
}

/**
 * Crea un contratista SOLO si no existe otro con el mismo nombre o RUT (verificación atómica).
 * @returns {Promise<{ok:true, contratista} | {ok:false, existente, campo}>}
 */
export async function insertarContratistaUnico(contratista) {
  const db = await openDB();
  return new Promise((resolve, reject) => {
    const tx = db.transaction(STORES.CONT, 'readwrite', RW_OPTS);
    const store = tx.objectStore(STORES.CONT);
    let resultado = null;
    const porNombre = store.index('nombreNorm').get(contratista.nombreNorm);
    porNombre.onsuccess = () => {
      if (porNombre.result) { resultado = { ok: false, existente: porNombre.result, campo: 'nombre' }; return; }
      const seguir = () => { store.add(contratista).onsuccess = () => { resultado = { ok: true, contratista }; }; };
      if (!contratista.rutCompacto) return seguir();
      const porRut = store.index('rutCompacto').get(contratista.rutCompacto);
      porRut.onsuccess = () => {
        if (porRut.result) { resultado = { ok: false, existente: porRut.result, campo: 'rut' }; return; }
        seguir();
      };
    };
    tx.oncomplete = () => resolve(resultado);
    tx.onabort = () => reject(tx.error || new Error('No se pudo guardar el contratista.'));
  });
}

export async function insertarDocumento(doc) {
  const db = await openDB();
  const tx = db.transaction(STORES.DOCS, 'readwrite', RW_OPTS);
  tx.objectStore(STORES.DOCS).add(doc);
  return txDone(tx);
}

/** Elimina un registro. Nunca se permite sobre asistencias. */
export async function eliminar(store, key) {
  if (store === STORES.ASIS) throw new Error('Las asistencias no se eliminan.');
  const db = await openDB();
  const tx = db.transaction(store, 'readwrite', RW_OPTS);
  tx.objectStore(store).delete(key);
  return txDone(tx);
}

/** Tipos de documento por trabajador, sin leer las imágenes (rápido aunque haya miles de fotos). */
export async function resumenDocumentos() {
  const db = await openDB();
  return new Promise((resolve, reject) => {
    const mapa = new Map();
    const req = db.transaction(STORES.DOCS).objectStore(STORES.DOCS).index('trabajador_tipo').openKeyCursor();
    req.onsuccess = () => {
      const c = req.result;
      if (!c) return resolve(mapa);
      const [trabajadorId, tipo] = c.key;
      if (!mapa.has(trabajadorId)) mapa.set(trabajadorId, { total: 0, tipos: new Set() });
      const r = mapa.get(trabajadorId);
      r.total++;
      r.tipos.add(tipo);
      c.continue();
    };
    req.onerror = () => reject(req.error);
  });
}

/** Pide al navegador no borrar los datos aunque falte espacio. */
export async function solicitarAlmacenamientoPersistente() {
  try {
    if (!navigator.storage || !navigator.storage.persist) return null;
    if (await navigator.storage.persisted()) return true;
    return await navigator.storage.persist();
  } catch { return null; }
}
