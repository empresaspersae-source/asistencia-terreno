#!/usr/bin/env bash
# Crea los recursos de la app de asistencia dentro de rg-contratistas-monfrut.
# Solo usa Microsoft.Web y Microsoft.Storage (ya activados en la suscripción).
# NO crea ni modifica el grupo de recursos. Ejecutar en Cloud Shell, desde la carpeta del proyecto:
#   bash scripts/1_crear_recursos.sh
set -euo pipefail
GRUPO="rg-contratistas-monfrut"

echo "== Grupo de recursos =="
az group show --name "$GRUPO" --query "{nombre:name, region:location}" -o table

echo "== Servicios necesarios en la suscripción =="
for p in Microsoft.Web Microsoft.Storage; do
  estado=$(az provider show -n $p --query registrationState -o tsv)
  echo "$p: $estado"
  [ "$estado" = "Registered" ] || { echo "Falta activar $p en la suscripción (lo hace el administrador)."; exit 1; }
done

echo "== Vista previa de cambios (todavía no se crea nada) =="
az deployment group what-if --resource-group "$GRUPO" \
  --template-file infra/main.bicep --parameters infra/main.parameters.json

read -rp "¿Crear estos recursos? (escribe SI para continuar): " OK
[ "$OK" = "SI" ] || { echo "Cancelado. No se creó nada."; exit 0; }

az deployment group create --name asistencia-terreno --resource-group "$GRUPO" \
  --template-file infra/main.bicep --parameters infra/main.parameters.json \
  --query "properties.outputs" -o json | tee scripts/salida_recursos.json
echo
echo "Listo. Guarda la urlWeb: la necesitas para el inicio de sesión (paso 2 de DESPLIEGUE_AZURE.md)."
