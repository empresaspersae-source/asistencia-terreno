// Infraestructura de la app de asistencia en terreno.
// Solo usa servicios YA ACTIVADOS en la suscripción MONFRUT CHILE: Microsoft.Web y Microsoft.Storage.
// Se despliega DENTRO del grupo de recursos existente:
//   az deployment group create -g rg-contratistas-monfrut -f infra/main.bicep -p infra/main.parameters.json
targetScope = 'resourceGroup'

@description('Prefijo corto para nombrar los recursos (solo minúsculas y números).')
param prefijo string = 'asismonfrut'

@description('Región del almacenamiento (datos y fotos). Conviene la misma de la web para menor latencia.')
param ubicacionDatos string = 'eastus2'

@description('Región de Static Web Apps (solo algunas regiones lo soportan).')
@allowed([ 'eastus2', 'centralus', 'westus2', 'westeurope', 'eastasia' ])
param ubicacionWeb string = 'eastus2'

@description('Plan de Static Web Apps. Standard permite restringir el inicio de sesión a las cuentas Microsoft de la empresa.')
@allowed([ 'Free', 'Standard' ])
param planWeb string = 'Free'

@description('abierto = sin claves (solo ver fotos de cédula exige sesión). cerrado = todo exige cuenta @monfrut.cl.')
@allowed([ 'abierto', 'cerrado' ])
param modoAcceso string = 'abierto'

@description('ID de aplicación (cliente) del registro en Microsoft Entra ID. Vacío si aún no se crea.')
param entraClientId string = ''

@secure()
@description('Secreto del registro en Microsoft Entra ID.')
param entraClientSecret string = ''

@description('Correos @monfrut.cl con rol ADMIN (separados por coma). Pueden ver "Todas las empresas" y ejecutar la migración.')
param adminEmails string = 'alvaro.perez@monfrut.cl'

var sufijo = uniqueString(resourceGroup().id)
var nombreStorage = take('${prefijo}st${sufijo}', 24)
var nombreWeb = '${prefijo}-web'
var contenedorDocs = 'documentos-trabajadores'
// Fase 1 (multiempresa) agrega Empresas, Usuarios, Personas, HistorialPersona, AsistenciasV2 y AsistenciaPersona.
// Las tablas antiguas se mantienen: la migración solo COPIA, nunca borra.
var tablas = [ 'Contratistas', 'Trabajadores', 'TrabajadoresRut', 'Asistencias', 'Documentos', 'Empresas', 'Usuarios', 'Personas', 'HistorialPersona', 'AsistenciasV2', 'AsistenciaPersona', 'Auditoria', 'Dispositivos', 'AsistenciasRapidas', 'QrCelulares' ]

resource storage 'Microsoft.Storage/storageAccounts@2023-05-01' = {
  name: nombreStorage
  location: ubicacionDatos
  sku: { name: 'Standard_ZRS' }   // 3 copias en distintas zonas de la región
  kind: 'StorageV2'
  properties: {
    allowBlobPublicAccess: false    // las fotos de cédula NUNCA públicas
    minimumTlsVersion: 'TLS1_2'
    supportsHttpsTrafficOnly: true
  }
}

resource blobService 'Microsoft.Storage/storageAccounts/blobServices@2023-05-01' = {
  parent: storage
  name: 'default'
  properties: {
    deleteRetentionPolicy: { enabled: true, days: 30 }        // papelera de 30 días para fotos
    containerDeleteRetentionPolicy: { enabled: true, days: 30 }
  }
}

resource contenedor 'Microsoft.Storage/storageAccounts/blobServices/containers@2023-05-01' = {
  parent: blobService
  name: contenedorDocs
  properties: { publicAccess: 'None' }
}

resource tableService 'Microsoft.Storage/storageAccounts/tableServices@2023-05-01' = {
  parent: storage
  name: 'default'
}

resource tablasDatos 'Microsoft.Storage/storageAccounts/tableServices/tables@2023-05-01' = [for t in tablas: {
  parent: tableService
  name: t
}]

resource web 'Microsoft.Web/staticSites@2023-12-01' = {
  name: nombreWeb
  location: ubicacionWeb
  sku: { name: planWeb, tier: planWeb }
  properties: {
    allowConfigFileUpdates: true
    stagingEnvironmentPolicy: 'Enabled'
  }
}

resource webSettings 'Microsoft.Web/staticSites/config@2023-12-01' = {
  parent: web
  name: 'appsettings'
  properties: {
    STORAGE_CONNECTION_STRING: 'DefaultEndpointsProtocol=https;AccountName=${storage.name};AccountKey=${storage.listKeys().keys[0].value};EndpointSuffix=${environment().suffixes.storage}'
    BLOB_CONTAINER: contenedorDocs
    ROLES_PERMITIDOS: ''
    DOMINIOS_PERMITIDOS: 'monfrut.cl'
    MODO_ACCESO: modoAcceso
    ADMIN_EMAILS: adminEmails
    AZURE_CLIENT_ID: entraClientId
    AZURE_CLIENT_SECRET: entraClientSecret
  }
}

output urlWeb string = 'https://${web.properties.defaultHostname}'
output urlPanel string = 'https://${web.properties.defaultHostname}/panel.html'
output nombreWeb string = web.name
output cuentaStorage string = storage.name
