#!/usr/bin/env node

import process from "node:process";
import { existsSync, readFileSync } from "node:fs";
import { delimiter, dirname, join, resolve } from "node:path";
import { homedir } from "node:os";
import { fileURLToPath } from "node:url";
import { runCommand } from "./spawn-command.mjs";
import { clearHoistedPatchedDependencyTargets } from "./bootstrap-patched-dependencies.mjs";

const scriptDir = dirname(fileURLToPath(import.meta.url));
const rootDir = resolve(scriptDir, "..");
const gitCommand = "git";
const withRemoteAssets = process.argv.includes("--with-remote");

function prependPathEntries(pathValue, entries) {
  const currentEntries = pathValue ? pathValue.split(delimiter) : [];
  return [...entries, ...currentEntries].join(delimiter);
}

function resolvePinnedNodeBin() {
  if (process.platform === "win32") {
    return undefined;
  }

  const miseConfigPath = resolve(rootDir, "mise.toml");
  if (!existsSync(miseConfigPath)) {
    return undefined;
  }

  const miseConfig = readFileSync(miseConfigPath, "utf8");
  const match = miseConfig.match(/^\s*node\s*=\s*"([^"]+)"/m);
  const version = match?.[1]?.trim();
  if (!version) {
    return undefined;
  }

  const nvmNodeBin = join(homedir(), ".nvm", "versions", "node", `v${version}`, "bin");
  return existsSync(nvmNodeBin) ? nvmNodeBin : undefined;
}

function resolveUserPnpmBin() {
  if (process.platform === "win32") {
    return undefined;
  }

  const pnpmBin = join(homedir(), "Library", "pnpm");
  return existsSync(join(pnpmBin, "pnpm")) ? pnpmBin : undefined;
}

function resolvePnpmCommand() {
  if (!withRemoteAssets) {
    return process.platform === "win32" ? "pnpm.cmd" : "pnpm";
  }

  const userPnpmBin = resolveUserPnpmBin();
  if (userPnpmBin) {
    return join(userPnpmBin, process.platform === "win32" ? "pnpm.cmd" : "pnpm");
  }

  return process.platform === "win32" ? "pnpm.cmd" : "pnpm";
}

function resolveBootstrapWithRemoteEnv(baseEnv = process.env) {
  if (!withRemoteAssets) {
    return {};
  }

  // Fix rationale: dev:desktop uses the production account by default; if a remote build kept the generic test defaults,
  // production credentials would be sent to the test model address and come back 401. The entry point picks the environment uniformly and passes it to all build child processes.
  const sparkEnv = baseEnv.SPARK_ENV?.trim().toLowerCase() || "production";
  if (sparkEnv !== "test" && sparkEnv !== "production") {
    throw new Error(`Invalid SPARK_ENV for bootstrap:with-remote: ${sparkEnv}`);
  }

  const pathEntries = [resolvePinnedNodeBin(), resolveUserPnpmBin()].filter(Boolean);

  return {
    SPARK_ENV: sparkEnv,
    // bootstrap:with-remote is the manual remote-resource initialization entry point; in automation and other non-TTY environments
    // pnpm install may ask to confirm cleaning node_modules. The confirmation is disabled only on this entry point; CI/production build commands are unchanged.
    HUSKY: "0",
    PNPM_CONFIG_CONFIRM_MODULES_PURGE: "false",
    npm_config_confirm_modules_purge: "false",
    // Remote assets and the bootstrap build in the same round trigger a large number of workspace builds.
    // The peak reduction here is limited to the bootstrap:with-remote child process; the global semantics of build/build:bootstrap are untouched.
    PNPM_CONFIG_WORKSPACE_CONCURRENCY: "1",
    SPARK_BOOTSTRAP_WITH_REMOTE: "1",
    ...(pathEntries.length > 0
      ? {
          PATH: prependPathEntries(baseEnv.PATH, pathEntries),
        }
      : {}),
  };
}

const bootstrapWithRemoteEnv = resolveBootstrapWithRemoteEnv();
const pnpmCommand = resolvePnpmCommand();

function runGit(args) {
  runCommand(gitCommand, args, {
    cwd: rootDir,
    env: process.env,
  });
}

function runPnpm(args, options = {}) {
  runCommand(pnpmCommand, args, {
    cwd: rootDir,
    env: {
      ...process.env,
      ...bootstrapWithRemoteEnv,
      ...options.env,
    },
  });
}

