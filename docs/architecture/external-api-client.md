# Consolidating external API requests

## Scope

This round consolidates only external business APIs; requests go through `ApiClient` uniformly:

- OAuth provider token / userinfo / business API key links
- model provider remote config and release queries

Explicitly excluded:

- local `/api/*`
- WebSocket
- SSH
- RPC / IPC
- browser local resource reads

## Unified abstraction

The shared layer adds `packages/shared/src/api.ts`, defining three basic contracts:

- `ApiClient`: the project's single standard HTTP interface, staying `fetch-compatible`
- `ApiRequestInit`: based on `RequestInit`, adding `timeoutMs`
- `ApiError`: uniformly carries `url`, `method`, `status`, and the error message

This way repos / adapters depend only on the shared contracts, with no awareness of Node-specific implementation details.

## Default implementation

The Node/Desktop host default implementation lives in `packages/services/src/providers/api/`:

- `nodeApiClient.ts`: internally calls the Node 24 global `fetch`
- `apiJson.ts`: uniformly handles JSON reads, non-2xx errors, and parse failures
- `apiEndpoints.ts`: centrally manages external API endpoint constants

The current Node 24 global `fetch` is `undici` underneath, so:

- we get `undici`'s runtime capabilities
- the business layer does not import `undici` directly
- if `undici` advanced capabilities become necessary later, only the provider implementation layer changes

## Injection

Per the layering constraint, `ApiClient` is a cross-cutting capability injected only through `Providers`:

- `packages/services/src/node.ts` creates the default `NodeApiClient`
- the desktop host reuses the same `NodeApiClient`
- the OAuth service / model provider service consume `ApiClient` through dependency injection
- tests can substitute a mock client

Business repos / adapters no longer write bare `fetch`, and no longer expose `fetchImpl?: typeof fetch` to the business layer.

## Migrated links

- `packages/services/src/oauth/providers/*`
- `packages/services/src/model-provider/repo/*`
- `packages/services/src/model-provider/modelProviderService.ts`
- `packages/services/src/model-provider/modelProviderConnectivityHelpers.ts`

These links now access external business APIs through `ApiClient`.

## Current boundary

v1 unifies only these capabilities:

- timeout
- header merging
- request-level `x-request-id`
- JSON / text read helpers
- non-2xx error normalization

Deliberately not done now:

- retries
- interceptors
- pushing advanced connection-pool configuration up to the business layer
- non-HTTP protocol unification

## Follow-up constraints

When adding a new external business API, follow these rules:

1. business code depends only on `ApiClient`
2. endpoint constants live centrally in the provider/config layer, with no hard-coded URLs scattered in repos / services
3. request-level diagnostic IDs uniformly use `x-request-id`, generated at the `ApiClient` exit; an explicitly passed caller value is kept

This keeps the desktop / web / remote implementation boundaries stable and avoids leaking Node runtime semantics into the business layer.
