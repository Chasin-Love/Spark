# Bundled bfs/ugrep Runtime Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Let Spark consume the in-package `rg` / `bfs` / `ugrep` binaries on all supported platforms, and make the Bash `find` / `grep` execution layer actually use the bundled `bfs` / `ugrep` under the embedded-search branch.

**Architecture:** the provider-visible embedded-search policy stays as-is; the execution layer switches from the current `internal-cli` passthrough to `argv0-dispatch` when usable bundled binaries exist. Spark does not build a Bun native multicall ELF; v1 uses a CLI multicall shim that reads `ARGV0` / `process.argv0` and forwards to the in-package `rg` / `bfs` / `ugrep`; if a real native multicall binary appears later, only the backend resolver needs replacing.

**Tech Stack:** TypeScript, Node.js CLI, Electron runtime resources, SEA assets, shell snapshot startup scripts, `@spark/contracts`, `@spark/shared`, `@spark/adapters`, Vitest.

## Global Constraints

- Target versions: `rg 14.1.1`, `bfs 4.1.1`, `ugrep 7.5.0`.
- shell function semantics: zsh / msys / cygwin / win32 use `ARGV0=<tool> "$_bin"`; bash uses `exec -a <tool> "$_bin"`.
- `find` default arguments: `-S dfs -regextype findutils-default`.
- `grep` default arguments: `-G --ignore-files --hidden -I --exclude-dir=.git/.svn/.hg/.bzr/.jj/.sl`.
- `grep` bypass patterns：`-*-filter*`, `-*-pager*`, `-*-view*`, `-*-format-open*`, `-*-config*`, `---*`, `-@*`, `-*-save-config*`。
- The supported platform matrix must explicitly cover: `darwin-arm64`, `darwin-x64`, `linux-arm64`, `linux-x64`, `win32-arm64`, `win32-x64`.
- Every supported platform must provide and verify all three in-package binaries `rg` / `bfs` / `ugrep`; release, desktop packaging, remote resource, and SEA smoke must all fail when any binary is missing. No official package may ship as "supported platform but only falls back to system commands".
- Upstream reality: `bfs` releases are source-only; `ugrep` releases only have a Windows x64 prebuilt package; npm has no usable `ugrep` / real `bfs` binary package. So the all-platform bundled capability must rely on prebuilt artifacts built by Spark or hosted on the internal network.
- When a bundled binary is missing at runtime, degradation must still be graceful: a Bash tool call must never go silent or hang; but that fallback is only for dev/manual/abnormally corrupted environments, not an acceptable state for a supported-platform release artifact.
- The provider-visible prompt/tool surface is unchanged, unless a later separate prompt-adjustment task says otherwise.
- No large binary blobs are committed to git; they are carried via the download script, desktop bundled-tools, the remote resource package, and the SEA asset mechanism.
- Any Windows Git Bash support must use the existing `windowsPathToGitBashPath` path conversion.

---

## Research Summary

- The target form of argv0-dispatch is a single multicall binary: `ARGV0=rg` runs `ripgrep 14.1.1`; `ARGV0=bfs` runs `bfs 4.1.1`; `ARGV0=ugrep` runs `ugrep 7.5.0`.
- The prelude's `find` / `grep` functions first check whether the multicall binary is executable, falling back to `command find "$@"` / `command grep "$@"` when not.
- The reusable part of `origin/xiaodexiong` is the runtime tool distribution / resolver paradigm; it does not fully bundle `bfs`. Its ADR-0007 explicitly says `bfs` is never bundled, `ugrep` downloads only for Windows x64, and `rg` goes through `@vscode/ripgrep`.
- The current mainline already has `packages/shared/src/runtime-tool-runtime.ts`, `packages/services/src/runtime-tools/runtimeToolResolver.ts`, `scripts/download-ripgrep.mjs`, `scripts/prepare-prebuilds.mjs`, and the desktop bundled-tools and remote resource package mechanisms; these are the right seams for adding `bfs` / `ugrep` resources.
- The current remote prebuild only publishes `linux-arm64`, `linux-x64`, `darwin-arm64`, `darwin-x64`; desktop packaging supports macOS, Linux, and Windows on x64/arm64 via `SPARK_TARGET_OS` / `SPARK_TARGET_ARCH`. The search-tools plan must prepare assets for the full six-platform matrix and let remote consume only the four macOS/Linux platforms.

## File Structure

- Modify `packages/shared/src/runtime-tool-runtime.ts`
  - Add `RuntimeToolId = "ripgrep" | "bfs" | "ugrep"`.
  - Add the `SPARK_BFS_BINARY` / `SPARK_UGREP_BINARY` descriptors.

- Modify `packages/services/src/runtime-tools/runtimeToolResolver.ts`
  - Keep the resolver's generic capability; add tests covering multiple tools.

- Modify `packages/services/src/runtime-tools/runtimeCommandEnv.ts`
  - Extend `buildRuntimeProcessEnvPatch()` from `["ripgrep"]` to `["ripgrep", "bfs", "ugrep"]`.

- Create `scripts/search-runtime-tools.mjs`
  - Centrally define the `rg/bfs/ugrep` versions, supported platform matrix, internal download naming, and sha256 manifest.

- Modify `scripts/download-ripgrep.mjs`
  - Keep existing CLI argument compatibility, only updating the default ripgrep version from `v13.0.0-10` to the target `14.1.1`.

- Create `scripts/download-search-runtime-tool.mjs`
  - Only responsible for adding the `bfs` / `ugrep` downloads; does not take over `ripgrep`'s existing entry.

- Modify `scripts/prepare-prebuilds.mjs`
  - remote assets gain `bfs` / `ugrep` resource components.

- Modify `packages/desktop/scripts/prepare-runtime-assets.mjs`
  - local desktop runtime assets gain `prepare:bfs` / `prepare:ugrep`.

- Modify `packages/desktop/scripts/ensure-local-runtime-assets.mjs`
  - dev startup self-checks gain `bfs` / `ugrep`.

- Modify desktop packaging config source
  - The current test assertions live in `packages/desktop/test/runtime-asset-scripts.test.ts`; the actual extraResources config should gain `tools/bfs` / `tools/ugrep` in sync.

- Create `apps/spark-cli/packages/cli/src/bundled-search/multicall.ts`
  - Read `process.env.ARGV0 || process.argv0`; when the value is `rg` / `bfs` / `ugrep`, forward to the corresponding runtime binary.

- Modify `apps/spark-cli/packages/cli/src/run.ts`
  - Add multicall dispatch before `__internal-search`.

- Modify `apps/spark-cli/packages/bootstrap/src/app/embedded-search-backend.ts`
  - Return `kind: "argv0-dispatch"` when `SPARK_BFS_BINARY` / `SPARK_UGREP_BINARY` are executable; otherwise keep the current `internal-cli`.

- Modify `apps/spark-cli/packages/adapters/src/exec/embedded-search-prelude.ts`
  - Change the `argv0-dispatch` branch into argv0 shell functions: `ARGV0=...` for zsh / Windows, `exec -a ...` for bash.

