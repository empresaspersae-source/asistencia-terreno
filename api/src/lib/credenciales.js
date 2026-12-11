// credenciales.js — Credencial personal con QR para registrar la asistencia en la bajada del bus.
//
//   Personas:     credencial (código de 8 caracteres), credencialVersion, credencialEmitidaEn
//   Credenciales: PK 'K'  RK = código → rutK. La clave hace imposible repetir un código; una credencial
//                 reemplazada (perdida o dañada) queda marcada como revocada, con motivo, quién y cuándo.
//
// El QR impreso lleva solo "ASIS:<código>" (ni RUT ni nombre). El teléfono lo reconoce SIN SEÑAL porque el
// código viaja con la lista de personas que ya descarga. Reemitir cambia el código: la credencial anterior deja de
// servir en cuanto los teléfonos actualizan la lista (al tener señal).
const crypto = require('node:crypto');
const { NOMBRES, tabla, leer, insertarSiNoExiste } = require('./tablas');
const { texto } = require('./validar');
const { empresaExiste, aLista } = require('./empresas');
const { auditar, quien } = require('./auditoria');

// Crockford base32: sin I, L, O ni U (no se confunden al leer el código impreso). 32 símbolos → 40 bits en 8 caracteres.
const ALFABETO = '0123456789ABCDEFGHJKMNPQRSTVWXYZ';
const CODIGO = /^[0-9A-HJKMNP-TV-Z]{8}$/;
const RUTK = /^[0-9]{1,9}[0-9K]$/;
const MAX_LOTE = 1000;
const PARALELO = 8;

function nuevoCodigo() {
  const b = crypto.randomBytes(8);
  let s = '';
  for (let i = 0; i < 8; i++) s += ALFABETO[b[i] & 31]; // 256 es múltiplo de 32: sin sesgo
  return s;
}

/** Ejecuta fn sobre cada elemento con un máximo de `n` a la vez (lotes grandes sin pasar el tiempo límite). */
async function enParalelo(lista, n, fn) {
  const out = new Array(lista.length);
  let i = 0;
  await Promise.all(Array.from({ length: Math.min(n, lista.length) }, async () => {
    while (i < lista.length) { const k = i++; out[k] = await fn(lista[k], k); }
  }));
  return out;
}

/**
 * Emite (o devuelve la ya emitida) la credencial de cada persona.
 * @param {{ empresaId, ruts: string[], reemitir?: boolean, motivo?: string }} datos  reemitir = credencial perdida o dañada
 * @returns {{ credenciales: [{rutK, credencial, version, nueva}], errores: [{rutK, motivo}] }}
 */
