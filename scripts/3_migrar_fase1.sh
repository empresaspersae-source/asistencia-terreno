#!/usr/bin/env bash
# Fase 1 — Copia los datos existentes al modelo multiempresa (todo queda en SANTA ANA).
#   bash scripts/3_migrar_fase1.sh            → SIMULACIÓN: muestra qué haría, no escribe nada.
#   bash scripts/3_migrar_fase1.sh --real     → copia de verdad (pide escribir SI).
# Nunca borra ni modifica las tablas antiguas (Trabajadores, Asistencias...). Se puede repetir sin duplicar.
set -euo pipefail
GRUPO="rg-contratistas-monfrut"
CUENTA=$(az storage account list -g "$GRUPO" --query "[0].name" -o tsv)
[ -n "$CUENTA" ] || { echo "No se encontró la cuenta de almacenamiento en $GRUPO"; exit 1; }
export STORAGE_CONNECTION_STRING=$(az storage account show-connection-string -g "$GRUPO" -n "$CUENTA" -o tsv)
[ -d api/node_modules ] || (cd api && npm ci --omit=dev --no-audit --no-fund)

MODO="simular"
if [ "${1:-}" = "--real" ]; then
  echo "Vas a COPIAR los datos al modelo nuevo en $CUENTA (las tablas antiguas no se tocan)."
  read -r -p "Escribe SI para continuar: " R
  [ "$R" = "SI" ] || { echo "Cancelado."; exit 1; }
  MODO="real"
fi
MODO="$MODO" node -e '
const { migrar } = require("./api/src/lib/migracion");
migrar({ simular: process.env.MODO !== "real" }).then(i => {
  console.log("\n" + i.resumen + "\n");
  console.log("Contratistas:", i.contratistas.total, "| a los que se asigna SANTA ANA:", i.contratistas.asignarEmpresa);
  console.log("Trabajadores antiguos:", i.personas.trabajadoresOrigen, "| fusionados:", i.personas.fusionadosOrigen,
    "| personas a crear:", i.personas.crear, "| ya existían:", i.personas.yaExistian);
  if (i.personas.rutInvalido.length) console.log("RUT inválidos (no se migran, revisar):", i.personas.rutInvalido.join(", "));
  console.log("Asistencias antiguas:", i.asistencias.origen, "| a copiar:", i.asistencias.copiar, "| ya copiadas:", i.asistencias.yaEstaban,
    "| conflictos:", i.asistencias.conflictos.length, "| ¿cuadra?:", i.asistencias.cuadra ? "SÍ" : "NO");
  for (const c of i.asistencias.conflictos) console.log("  conflicto", c.id, "-", c.motivo);
}).catch(e => { console.error("Error:", e.message); process.exit(1); });'