- Tests
  - `packages/shared/test/runtimeToolRuntime.test.ts`
  - `packages/services/test/runtimeToolResolver.test.ts`
  - `packages/desktop/test/download-search-runtime-tool.test.ts`
  - `packages/desktop/test/runtime-asset-scripts.test.ts`
  - `apps/spark-cli/packages/bootstrap/tests/embedded-search-backend.test.ts`
  - `apps/spark-cli/packages/cli/tests/bundled-search-multicall.test.ts`
  - `apps/spark-cli/packages/adapters/tests/embedded-search-prelude.test.ts`
  - `apps/spark-cli/packages/adapters/tests/bash-startup-script.test.ts`
  - `apps/spark-cli/packages/core/tests/bash-handler.test.ts`

---

### Task 1: Lock Runtime Tool Descriptors

**Files:**
- Modify: `packages/shared/src/runtime-tool-runtime.ts`
- Create: `packages/shared/test/runtimeToolRuntime.test.ts`

**Interfaces:**
- Produces: `RuntimeToolId = "ripgrep" | "bfs" | "ugrep"`
- Produces: `getRuntimeToolRuntime(toolId: RuntimeToolId): RuntimeToolRuntimeDescriptor`

- [ ] **Step 1: Write failing descriptor tests**

Create `packages/shared/test/runtimeToolRuntime.test.ts`:

```ts
import { describe, expect, it } from "vitest";
import { getRuntimeToolRuntime } from "../src/runtime-tool-runtime.js";

describe("runtime tool descriptors", () => {
  it("defines bundled search runtime tools", () => {
    expect(getRuntimeToolRuntime("ripgrep")).toMatchObject({
      binaryEnvVar: "SPARK_RG_BINARY",
      bundledResourceDir: "ripgrep",
      version: "14.1.1",
    });
    expect(getRuntimeToolRuntime("bfs")).toMatchObject({
      binaryEnvVar: "SPARK_BFS_BINARY",
      bundledResourceDir: "bfs",
      version: "4.1.1",
    });
    expect(getRuntimeToolRuntime("ugrep")).toMatchObject({
      binaryEnvVar: "SPARK_UGREP_BINARY",
      bundledResourceDir: "ugrep",
      version: "7.5.0",
    });
  });

  it("uses platform executable names", () => {
    expect(getRuntimeToolRuntime("bfs").resolveEntrySegments("darwin")).toEqual(["bfs"]);
    expect(getRuntimeToolRuntime("bfs").resolveEntrySegments("win32")).toEqual(["bfs.exe"]);
    expect(getRuntimeToolRuntime("ugrep").resolveEntrySegments("win32")).toEqual(["ugrep.exe"]);
  });
});
```

- [ ] **Step 2: Run test to verify it fails**

Run:

```bash
pnpm --filter @spark/shared test -- runtimeToolRuntime.test.ts
```

Expected: FAIL because `bfs` / `ugrep` are not part of `RuntimeToolId`.

- [ ] **Step 3: Implement descriptors**

Update `packages/shared/src/runtime-tool-runtime.ts`:

```ts
export type RuntimeToolId = "ripgrep" | "bfs" | "ugrep";
```

Add entries:

```ts
bfs: {
  binaryEnvVar: "SPARK_BFS_BINARY",
  bundledResourceDir: "bfs",
  version: "4.1.1",
  resolveEntrySegments: (platform) => [resolvePlatformBinaryName("bfs", platform)],
},
ugrep: {
  binaryEnvVar: "SPARK_UGREP_BINARY",
  bundledResourceDir: "ugrep",
  version: "7.5.0",
  resolveEntrySegments: (platform) => [resolvePlatformBinaryName("ugrep", platform)],
},
```

- [ ] **Step 4: Run test to verify it passes**

Run:

```bash
pnpm --filter @spark/shared test -- runtimeToolRuntime.test.ts
```

Expected: PASS.

---

### Task 2: Extend Runtime Env Resolver

**Files:**
- Modify: `packages/services/src/runtime-tools/runtimeCommandEnv.ts`
- Modify: `packages/services/test/runtimeToolResolver.test.ts`

**Interfaces:**
- Consumes: `RuntimeToolId` from Task 1
- Produces: `buildRuntimeProcessEnvPatch()` includes `SPARK_BFS_BINARY`, `SPARK_UGREP_BINARY`, and prepends their directories to `PATH`

- [ ] **Step 1: Add resolver tests for bfs and ugrep**

Extend `packages/services/test/runtimeToolResolver.test.ts` with:

```ts
it("会从 bundled-tools 平台目录发现 bfs 和 ugrep binary 并注入 PATH", () => {
  delete process.env.SPARK_BFS_BINARY;
  delete process.env.SPARK_UGREP_BINARY;

  const sandboxRoot = mkdtempSync(join(tmpdir(), "zcode-search-tool-"));
  createdDirs.push(sandboxRoot);

  const appRepoDir = join(sandboxRoot, "z-code-2");
  const platformKey = `${process.platform}-${process.arch}`;
  const bfsName = process.platform === "win32" ? "bfs.exe" : "bfs";
  const ugrepName = process.platform === "win32" ? "ugrep.exe" : "ugrep";
  const bfsPath = join(appRepoDir, "packages", "desktop", "bundled-tools", platformKey, "bfs", bfsName);
  const ugrepPath = join(appRepoDir, "packages", "desktop", "bundled-tools", platformKey, "ugrep", ugrepName);

  mkdirSync(dirname(bfsPath), { recursive: true });
  mkdirSync(dirname(ugrepPath), { recursive: true });
  writeFileSync(bfsPath, "bfs\n");
  writeFileSync(ugrepPath, "ugrep\n");
  if (process.platform !== "win32") {
    chmodSync(bfsPath, 0o755);
    chmodSync(ugrepPath, 0o755);
  }

  process.chdir(appRepoDir);

  expect(realpathSync(findRuntimeToolBinary("bfs")!)).toBe(realpathSync(bfsPath));
  expect(realpathSync(findRuntimeToolBinary("ugrep")!)).toBe(realpathSync(ugrepPath));

  const envPatch = buildRuntimeToolEnvPatch(["bfs", "ugrep"], { PATH: "/usr/bin:/bin" });
  expect(realpathSync(envPatch.SPARK_BFS_BINARY!)).toBe(realpathSync(bfsPath));
  expect(realpathSync(envPatch.SPARK_UGREP_BINARY!)).toBe(realpathSync(ugrepPath));
});
```

- [ ] **Step 2: Update runtime process env patch**

Change `packages/services/src/runtime-tools/runtimeCommandEnv.ts`:

```ts
const runtimeToolEnvPatch = buildRuntimeToolEnvPatch(["ripgrep", "bfs", "ugrep"], {
  ...baseEnv,
  ...(loginShellPath ? { PATH: loginShellPath } : {}),
});
```

- [ ] **Step 3: Run tests**

Run:

```bash
pnpm --filter @spark/services test -- runtimeToolResolver.test.ts
```

Expected: PASS.

