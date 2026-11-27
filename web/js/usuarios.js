// usuarios.js — Usuarios que pasan asistencia (supervisores, capataces).
import { STORES, getAll, bulkPut, getMeta, setMeta } from './db.js';

const EJEMPLO = [
  { id: 'USR-004', nombre: 'Pedro González', rol: 'Capataz' },
  { id: 'USR-005', nombre: 'María Soto', rol: 'Supervisora' },
  { id: 'USR-006', nombre: 'Luis Rojas', rol: 'Capataz' },
];

export async function sembrarUsuarios() {
  if (await getMeta('seed.usuarios')) return;
  await bulkPut(STORES.USR, EJEMPLO.map(u => ({ ...u, activo: true })));
  await setMeta('seed.usuarios', true);
}

export async function listarUsuarios() {
  const l = await getAll(STORES.USR);
  return l.filter(u => u.activo !== false).sort((a, b) => a.nombre.localeCompare(b.nombre, 'es'));
}

export async function guardarUsuariosDescargados(lista) {
  await bulkPut(STORES.USR, lista);
}
