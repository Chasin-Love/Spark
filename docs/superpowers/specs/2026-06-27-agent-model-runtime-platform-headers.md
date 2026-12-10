# Agent Model Runtime Platform Headers

## Background

Agent model requests already carry origin and request-attribution headers such as `User-Agent`, `X-Forge-App-Version`, `X-Title`, `x-request-id`,
and `x-session-id`. When the backend investigates model requests, it also needs the operating system, CPU architecture, and system version of the
machine hosting the agent runtime that initiated the request, to distinguish macOS, Windows, Linux, and runtime environments on
remote workspaces.

## Goals

- All forge-cli agent model requests carry runtime-environment headers by default:
  - `X-Platform`: `${process.platform}-${arch()}`
  - `X-Os-Category`: `macos` / `windows` / `linux`
  - `X-Os-Version`: `release()`
- The header semantics identify the agent runtime machine that actually initiates the model request. Remote SSH / WSL / Docker workspaces
  generate headers from the remote forge-cli runtime, so they record the remote environment, not the local desktop or mobile `/remote`
  client environment.
- Reuse the existing app-side header names; do not add `X-Forge-OS` / `X-Forge-Arch` / `X-Forge-OS-Version`.
- Header values must be printable ASCII only; when a safe value cannot be generated, omit the corresponding optional header so HTTP fetch
  does not fail before sending on an illegal header value.
- A same-named header explicitly configured in provider config keeps overriding the default environment header.

## Non-goals

- No changes to `@spark/protocol`; this environment information does not need to pass from app to agent.
- No change to the request-level attribution semantics of `x-request-id`, `x-forge-trace-id`, `x-session-id`, or `x-query-id`.
- Mobile `/remote` device information is not written into agent model request headers.
- No new environment variables or user-visible settings.

## Design

Runtime-environment headers are constructed in `apps/spark-cli/packages/bootstrap/src/model-config.ts` during the provider
default-header generation stage, alongside `User-Agent`, `X-Forge-App-Version`, `X-Title`, and `X-Forge-Agent`,
at the same level.

The merge order stays as-is:

1. bootstrap generates the provider default headers.
2. `target.headers` in provider config overrides the default headers.
3. The adapter merges request-level attribution headers before each `generateText` / `streamText` request is sent.

This way platform headers neither pollute session/request dynamic attribution nor bypass the user's explicit provider header
configuration.

## Coverage matrix

| Case ID | Setup | Action | Assertions | Evidence |
| --- | --- | --- | --- | --- |
| AMRPH-001 | Default provider config with no custom headers | Create AI SDK provider registry config | provider headers contain `X-Platform`, `X-Os-Category`, `X-Os-Version` | bootstrap unit test |
| AMRPH-002 | provider config explicitly sets same-named headers | Create AI SDK provider registry config | user config overrides the default platform headers | bootstrap unit test |
| AMRPH-003 | provider headers already contain platform headers | Create `generateText` request options | platform headers coexist with request-level attribution headers such as `x-request-id` and `x-session-id` | adapter options unit test |

## Verification

- Run `pnpm --dir apps/spark-cli --filter @spark/bootstrap test -- model-config`.
- Run `pnpm --dir apps/spark-cli --filter @spark/adapters test -- runner-options`.
- Run `pnpm typecheck` and `pnpm lint` as the repo requires.