---

### Task 3: Add Search Runtime Tool Download Manifest

**Files:**
- Create: `scripts/search-runtime-tools.mjs`
- Create: `packages/desktop/test/searchRuntimeToolsManifest.test.ts`

**Interfaces:**
- Produces: `SEARCH_RUNTIME_TOOLS`
- Produces: `SUPPORTED_SEARCH_RUNTIME_PLATFORM_KEYS`
- Produces: `REMOTE_SEARCH_RUNTIME_PLATFORM_KEYS`
- Produces: `resolveSearchRuntimeToolPlan({ toolId, targetPlatform, targetArch, env })`

- [ ] **Step 1: Add manifest tests**

Create `packages/desktop/test/searchRuntimeToolsManifest.test.ts`:

```ts
import { describe, expect, it } from "vitest";
import {
  REMOTE_SEARCH_RUNTIME_PLATFORM_KEYS,
  SEARCH_RUNTIME_TOOLS,
  SUPPORTED_SEARCH_RUNTIME_PLATFORM_KEYS,
  resolveSearchRuntimeToolPlan,
} from "../../../scripts/search-runtime-tools.mjs";

describe("search runtime tool manifest", () => {
  const supportedPlatformKeys = [
    "darwin-arm64",
    "darwin-x64",
    "linux-arm64",
    "linux-x64",
    "win32-arm64",
    "win32-x64",
  ];

  it("pins search runtime tool versions", () => {
    expect(SEARCH_RUNTIME_TOOLS.ripgrep.version).toBe("14.1.1");
    expect(SEARCH_RUNTIME_TOOLS.bfs.version).toBe("4.1.1");
    expect(SEARCH_RUNTIME_TOOLS.ugrep.version).toBe("7.5.0");
  });

  it("locks the full supported search runtime platform matrix", () => {
    expect(SUPPORTED_SEARCH_RUNTIME_PLATFORM_KEYS).toEqual(supportedPlatformKeys);
    expect(REMOTE_SEARCH_RUNTIME_PLATFORM_KEYS).toEqual([
      "darwin-arm64",
      "darwin-x64",
      "linux-arm64",
      "linux-x64",
    ]);
  });

  it("builds platform-scoped output paths", () => {
    const plan = resolveSearchRuntimeToolPlan({
      toolId: "bfs",
      targetPlatform: "darwin",
      targetArch: "arm64",
      env: { SPARK_SEARCH_TOOLS_BASE_URL: "https://deps.example.test/search-tools" },
    });
    expect(plan.platformKey).toBe("darwin-arm64");
    expect(plan.binaryName).toBe("bfs");
    expect(plan.releaseFileName).toBe("bfs-4.1.1-darwin-arm64.tar.gz");
    expect(plan.downloadUrl).toBe("https://deps.example.test/search-tools/bfs-4.1.1/bfs-4.1.1-darwin-arm64.tar.gz");
  });

  it("has an asset plan for every bundled search tool on every supported platform", () => {
    for (const platformKey of supportedPlatformKeys) {
      const [targetPlatform, targetArch] = platformKey.split("-");
      if (!targetPlatform || !targetArch) throw new Error(`Invalid test platform key: ${platformKey}`);

      for (const [toolId, tool] of Object.entries(SEARCH_RUNTIME_TOOLS)) {
        const plan = resolveSearchRuntimeToolPlan({
          toolId,
          targetPlatform,
          targetArch,
          env: { SPARK_SEARCH_TOOLS_BASE_URL: "https://deps.example.test/search-tools" },
        });
        const archiveExt = targetPlatform === "win32" ? "zip" : "tar.gz";
        const binaryName = targetPlatform === "win32" ? `${tool.binary}.exe` : tool.binary;
        expect(plan.platformKey).toBe(platformKey);
        expect(plan.binaryName).toBe(binaryName);
        expect(plan.releaseFileName).toBe(`${tool.binary}-${tool.version}-${platformKey}.${archiveExt}`);
      }
    }
  });
});
```

- [ ] **Step 2: Implement manifest**

Create `scripts/search-runtime-tools.mjs` with:

```js
import { join, resolve } from "node:path";
import { resolveIntranetDepsBaseUrl } from "./intranetDefaults.mjs";

const repoRoot = resolve(import.meta.dirname, "..");

export const SEARCH_RUNTIME_TOOLS = {
  ripgrep: { version: "14.1.1", binary: "rg" },
  bfs: { version: "4.1.1", binary: "bfs" },
  ugrep: { version: "7.5.0", binary: "ugrep" },
};

export const SUPPORTED_SEARCH_RUNTIME_PLATFORM_KEYS = Object.freeze([
  "darwin-arm64",
  "darwin-x64",
  "linux-arm64",
  "linux-x64",
  "win32-arm64",
  "win32-x64",
]);

export const REMOTE_SEARCH_RUNTIME_PLATFORM_KEYS = Object.freeze([
  "darwin-arm64",
  "darwin-x64",
  "linux-arm64",
  "linux-x64",
]);

export function normalizePlatform(raw) {
  switch ((raw ?? "").toLowerCase()) {
    case "mac":
    case "macos":
    case "darwin":
    case "osx":
      return "darwin";
    case "win":
    case "windows":
    case "win32":
      return "win32";
    case "linux":
      return "linux";
    default:
      return raw;
  }
}

export function normalizeArch(raw) {
  switch ((raw ?? "").toLowerCase()) {
    case "x86_64":
    case "x64":
    case "amd64":
      return "x64";
    case "aarch64":
    case "arm64":
      return "arm64";
    default:
      return raw;
  }
}

export function resolveSearchRuntimeDownloadBaseUrl(env = process.env) {
  return (
    env.SPARK_SEARCH_TOOLS_BASE_URL?.trim().replace(/\/+$/, "") ||
    `${resolveIntranetDepsBaseUrl(env)}/search-tools`
  );
}

export function resolveSearchRuntimeToolPlan({
  toolId,
  targetPlatform,
  targetArch,
  forceRemoteOutput = false,
  env = process.env,
}) {
  const tool = SEARCH_RUNTIME_TOOLS[toolId];
  if (!tool) throw new Error(`Unsupported search runtime tool: ${toolId}`);

  const platform = normalizePlatform(targetPlatform);
  const arch = normalizeArch(targetArch);
  const platformKey = `${platform}-${arch}`;
  if (!SUPPORTED_SEARCH_RUNTIME_PLATFORM_KEYS.includes(platformKey)) {
    throw new Error(`Unsupported search runtime platform: ${platformKey}`);
  }
  const archiveExt = platform === "win32" ? "zip" : "tar.gz";
  const binaryName = platform === "win32" ? `${tool.binary}.exe` : tool.binary;
  const releaseFileName = `${tool.binary}-${tool.version}-${platformKey}.${archiveExt}`;
  const localOutputDir = join(repoRoot, "packages/desktop/bundled-tools", platformKey, toolId);
  const remoteOutputDir = join(repoRoot, "packages/desktop/mock-cdn/releases", "local", "tools", platformKey, toolId);
  const outputDir = forceRemoteOutput ? remoteOutputDir : localOutputDir;

  return {
    toolId,
    version: tool.version,
    platformKey,
    binaryName,
    releaseFileName,
    archiveExt,
    outputDir,
    downloadUrl: `${resolveSearchRuntimeDownloadBaseUrl(env)}/${tool.binary}-${tool.version}/${releaseFileName}`,
  };
}
```

