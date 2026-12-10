# Desktop process naming

## Goal

To make desktop-related processes faster to find in both development and runtime, the app uniformly introduces the `forge-*` naming convention.

## Naming rules

- main process: `forge-main`
- renderer process:
  - main window: `forge-renderer-main`
  - remote window: `forge-renderer-remote-<host>`
  - Resource Manager: `forge-renderer-resource-manager`
- host utility process：`forge-host-<label>`
- Agent subprocess: `forge-agent-<provider>-<workspace>`

The unified string assembly logic lives in `packages/shared/src/process-names.ts`, avoiding scattered hardcoding across main / host / preload / services.

## Implementation entry points

- `process.title`
  - set by main / host / renderer preload, improving the `ps` / `pgrep` lookup experience
- `utilityProcess.fork({ serviceName })`
  - lets `app.getAppMetrics()` and the resource manager get a stable host name
- `spawn({ argv0 })`
  - gives Agent subprocesses a unified searchable entry point

## Boundary notes

- In development, the "shell executable name" in macOS Activity Monitor or the system process manager may still show as `Electron` / `Electron Helper`
- `process.title` suits lookup scenarios like `ps` / `pgrep` / the in-app resource manager; it does not guarantee every system GUI displays exactly this name
- Electron built-in subprocesses like GPU / Network Service are uniformly mapped to `forge-*` in the in-app resource manager, but system-level display is still controlled by Electron / Chromium
