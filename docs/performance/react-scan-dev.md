# React Scan in desktop development

## Purpose and scope

Highlight React component renders during desktop renderer development, helping spot repeated updates while typing, switching tasks and streaming replies.
A highlight means a render happened, not automatically a performance problem; cost and update reasons are still analyzed in the Performance panel.

Only wired into the desktop main entry `index.html`. No business components, stores or protocols change, and nothing is injected into plugin sandboxes, the resource manager,
the CUA permission overlay, or Web/phone entries.

## Loading rules

- React Scan is a dev dependency of `@spark/desktop`, version-pinned, served by the local Vite server, with no CDN dependency.
- Enabled by default only under `vite serve` with a non-`production` mode.
- `SPARK_REACT_SCAN=0` disables the injection. The variable has nothing to do with `SPARK_ENV`, which picks the backend.
- Uses a plain script in head, executing before the React/React DOM modules, so no render is missed from the hook not being installed before the first mount.
- `vite build` (including non-production mode) and preview never inject the script; the production renderer carries no React Scan.
- `SPARK_REACT_SCAN` does not affect E2E build output and is not in the build cache env var fingerprint. The build config variable audit only excludes this dev switch in `vite.config.ts`; other build variables must still be registered.
- Scan manages its own toolbar and pause state; no second render counter or persistence is added in the business layer.

```text
vite serve + switch on → local Scan script → React init → app mount → render highlight
vite serve + switch off ────────────────→ React init → app mount
vite build / preview ────────────────→ React init → app mount
```

## Usage

Run `pnpm dev:desktop` as usual, and after restarting the dev server the React Scan toolbar appears.
The toolbar can pause highlighting; when timing benchmarks, turn Scan off and restart to exclude debug overhead.

Temporary off on macOS / Linux:

```sh
SPARK_REACT_SCAN=0 pnpm dev:desktop
```

Temporary off on Windows PowerShell:

```powershell
$env:SPARK_REACT_SCAN = "0"
pnpm dev:desktop
```

You can also set `SPARK_REACT_SCAN=0` in the repo root `.env.local`. Remove the variable and restart to restore the default on.

## Verification contract

| Case | Verification                                                                              |
| ---- | ----------------------------------------------------------------------------------------- |
| RS01 | The dev server injects the local script by default; a production backend does not affect the dev tool |
| RS02 | Explicit off, production mode serving and builds of any mode never inject                  |
| RS03 | Auxiliary windows and plugin sandboxes get no injection                                    |
| RS04 | In a real Electron renderer the toolbar is visible after first mount, clicking a component produces an observable render; refresh never double-mounts the toolbar |
| RS05 | A real renderer with Scan off stays interactive without Scan; build output contains no Scan script or code |

The config regression lives in `packages/desktop/test/viteRendererConfig.test.ts`.
The dev tool E2E lives at `packages/desktop/test/e2e/ui-shell/performance/manual-review/pending/react-scan-dev.test.mjs`,
using an isolated Vite fixture and real Electron, connecting no business account or model, and not entering the product replay suite.

```sh
node --test packages/desktop/test/e2e/ui-shell/performance/manual-review/pending/react-scan-dev.test.mjs
```

Reference: [React Scan Vite 接入 (React Scan Vite integration)](https://github.com/aidenybai/react-scan/blob/main/docs/installation/vite.md).
