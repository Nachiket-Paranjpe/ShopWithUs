targetScope = 'subscription'

@minLength(1)
@maxLength(32)
@description('Name of the azd environment (e.g., staging or prod).')
param environmentName string

@minLength(1)
@description('Primary Azure region for all resources.')
param location string = 'centralindia'

@description('Full container image reference in ghcr.io (e.g., ghcr.io/owner/shopwithus-azure:latest).')
param containerImage string = 'mcr.microsoft.com/azuredocs/containerapps-helloworld:latest'

@description('Full frontend container image reference in ghcr.io.')
param frontendImage string = ''

@secure()
@description('32-byte hex or base64 AES-256-GCM encryption key for OAuth tokens.')
param vaultKey string

@description('Active vault key ID for rotation tracking.')
param vaultKeyId string = 'k1'

@description('Optional Zepto OAuth client ID.')
param zeptoClientId string = ''

@description('Optional Zepto OAuth redirect URI override.')
param zeptoRedirectUri string = ''

@description('Optional Swiggy Instamart OAuth client ID.')
param instamartClientId string = ''

@description('Optional Swiggy Instamart OAuth redirect URI override.')
param instamartRedirectUri string = ''

@description('Optional email OTP provider for Azure (e.g. brevo or resend).')
param emailProvider string = ''

@description('Optional email OTP API key.')
@secure()
param emailApiKey string = ''

@description('Optional verified sender address for email OTP.')
param emailFrom string = ''

var abbrs = {
  resourceGroup: 'rg-'
  containerAppEnv: 'cae-'
  containerApp: 'ca-'
  cosmosAccount: 'cosmos-'
  logAnalytics: 'log-'
  appInsights: 'appi-'
  managedIdentity: 'id-'
}

var resourceToken = toLower(uniqueString(subscription().id, environmentName, location))
var tags = {
  'azd-env-name': environmentName
  app: 'ShopWithUs'
  costProfile: 'always-free'
}

resource rg 'Microsoft.Resources/resourceGroups@2024-03-01' = {
  name: '${abbrs.resourceGroup}shopwithus-${environmentName}'
  location: location
  tags: tags
}

module identity 'modules/identity.bicep' = {
  name: 'identity'
  scope: rg
  params: {
    name: 'id-shopwithus-${environmentName}'
    location: location
    tags: tags
  }
}

module monitoring 'modules/monitoring.bicep' = {
  name: 'monitoring'
  scope: rg
  params: {
    logAnalyticsName: 'log-shopwithus-${environmentName}'
    appInsightsName: 'appi-shopwithus-${environmentName}'
    location: location
    tags: tags
  }
}

module cosmos 'modules/cosmos-db.bicep' = {
  name: 'cosmos'
  scope: rg
  params: {
    accountName: 'cosmos-shopwithus-${environmentName}'
    databaseName: 'shopwithus'
    location: location
    principalId: identity.outputs.principalId
    tags: tags
  }
}

module containerApp 'modules/container-app.bicep' = {
  name: 'container-app'
  scope: rg
  params: {
    envName: 'cae-shopwithus-${environmentName}'
    appName: 'ca-shopwithus-backend'
    location: location
    tags: tags
    identityId: identity.outputs.id
    identityClientId: identity.outputs.clientId
    logAnalyticsName: monitoring.outputs.logAnalyticsName
    logAnalyticsCustomerId: monitoring.outputs.logAnalyticsCustomerId
    appInsightsConnectionString: monitoring.outputs.appInsightsConnectionString
    containerImage: containerImage
    frontendImage: frontendImage
    frontendAppName: 'ca-shopwithus-frontend'
    cosmosEndpoint: cosmos.outputs.endpoint
    cosmosDatabase: cosmos.outputs.databaseName
    vaultKey: vaultKey
    vaultKeyId: vaultKeyId
    zeptoClientId: zeptoClientId
    zeptoRedirectUri: zeptoRedirectUri
    instamartClientId: instamartClientId
    instamartRedirectUri: instamartRedirectUri
    emailProvider: emailProvider
    emailApiKey: emailApiKey
    emailFrom: emailFrom
  }
}

module cosmosFirewall 'modules/cosmos-firewall.bicep' = {
  name: 'cosmos-firewall'
  scope: rg
  params: {
    accountName: 'cosmos-shopwithus-${environmentName}'
    location: location
    allowedIpAddresses: containerApp.outputs.outboundIpAddresses
    tags: tags
  }
}

output AZURE_LOCATION string = location
output AZURE_RESOURCE_GROUP string = rg.name
output SERVICE_WEB_URI string = containerApp.outputs.uri
output SERVICE_WEB_FQDN string = containerApp.outputs.fqdn
output SERVICE_FRONTEND_URI string = containerApp.outputs.frontendUri
output SERVICE_FRONTEND_FQDN string = containerApp.outputs.frontendFqdn
output COSMOS_ENDPOINT string = cosmos.outputs.endpoint
output COSMOS_DATABASE string = cosmos.outputs.databaseName