- [ ] **Step 3: Run tests**

Run:

```bash
pnpm --filter @spark/desktop test -- searchRuntimeToolsManifest.test.ts
```

Expected: PASS.

---

### Task 4: Download and Stage Runtime Tool Assets

**Files:**
- Create: `scripts/download-search-runtime-tool.mjs`
- Modify: `scripts/download-ripgrep.mjs`
- Modify: `packages/desktop/package.json`
- Create: `packages/desktop/test/download-search-runtime-tool.test.ts`

**Interfaces:**
- Consumes: `resolveSearchRuntimeToolPlan()` from Task 3
- Produces: `pnpm --filter @spark/desktop prepare:bfs`
- Produces: `pnpm --filter @spark/desktop prepare:ugrep`
- Preserves: `pnpm --filter @spark/desktop prepare:rg`

- [ ] **Step 1: Add tests for tool download planning**

Create `packages/desktop/test/download-search-runtime-tool.test.ts`:

```ts
import { describe, expect, it } from "vitest";
import { resolveSearchRuntimeToolPlan } from "../../../scripts/search-runtime-tools.mjs";

describe("download search runtime tool plan", () => {
  it("uses pinned bfs asset names", () => {
    const plan = resolveSearchRuntimeToolPlan({
      toolId: "bfs",
      targetPlatform: "linux",
      targetArch: "x64",
      env: { SPARK_SEARCH_TOOLS_BASE_URL: "https://deps.example.test/search-tools" },
    });
    expect(plan.releaseFileName).toBe("bfs-4.1.1-linux-x64.tar.gz");
    expect(plan.binaryName).toBe("bfs");
  });

  it("uses Windows executable suffix for ugrep", () => {
    const plan = resolveSearchRuntimeToolPlan({
      toolId: "ugrep",
      targetPlatform: "win32",
      targetArch: "x64",
      env: { SPARK_SEARCH_TOOLS_BASE_URL: "https://deps.example.test/search-tools" },
    });
    expect(plan.releaseFileName).toBe("ugrep-7.5.0-win32-x64.zip");
    expect(plan.binaryName).toBe("ugrep.exe");
  });
});
```

- [ ] **Step 2: Implement generic downloader**

Implement `scripts/download-search-runtime-tool.mjs` for `bfs` / `ugrep` only. Do not route `ripgrep` through this script in v1; the existing `download-ripgrep.mjs` already has production callers and should only get the version bump in Step 3.

```js
#!/usr/bin/env node

import { chmodSync, copyFileSync, createWriteStream, existsSync, mkdirSync, readdirSync, rmSync } from "node:fs";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import { spawnSync } from "node:child_process";
import http from "node:http";
import https from "node:https";
import { resolveSearchRuntimeToolPlan } from "./search-runtime-tools.mjs";

function run(command, args, options = {}) {
  const result = spawnSync(command, args, { stdio: "inherit", ...options });
  if (result.error) throw result.error;
  if (result.status !== 0) throw new Error(`${command} ${args.join(" ")} failed`);
}

function download(url, destinationPath) {
  return new Promise((resolvePromise, rejectPromise) => {
    const client = url.startsWith("https:") ? https : http;
    const file = createWriteStream(destinationPath);
    const cleanupAndReject = (error) => {
      file.close(() => {
        rmSync(destinationPath, { force: true });
        rejectPromise(error);
      });
    };
    client.get(url, (response) => {
      if (response.statusCode && response.statusCode >= 300 && response.statusCode < 400 && response.headers.location) {
        file.close(() => {
          rmSync(destinationPath, { force: true });
          download(response.headers.location, destinationPath).then(resolvePromise, rejectPromise);
        });
        return;
      }
      if (response.statusCode !== 200) {
        cleanupAndReject(new Error(`Download failed: HTTP ${response.statusCode}`));
        return;
      }
      response.pipe(file);
      file.on("finish", () => file.close((error) => (error ? rejectPromise(error) : resolvePromise())));
    }).on("error", cleanupAndReject);
    file.on("error", cleanupAndReject);
  });
}

function findBinaryRecursively(rootDir, binaryName) {
  for (const entry of readdirSync(rootDir, { withFileTypes: true })) {
    const fullPath = join(rootDir, entry.name);
    if (entry.isDirectory()) {
      const nested = findBinaryRecursively(fullPath, binaryName);
      if (nested) return nested;
    } else if (entry.isFile() && entry.name === binaryName) {
      return fullPath;
    }
  }
  return null;
}

export async function downloadSearchRuntimeTool(argv = process.argv.slice(2), env = process.env) {
  const toolId = argv[0];
  if (toolId !== "bfs" && toolId !== "ugrep") {
    throw new Error("Usage: node scripts/download-search-runtime-tool.mjs <bfs|ugrep> [platform] [arch]");
  }
  const targetPlatform = argv[1] || env.SPARK_TARGET_OS || process.platform;
  const targetArch = argv[2] || env.SPARK_TARGET_ARCH || process.arch;
  const plan = resolveSearchRuntimeToolPlan({
    toolId,
    targetPlatform,
    targetArch,
    forceRemoteOutput: env.SPARK_FORCE_REMOTE_MOCK_CDN === "1",
    env,
  });
  const binaryPath = join(plan.outputDir, plan.binaryName);
  if (existsSync(binaryPath)) return;

  mkdirSync(plan.outputDir, { recursive: true });
  mkdirSync(tmpdir(), { recursive: true });
  const tempDir = mkdtempSync(join(tmpdir(), `zcode-${toolId}-`));
  const archivePath = join(tempDir, `${toolId}.${plan.archiveExt}`);
  const extractDir = join(tempDir, "extract");
  try {
    await download(plan.downloadUrl, archivePath);
    mkdirSync(extractDir, { recursive: true });
    if (plan.archiveExt === "zip") {
      if (process.platform === "win32") {
        run("powershell.exe", ["-NoProfile", "-NonInteractive", "-ExecutionPolicy", "Bypass", "-Command", `Expand-Archive -LiteralPath '${archivePath}' -DestinationPath '${extractDir}' -Force`]);
      } else {
        run("unzip", ["-q", archivePath, "-d", extractDir]);
      }
    } else {
      run("tar", ["-xzf", archivePath, "-C", extractDir]);
    }
    const extractedBinaryPath = findBinaryRecursively(extractDir, plan.binaryName);
    if (!extractedBinaryPath) throw new Error(`Failed to locate ${plan.binaryName}`);
    copyFileSync(extractedBinaryPath, binaryPath);
    if (!plan.binaryName.endsWith(".exe")) chmodSync(binaryPath, 0o755);
  } finally {
    rmSync(tempDir, { force: true, recursive: true });
  }
}

if (process.argv[1] && pathToFileURL(process.argv[1]).href === import.meta.url) {
  await downloadSearchRuntimeTool();
}
```

