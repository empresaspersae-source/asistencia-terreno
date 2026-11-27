#!/usr/bin/env bash
# Carga el historial del sistema anterior (personas, contratistas y asistencia) en la empresa SANTA ANA.
#   bash scripts/4_importar_historial.sh                 → SIMULACIÓN con datos/importacion.json.gz (no escribe nada)
#   bash scripts/4_importar_historial.sh --real          → carga real (pide escribir SI)
#   bash scripts/4_importar_historial.sh --excel ARCHIVO.xlsx [--real]
#        → primero convierte una exportación nueva del sistema anterior (deja la revisión en datos/revision_importacion.xlsx)
# Nunca borra ni cambia asistencias existentes. Se puede repetir: solo agrega lo que falta.
set -euo pipefail
GRUPO="rg-contratistas-monfrut"
REAL=""; EXCEL=""
while [ $# -gt 0 ]; do
  case "$1" in
    --real) REAL="--real" ;;
    --excel) EXCEL="$2"; shift ;;
  esac
  shift
done
if [ -n "$EXCEL" ]; then
  python3 -c "import openpyxl" 2>/dev/null || pip install --user --quiet openpyxl
  python3 scripts/convertir_excel.py "$EXCEL" --salida datos
fi
[ -f datos/importacion.json.gz ] || { echo "Falta datos/importacion.json.gz (usa --excel ARCHIVO.xlsx)"; exit 1; }
CUENTA=$(az storage account list -g "$GRUPO" --query "[0].name" -o tsv)
export STORAGE_CONNECTION_STRING=$(az storage account show-connection-string -g "$GRUPO" -n "$CUENTA" -o tsv)
[ -d api/node_modules ] || (cd api && npm ci --omit=dev --no-audit --no-fund)
if [ -n "$REAL" ]; then
  node scripts/importar_historial.js datos/importacion.json.gz | tr '\r' '\n' | grep -v '^\s*leyendo' | grep -v '^\s*$'
  echo
  read -r -p "¿Cargar esto de verdad en $CUENTA? Escribe SI para continuar: " R
  [ "$R" = "SI" ] || { echo "Cancelado."; exit 1; }
fi
node scripts/importar_historial.js datos/importacion.json.gz $REAL
