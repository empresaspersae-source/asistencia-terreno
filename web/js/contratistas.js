// contratistas.js — Datos maestros de contratistas.
// Se pueden crear en terreno (sin conexión) y se envían a la base central al sincronizar.
// Cambiar o desactivar un contratista NUNCA modifica asistencias ya registradas.
import { STORES, getAll, get, put, bulkPut, getMeta, setMeta, insertarContratistaUnico } from './db.js';
import { normalizar, validarRut, generarUUID } from './utils.js';

const EJEMPLO = [
  { id: 'CONT-001', nombre: 'Agrícola Los Aromos SpA' },
  { id: 'CONT-002', nombre: 'Cosechas del Maule Ltda.' },
  { id: 'CONT-003', nombre: 'Servicios Agrícolas Pérez' },
  { id: 'CONT-004', nombre: 'Temporeros Unidos SpA' },
  { id: 'CONT-005', nombre: 'Frutícola San Clemente' },
  { id: 'CONT-006', nombre: 'Mano de Obra Curicó Ltda.' },
];

export async function sembrarContratistas() {
  if (await getMeta('seed.contratistas.v2')) return;
  const empresasEjemplo = { 'CONT-004': ['BONATERRA'], 'CONT-005': ['BONATERRA'], 'CONT-006': ['SANTA_ANA', 'BONATERRA'] };
  await bulkPut(STORES.CONT, EJEMPLO.map(c => ({
    ...c, nombreNorm: normalizar(c.nombre), activo: true, origen: 'PLATAFORMA', syncStatus: 'SYNCED',
    empresas: empresasEjemplo[c.id] || ['SANTA_ANA'],
  })));
  await setMeta('seed.contratistas.v2', true);
}

export async function listarContratistas() {
  const l = await getAll(STORES.CONT);
  return l.sort((a, b) => a.nombre.localeCompare(b.nombre, 'es'));
}

/** "servicios agricolas  soto spa" -> "Servicios Agricolas Soto SpA" (respeta siglas comunes). */
function nombreEmpresa(s) {
  const siglas = { spa: 'SpA', ltda: 'Ltda.', 'ltda.': 'Ltda.', eirl: 'EIRL', 'e.i.r.l.': 'E.I.R.L.', sa: 'S.A.', 's.a.': 'S.A.' };
  const menores = new Set(['de', 'del', 'la', 'las', 'los', 'y']);
  return String(s || '').trim().replace(/\s+/g, ' ').split(' ').map((w, i) => {
    const l = w.toLowerCase();
    if (siglas[l]) return siglas[l];
    if (i > 0 && menores.has(l)) return l;
    return w === w.toUpperCase() && w.length <= 4 && /[A-Z]/.test(w) ? w : l.charAt(0).toUpperCase() + l.slice(1);
  }).join(' ');
}

/**
 * Agrega un contratista desde terreno. El RUT de la empresa es opcional, pero si se escribe se valida.
 * Su id es un UUID: la base central debe guardarlo tal cual.
 */
export async function crearContratista({ nombre, rut, empresas }, usuario) {
  const nom = nombreEmpresa(nombre);
  if (nom.length < 3) return { ok: false, campo: 'nombre', error: 'Escribe el nombre del contratista.' };
  let rutF = null, rutC = null;
  if (String(rut || '').trim()) {
    const v = validarRut(rut);
    if (!v.ok) return { ok: false, campo: 'rut', error: v.error };
    rutF = v.formateado; rutC = v.compacto;
  }
  if (!usuario) return { ok: false, error: 'No hay sesión iniciada.' };
  if (!Array.isArray(empresas) || !empresas.length) return { ok: false, campo: 'nombre', error: 'Falta la empresa.' };
  const ahora = new Date().toISOString();
  const contratista = {
    id: generarUUID(),
    empresas: [...new Set(empresas)],
    nombre: nom,
    nombreNorm: normalizar(nom),
    ...(rutC ? { rut: rutF, rutCompacto: rutC } : {}),
    activo: true,
    origen: 'TERRENO',
    creadoPorId: usuario.id,
    creadoPorNombre: usuario.nombre,
    creadoEn: ahora,
    actualizadoEn: ahora,
    syncStatus: 'PENDING',
  };
  const r = await insertarContratistaUnico(contratista);
  if (r.ok) return { ok: true, contratista };
  // Ya existe (mismo nombre o RUT) pero en otra empresa: se habilita también en esta, sin duplicarlo
  const actuales = r.existente.empresas?.length ? r.existente.empresas : ['SANTA_ANA'];
  if (empresas.some(e => !actuales.includes(e))) {
    const habilitado = await actualizarContratista(r.existente.id, { empresas: [...new Set([...actuales, ...empresas])] });
    return { ok: true, contratista: habilitado, habilitado: true };
  }
  return { ok: false, campo: r.campo, existente: r.existente,
    error: r.campo === 'rut' ? `Ese RUT ya pertenece a «${r.existente.nombre}».` : `Ya existe un contratista llamado «${r.existente.nombre}».` };
}

export async function actualizarContratista(id, cambios) {
  const actual = await get(STORES.CONT, id);
  if (!actual) throw new Error('Contratista no encontrado.');
  const nuevo = { ...actual, ...cambios, id: actual.id, syncStatus: 'PENDING', actualizadoEn: new Date().toISOString() };
  if (cambios.nombre) { nuevo.nombre = nombreEmpresa(cambios.nombre); nuevo.nombreNorm = normalizar(nuevo.nombre); }
  await put(STORES.CONT, nuevo);
  return nuevo;
}

/** Guarda la lista descargada desde la base central sin pisar cambios locales no enviados. */
export async function guardarContratistasDescargados(lista) {
  const locales = new Map((await getAll(STORES.CONT)).map(c => [c.id, c]));
  await bulkPut(STORES.CONT, lista
    .filter(c => locales.get(c.id)?.syncStatus !== 'PENDING')
    .map(c => ({ ...c, nombreNorm: normalizar(c.nombre), syncStatus: 'SYNCED' })));
}
