# Azure Deployment Plan (`ShopWithUs-Azure`)

- **Project:** `ShopWithUs-Azure` (`C:\Antigravity projects\ShopWithUs-Azure`)
- **Target Region:** `centralindia`
- **Recipe:** `azd` + Bicep (`infra/`) + GitHub Container Registry (`ghcr.io`)
- **Budget Target:** **\$0.00/month Always-Free**
- **Status:** `Validated`

## 1. Architecture & Free-Tier Mapping

| Component | Azure Resource | Free-Tier / Security Configuration |
| --- | --- | --- |
| **Compute & Ingress** | Azure Container Apps (`Consumption`) | `minReplicas: 0`, `maxReplicas: 5`, `0.25 vCPU / 0.5 GiB`, `Multiple` revision mode (`staging` label), HTTPS-only (`allowInsecure: false`), User-Assigned Managed Identity |
| **Container Registry** | GitHub Container Registry (`ghcr.io`) | Public/free-tier image pull (avoids paid ACR Basic) |
| **Database & Locks** | Azure Cosmos DB (`NoSQL`) | `enableFreeTier: true`, `1,000 RU/s` shared DB throughput, `disableLocalAuth: true` (Managed Identity RBAC only), `minimalTlsVersion: 'Tls12'` |
| **Secrets** | ACA Native Secrets | `quicksync-vault-key` injected as secret env var (\$0.00) |
| **Observability** | Log Analytics + Application Insights | `0.15 GB/day` ingestion cap (within 5 GB/month Always-Free grant) |

## 2. Services & Endpoints
- **`web` (`ShopWithUs` single-container Node 24 + Hono + React PWA):**
  - Port `3001`, `SERVE_STATIC=true`
  - Liveness probe: `GET /api/health`
  - Readiness probe: `GET /api/ready`
  - OAuth callback: `https://<app>.<env>.centralindia.azurecontainerapps.io/api/connections/zepto/auth/callback`

## 3. Section 7: Validation Proof
- **Azure Context:** Subscription `AiEnabledCloudService` (`ad373886-c793-4d16-bb79-72afd97ac594`), `state: Enabled`, `centralindia`.
- **Bicep Compilation (`az bicep build --file infra/main.bicep`):** Passed with 0 errors and 0 secret-output warnings.
- **Static RBAC Check:** `Cosmos DB Built-in Data Contributor` (`00000000-0000-0000-0000-000000000002`) assigned to User-Assigned Managed Identity (`identity.outputs.principalId`) with `disableLocalAuth: true`.
- **Application Build & Tests:** `npm run typecheck` (0 errors), `npm test` (57/57 passed), `npm run build` (passed).
