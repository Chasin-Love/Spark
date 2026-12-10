# Web Remote Control Relay Message Logging (Disabled)

## Purpose

Records the historical design and current shutdown policy of the remote-control relay message chain, so high-frequency message summaries stop being persisted to `~/.spark/v2/logs/web-remote-control`.

## Environments in effect

The desktop app currently does not enable relay message trace in either development or production, and no longer writes `~/.spark/v2/logs/web-remote-control/web-remote-control-relay-YYYY-MM-DD.log`.

Ordinary Web remote-control lifecycle logs are unaffected and still go to the main log `~/.spark/v2/logs/YYYY-MM-DD.log`.

## Coverage

- Desktop: `packages/desktop/src/main/web-remote-relay/webRemoteControlTransport.ts`

## Log content

The historical trace only allowed message summaries, never full payloads. If it is ever re-enabled, this file must be updated first and the log volume and sensitive information risk re-evaluated.

The historical summary fields include:

- `type`
- `pair_status` (if present)
- `role` (if present)
- `code` (if present)
- `payload` summary: `zcode_type` / `requestId` / `bridgeSessionId`
- desktop `recv` additionally carries `bytes`

## Content not logged

Relay message trace is currently not logged. Even if re-enabled in the future, output of the full `data.payload` body must remain forbidden, to avoid:

- log volume growing linearly with message flow
- sensitive information leaks (text content, paths, request parameters)
- production I/O pressure and performance jitter

## Typical log prefixes

- disabled on desktop: `[web-remote-control][relay-message]`
