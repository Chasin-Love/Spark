# Service development rules

This file supplements the [root rules](../../AGENTS.md). Before changing Agent/session/runtime or process responsibilities, read [runtime boundaries](../../docs/agents/runtime-boundaries.md) first, considering both desktop-local and phone remote control.

## Logging

Agent/session/runtime logs uniformly use [createServiceLogger(scope)](src/logger/serviceLogger.ts); choose the level by actual frequency and debugging purpose:

| Level | Use case |
| ----- | ------------------------------------------------------------------------------------------- |
| debug | High-frequency protocol details such as raw NDJSON, part.delta, tool.updated, stream chunk stats, per-tool trace |
| info | Production lifecycle events such as process start/exit, session create/close, permission results, provider ready, one-time config load |
| warn | Recoverable exceptions or degradation, such as session/close failure, single retry, known stderr warnings |
| error | Unrecoverable errors such as process crash, protocol handshake failure, auth loss |

- Logs on the same order of magnitude as message flow must use debug, so production logs do not balloon with traffic.
- debug is enabled by default only in local dev runs; the criterion comes from [nodeEnv.ts](src/runtime-tools/nodeEnv.ts); it is a no-op outside dev runs, and tests can override via logger options. Reuse this unified criterion; do not infer from the shell's NODE_ENV yourself.
- \`SPARK_ENV\` expresses only the product environment (test/production) and is not used to judge local dev form.
- RPC channels, commands, and durations are already covered by [logging middleware](../rpc/src/logging-middleware.ts); check existing records before troubleshooting to avoid duplicate high-frequency logs.
