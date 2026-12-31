param envName string
param appName string
param location string
param tags object = {}
param identityId string
param identityClientId string
param logAnalyticsName string
param logAnalyticsCustomerId string
param appInsightsConnectionString string
param containerImage string
param frontendImage string
param frontendAppName string
param cosmosEndpoint string
param cosmosDatabase string
@secure()
param vaultKey string
param vaultKeyId string
param zeptoClientId string
param zeptoRedirectUri string
param instamartClientId string = ''
param instamartRedirectUri string = ''
param emailProvider string = ''
@secure()
param emailApiKey string = ''
param emailFrom string = ''

resource logAnalytics 'Microsoft.OperationalInsights/workspaces@2023-09-01' existing = {
  name: logAnalyticsName
}

resource containerAppsEnv 'Microsoft.App/managedEnvironments@2024-03-01' = {
  name: envName
  location: location
  tags: tags
  properties: {
    appLogsConfiguration: {
      destination: 'log-analytics'
      logAnalyticsConfiguration: {
        customerId: logAnalyticsCustomerId
        sharedKey: logAnalytics.listKeys().primarySharedKey
      }
    }
  }
}

var baseSecrets = [
  {
    name: 'quicksync-vault-key'
    value: vaultKey
  }
]

var emailSecret = empty(emailApiKey)
  ? []
  : [
      {
        name: 'email-api-key'
        value: emailApiKey
      }
    ]

resource containerApp 'Microsoft.App/containerApps@2024-03-01' = {
  name: appName
  location: location
  tags: union(tags, { 'azd-service-name': 'web' })
  identity: {
    type: 'UserAssigned'
    userAssignedIdentities: {
      '${identityId}': {}
    }
  }
  properties: {
    managedEnvironmentId: containerAppsEnv.id
    configuration: {
      activeRevisionsMode: 'Multiple'
      secrets: concat(baseSecrets, emailSecret)
      ingress: {
        external: false
        targetPort: 3001
        allowInsecure: false
        transport: 'http'
        corsPolicy: {
          allowedOrigins: [
            'https://shopwithus.sequoiapartners.com'
            'https://${frontendAppName}.${containerAppsEnv.properties.defaultDomain}'
          ]
          allowedMethods: [
            'GET'
            'POST'
            'PUT'
            'PATCH'
            'DELETE'
            'OPTIONS'
          ]
          allowedHeaders: [
            '*'
          ]
          allowCredentials: true
        }
      }
    }
    template: {
      containers: [
        {
          name: 'web'
          image: containerImage
          resources: {
            cpu: json('0.25')
            memory: '0.5Gi'
          }
          env: concat(
            [
              { name: 'NODE_ENV', value: 'production' }
              { name: 'PORT', value: '3001' }
              { name: 'SERVE_STATIC', value: 'false' }
              { name: 'AZURE_CLIENT_ID', value: identityClientId }
              { name: 'COSMOS_ENDPOINT', value: cosmosEndpoint }
              { name: 'COSMOS_DATABASE', value: cosmosDatabase }
              { name: 'QUICKSYNC_VAULT_KEY', secretRef: 'quicksync-vault-key' }
              { name: 'QUICKSYNC_VAULT_KEY_ID', value: vaultKeyId }
              { name: 'PUBLIC_BASE_URL', value: 'https://shopwithus.sequoiapartners.com' }
              { name: 'CORS_ORIGINS', value: 'https://shopwithus.sequoiapartners.com,https://${frontendAppName}.${containerAppsEnv.properties.defaultDomain},https://${appName}.${containerAppsEnv.properties.defaultDomain}' }
              { name: 'APPLICATIONINSIGHTS_CONNECTION_STRING', value: appInsightsConnectionString }
              { name: 'ZEPTO_CLIENT_ID', value: zeptoClientId }
              { name: 'ZEPTO_REDIRECT_URI', value: empty(zeptoRedirectUri) ? 'https://shopwithus.sequoiapartners.com/api/connections/zepto/auth/callback' : zeptoRedirectUri }
              { name: 'INSTAMART_CLIENT_ID', value: instamartClientId }
              { name: 'INSTAMART_REDIRECT_URI', value: empty(instamartRedirectUri) ? 'https://shopwithus.sequoiapartners.com/api/connections/instamart/auth/callback' : instamartRedirectUri }
            ],
            empty(emailProvider)
              ? []
              : [
                  { name: 'EMAIL_PROVIDER', value: emailProvider }
                ],
            empty(emailApiKey)
              ? []
              : [
                  { name: 'EMAIL_API_KEY', secretRef: 'email-api-key' }
                ],
            empty(emailFrom)
              ? []
              : [
                  { name: 'EMAIL_FROM', value: emailFrom }
                ]
          )
          probes: [
            {
              type: 'Liveness'
              httpGet: {
                path: '/api/health'
                port: 3001
              }
              initialDelaySeconds: 10
              periodSeconds: 30
            }
            {
              type: 'Readiness'
              httpGet: {
                path: '/api/ready'
                port: 3001
              }
              initialDelaySeconds: 5
              periodSeconds: 15
            }
          ]
        }
      ]
      scale: {
        minReplicas: 1
        maxReplicas: 5
        rules: [
          {
            name: 'http-scaling'
            http: {
              metadata: {
                concurrentRequests: '20'
              }
            }
          }
        ]
      }
    }
  }
}

resource frontendApp 'Microsoft.App/containerApps@2024-03-01' = {
  name: frontendAppName
  location: location
  tags: union(tags, { 'azd-service-name': 'frontend' })
  properties: {
    managedEnvironmentId: containerAppsEnv.id
    configuration: {
      activeRevisionsMode: 'Multiple'
      ingress: {
        external: true
        targetPort: 8080
        allowInsecure: false
        transport: 'http'
      }
    }
    template: {
      containers: [
        {
          name: 'frontend'
          image: frontendImage
          resources: {
            cpu: json('0.25')
            memory: '0.5Gi'
          }
          env: [
            { name: 'BACKEND_URL', value: 'https://${appName}.internal.${containerAppsEnv.properties.defaultDomain}' }
          ]
        }
      ]
      scale: {
        minReplicas: 1
        maxReplicas: 2
        rules: [
          {
            name: 'http-scaling'
            http: {
              metadata: {
                concurrentRequests: '20'
              }
            }
          }
        ]
      }
    }
  }
}

output fqdn string = containerApp.properties.configuration.ingress.fqdn
output uri string = 'https://${containerApp.properties.configuration.ingress.fqdn}'
output outboundIpAddresses array = containerApp.properties.outboundIpAddresses
output frontendFqdn string = frontendApp.properties.configuration.ingress.fqdn
output frontendUri string = 'https://${frontendApp.properties.configuration.ingress.fqdn}'
