# Renderer production logging policy

## Background

The Renderer layer runs inside desktop windows and Web remote-control pages, where logging calls compete with React rendering, message stream handling and the remote-control restore chain for main thread time. Historically UI logs all wrote to console and, on desktop, were forwarded to the main process for disk persistence via `window.forge.log`; as session streams, tool calls, task snapshots and remote-control sync grew, this synchronous formatting, IPC forwarding and file writing amplified the performance cost of production builds.

## Goals

- In production builds, renderer local logging is off by default.
- In production builds, UI logs are no longer forwarded to the main process for disk persistence via `window.forge.log`.
- Development builds keep the renderer console and the desktop log bridge for local troubleshooting.
- Formal monitoring chains are outside this policy's shutdown scope, such as ARMS, telemetry, crash capture, user-initiated log export, service-layer and host/main process logs.

## Environment boundary

The logging switch is keyed on the Vite build state `import.meta.env.PROD`, not `SPARK_ENV`. The reason: `SPARK_ENV=production` only means connecting to the production product environment; `dev:desktop:prod` is still a local development run state that still needs renderer logs for debugging. Only a real production build should make renderer local logging a no-op. Test or diagnostic scenarios can force renderer logging off via `globalThis.__SPARK_RENDERER_DISABLE_LOGGING__ === true`; that switch can only turn logging off additionally and cannot turn logging back on in a production build.

## Implementation constraints

- `packages/ui/src/logger.ts` is the UI layer's only logging entry; in production builds `debug` / `info` / `warn` / `error` / `trace` all return immediately, writing no console and forwarding nothing to the desktop bridge.
- Renderer-facing connection logs in `packages/client` must follow the same production build boundary, avoiding bypassing the UI logger.
- The only exception is `logger.logMemoryDiagnostics`: it is the formal monitoring outlet of [process memory local diagnostic log](../monitoring/memory-diagnostics-log.md), at most one line per 60 seconds and only on change, and production builds still persist it via the desktop bridge; on Web without a bridge it is a no-op. Other modules must not borrow it to emit business logs.
- Console debug output in the desktop and Web renderer entries is only allowed in non-production builds.
- The Web remote-control relay trace stays development-only; high-frequency message logs must not enter the production renderer.

## Verification

- Unit tests cover that development builds output and production builds do not.
- Run `pnpm typecheck`.
- Run `pnpm lint`.
