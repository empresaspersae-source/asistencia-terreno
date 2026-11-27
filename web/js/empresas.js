// empresas.js — Empresas (multiempresa) y empresa activa del teléfono.
// La lista viene de la tabla Empresas del servidor; sin conexión se usa la última guardada.
import { STORES, getAll, bulkPut, getMeta, setMeta, EMPRESA_POR_DEFECTO } from './db.js';

export const INICIALES = [
  { id: 'SANTA_ANA', nombre: 'Santa Ana', color: '#1f8a4c', orden: 1, activa: true },
  { id: 'BONATERRA', nombre: 'Bonaterra', color: '#1f5fc4', orden: 2, activa: true },
];

export { EMPRESA_POR_DEFECTO };

export async function listarEmpresas() {
  let l = await getAll(STORES.EMP);
  if (!l.length) { await bulkPut(STORES.EMP, INICIALES); l = INICIALES; }
  return l.filter(e => e.activa !== false).sort((a, b) => (a.orden ?? 99) - (b.orden ?? 99));
}

export async function guardarEmpresasDescargadas(lista) {
  if (Array.isArray(lista) && lista.length) await bulkPut(STORES.EMP, lista);
}

/** Empresa activa del teléfono (null si nunca se ha elegido). */
export async function obtenerEmpresaActiva() {
  return (await getMeta('empresaActiva')) || null;
}

export async function fijarEmpresaActiva(id) {
  await setMeta('empresaActiva', id);
}

/** Empresas de un registro; los anteriores a la Fase 1 son de SANTA ANA. */
export function empresasDe(x) {
  return Array.isArray(x?.empresas) && x.empresas.length ? x.empresas : [EMPRESA_POR_DEFECTO];
}

export const habilitadoEn = (x, empresaId) => empresasDe(x).includes(empresaId);

/** Color de texto legible sobre el color de la empresa. */
export function colorTexto(hex) {
  const n = parseInt(String(hex).replace('#', ''), 16);
  const r = (n >> 16) & 255, g = (n >> 8) & 255, b = n & 255;
  return (0.299 * r + 0.587 * g + 0.114 * b) / 255 > 0.6 ? '#111' : '#fff';
}