function runBootstrapServerBuild() {
  const serverDir = resolve(rootDir, "packages/server");

  // bootstrap:with-remote's final build used to reuse build:bootstrap, which made the @spark/server build
  // nest pnpm run build:remote again inside it; on local low-memory machines the tsx/esbuild child processes easily stall or get killed.
  // Nor can the build be skipped just because dist files exist: in development the version often doesn't change, and an old entry-http or remote bundle
  // would keep local/remote running the old protocol. Only the low-memory optimization of running the equivalent entry point directly is kept here; CI and production build scripts stay as they were.
  runCommand(process.execPath, [resolve(rootDir, "node_modules/tsup/dist/cli-default.js")], {
    cwd: serverDir,
    env: {
      ...process.env,
      ...bootstrapWithRemoteEnv,
    },
  });
  runCommand(
    process.execPath,
    [resolve(rootDir, "node_modules/tsx/dist/cli.mjs"), "build-remote.ts"],
    {
      cwd: serverDir,
      env: {
        ...process.env,
        ...bootstrapWithRemoteEnv,
      },
    },
  );
}

function runBootstrapE2eReportBuild() {
  const e2eReportDir = resolve(rootDir, "packages/e2e-report");
  // Bugfix: bootstrap:with-remote's final build must not nest pnpm build:node again.
  // On low-memory machines the pnpm shim + tsc get SIGKILLed; the equivalent entry point is executed directly only inside the bootstrap runner.
  runCommand(
    process.execPath,
    [resolve(rootDir, "node_modules/typescript/bin/tsc"), "-p", "tsconfig.json"],
    {
      cwd: e2eReportDir,
      env: {
        ...process.env,
        ...bootstrapWithRemoteEnv,
      },
    },
  );
  runCommand(process.execPath, [resolve(rootDir, "node_modules/vite/bin/vite.js"), "build"], {
    cwd: e2eReportDir,
    env: {
      ...process.env,
      ...bootstrapWithRemoteEnv,
    },
  });
}

function runBootstrapStreamAnimateBuild() {
  const streamAnimateDir = resolve(rootDir, "packages/stream-animate");
  // Bugfix: when bootstrap:with-remote runs the final build serially, still running stream-animate's tsc through pnpm
  // can still hit the shim being SIGKILLed; the equivalent entry point is executed directly only inside the bootstrap runner.
  runCommand(
    process.execPath,
    [resolve(rootDir, "node_modules/typescript/bin/tsc"), "-p", "tsconfig.server.json"],
    {
      cwd: streamAnimateDir,
      env: {
        ...process.env,
        ...bootstrapWithRemoteEnv,
      },
    },
  );
  runCommand(process.execPath, [resolve(rootDir, "node_modules/vite/bin/vite.js"), "build"], {
    cwd: streamAnimateDir,
    env: {
      ...process.env,
      ...bootstrapWithRemoteEnv,
    },
  });
}

function runBootstrapDesktopBuild() {
  const desktopDir = resolve(rootDir, "packages/desktop");
  // bootstrap:with-remote's goal is to finish remote resources and local runtime initialization.
  // Triggering the desktop app bundle as well would enter the tsup/vite path in the production build script and get SIGKILLed on a local low-memory machine.
  // Only build meta is kept here inside the bootstrap runner; production/CI build:no-runtime-assets keeps its original semantics.
  runCommand(process.execPath, ["scripts/build-metadata.mjs"], {
    cwd: desktopDir,
    env: {
      ...process.env,
      ...bootstrapWithRemoteEnv,
    },
  });
  console.log("[bootstrap:with-remote] skip desktop app bundle build; runtime assets are prepared");
}

function runBootstrapWithRemoteBuild() {
  for (const filter of ["@spark/rpc", "@spark/web", "@spark/formal-proof"]) {
    // pnpm -r would start several Vite/esbuild/tsup concurrently during bootstrap:with-remote's final build phase.
    // Remote assets already consumed one memory peak, so package builds are explicitly serialized here without changing the build:bootstrap/CI commands.
    runPnpm(["--filter", filter, "build"]);
  }
  runBootstrapE2eReportBuild();
  runBootstrapStreamAnimateBuild();
  runBootstrapServerBuild();
  runBootstrapDesktopBuild();
}

runGit(["submodule", "update", "--init", "--recursive", "apps/spark-cli"]);

const clearedPatchedDependencies = await clearHoistedPatchedDependencyTargets({
  rootDir,
  packageJsonPath: resolve(rootDir, "package.json"),
});
if (clearedPatchedDependencies.length > 0) {
  console.log(
    `[bootstrap] refreshed hoisted patched dependencies: ${clearedPatchedDependencies.join(", ")}`,
  );
}

runPnpm(withRemoteAssets ? ["install", "--config.confirmModulesPurge=false"] : ["install"]);

// The Desktop runtime entry point only prepares local resources; the Source Server archive is handled by the explicit remote entry point below.
runPnpm(["prepare:desktop-runtime"]);

if (withRemoteAssets) {
  runBootstrapWithRemoteBuild();
  // Bug rationale: R3 first install only consumes the Source Server archive, while the old bootstrap only generated the legacy
  // manifest/components, so development kept hitting the historical dist-release in gitignore.
  // Placed after the final workspace build, so the archive collects this round's freshest compiled output.
  runPnpm(["--filter", "@spark/server-cli", "stage:remote-assets"]);
} else {
  runPnpm(["run", "build:bootstrap"]);
}