- [ ] **Step 3: Keep `download-ripgrep.mjs` CLI shape and bump default version**

In `scripts/download-ripgrep.mjs`, keep the existing argument contract:

```text
node scripts/download-ripgrep.mjs [version] [platform] [arch]
```

Only change the default:

```js
const RIPGREP_VERSION = process.argv[2] || "14.1.1";
```

Then update tests or snapshots that assert the default ripgrep download URL from `ripgrep-v13.0.0-10` to `ripgrep-14.1.1`. This keeps existing `prepare:rg`, `prepare-prebuilds`, and manual version override behavior intact while moving the bundled default to the pinned version.

- [ ] **Step 4: Add desktop scripts**

Update `packages/desktop/package.json`:

```json
"prepare:bfs": "node ../../scripts/download-search-runtime-tool.mjs bfs",
"prepare:ugrep": "node ../../scripts/download-search-runtime-tool.mjs ugrep"
```

- [ ] **Step 5: Run tests**

Run:

```bash
pnpm --filter @spark/desktop test -- download-search-runtime-tool.test.ts searchRuntimeToolsManifest.test.ts
```

Expected: PASS.

---

### Task 5: Wire Desktop and Remote Runtime Assets

**Files:**
- Modify: `packages/desktop/scripts/prepare-runtime-assets.mjs`
- Modify: `packages/desktop/scripts/ensure-local-runtime-assets.mjs`
- Modify: `scripts/prepare-prebuilds.mjs`
- Modify: desktop builder extraResources source
- Modify: `packages/desktop/test/runtime-asset-scripts.test.ts`
- Modify: `packages/desktop/test/preparePrebuildsReleaseReuse.test.ts`

**Interfaces:**
- Consumes: Task 4 scripts
- Produces: local packaged app resources `tools/bfs/<binary>` and `tools/ugrep/<binary>`
- Produces: local packaged app resources `tools/ripgrep/<binary>`
- Produces: remote release components `tools/<platform>/ripgrep`, `tools/<platform>/bfs`, and `tools/<platform>/ugrep`

- [ ] **Step 1: Add script tests**

Extend `packages/desktop/test/runtime-asset-scripts.test.ts`:

```ts
it("desktop 安装包应显式携带内置 bfs 和 ugrep runtime", () => {
  expect(electronBuilderConfigSource).toContain("from: `bundled-tools/${targetPlatform.key}/bfs`");
  expect(electronBuilderConfigSource).toContain('to: "tools/bfs"');
  expect(electronBuilderConfigSource).toContain("from: `bundled-tools/${targetPlatform.key}/ugrep`");
  expect(electronBuilderConfigSource).toContain('to: "tools/ugrep"');
});

it("runtime asset preparation should cover all bundled search tools", () => {
  expect(prepareRuntimeAssetsScriptSource).toContain('"prepare:rg"');
  expect(prepareRuntimeAssetsScriptSource).toContain('"prepare:bfs"');
  expect(prepareRuntimeAssetsScriptSource).toContain('"prepare:ugrep"');
  expect(ensureLocalRuntimeAssetsScriptSource).toContain('label: "ripgrep"');
  expect(ensureLocalRuntimeAssetsScriptSource).toContain('label: "bfs"');
  expect(ensureLocalRuntimeAssetsScriptSource).toContain('label: "ugrep"');
});

it("remote prebuilds should use the shared search runtime platform matrix", () => {
  expect(preparePrebuildsScriptSource).toContain("REMOTE_SEARCH_RUNTIME_PLATFORM_KEYS");
  expect(preparePrebuildsScriptSource).toContain("SEARCH_RUNTIME_TOOLS");
  expect(preparePrebuildsScriptSource).toContain('id: "bfs"');
  expect(preparePrebuildsScriptSource).toContain('id: "ugrep"');
});
```

- [ ] **Step 2: Update local runtime preparation**

In `packages/desktop/scripts/prepare-runtime-assets.mjs`:

```js
const localRuntimeScripts = [
  "prepare:agent-bundle",
  "prepare:rg",
  "prepare:bfs",
  "prepare:ugrep",
];
```

In `packages/desktop/scripts/ensure-local-runtime-assets.mjs`, add entries for `bfs` / `ugrep` under `REQUIRED_LOCAL_RUNTIME_ASSETS` next to the existing `ripgrep` entry:

```js
{
  label: "bfs",
  script: "prepare:bfs",
  isReady: () => existsSync(join(bundledToolsRoot, "bfs", resolvePlatformBinaryName("bfs"))),
},
{
  label: "ugrep",
  script: "prepare:ugrep",
  isReady: () => existsSync(join(bundledToolsRoot, "ugrep", resolvePlatformBinaryName("ugrep"))),
},
```

- [ ] **Step 3: Update remote prebuilds**

In `scripts/prepare-prebuilds.mjs`:

- Import `REMOTE_SEARCH_RUNTIME_PLATFORM_KEYS` and `SEARCH_RUNTIME_TOOLS` from `./search-runtime-tools.mjs`.
- Replace the local remote search platform source with `const remotePlatforms = [...REMOTE_SEARCH_RUNTIME_PLATFORM_KEYS];` so remote platform coverage cannot drift from the search runtime manifest.
- In `runRemoteBinaryDownloads()`, for every `platformKey` in `remotePlatforms`, run downloads for all three search tools:

```js
for (const platformKey of remotePlatforms) {
  const [targetOs, targetArch] = platformKey.split("-");
  if (!targetOs || !targetArch) throw new Error(`Invalid remote platform key: ${platformKey}`);

  for (const toolId of Object.keys(SEARCH_RUNTIME_TOOLS)) {
    const scriptName = toolId === "ripgrep" ? "download-ripgrep.mjs" : "download-search-runtime-tool.mjs";
    const args =
      toolId === "ripgrep"
        ? [join(rootDir, "scripts", scriptName), SEARCH_RUNTIME_TOOLS.ripgrep.version, targetOs, targetArch]
        : [join(rootDir, "scripts", scriptName), toolId, targetOs, targetArch];
    runCommand(process.execPath, args, {
      cwd: rootDir,
      env: {
        ...process.env,
        SPARK_FORCE_REMOTE_MOCK_CDN: "1",
      },
    });
  }
}
```

- In `buildReusableComponentRequiredPaths()`, return exact binary names for all search tool components:

```js
case "ripgrep":
  return [platformKey.startsWith("win32-") ? "rg.exe" : "rg"];
case "bfs":
  return [platformKey.startsWith("win32-") ? "bfs.exe" : "bfs"];
case "ugrep":
  return [platformKey.startsWith("win32-") ? "ugrep.exe" : "ugrep"];
```

- In `buildRemoteComponentDefinitions()`, add component ids `bfs` and `ugrep` mounted at `tools/<platformKey>/bfs` and `tools/<platformKey>/ugrep`; keep `ripgrep` mounted at `tools/<platformKey>/ripgrep`.