async function emitirCredenciales({ empresaId, ruts, reemitir = false, motivo = '' } = {}, perfil, { contexto } = {}) {
  if (!(await empresaExiste(empresaId || ''))) return { status: 400, motivo: 'Empresa no válida' };
  if (perfil.rol !== 'ADMIN' && !perfil.empresas.includes(empresaId)) return { status: 403, motivo: 'Sin acceso a esa empresa' };
  if (!Array.isArray(ruts) || !ruts.length) return { status: 400, motivo: 'Elige al menos una persona' };
  if (ruts.length > MAX_LOTE) return { status: 400, motivo: `Máximo ${MAX_LOTE} personas por vez` };
  const m = texto(motivo || '', 300);
  if (reemitir && !m) return { status: 400, motivo: 'Indica por qué se reemite (ej: la perdió)' };

  const tP = await tabla(NOMBRES.PER), tK = await tabla(NOMBRES.CRED);
  const por = quien(perfil), ahora = new Date().toISOString();
  const credenciales = [], errores = [], nuevas = [], eventos = [];
  const unicos = [...new Set(ruts.map(r => String(r || '').toUpperCase()))];

  await enParalelo(unicos, PARALELO, async (rutK) => {
    if (!RUTK.test(rutK)) { errores.push({ rutK, motivo: 'RUT inválido' }); return; }
    let p = await leer(tP, 'P', rutK);
    if (!p) { errores.push({ rutK, motivo: 'La persona no existe' }); return; }
    if (p.estado === 'FUSIONADA') { errores.push({ rutK, motivo: `Ficha fusionada con ${p.fusionadaEn}: usa la principal` }); return; }
    if (perfil.rol !== 'ADMIN' && !aLista(p.empresas).includes(empresaId)) { errores.push({ rutK, motivo: 'No está habilitada en esta empresa' }); return; }
    if (p.credencial && !reemitir) { credenciales.push({ rutK, credencial: p.credencial, version: p.credencialVersion || 1, nueva: false }); return; }

    for (let intento = 0; intento < 3; intento++) {
      let codigo = null;
      for (let k = 0; k < 5 && !codigo; k++) {
        const c = nuevoCodigo();
        if (await insertarSiNoExiste(tK, { partitionKey: 'K', rowKey: c, rutK, emitidaEn: ahora, emitidaPorId: por.id, emitidaPorNombre: por.nombre,
          version: (p.credencialVersion || 0) + 1, revocada: false })) codigo = c;
      }
      if (!codigo) throw new Error('No se pudo generar un código único');
      const anterior = p.credencial || '';
      try {
        await tP.updateEntity({ partitionKey: 'P', rowKey: rutK, credencial: codigo, credencialVersion: (p.credencialVersion || 0) + 1,
          credencialEmitidaEn: ahora }, 'Merge', { etag: p.etag });
      } catch (e) {
        if (e.statusCode !== 412) throw e;
        // Otra persona del panel la emitió al mismo tiempo: este código queda sin uso y se respeta el vigente
        await tK.updateEntity({ partitionKey: 'K', rowKey: codigo, revocada: true, revocadaEn: ahora, motivoRevocacion: 'Emitida a la vez en otro equipo' }, 'Merge').catch(() => {});
        p = await leer(tP, 'P', rutK);
        if (p?.credencial && !reemitir) { credenciales.push({ rutK, credencial: p.credencial, version: p.credencialVersion || 1, nueva: false }); return; }
        continue;
      }
      if (anterior) {
        await tK.updateEntity({ partitionKey: 'K', rowKey: anterior, revocada: true, revocadaEn: ahora, revocadaPorNombre: por.nombre, motivoRevocacion: m || 'Reemitida' }, 'Merge')
          .catch(e => { if (e.statusCode !== 404) throw e; });
      }
      const version = (p.credencialVersion || 0) + 1;
      credenciales.push({ rutK, credencial: codigo, version, nueva: true });
      if (anterior) {
        eventos.push({ tipo: 'CREDENCIAL_REEMITIDA', usuario: por, empresaId, entidad: 'PERSONA', entidadId: rutK, rut: rutK, origen: 'panel',
          resumen: `Credencial de ${p.nombre} (${p.rut}) reemitida (versión ${version}): la anterior ya no sirve. Motivo: ${m}`,
          antes: { version: version - 1 }, despues: { version, motivo: m } });
      } else nuevas.push(`${p.nombre} (${p.rut})`);
      return;
    }
    errores.push({ rutK, motivo: 'Cambió mientras se emitía; vuelve a intentarlo' });
  });

  if (nuevas.length) {
    eventos.push({ tipo: 'CREDENCIALES_EMITIDAS', usuario: por, empresaId, entidad: 'PERSONA', origen: 'panel',
      resumen: `${nuevas.length} ${nuevas.length === 1 ? 'credencial nueva' : 'credenciales nuevas'}: ${nuevas.slice(0, 20).join(', ')}${nuevas.length > 20 ? ` y ${nuevas.length - 20} más` : ''}`,
      despues: { cantidad: nuevas.length } });
  }
  await auditar(eventos, contexto);
  return { credenciales, errores };
}

module.exports = { emitirCredenciales, nuevoCodigo, CODIGO, ALFABETO };
