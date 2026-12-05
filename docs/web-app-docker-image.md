# Web App Docker Image Spec

## Goal

Provide a locally runnable complete Web App Docker image, containing the Web static assets, the `@spark/server` HTTP/WS service and the Spark agent app-server. The image is for local Docker verification and does not replace the desktop remote-control shared-host architecture.

## Runtime Structure

```text
browser
  |
  | http://localhost:3030
  v
Node gateway
  |-- static files: packages/web/dist
  |-- /api/* proxy
  `-- /ws* proxy
       |
       v
@spark/server entry-http
  |
  | stdio
  v
zcode.cjs app-server
  |
  | app data
  v
/data/.spark
  |-- v2        app settings, task index
  `-- cli       agent session DB, logs, rollout
```

## Image Contents

- The base image is set by the `NODE_BASE_IMAGE` build arg, default `node:24-bookworm-slim`.
- The builder stage runs:
  - `pnpm install --frozen-lockfile`
  - `packages/desktop/scripts/prepare-agent-node-bundle.mjs`
  - `pnpm --filter @spark/server build`
  - `pnpm --filter @spark/web build`
- The runtime stage exposes one port, default `3030`.
- The runtime stage keeps the server's pnpm runtime dependencies, because `entry-http.js` externalizes packages like `ssh2`, `node-pty` and `undici`.

## Data and Workspaces

- `HOME=/data`
- `SPARK_DATA_BASE_DIR=/data`
- `SPARK_STORAGE_DIR=/data/.spark`
- The default workspace is `/workspace`

The startup script only seeds `/workspace` when `setting.json` is missing or the workspace list is empty; it never overwrites model, account or task data in an existing volume.

## Local Usage

```bash
pnpm docker:build:web-app
pnpm docker:run:web-app
```

Overridable variables:

```bash
IMAGE=zcode-web-app:dev NODE_BASE_IMAGE=node:24-bookworm-slim pnpm docker:build:web-app
PORT=3030 DATA_VOLUME=zcode-web-data WORKSPACE_DIR="$PWD" pnpm docker:run:web-app
```

Open `http://localhost:3030/`.
