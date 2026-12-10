# Desktop Build-Time Optional Capabilities

## Goal

Three capabilities are enabled or disabled by build-time config, all off when unconfigured:

| Capability | Config item | Behavior when off |
| --- | --- | --- |
| ARMS RUM reporting | `SPARK_ARMS_RUM_ENDPOINT` | The main and renderer processes initialize the ARMS SDK with `enable: false` and produce no reports |
| Event reporting (data warehouse) | `SPARK_TELEMETRY_REPORT_ENDPOINT` | Telemetry events return directly before sending |
| Auto update | `SPARK_AUTO_UPDATE` (`1`, `true`, `yes` enable it) | Same shape as Preview: no update check, no download |

This way the same source can produce a build that "reports nothing and does not auto-update by default", as well as an official build with these capabilities enabled,
with no report endpoint hardcoded in the source.

## Config sources and precedence

1. Environment variables of the build process. Explicitly setting an empty string means off.
2. `config/private/build-defaults.json`. Exists only in the internal repo; the open-source export does not include it.
3. Off when neither of the above exists.

## Owner and data flow

```
Environment variables / config/private/build-defaults.json
        │ scripts/build-time-config.mjs (the single parsing entry)
        ▼
the define of desktop tsup (main, host, preload) and desktop vite (renderer)
        │ __SPARK_ARMS_RUM_ENDPOINT__ / __SPARK_TELEMETRY_REPORT_ENDPOINT__ / __SPARK_AUTO_UPDATE_ENABLED__
        ▼
@spark/shared env constants ── runtime code reads only these constants
```

- Environments without define injection (tests, other bundles) get the off values; vitest injects a fixed event-report endpoint for tests to verify the reporting chain.
- Auto update is decided at Desktop Main startup: `SPARK_PRODUCT_FLAVOR === "production" && SPARK_AUTO_UPDATE_ENABLED`.
- The Agent's OTLP telemetry follows the existing mechanism, injected by the packaging environment's `SPARK_PACKAGED_AGENT_OTEL_*`, and is out of scope here.

## Acceptance

1. When the internal repo has the private default config, the build result matches the pre-change behavior: ARMS, event reporting and auto update all enabled, addresses unchanged.
2. With neither the private default config nor environment variables, all three are off.
3. Environment variables take precedence over the private default config, and an explicit empty string disables a single capability.
4. Type checks, lint and the related unit tests pass.