- [ ] **Step 4: Run script tests**

Run:

```bash
pnpm --filter @spark/desktop test -- runtime-asset-scripts.test.ts preparePrebuildsReleaseReuse.test.ts
```

Expected: PASS.

---

### Task 6: Implement CLI Multicall Dispatch

**Files:**
- Create: `apps/spark-cli/packages/cli/src/bundled-search/multicall.ts`
- Modify: `apps/spark-cli/packages/cli/src/run.ts`
- Create: `apps/spark-cli/packages/cli/tests/bundled-search-multicall.test.ts`

**Interfaces:**
- Produces: `resolveEffectiveMulticallName(env, argv0): "rg" | "bfs" | "ugrep" | undefined`
- Produces: `runBundledSearchMulticall(name, argv, io): Promise<number>`

- [ ] **Step 1: Write tests**

Create `apps/spark-cli/packages/cli/tests/bundled-search-multicall.test.ts`:

```ts
import { describe, expect, it } from "vitest";
import { resolveEffectiveMulticallName } from "../src/bundled-search/multicall.js";

describe("bundled search multicall", () => {
  it("prefers ARGV0 for zsh/Git Bash invocation", () => {
    expect(resolveEffectiveMulticallName({ ARGV0: "bfs" }, "spark")).toBe("bfs");
    expect(resolveEffectiveMulticallName({ ARGV0: "ugrep" }, "spark")).toBe("ugrep");
  });

  it("falls back to process.argv0 for bash exec -a invocation", () => {
    expect(resolveEffectiveMulticallName({}, "bfs")).toBe("bfs");
    expect(resolveEffectiveMulticallName({}, "/usr/local/bin/ugrep")).toBe("ugrep");
  });

  it("ignores normal spark invocation", () => {
    expect(resolveEffectiveMulticallName({}, "spark")).toBeUndefined();
  });
});
```

- [ ] **Step 2: Implement multicall resolver**

Create `apps/spark-cli/packages/cli/src/bundled-search/multicall.ts`:

```ts
import { spawn } from "node:child_process";
import { basename } from "node:path";

export type SearchMulticallName = "rg" | "bfs" | "ugrep";

const MULTICALL_NAMES = new Set<SearchMulticallName>(["rg", "bfs", "ugrep"]);
const ENV_BY_NAME: Record<SearchMulticallName, string> = {
  rg: "SPARK_RG_BINARY",
  bfs: "SPARK_BFS_BINARY",
  ugrep: "SPARK_UGREP_BINARY",
};

export function resolveEffectiveMulticallName(
  env: NodeJS.ProcessEnv = process.env,
  argv0: string = process.argv0,
): SearchMulticallName | undefined {
  const raw = env.ARGV0?.trim() || basename(argv0);
  return MULTICALL_NAMES.has(raw as SearchMulticallName) ? (raw as SearchMulticallName) : undefined;
}

export function runBundledSearchMulticall(
  name: SearchMulticallName,
  argv: readonly string[],
  io: {
    cwd: string;
    env?: NodeJS.ProcessEnv;
    stderr: NodeJS.WritableStream;
    stdin?: NodeJS.ReadableStream;
    stdout: NodeJS.WritableStream;
  },
): Promise<number> {
  const binary = io.env?.[ENV_BY_NAME[name]]?.trim();
  if (!binary) {
    io.stderr.write(`zcode ${name}: bundled binary env ${ENV_BY_NAME[name]} is not set\n`);
    return Promise.resolve(127);
  }

  return new Promise((resolve) => {
    const child = spawn(binary, [...argv], {
      cwd: io.cwd,
      env: io.env,
      stdio: ["pipe", "pipe", "pipe"],
      windowsHide: true,
    });
    let settled = false;
    child.stdout.on("data", (chunk) => io.stdout.write(chunk));
    child.stderr.on("data", (chunk) => io.stderr.write(chunk));
    child.on("error", (error: NodeJS.ErrnoException) => {
      if (settled) return;
      settled = true;
      io.stderr.write(`zcode ${name}: ${error.message}\n`);
      resolve(error.code === "ENOENT" ? 127 : 1);
    });
    child.on("close", (code, signal) => {
      if (settled) return;
      settled = true;
      resolve(code ?? (signal ? 128 : 1));
    });
    if (io.stdin) io.stdin.pipe(child.stdin);
    else child.stdin.end();
  });
}
```

- [ ] **Step 3: Wire `run.ts`**

In `apps/spark-cli/packages/cli/src/run.ts`, before `__internal-search`:

```ts
const multicallName = resolveEffectiveMulticallName(process.env, process.argv0);
if (multicallName) {
  return runBundledSearchMulticall(multicallName, ctx.argv, {
    cwd: (deps.cwd ?? process.cwd)(),
    env: process.env,
    stderr: ctx.stderr,
    stdin: ctx.stdin,
    stdout: ctx.stdout,
  });
}
```

Do not add `env` to `RunContext` for this task. The CLI process env is the source of truth for `ARGV0`, `SPARK_RG_BINARY`, `SPARK_BFS_BINARY`, and `SPARK_UGREP_BINARY`.

- [ ] **Step 4: Run tests**

Run:

```bash
pnpm --filter @spark/cli test -- bundled-search-multicall.test.ts
```

Expected: PASS.

---

### Task 7: Switch Backend Resolver to argv0-dispatch When Bundled Tools Exist

**Files:**
- Modify: `apps/spark-cli/packages/bootstrap/src/app/embedded-search-backend.ts`
- Modify: `apps/spark-cli/packages/bootstrap/tests/embedded-search-backend.test.ts`

**Interfaces:**
- Consumes: `SPARK_BFS_BINARY`, `SPARK_UGREP_BINARY`
- Produces: `EmbeddedSearchBackend.kind === "argv0-dispatch"` when bundled tools are executable
- Preserves: current `internal-cli` fallback

- [ ] **Step 1: Add tests**

Add tests in `apps/spark-cli/packages/bootstrap/tests/embedded-search-backend.test.ts`:

```ts
it("uses argv0-dispatch when bfs and ugrep binaries are executable", () => {
  const tempDir = mkdtempSync(join(tmpdir(), "zcode-search-backend-"));
  const bfsPath = join(tempDir, process.platform === "win32" ? "bfs.exe" : "bfs");
  const ugrepPath = join(tempDir, process.platform === "win32" ? "ugrep.exe" : "ugrep");
  writeFileSync(bfsPath, "");
  writeFileSync(ugrepPath, "");
  if (process.platform !== "win32") {
    chmodSync(bfsPath, 0o755);
    chmodSync(ugrepPath, 0o755);
  }

  const backend = resolveDefaultEmbeddedSearchBackend({
    argv: ["/usr/local/bin/zcode"],
    env: {
      SPARK_BFS_BINARY: bfsPath,
      SPARK_UGREP_BINARY: ugrepPath,
    },
    execArgv: [],
    execPath: "/usr/local/bin/zcode",
  });

  expect(backend).toEqual({
    kind: "argv0-dispatch",
    command: "/usr/local/bin/zcode",
    env: {
      SPARK_BFS_BINARY: bfsPath,
      SPARK_UGREP_BINARY: ugrepPath,
    },
  });
});

it("keeps internal-cli when bundled bfs/ugrep are absent or not executable", () => {
  const backend = resolveDefaultEmbeddedSearchBackend({
    argv: ["/usr/local/bin/zcode"],
    env: {
      SPARK_BFS_BINARY: "/missing/bfs",
      SPARK_UGREP_BINARY: "/missing/ugrep",
    },
    execArgv: [],
    execPath: "/usr/local/bin/zcode",
  });
  expect(backend.kind).toBe("internal-cli");
});
```

