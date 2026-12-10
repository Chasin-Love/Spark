# Desktop E2E Container Demo

This demo runs desktop WebdriverIO Electron E2E in a Linux container. The default case only verifies the container headless basic chain: Electron can start the main window on a virtual display and create the default workspace.

## Run

```bash
pnpm run test:e2e:container
```

By default it runs the lightweight container smoke set:

- `packages/desktop/test/e2e/infrastructure/smoke/container-boot.test.ts`
- `packages/desktop/test/e2e/infrastructure/smoke/smoke.test.ts`
- `packages/desktop/test/e2e/infrastructure/smoke/e2ecase-regression.test.ts`
- `packages/desktop/test/e2e/infrastructure/smoke/upstream-provider.test.ts`
- `packages/desktop/test/e2e/ui-shell/navigation/task-list-archive-confirmation.test.ts`

The DeepSeek provider case uses fixture replay by default, never touching the real upstream; only an explicit `E2E_PROVIDER_HTTP_MODE=capture` requires a real key.
This makes the container chain more than a boot demo: it covers the current desktop core e2e set.
After the run, test reports and performance sampling files are generated under `packages/desktop/.e2e-artifacts/<run-id>/`:

- `summary.md`: human-readable summary with case results, the Electron process sampling summary and the container resource summary
- `summary.json`: machine-readable summary
- `test-results.ndjson`: per-case results
- `perf/process-samples-*.ndjson`: CPU and memory samples of the Electron main / renderer / GPU / utility processes
- `perf/container-samples.ndjson`: Docker CPU, memory, network IO and block IO samples

To view the HTML report, start the Vite viewer first:

```bash
pnpm dev:e2e-report
```

Then open the `files.viewerUrl` from `summary.md` or `summary.json`.

The default sampling interval is 3 seconds, adjustable via `PERF_SAMPLE_INTERVAL_SECONDS=5` for container sampling. The Electron process sampling interval is controlled by `SPARK_E2E_PERF_SAMPLE_INTERVAL_MS`; to sample container and Electron curves at the same pace, run like this:

```bash
SPARK_E2E_PERF_SAMPLE_INTERVAL_MS=1000 \
PERF_SAMPLE_INTERVAL_SECONDS=1 \
pnpm run test:e2e:container
```

Electron metrics can only be collected after the WDIO Electron session is ready, so a short boot demo may have only start/end points; longer regression cases produce continuous CPU / memory trends.

## Covered specs

```bash
E2E_SPEC=./test/e2e/infrastructure/smoke/smoke.test.ts pnpm run test:e2e:container
```

## Conversation session suite

conversation session uses its own Docker verified preset. The current 38 V4 formal cases have no Docker `replay-isolated` evidence this round, so the verified set is empty; the following command exits 2 before touching the Docker daemon, clearly prompting to run single-case admission first:

```bash
pnpm run test:e2e:container:conversation
```

You can also specify the preset directly:

```bash
E2E_SPEC_PRESET=conversation-session-verified pnpm run test:e2e:container
```

The verified preset may only reference specs under `packages/desktop/test/e2e/conversation-session/` whose current code and fixtures have passed Docker admission, never `manual-review/pending`, and it does not inherit legacy suite historical results. For the admission rules see
[conversation-session-docker-automation-plan.md](./conversation-session-docker-automation-plan.md)。
A new formal spec first proves itself with a single-spec Docker replay:

```bash
E2E_SPEC=./test/e2e/conversation-session/<case>.test.ts \
  pnpm run test:e2e:container
```

After it passes, register it with the admission tool:

```bash
pnpm --filter @spark/desktop e2e:docker:admit -- \
  --spec ./test/e2e/conversation-session/<case>.test.ts \
  --verified \
  --artifact packages/desktop/.e2e-artifacts/<run-id> \
  --apply
```

`smoke.test.ts` further verifies the renderer reaches the interactive workspace main UI; if it fails, keep troubleshooting as an ordinary desktop E2E issue, never writing a workaround into the business default path.

The first run downloads the Chromedriver matching Electron and caches it in a Docker volume. The default platform is `linux/amd64` and the default cache name is `forge-desktop-e2e-driver-cache-linux-amd64`; later runs reuse the cache. To adjust:

```bash
DOCKER_PLATFORM=linux/amd64 \
DRIVER_CACHE_VOLUME=my-forge-e2e-driver-cache \
DRIVER_PREFETCH_TIMEOUT=600 \
pnpm run test:e2e:container
```

The default script runs one `docker build` every time, so new or changed e2e cases are copied into the image; Docker reuses the existing layer cache. When the image content is known unchanged and you only want to rerun the same cases, skip the build:

```bash
SKIP_IMAGE_BUILD=1 \
pnpm run test:e2e:container
```

If you added cases, changed test helpers, business source or dependency config, do not skip the build; otherwise the container still runs the old image content.

To pin the report directory:

```bash
SPARK_E2E_RUN_ID=my-regression-run \
E2E_ARTIFACT_DIR=/tmp/forge-e2e-report \
pnpm run test:e2e:container
```

The DeepSeek provider pinned regression uses fixture replay by default, needing no real key:

```bash
E2E_SPEC=./test/e2e/infrastructure/smoke/upstream-provider.test.ts \
pnpm run test:e2e:container
```

To capture real GLM highspeed streaming data, explicitly switch to capture mode and pass the key:

```bash
E2E_PROVIDER_HTTP_MODE=capture \
E2E_PROVIDER_PRESET=glmhighspeed \
GLM_HIGHSPEED_E2E_API_KEY=... \
E2E_SPEC=./test/e2e/infrastructure/smoke/upstream-provider.test.ts \
pnpm run test:e2e:container
```

## Technical boundaries

- The image is based on `node:24.14.0-bookworm`, preinstalled with the GTK, X11, font, DBus and `xvfb` dependencies Electron/Chromium needs on Linux.
- The launch script defaults to `linux/amd64`, keeping Electron, the Chrome-for-Testing Chromedriver and the system dynamic linker on one architecture; on Apple Silicon, Docker Desktop emulates the whole container.
- `packages/desktop/wdio.conf.ts` enables container parameters only with `SPARK_E2E_CONTAINER=1`, including WDIO Xvfb retries and Chromium test arguments.
- Container mode pins the WDIO Chromedriver cache to `/workspace/.cache/wdio-browser-drivers`, and the launch script reuses the cache via a Docker volume, avoiding live network downloads every round.
- This demo does not verify the phone `/remote` `web-remote-replayable` restore semantics; the remote-control chain keeps using the separate web/mobile regression.
