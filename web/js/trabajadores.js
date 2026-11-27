// trabajadores.js — Datos maestros de trabajadores.
// Modificar un trabajador NUNCA modifica asistencias ya registradas:
// cada asistencia guarda una copia (snapshot) de los datos al momento de marcar.
import { STORES, getAll, get, put, bulkPut, getMeta, setMeta, insertarTrabajadorUnico, eliminar } from './db.js';
import { formatearRut, compactar, validarRut, nombrePropio, generarUUID } from './utils.js';

// Datos de ejemplo: 520 trabajadores para probar con volumen real.
const NOMBRES = ['Juan', 'Rosa', 'Carlos', 'Ana', 'Jorge', 'Camila', 'Héctor', 'Valentina', 'Manuel', 'Fernanda',
  'Raúl', 'Daniela', 'Luis', 'María', 'José', 'Carolina', 'Pedro', 'Javiera', 'Francisco', 'Constanza', 'Miguel',
  'Paula', 'Cristián', 'Gabriela', 'Sergio', 'Claudia', 'Patricio', 'Marcela', 'Rodrigo', 'Andrea', 'Víctor', 'Nicole',
  'Pablo', 'Catalina', 'Eduardo', 'Francisca', 'Matías', 'Isidora', 'Óscar', 'Lorena'];
const APELLIDOS = ['Pérez', 'González', 'Muñoz', 'Rojas', 'Díaz', 'Soto', 'Contreras', 'Silva', 'Martínez', 'Sepúlveda',
  'Morales', 'Rodríguez', 'López', 'Fuentes', 'Hernández', 'Torres', 'Araya', 'Flores', 'Espinoza', 'Valenzuela',
  'Castillo', 'Tapia', 'Reyes', 'Gutiérrez', 'Castro', 'Pizarro', 'Álvarez', 'Vásquez', 'Sánchez', 'Fernández',
  'Ramírez', 'Carrasco', 'Gómez', 'Cortés', 'Herrera', 'Núñez', 'Jara', 'Vergara', 'Rivera', 'Figueroa', 'Bravo', 'Olivares'];
const CONTRATISTAS = ['CONT-001', 'CONT-002', 'CONT-003', 'CONT-004', 'CONT-005', 'CONT-006'];

function generarEjemplo(cantidad = 520) {
  let semilla = 7;
  const azar = () => (semilla = (semilla * 16807) % 2147483647) / 2147483647;
  const usados = new Set();
  const lista = [{ num: 12345678, nombre: 'Juan Pérez González', contratistaId: 'CONT-003' }];
  usados.add(12345678);
  while (lista.length < cantidad) {
    const num = 8000000 + Math.floor(azar() * 17000000);
    if (usados.has(num)) continue;
    usados.add(num);
    const n = NOMBRES[Math.floor(azar() * NOMBRES.length)];
    const a1 = APELLIDOS[Math.floor(azar() * APELLIDOS.length)];
    const a2 = APELLIDOS[Math.floor(azar() * APELLIDOS.length)];
    lista.push({ num, nombre: `${n} ${a1} ${a2}`, contratistaId: CONTRATISTAS[Math.floor(azar() * CONTRATISTAS.length)] });
  }
  return lista;
}

export async function sembrarTrabajadores() {
  if (await getMeta('seed.trabajadores.v2')) return;
  const ahora = new Date().toISOString();
  const items = generarEjemplo().map((t, i) => ({
    id: `TRAB-${String(i + 1).padStart(5, '0')}`,
    rut: formatearRut(t.num),
    rutCompacto: compactar(formatearRut(t.num)),
    nombre: t.nombre,
    contratistaId: t.contratistaId,
    // Ejemplo: según su contratista, la persona está en SANTA ANA, en BONATERRA o en ambas
    empresas: ({ 'CONT-004': ['BONATERRA'], 'CONT-005': ['BONATERRA'], 'CONT-006': ['SANTA_ANA', 'BONATERRA'] })[t.contratistaId] || ['SANTA_ANA'],
    activo: true,
    origen: 'PLATAFORMA',
    syncStatus: 'SYNCED',   // descargado desde la base central
    actualizadoEn: ahora,
  }));
  await bulkPut(STORES.TRAB, items);
  await setMeta('seed.trabajadores.v2', true);
}