- [ ] **Step 2: Implement resolver branch**

In `resolveDefaultEmbeddedSearchBackend()`, before `internal-cli` fallback:

```ts
const bfsBinary = input.env?.SPARK_BFS_BINARY?.trim();
const ugrepBinary = input.env?.SPARK_UGREP_BINARY?.trim();
if (isExecutableSearchTool(bfsBinary) && isExecutableSearchTool(ugrepBinary)) {
  return {
    kind: "argv0-dispatch",
    command: input.execPath,
    env: {
      ...(inheritedEnv ?? {}),
      SPARK_BFS_BINARY: bfsBinary,
      SPARK_UGREP_BINARY: ugrepBinary,
      ...(input.env?.SPARK_RG_BINARY ? { SPARK_RG_BINARY: input.env.SPARK_RG_BINARY } : {}),
    },
  };
}
```

Add a small local helper:

```ts
function isExecutableSearchTool(path: string | undefined): path is string {
  if (!path) return false;
  try {
    accessSync(path, constants.X_OK);
    return true;
  } catch {
    return false;
  }
}
```

When `argv[1]` is a script entrypoint, include it in `args` exactly like current `internal-cli` does; `argv0-dispatch` still needs to execute the same Spark entrypoint, only with `ARGV0` / `exec -a` changed by the shell function.

- [ ] **Step 3: Run tests**

Run:

```bash
pnpm --filter @spark/bootstrap test -- embedded-search-backend.test.ts
```

Expected: PASS.

---

### Task 8: Implement argv0 Prelude

**Files:**
- Modify: `apps/spark-cli/packages/adapters/src/exec/embedded-search-prelude.ts`
- Modify: `apps/spark-cli/packages/adapters/tests/embedded-search-prelude.test.ts`
- Modify: `apps/spark-cli/packages/adapters/tests/bash-startup-script.test.ts`

**Interfaces:**
- Consumes: `EmbeddedSearchBackend.kind === "argv0-dispatch"`
- Produces: shell functions using the argv0 dispatch strategy

- [ ] **Step 1: Add exact-shape tests**

In `embedded-search-prelude.test.ts`, assert argv0-dispatch content contains:

```ts
expect(content).toContain("if [[ -n $ZSH_VERSION ]]; then");
expect(content).toContain("ARGV0=bfs");
expect(content).toContain("elif [[ \"$OSTYPE\" == \"msys\" ]] || [[ \"$OSTYPE\" == \"cygwin\" ]] || [[ \"$OSTYPE\" == \"win32\" ]]; then");
expect(content).toContain("exec -a bfs");
expect(content).toContain("-S dfs -regextype findutils-default");
expect(content).toContain("ARGV0=ugrep");
expect(content).toContain("-G --ignore-files --hidden -I");
```

- [ ] **Step 2: Implement `createArgv0Function()`**

Refactor `embedded-search-prelude.ts` so `argv0-dispatch` uses:

