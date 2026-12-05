# Intranet Machine Host

## Background

Intranet dependency downloads, intranet probing, SEA SMB upload hints and release notifications all need to reference the same intranet machine. In the past each script wrote its own default IP, easy to miss when the machine moved.

## Rules

- Unified environment variable: `INTRANET_MACHINE_HOST`
- Default: `10.0.0.100`
- The host value means the machine address only, without protocol, port or path
- Callers needing a full URL keep building it with their own protocol, port and path
- The full deps mirror URL can still be overridden with `SPARK_DEPS_BASE_URL`; that variable overrides the complete deps base URL and does not replace `INTRANET_MACHINE_HOST`

## Coverage

- `packages/shared/src/intranetDefaults.ts`: intranet probe default host and probe URL
- `scripts/intranetDefaults.mjs`: script-side deps base URL default host
- `scripts/download-glm.sh`: Shell download script default host
- Release notification scripts: build intranet artifact URLs or remote send addresses from the same host

## Usage Example

```bash
INTRANET_MACHINE_HOST=192.0.2.10 pnpm bundle:desktop
```
