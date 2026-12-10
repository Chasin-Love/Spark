# ZAI OAuth Environment Origin

## Background

The ZAI OAuth login entry currently uses the `/api/oauth` prefix, with the production default entry `https://chat.z.ai/api/oauth/authorize`. To support a test-environment login entry, full authorization URLs must not be scattered across multi-end code.

## Approach

- Host/service and Web/Vite only read link constants grouped by `SPARK_ENV=test|production`.
- `ZAI_<ENV>_OAUTH_ORIGIN` derives the ZAI OAuth `authorizeUrl` and `userinfoUrl`.
- `ZAI_<ENV>_BUSINESS_BASE_URL` derives the ZAI business token exchange endpoint `/api/auth/z/login`.
- Keep the existing full-URL overrides: `ZAI_OAUTH_AUTHORIZE_URL` and `ZAI_OAUTH_USERINFO_URL` take priority over origin-derived values, staying compatible with old configs.
- Keep the business token full-URL override: `ZAI_BUSINESS_LOGIN_URL` takes priority over `ZAI_BUSINESS_BASE_URL`, only for testing or endpoint path migration.
- Token exchange goes through the Spark API derived from `FORGE_<ENV>_BASE_URL`: desktop/host uses `${baseUrl}/api/v1/oauth/token`; Web defaults to requesting `/api/v1/oauth/token`, forwarded by the Vite proxy to the base url selected by `SPARK_ENV`.

## Test Environment Configuration

```env
SPARK_TEST_BASE_URL=https://forge.z.ai
ZAI_TEST_OAUTH_CLIENT_ID=client_P8X5CMWmlaRO9gyO-KSqtg
ZAI_TEST_OAUTH_ORIGIN=https://chat.z.ai
ZAI_TEST_BUSINESS_BASE_URL=https://api.z.ai
```

Local development defaults to `SPARK_ENV=test`, so `pnpm dev:web` and `pnpm dev:desktop:test` both use the test-environment login entry. Do not write `SPARK_ENV` in `.env*`; the current environment is injected by the launch script or CI.

The production environment explicitly configures the production client id in `.env.production`:

```env
SPARK_PRODUCTION_BASE_URL=https://forge.z.ai
ZAI_PRODUCTION_OAUTH_ORIGIN=https://chat.z.ai
ZAI_PRODUCTION_BUSINESS_BASE_URL=https://api.z.ai
ZAI_PRODUCTION_OAUTH_CLIENT_ID=client_P8X5CMWmlaRO9gyO-KSqtg
```
