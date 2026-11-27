#!/usr/bin/env bash
# Publica la app del teléfono, el panel web y la API en la Static Web App de rg-contratistas-monfrut.
# Ejecutar en Cloud Shell desde la carpeta del proyecto:  bash scripts/2_publicar_app.sh
set -euo pipefail
GRUPO="rg-contratistas-monfrut"
WEB=$(az staticwebapp list -g "$GRUPO" --query "[0].name" -o tsv)
[ -n "$WEB" ] || { echo "No se encontró la Static Web App en $GRUPO. Ejecuta primero 1_crear_recursos.sh"; exit 1; }

if grep -q "modoSesion: 'demo'" web/js/config.js || grep -q "apiBase: null" web/js/config.js; then
  echo "ATENCIÓN: web/js/config.js sigue en modo demo. Debe tener modoSesion: 'azure' y apiBase: '/api'."; exit 1
fi

echo "== Instalando dependencias de la API =="
(cd api && npm ci --omit=dev --no-audit --no-fund)

echo "== Publicando en $WEB =="
TOKEN=$(az staticwebapp secrets list -n "$WEB" -g "$GRUPO" --query "properties.apiKey" -o tsv)
npx -y @azure/static-web-apps-cli@2 deploy ./web --api-location ./api --api-language node --api-version 20 \
  --deployment-token "$TOKEN" --env production --no-use-keychain

URL=$(az staticwebapp show -n "$WEB" -g "$GRUPO" --query defaultHostname -o tsv)
echo
echo "Publicado."
echo "  App del teléfono: https://$URL"
echo "  Panel web:        https://$URL/panel.html"