```ts
function createArgv0Function(
  name: "find" | "grep",
  argv0: "bfs" | "ugrep",
  backend: EmbeddedSearchBackend,
  defaultArgs: readonly string[],
  bypassLines: readonly string[] = [],
): string {
  const invocationArgs = defaultArgs.length > 0 ? `${defaultArgs.join(" ")} "$@"` : '"$@"';
  const envAssignments = createBackendEnvAssignments(backend);
  const executable = shellQuote(backend.command);
  const backendArgs = (backend.args ?? []).map(shellQuote).join(" ");
  const commandPrefix = [envAssignments, executable, backendArgs].filter(Boolean).join(" ");
  return [
    `${name}() {`,
    ...bypassLines,
    `  [[ -x ${executable} ]] || { command ${name} "$@"; return; }`,
    "  if [[ -n $ZSH_VERSION ]]; then",
    `    ARGV0=${argv0} ${commandPrefix} ${invocationArgs}`,
    '  elif [[ "$OSTYPE" == "msys" ]] || [[ "$OSTYPE" == "cygwin" ]] || [[ "$OSTYPE" == "win32" ]]; then',
    `    ARGV0=${argv0} ${commandPrefix} ${invocationArgs}`,
    "  elif [[ $BASHPID != $$ ]]; then",
    `    ${envAssignments ? `${envAssignments} ` : ""}exec -a ${argv0} ${executable}${backendArgs ? ` ${backendArgs}` : ""} ${invocationArgs}`,
    "  else",
    `    (${envAssignments ? `${envAssignments} ` : ""}exec -a ${argv0} ${executable}${backendArgs ? ` ${backendArgs}` : ""} ${invocationArgs})`,
    "  fi",
    "}",
  ].join("\n");
}
```

`createBackendEnvAssignments()` should reuse the existing `createShellEnvAssignment()` helper and join `backend.env` entries with spaces:

```ts
function createBackendEnvAssignments(backend: EmbeddedSearchBackend): string {
  return Object.entries(backend.env ?? {})
    .map(([name, value]) => createShellEnvAssignment(name, value))
    .join(" ");
}
```

- [ ] **Step 3: Keep internal-cli unchanged**

Do not alter `internal-cli` behavior in this task. The current passthrough is the fallback path.

- [ ] **Step 4: Run tests**

Run:

```bash
pnpm --filter @spark/adapters test -- embedded-search-prelude.test.ts bash-startup-script.test.ts
```

Expected: PASS.

---

### Task 9: Add Real Execution Tests With Stub Binaries

**Files:**
- Modify: `apps/spark-cli/packages/adapters/tests/exec.test.ts`
- Modify: `apps/spark-cli/packages/core/tests/bash-handler.test.ts`

**Interfaces:**
- Verifies: Bash prelude actually sources `.sh` and reaches `argv0-dispatch`

- [ ] **Step 1: Add fake spark dispatcher fixture in test**

In adapters exec tests, create a temporary executable script:

```sh
#!/usr/bin/env sh
case "${ARGV0:-$(basename "$0")}" in
  bfs) printf 'BFS:%s\n' "$*" ;;
  ugrep) printf 'UGREP:%s\n' "$*" ;;
  rg) printf 'RG:%s\n' "$*" ;;
  *) printf 'SPARK:%s\n' "$*" ;;
esac
```

- [ ] **Step 2: Execute shell command through adapter**

Test command:

```ts
const result = await adapter.run({
  command: {
    mode: "shell",
    command: 'find . -maxdepth 1 -type f; grep -R needle .',
    shellProfile: "posix-bash",
  },
  bashPrelude: {
    kind: "embedded-search",
    backend: { kind: "argv0-dispatch", command: fakeZcodePath },
  },
  cwd: tempDir,
  timeoutMs: 30_000,
  outputLimit: { maxInlineBytes: 1_000_000, maxBufferBytes: 1_000_000, persistOutput: "none" },
  trace: { sessionId: "s", turnId: "t", attributes: { toolCallId: "c" } } as never,
});
```

Expected stdout contains:

```text
BFS:-S dfs -regextype findutils-default . -maxdepth 1 -type f
UGREP:-G --ignore-files --hidden -I --exclude-dir=.git --exclude-dir=.svn --exclude-dir=.hg --exclude-dir=.bzr --exclude-dir=.jj --exclude-dir=.sl -R needle .
```

- [ ] **Step 3: Run tests**

Run:

```bash
pnpm --filter @spark/adapters test -- exec.test.ts
pnpm --filter @spark/core test -- bash-handler.test.ts
```

Expected: PASS.

---

### Task 10: Manual Verification With Real Binaries

**Files:**
- No source changes

**Interfaces:**
- Verifies: actual `bfs` / `ugrep` behavior

- [ ] **Step 1: Verify runtime assets exist**

Run on each target machine:

```bash
echo "$SPARK_BFS_BINARY"
echo "$SPARK_UGREP_BINARY"
"$SPARK_BFS_BINARY" --version
"$SPARK_UGREP_BINARY" --version
```

Expected:

```text
bfs 4.1.1
ugrep 7.5.0
```

- [ ] **Step 2: Verify Bash alias behavior through Spark**

Run a Bash tool call in a Spark session:

```bash
tmp=$(mktemp -d)
mkdir -p "$tmp/.git" "$tmp/src" "$tmp/.hidden"
printf 'needle visible\n' > "$tmp/src/a.txt"
printf 'needle git\n' > "$tmp/.git/config"
printf 'needle hidden\n' > "$tmp/.hidden/b.txt"
find "$tmp" -maxdepth 3 -type f -name '*.txt' -print | sort
grep -R -n needle "$tmp" | sort
rm -rf "$tmp"
```

Expected:

- `find` includes `src/a.txt` and `.hidden/b.txt`。
- `grep` includes `src/a.txt` and `.hidden/b.txt`。
- `grep` excludes `.git/config` because `--exclude-dir=.git` is applied。

- [ ] **Step 3: Verify fallback**

Unset binary env vars and run:

```bash
env -u SPARK_BFS_BINARY -u SPARK_UGREP_BINARY spark --version
```

Then run a Bash `find` / `grep` command in a session.

Expected:

- No startup crash。
- Backend resolver returns `internal-cli`。
- Search still works with current best-effort fallback。

---

## V1 Decisions

1. Versions strictly pinned to: `rg 14.1.1`, `bfs 4.1.1`, `ugrep 7.5.0`.
2. `rg` / `bfs` / `ugrep` must all cover the full supported platform matrix in Spark's own prebuilt artifact source: `darwin-arm64`, `darwin-x64`, `linux-arm64`, `linux-x64`, `win32-arm64`, `win32-x64`.
3. Windows arm64 is a v1 required platform because the current desktop build/release flow already covers it. When the internal source lacks `bfs.exe` / `ugrep.exe` / `rg.exe`, the corresponding prepare/package job must fail.
4. The runtime resolver keeps the defensive test of "env missing or not executable means `argv0-dispatch` is not enabled", but that is only for corrupted installs, dev mode, or manual execution, not a release-permitted degradation semantic.
5. SEA v1 does not embed `bfs` / `ugrep` directly into the single-file binary; the SEA artifact must consume the same set of search binaries through external runtime asset/env injection. The SEA smoke test must verify the successful injection path; a defensive fallback is allowed when assets are missing, but not as a formal evaluation/release configuration.

## Verification Commands

Run focused tests:

```bash
pnpm --filter @spark/shared test -- runtimeToolRuntime.test.ts
pnpm --filter @spark/services test -- runtimeToolResolver.test.ts
pnpm --filter @spark/desktop test -- searchRuntimeToolsManifest.test.ts download-search-runtime-tool.test.ts runtime-asset-scripts.test.ts preparePrebuildsReleaseReuse.test.ts
pnpm --filter @spark/cli test -- bundled-search-multicall.test.ts
pnpm --filter @spark/bootstrap test -- embedded-search-backend.test.ts
pnpm --filter @spark/adapters test -- embedded-search-prelude.test.ts bash-startup-script.test.ts exec.test.ts
pnpm --filter @spark/core test -- bash-handler.test.ts
```

Run required repo gates:

```bash
pnpm typecheck
pnpm lint
```

Run manual smoke:

```bash
pnpm --filter @spark/desktop prepare:runtime-assets
pnpm --filter @spark/cli build
pnpm --filter @spark/cli build:sea
```

Run platform asset preflight before publishing:

```bash
for platform_key in darwin-arm64 darwin-x64 linux-arm64 linux-x64 win32-arm64 win32-x64; do
  os=${platform_key%-*}
  arch=${platform_key##*-}
  SPARK_TARGET_OS="$os" SPARK_TARGET_ARCH="$arch" pnpm --filter @spark/desktop prepare:rg
  SPARK_TARGET_OS="$os" SPARK_TARGET_ARCH="$arch" pnpm --filter @spark/desktop prepare:bfs
  SPARK_TARGET_OS="$os" SPARK_TARGET_ARCH="$arch" pnpm --filter @spark/desktop prepare:ugrep
done
```

## Acceptance Criteria

- Provider-visible embedded branch remains unchanged.
- With valid `SPARK_BFS_BINARY` and `SPARK_UGREP_BINARY`, Bash `find` / `grep` are routed through argv0 shell functions.
- Without valid bundled binaries, behavior falls back to existing `internal-cli` / system command path without command hangs or empty output.
- `grep` receives the exact default args and bypass list defined in Global Constraints.
- `find` receives the exact default args defined in Global Constraints.
- macOS zsh, macOS bash, Linux bash, Windows Git Bash, and Windows cmd are all covered by unit tests; cmd does not source POSIX shell functions.
- For every supported desktop platform (`darwin-arm64`, `darwin-x64`, `linux-arm64`, `linux-x64`, `win32-arm64`, `win32-x64`), `prepare:rg`, `prepare:bfs`, and `prepare:ugrep` produce executable packaged binaries under `packages/desktop/bundled-tools/<platform>/<tool>/`.
- Remote resource manifests include `ripgrep`, `bfs`, and `ugrep` for every remote platform (`darwin-arm64`, `darwin-x64`, `linux-arm64`, `linux-x64`).
- SEA smoke verifies the same `SPARK_RG_BINARY`, `SPARK_BFS_BINARY`, and `SPARK_UGREP_BINARY` injection path works with built SEA output.
