# Intranet Probe Capability (External Service Version)

## Goal

Provide an independent, reusable intranet connectivity probe capability. Whether a specific product feature uses the probe result is defined by that feature itself.

## Plan

- Start a lightweight HTTP service on the intranet machine (default `10.0.0.100:3850`, overridable via `INTRANET_MACHINE_HOST`)
- The client calls `systemService.probeIntranet(...)` to probe that service
- The service returns a fixed JSON: `{ ok: true, marker: "xxx" }`
- Client-side checks:
  - HTTP status `2xx`
  - `ok === true`
  - If `expectedMarker` is configured, `marker` must match

## Server side (independent of this repo)

The intranet probe service is not maintained with this project's code; just deploy it independently on the intranet machine.

Default probe paths:

- `GET /api/intranet/probe`
- `POST /api/intranet/probe` (compatible, identical behavior)

Optional environment variables:

- `PORT` (default `3850`)
- `SPARK_INTRANET_PROBE_PATH` (default `/api/intranet/probe`)
- `SPARK_INTRANET_PROBE_MARKER` (default `zcode-intranet`)
- `SPARK_INTRANET_PROBE_TOKEN` (optional; when configured, clients must carry `x-zcode-intranet-token`)

## Client side

Call example:

```ts
const result = await services.systemService.probeIntranet({
  targets: [
    {
      kind: "service",
      url: "http://10.0.0.100:3850/api/intranet/probe",
      expectedMarker: "zcode-intranet",
      // token: "optional",
    },
  ],
});

if (result.isIntranet) {
  // the current network can reach the target intranet service
}
```

### SSH entry display policy

The remote connection (SSH) entry in the UI always shows. Whether SSH is usable depends on the target machine, network path and credentials; the intranet probe result is not used as a product visibility gate.

## Compatibility notes

`probeIntranet` still keeps the old TCP target probe (`host + port`) for historical compatibility or a dual-track transition.
