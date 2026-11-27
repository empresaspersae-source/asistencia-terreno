// migracion.js — Fase 0 → Fase 1. COPIA (no mueve ni borra) los datos existentes a SANTA ANA.
//   Contratistas      → se les agrega empresas = SANTA_ANA (si no tienen)
//   Trabajadores      → Personas (por RUT). Los ids anteriores quedan en idsLegacy.
//   Asistencias       → AsistenciasV2 + AsistenciaPersona, conservando el UUID de cada asistencia.
// Es idempotente: se puede ejecutar varias veces sin duplicar. Con simular=true no escribe nada.
const { auditar } = require('./auditoria');
const { NOMBRES, tabla, leer, listar } = require('./tablas');
const { normalizarRut, rutClave } = require('./validar');
const { EMPRESA_POR_DEFECTO, listarEmpresas, aLista } = require('./empresas');
const { pkMes, rkDia, guardarUna } = require('./asistencias');

async function migrar({ simular = true, empresa = EMPRESA_POR_DEFECTO } = {}) {
  await listarEmpresas(); // crea SANTA_ANA y BONATERRA si faltan
  const informe = {
    simulacion: simular, empresaDestino: empresa,
    contratistas: { total: 0, asignarEmpresa: 0 },
    personas: { trabajadoresOrigen: 0, fusionadosOrigen: 0, crear: 0, yaExistian: 0, rutInvalido: [] },
    asistencias: { origen: 0, copiar: 0, yaEstaban: 0, conflictos: [] },
  };

  // 1) Contratistas
  const tC = await tabla(NOMBRES.CONT);
  for (const c of await listar(tC)) {
    informe.contratistas.total++;
    if (!c.empresas) {
      informe.contratistas.asignarEmpresa++;
      if (!simular) await tC.updateEntity({ partitionKey: 'C', rowKey: c.rowKey, empresas: empresa }, 'Merge');
    }
  }

  // 2) Trabajadores → Personas
  const tT = await tabla(NOMBRES.TRAB), tP = await tabla(NOMBRES.PER);
  const trabajadores = await listar(tT);
  const idAPersona = new Map(); // id viejo → rutK
  const porRut = new Map();
  for (const w of trabajadores) {
    informe.personas.trabajadoresOrigen++;
    if (w.fusionadoConId) informe.personas.fusionadosOrigen++;
    const rut = normalizarRut(w.rut);
    if (!rut) { informe.personas.rutInvalido.push(w.rowKey); continue; }
    const k = rutClave(rut);
    idAPersona.set(w.rowKey, k);
    if (!porRut.has(k)) porRut.set(k, []);
    porRut.get(k).push(w);
  }
  for (const [k, grupo] of porRut) {
    const principal = grupo.find(w => !w.fusionadoConId) || grupo[0];
    const ids = grupo.map(w => w.rowKey);
    const actual = await leer(tP, 'P', k);
    if (actual) {
      informe.personas.yaExistian++;
      if (!simular) {
        const set = new Set([...aLista(actual.idsLegacy), ...ids]);
        const emp = new Set([...aLista(actual.empresas), empresa]);
        await tP.updateEntity({ partitionKey: 'P', rowKey: k, idsLegacy: [...set].join('|'), empresas: [...emp].sort().join('|') }, 'Merge');
      }
      continue;
    }
    informe.personas.crear++;
    if (!simular) {
      await tP.upsertEntity({
        partitionKey: 'P', rowKey: k, rut: normalizarRut(principal.rut), nombre: principal.nombre,
        nombres: principal.nombres || '', apellidos: principal.apellidos || '', contratistaId: principal.contratistaId || '',
        empresas: empresa, estado: principal.activo === false ? 'INACTIVO' : 'ACTIVO', motivoEstado: '',
        idPrincipal: principal.rowKey, idsLegacy: ids.join('|'), origen: principal.origen || 'PLATAFORMA',
        creadoPorId: principal.creadoPorId || '', creadoPorNombre: principal.creadoPorNombre || '', creadoEn: principal.creadoEn || '',
        actualizadoEn: principal.actualizadoEn || new Date().toISOString(), migradoDesde: 'Trabajadores',
      }, 'Replace');
    }
  }

  // 3) Asistencias → AsistenciasV2
  const tA = await tabla(NOMBRES.ASIS), tA2 = await tabla(NOMBRES.ASIS2);
  for (const a of await listar(tA)) {
    informe.asistencias.origen++;
    const rut = normalizarRut(a.rut);
    if (!rut) { informe.asistencias.conflictos.push({ id: a.asistenciaId, motivo: 'RUT inválido' }); continue; }
    const k = rutClave(rut);
    const ent = {
      partitionKey: pkMes(empresa, a.fecha), rowKey: rkDia(a.fecha, k),
      asistenciaId: a.asistenciaId, empresaId: empresa, empresaNombre: '', rut, rutK: k,
      trabajadorId: a.trabajadorIdOrigen || a.trabajadorId, nombre: a.nombre,
      contratistaId: a.contratistaId || '', contratista: a.contratista || '',
      fecha: a.fecha, hora: a.hora, timestampLocal: a.timestampLocal, timestampUtc: a.timestampUtc,
      estado: a.estado || 'PRESENTE', metodo: 'MANUAL', validacion: 'VALIDADA',
      registradoPorId: a.registradoPorId, registradoPorNombre: a.registradoPorNombre, registradoPorEmail: a.registradoPorEmail || '',
      enviadoPorId: a.enviadoPorId || '', dispositivoId: a.dispositivoId || '', creadoSinConexion: !!a.creadoSinConexion,
      anulada: false, recibidoEnUtc: a.recibidoEnUtc || new Date().toISOString(), migradoDesde: 'Asistencias',
    };
    const ya = await leer(tA2, ent.partitionKey, ent.rowKey);
    if (ya) {
      if (ya.asistenciaId === ent.asistenciaId) informe.asistencias.yaEstaban++;
      else informe.asistencias.conflictos.push({ id: ent.asistenciaId, motivo: `Ya existe otra asistencia de ${rut} el ${a.fecha} en ${empresa}` });
      continue;
    }
    informe.asistencias.copiar++;
    if (!simular) await guardarUna(ent);
  }

  informe.asistencias.cuadra = informe.asistencias.origen === informe.asistencias.copiar + informe.asistencias.yaEstaban + informe.asistencias.conflictos.length;
  informe.resumen = simular
    ? `Simulación: se crearían ${informe.personas.crear} personas y se copiarían ${informe.asistencias.copiar} asistencias a ${empresa}. No se escribió nada.`
    : `Listo: ${informe.personas.crear} personas creadas y ${informe.asistencias.copiar} asistencias copiadas a ${empresa}. Las tablas antiguas quedan intactas.`;
  if (!simular) await auditar({ tipo: 'MIGRACION', usuario: { id: 'migracion', nombre: 'Migración Fase 1', conSesion: false }, empresaId: empresa,
    entidad: 'SISTEMA', resumen: informe.resumen, despues: { personas: informe.personas.crear, asistencias: informe.asistencias.copiar } });
  return informe;
}

module.exports = { migrar };