export async function listarTrabajadores() {
  const l = await getAll(STORES.TRAB);
  return l.sort((a, b) => a.nombre.localeCompare(b.nombre, 'es'));
}

export async function actualizarTrabajador(id, cambios) {
  const actual = await get(STORES.TRAB, id);
  if (!actual) throw new Error('Trabajador no encontrado.');
  // El cambio queda pendiente de enviarse a la base central
  const nuevo = { ...actual, ...cambios, id: actual.id, syncStatus: 'PENDING', actualizadoEn: new Date().toISOString() };
  await put(STORES.TRAB, nuevo);
  return nuevo;
}

/**
 * Agrega una persona nueva desde terreno (funciona sin conexión).
 * Su id es un UUID generado en el dispositivo: la base central debe guardarlo tal cual,
 * así las asistencias que se marquen antes de sincronizar quedan correctamente enlazadas.
 */
export async function crearTrabajador({ rut, nombres, apellidos, contratistaId, empresas }, usuario, documentos = []) {
  const v = validarRut(rut);
  if (!v.ok) return { ok: false, campo: 'rut', error: v.error };
  const nom = nombrePropio(nombres), ape = nombrePropio(apellidos);
  if (nom.length < 2) return { ok: false, campo: 'nombres', error: 'Escribe al menos un nombre.' };
  if (ape.length < 2) return { ok: false, campo: 'apellidos', error: 'Escribe al menos un apellido.' };
  if (!contratistaId) return { ok: false, campo: 'contratista', error: 'Elige el contratista.' };
  if (!usuario) return { ok: false, error: 'No hay sesión iniciada.' };
  if (!Array.isArray(empresas) || !empresas.length) return { ok: false, campo: 'empresas', error: 'Elige al menos una empresa.' };

  const ahora = new Date().toISOString();
  const trabajador = {
    // Id derivado del RUT: la misma persona ingresada en dos teléfonos tiene el MISMO id
    id: `P-${v.compacto.toUpperCase()}`,
    empresas: [...new Set(empresas)],
    rut: v.formateado,
    rutCompacto: v.compacto,
    nombres: nom,
    apellidos: ape,
    nombre: `${nom} ${ape}`,
    contratistaId,
    activo: true,
    origen: 'TERRENO',
    creadoPorId: usuario.id,
    creadoPorNombre: usuario.nombre,
    creadoEn: ahora,
    actualizadoEn: ahora,
    syncStatus: 'PENDING',
  };
  const r = await insertarTrabajadorUnico(trabajador, documentos); // persona + fotos en una sola operación
  return r.ok ? { ok: true, trabajador } : { ok: false, campo: 'rut', existente: r.existente, error: 'Este RUT ya está registrado.' };
}

/**
 * Guarda la lista descargada desde la base central.
 * No pisa trabajadores con cambios locales aún no enviados (PENDING).
 */
export async function guardarTrabajadoresDescargados(lista) {
  const todos = await getAll(STORES.TRAB);
  const locales = new Map(todos.map(t => [t.id, t]));
  const aGuardar = lista
    .filter(t => locales.get(t.id)?.syncStatus !== 'PENDING')
    .map(t => ({ ...t, rutCompacto: compactar(t.rut), syncStatus: 'SYNCED' }));
  await bulkPut(STORES.TRAB, aGuardar);
  // La misma persona guardada con otro id (de antes de la Fase 1): se deja solo la del servidor,
  // salvo que tenga cambios sin enviar. Las asistencias NO se tocan (guardan su propia copia y el RUT).
  const idPorRut = new Map(lista.map(t => [compactar(t.rut), t.id]));
  for (const t of todos) {
    const id = idPorRut.get(t.rutCompacto || compactar(t.rut));
    if (id && id !== t.id && t.syncStatus !== 'PENDING' && t.syncStatus !== 'ERROR') await eliminar(STORES.TRAB, t.id);
  }
}

/** Habilita a una persona en otra empresa (queda pendiente de enviar). */
export async function habilitarEnEmpresa(id, empresaId) {
  const actual = await get(STORES.TRAB, id);
  if (!actual) throw new Error('Persona no encontrada.');
  const empresas = [...new Set([...(actual.empresas?.length ? actual.empresas : ['SANTA_ANA']), empresaId])];
  return actualizarTrabajador(id, { empresas });
}
