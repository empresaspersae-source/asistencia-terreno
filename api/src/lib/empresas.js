// empresas.js — Empresas configurables (tabla Empresas). Agregar una tercera empresa = agregar una fila.
const { NOMBRES, tabla, listar, insertarSiNoExiste } = require('./tablas');

const EMPRESA_POR_DEFECTO = 'SANTA_ANA'; // los registros anteriores a la Fase 1 pertenecen a SANTA ANA

const INICIALES = [
  { id: 'SANTA_ANA', nombre: 'Santa Ana', color: '#1f8a4c', orden: 1 },
  { id: 'BONATERRA', nombre: 'Bonaterra', color: '#1f5fc4', orden: 2 },
];

let cache = null, cacheHasta = 0;

/** Empresas activas, ordenadas. Crea las iniciales si la tabla está vacía. */
async function listarEmpresas({ incluirInactivas = false } = {}) {
  if (!cache || Date.now() > cacheHasta) {
    const t = await tabla(NOMBRES.EMP);
    let l = await listar(t);
    if (!l.length) {
      for (const e of INICIALES) {
        await insertarSiNoExiste(t, { partitionKey: 'EMPRESA', rowKey: e.id, nombre: e.nombre, color: e.color, orden: e.orden, activa: true });
      }
      l = await listar(t);
    }
    cache = l.map(e => ({ id: e.rowKey, nombre: e.nombre, color: e.color, orden: e.orden ?? 99, activa: e.activa !== false }))
      .sort((a, b) => a.orden - b.orden);
    cacheHasta = Date.now() + 60000;
  }
  return incluirInactivas ? cache : cache.filter(e => e.activa);
}

async function empresaExiste(id) {
  return (await listarEmpresas()).some(e => e.id === id);
}

/** "SANTA_ANA|BONATERRA" <-> ['SANTA_ANA','BONATERRA'] */
const aLista = (s) => String(s || '').split('|').map(x => x.trim()).filter(Boolean);
const aTexto = (l) => [...new Set(l)].sort().join('|');

function _limpiarCache() { cache = null; }

module.exports = { EMPRESA_POR_DEFECTO, INICIALES, listarEmpresas, empresaExiste, aLista, aTexto, _limpiarCache };
