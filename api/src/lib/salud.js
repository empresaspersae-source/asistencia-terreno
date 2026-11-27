// salud.js — Fase 3: estado de cada teléfono y uso del almacenamiento en la nube.
const { NOMBRES, tabla, listar, blobs, odata } = require('./tablas');
const { texto, idValido } = require('./validar');

/* ------------------------------------------------------------------ Teléfonos */

const num = (v, max = 1e12) => (Number.isFinite(+v) && +v >= 0 ? Math.min(+v, max) : 0);

/** Último estado que informa cada teléfono (se pisa: es una "foto" del momento, la historia está en Auditoría). */
async function reportarDispositivo(d = {}, perfil) {
  if (!idValido(d.dispositivoId) || d.dispositivoId.length > 64) return { status: 400, motivo: 'Falta el identificador del dispositivo' };
  const p = d.pendientes || {}, a = d.almacenamiento || {};
  await (await tabla(NOMBRES.DISP)).upsertEntity({
    partitionKey: 'D', rowKey: d.dispositivoId,
    usuarioNombre: texto(d.usuarioNombre || '', 200) || '', usuarioEmail: perfil?.conSesion ? (perfil.usuario.email || '') : '',
    empresaId: texto(d.empresaId || '', 40) || '', version: texto(d.version || '', 40) || '',
    pendAsistencias: num(p.asistencias, 1e6), pendPersonas: num(p.trabajadores, 1e6), pendContratistas: num(p.contratistas, 1e6),
    pendDocumentos: num(p.documentos, 1e6), errores: num(p.asistenciasConError, 1e6),
    ultimoEnvio: texto(d.ultimoEnvio || '', 40) || '', ultimoEnvioOk: texto(d.ultimoEnvioOk || '', 40) || '', ultimoMotivo: texto(d.ultimoMotivo || '', 60) || '',
    usadoBytes: num(a.usado), cuotaBytes: num(a.cuota), persistente: !!a.persistente,
    fotosLocales: num(d.fotosLocales, 1e6), fotosLocalesBytes: num(d.fotosLocalesBytes), registrosLocales: num(d.registrosLocales, 1e7),
    navegador: texto(String(d.navegador || '').slice(0, 300), 300) || '', vistoEn: new Date().toISOString(),
  }, 'Replace');
  return { ok: true };
}

async function listarDispositivos() {
  return (await listar(await tabla(NOMBRES.DISP), odata`PartitionKey eq ${'D'}`)).map(d => ({
    dispositivoId: d.rowKey, usuarioNombre: d.usuarioNombre, usuarioEmail: d.usuarioEmail, empresaId: d.empresaId, version: d.version,
    pendientes: { asistencias: d.pendAsistencias || 0, personas: d.pendPersonas || 0, contratistas: d.pendContratistas || 0, documentos: d.pendDocumentos || 0 },
    errores: d.errores || 0, ultimoEnvio: d.ultimoEnvio || null, ultimoEnvioOk: d.ultimoEnvioOk || null, ultimoMotivo: d.ultimoMotivo || null,
    almacenamiento: { usado: d.usadoBytes || 0, cuota: d.cuotaBytes || 0, persistente: !!d.persistente },
    fotosLocales: d.fotosLocales || 0, fotosLocalesBytes: d.fotosLocalesBytes || 0, registrosLocales: d.registrosLocales || 0,
    navegador: d.navegador || '', vistoEn: d.vistoEn,
  })).sort((a, b) => String(b.vistoEn).localeCompare(String(a.vistoEn)));
}

/* ------------------------------------------------------------------ Almacenamiento */

// Tamaño promedio aproximado de una fila de tabla (texto + metadatos). Las fotos se miden exacto.
const BYTES_POR_FILA = { AsistenciasV2: 1100, AsistenciaPersona: 350, Auditoria: 800, Personas: 600, HistorialPersona: 500, Documentos: 500 };
let cache = null;

/**
 * Uso del almacenamiento: fotos exactas (Blob Storage) y filas por tabla; crecimiento por mes y proyección contra
 * la cuota que defina la empresa (CUOTA_ALMACENAMIENTO_GB, por defecto 5 GB). Se recalcula cada 10 minutos.
 */
async function calcularSalud({ forzar = false } = {}) {
  if (!forzar && cache && Date.now() - cache.t < 10 * 60 * 1000) return cache.datos;
  // Fotos y documentos
  const porMesBlob = {};
  let blobsN = 0, blobsBytes = 0;
  const cont = blobs();
  if (await cont.exists()) {
    for await (const b of cont.listBlobsFlat()) {
      const t = b.properties.contentLength || 0;
      blobsN++; blobsBytes += t;
      const m = (b.properties.createdOn || b.properties.lastModified || new Date()).toISOString().slice(0, 7);
      porMesBlob[m] = (porMesBlob[m] || 0) + t;
    }
  }
  // Filas por tabla (solo se leen las claves)
  const tablas = {};
  for (const nombre of Object.values(NOMBRES)) {
    let n = 0;
    try {
      const t = await tabla(nombre);
      for await (const _ of t.listEntities({ queryOptions: { select: ['RowKey'] } })) n++; // eslint-disable-line no-unused-vars
    } catch { n = 0; }
    tablas[nombre] = { filas: n, bytesAprox: n * (BYTES_POR_FILA[nombre] || 400) };
  }
  // Asistencias por mes (según la clave de partición empresa_AAAAMM)
  const asisPorMes = {};
  for await (const e of (await tabla(NOMBRES.ASIS2)).listEntities({ queryOptions: { select: ['PartitionKey'] } })) {
    const m = String(e.partitionKey).slice(-6); const k = `${m.slice(0, 4)}-${m.slice(4)}`;
    asisPorMes[k] = (asisPorMes[k] || 0) + 1;
  }
  const tablasBytes = Object.values(tablas).reduce((s, t) => s + t.bytesAprox, 0);
  const usado = blobsBytes + tablasBytes;
  // Crecimiento: promedio de los últimos 3 meses completos (fotos reales + asistencias × tamaño aprox. con su índice y bitácora)
  const hoy = new Date();
  const meses = [1, 2, 3].map(i => { const d = new Date(Date.UTC(hoy.getUTCFullYear(), hoy.getUTCMonth() - i, 1)); return d.toISOString().slice(0, 7); });
  const porFila = BYTES_POR_FILA.AsistenciasV2 + BYTES_POR_FILA.AsistenciaPersona + BYTES_POR_FILA.Auditoria;
  const crecimiento = meses.map(m => (porMesBlob[m] || 0) + (asisPorMes[m] || 0) * porFila);
  const crecimientoMensual = crecimiento.reduce((s, x) => s + x, 0) / meses.length;
  const cuotaGB = Number(process.env.CUOTA_ALMACENAMIENTO_GB) > 0 ? Number(process.env.CUOTA_ALMACENAMIENTO_GB) : 5;
  const cuota = cuotaGB * 1024 ** 3;
  const libre = Math.max(0, cuota - usado);
  const datos = {
    calculadoEn: new Date().toISOString(),
    fotos: { cantidad: blobsN, bytes: blobsBytes, porMes: porMesBlob },
    tablas, tablasBytes, usado, cuotaGB, cuota, libre, porcentaje: cuota ? usado / cuota : 0,
    asistenciasPorMes: asisPorMes, crecimientoMensual, mesesBase: meses,
    mesesRestantes: crecimientoMensual > 0 ? Math.floor(libre / crecimientoMensual) : null,
  };
  cache = { t: Date.now(), datos };
  return datos;
}

module.exports = { reportarDispositivo, listarDispositivos, calcularSalud };
