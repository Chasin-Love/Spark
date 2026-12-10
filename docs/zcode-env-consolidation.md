# SPARK_ENV environment consolidation

## Background

Historically the desktop app used `SPARK_ENV`, `SPARK_API_ENV`, and
`SPARK_DESKTOP_BUILD_ENV*` together to express the build flavor, API environment, and release-artifact environment, making it easy for test
artifacts to accidentally carry development behavior, and hard to judge CI defaults.

## Goals

`SPARK_ENV` is the single product environment variable, with only these enum values:

- `test`: test environment, using test API / OAuth endpoints, allowed to show test-only menus.
- `production`: production environment, using production API / OAuth endpoints, hiding test-only menus.

Local development is not a product environment. When the generic builder does not set `SPARK_ENV` explicitly, it runs as `test` by default;
the desktop default startup and the remote initialization entry explicitly choose production, per the rules below. Local debugging capability
is decided by the run shape, e.g. whether Electron is packaged, Vite dev mode, or a dedicated debug switch.

## Configuration rules

`.env*` files only hold configuration such as links and public OAuth client ids, never the current product environment selection.
Link configuration is grouped by environment prefix, avoiding host, Vite, and business code declaring the same URL repeatedly:

- `SPARK_TEST_BASE_URL`
- `SPARK_PRODUCTION_BASE_URL`
- `ZAI_TEST_OAUTH_ORIGIN`
- `ZAI_PRODUCTION_OAUTH_ORIGIN`
- `ZAI_TEST_BUSINESS_BASE_URL`
- `ZAI_PRODUCTION_BUSINESS_BASE_URL`
- `ZAI_TEST_OAUTH_CLIENT_ID`
- `ZAI_PRODUCTION_OAUTH_CLIENT_ID`

The build config picks the links by `SPARK_ENV` and injects the public `VITE_*` values into the renderer.
The Spark API, remote-control links, and zcode-plan OpenAI/Anthropic
entries in renderer, host/service, and agent all derive from the endpoint resolver in `@spark/shared`; business code must not hand-write
the zcode-plan URLs of `zcode.z.ai` / `zcode.z.ai` again.

## Endpoint resolver

`packages/shared/src/zcodeEndpoint.ts` is the single source of truth for product-environment domains. Runtime callers must pass the
current `env` explicitly into the resolver, and must not read the compile-time global `SPARK_ENV` inside a service/provider.

Default domain matrix:

| product environment | Spark API | ZAI OAuth | ZAI Business API | BigModel API |
| --- | --- | --- | --- | --- |
| `test` | `https://zcode.z.ai` | `https://chat.z.ai` | `https://api.z.ai` | `https://bigmodel.cn` |
| `production` | `https://zcode.z.ai` | `https://chat.z.ai` | `https://api.z.ai` | `https://bigmodel.cn` |

Override priority:

1. Full-URL overrides first, e.g. `ZAI_OAUTH_AUTHORIZE_URL`, `BIGMODEL_OAUTH_AUTHORIZE_URL`.
2. Environment-unprefixed origin/base overrides next, e.g. `SPARK_BASE_URL`, `ZAI_OAUTH_ORIGIN`, `ZAI_BUSINESS_BASE_URL`, `BIGMODEL_API_BASE_URL`.
3. Environment-scoped overrides after that, e.g. `SPARK_TEST_BASE_URL`, `ZAI_PRODUCTION_OAUTH_ORIGIN`, `BIGMODEL_TEST_API_BASE_URL`.
4. Finally, the shared resolver's built-in default domains.

`.env.development` only holds the test-environment link constants commonly used in local development; it does not itself select a product environment.
Desktop startup scripts inject `SPARK_ENV` explicitly per the chosen command; the default `pnpm dev:desktop` currently points at the production environment,
and the test environment must use `pnpm dev:desktop:test` explicitly.

## Startup and CI

- `pnpm dev:desktop` defaults to the same as `pnpm dev:desktop:prod`.
- `pnpm dev:desktop:test` explicitly injects `SPARK_ENV=test`.
- `pnpm dev:desktop:prod` explicitly injects `SPARK_ENV=production`.
- `pnpm bootstrap:with-remote` injects, when `SPARK_ENV` is unset or blank, into all build child processes
  `production`; explicit `test|production` is kept, and illegal values are rejected before any initialization action.
  Test-environment artifacts should pair with `pnpm dev:desktop:test`; see [Bootstrap commands](bootstrap.md).
- CI defaults to `production` when `SPARK_ENV` is not passed.
- CI only accepts `SPARK_ENV=test|production` and no longer reads
  `SPARK_DESKTOP_BUILD_ENV*` or `SPARK_API_ENV`.
- `SPARK_ENV=test` only allows building, collecting, and uploading test artifacts; `publish-release.sh`
  rejects test-environment calls to the production release API.

## Installer naming

Production installers keep the original filenames, e.g. `ZCode-3.0.0-mac-x64.dmg`.
Test installers append `_TEST` after the architecture, e.g. `ZCode-3.0.0-mac-x64_TEST.dmg`.
The same rule applies to macOS, Windows, and Linux artifacts, preventing test and production packages from being confused during download, upload, or manual acceptance.
Build-artifact Feishu notifications show a "test environment/production environment" marker; release publish notifications are only for production releases.
