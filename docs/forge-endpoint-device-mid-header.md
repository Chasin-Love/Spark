# Spark Endpoint DeviceMid Header

## Background

When the App layer calls a Spark endpoint (default `https://forge.z.ai`, or the endpoint derived from the current `SPARK_BASE_URL` / `SPARK_PRODUCTION_BASE_URL`), it needs to carry the device identity header uniformly, so the backend can align OAuth, client configs, billing, snapshot and other requests with the existing telemetry/ARMS device dimension.

## Design

- The device identity reuses the `deviceMid` in the existing telemetry state, the `deviceMid` field of `{appConfigDir}/telemetry-state.json`.
- `buildForgeSourceHeadersFromContext()` is the pure source-header assembly rule shared across App/Agent;
  the app service layer's `buildForgeSourceHeaders()` keeps reading the existing `deviceMid` and then calling that shared rule.
- It only reads a `deviceMid` that already exists and can be output as an HTTP header; on a read failure or missing field, that function does not generate a new device ID, avoiding changing the device ID lifecycle.
- In the general rule `X-Device-Mid` is "sent only when present", but the `/api/v1/forge-plan/billing/balance` server treats it as required (returning `400 code 3001 parameter error` when missing). So any runtime that issues Start Plan entitlement queries must ensure `deviceMid` is persisted before the first request, never relying on "an optional header missing still succeeds".
- Each runtime's lifecycle owner generates the device ID: Desktop main ensures it synchronously before window creation; a standalone Server (Source Server Core for SSH/WSL/Docker, the Spark Lite HTTP entry) has the shared assembly `createServerHostServices()` call `ensureTelemetryDeviceMid()` asynchronously before creating services; the old stdio entry ensures it after the handshake completes, before services are created; a standalone CLI ensures it on the first model request. All sides read and write the same `deviceMid` field of `telemetry-state.json`, mutually excluded by the same-named `telemetry-state.lock`.
- `NodeApiClient` still only injects the headers returned by `buildForgeSourceHeaders()` when the current Spark endpoint matches, keeping any same-named header the caller passed explicitly.
- The Spark CLI's provider endpoint routing config GET asynchronously reads the same telemetry state through an independent bootstrap source-header provider,
  then calls the shared assembly rule; this read never enters the model transport or the ordinary tool HTTP egress.

## Coverage

This convergence covers the Spark endpoint requests going through `NodeApiClient` in app services, including OAuth token, client configs, release latest, Start Plan billing, feedback and others, plus the provider endpoint routing config GET the Spark CLI issues independently. Other requests bypassing `NodeApiClient` directly still need handling at their own egress.

## Device identity of a remote server

A remote workspace (SSH/WSL/Docker) has only `forge-server` and Agent processes, no Desktop main. Since 3.12.0, account entitlements like Start Plan are queried by the remote itself, and the `billing/balance` server treats `X-Device-Mid` as required; if no process on the remote host has ever written `telemetry-state.json`, the request goes out without the header, is rejected as `parameter error`, and Start Plan is judged not subscribed in the remote workspace.

```text
desktop                                    remote host / standalone Server
main ──ensureDesktopDeviceMidSync──┐     Core / Lite ─> createServerHostServices ──ensureTelemetryDeviceMid──┐
                                   │     entry-stdio (old) ──ensureRemoteServerDeviceMid─────────────────────┤
                                   ├─> ~/.spark/v2/telemetry-state.json.deviceMid <─────────────────────────┤
host ──buildForgeSourceHeaders read─┘    services ──buildForgeSourceHeaders read────────────────────────────┤
                                          forge-cli ──ensureCliDeviceMid────────────────────────────────────┘
```

- The standalone Server entries (`packages/spark-server-cli/src/server-core/core.ts`, `packages/server/src/entry-http.ts`) are both assembled through `createServerHostServices()`; that function awaits `ensureTelemetryDeviceMid()` before migration and service creation, and the entry opens RPC/HTTP only after it returns, so `deviceMid` is persisted before the first Start Plan entitlement query. New standalone Server entries must reuse this assembly, never patching their own copy per entry.
- The old `packages/server/src/entry-stdio.ts` does not go through `createServerHostServices()`; it still calls `ensureRemoteServerDeviceMid()` after the handshake completes, before services are created.
- All the calls above reuse `ensureTelemetryDeviceMid()` from `@spark/services/node`, sharing the same file, field and lock with telemetry reporting and the CLI, so the server and Agent on the same host get the same `deviceMid`; an existing `deviceMid` is unchanged.
- The remote owns its own device identity; it neither borrows nor receives the desktop `deviceMid`; the identity stays stable when multiple desktops connect to the same remote.
- An ensure failure (filesystem or lock exception) only logs a warn and startup continues; requests then omit `X-Device-Mid` as before the fix, never forging a device ID.
