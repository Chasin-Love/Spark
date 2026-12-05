import { spawn } from "node:child_process";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { dirname, join, resolve } from "node:path";
import { isRealComputerUseProducerInstalled } from "../packages/desktop/scripts/computer-use-producer.mjs";
import { resolveDevDesktopWindowsCuaEnv } from "./dev-desktop-cua-env.mjs";
import { withPinnedNodePath } from "./mise-toolchain-env.mjs";
import { quoteArgsForWindowsShell } from "./spawn-command.mjs";

const requestedEnv = process.argv[2]?.trim().toLowerCase();
const agentBytecode = process.argv.slice(3).includes("--agent-bytecode");
if (requestedEnv !== "test" && requestedEnv !== "production") {
  console.error("Usage: node scripts/dev-desktop-env.mjs <test|production> [--agent-bytecode]");
  process.exit(1);
}

const repoRoot = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const pnpmCommand = process.platform === "win32" ? "pnpm.cmd" : "pnpm";
// The Computer Use Helper is provided only by the real producer; under the open-source placeholder package no Helper is built and no Helper environment is injected.
// See docs/desktop/computer-use-producer-detection.md.
const hasComputerUseProducer = isRealComputerUseProducerInstalled({
  desktopPackageRoot: join(repoRoot, "packages", "desktop"),
});
const computerUseDevEnv = hasComputerUseProducer ? await resolveComputerUseDevEnv() : {};

async function resolveComputerUseDevEnv() {
  const { DEV_HELPER_APP_NAME } = await import("@spark/cua/broker/helperConstants");
  const sourceBuiltCuaHelperVersion = JSON.parse(
    readFileSync(join(repoRoot, "package.json"), "utf8"),
  ).version;
  if (typeof sourceBuiltCuaHelperVersion !== "string" || !sourceBuiltCuaHelperVersion.trim()) {
    throw new Error("Root package.json must define the Dev Computer Use Helper version");
  }
  const sourceBuiltCuaHelperApp = join(
    repoRoot,
    "packages",
    "desktop",
    "dist-cua-helper",
    DEV_HELPER_APP_NAME,
  );
  return {
    // Standard dev launch must test the Helper built from this checkout.
    // Falling back to ~/.spark can silently reuse a same-version stale
    // Helper and make native changes appear verified when they never ran.
    SPARK_CUA_BUNDLED_HELPER_APP_PATH: sourceBuiltCuaHelperApp,
    SPARK_CUA_HELPER_VERSION: sourceBuiltCuaHelperVersion,
    // Keep Dev Desktop separate from signed Stable/Preview and standalone MCP installs.
    SPARK_CUA_HELPER_INSTALL_VARIANT: "dev-desktop",
    // Fix rationale: passing only the bundled path does not enter unsigned-local's same-version content refresh branch,
    // so a standard dev start keeps reusing the Helper in ~/.spark whose native ABI has gone stale.
    ...(process.platform === "darwin" ? { SPARK_CUA_HELPER_ALLOW_UNSIGNED_LOCAL: "1" } : {}),
    // The Windows counterpart: by default bind the CUA runtime to the producer installed in this checkout,
    // otherwise host reads resources/tools/cua-helper, which doesn't exist under dev. See dev-desktop-cua-env.mjs.
    ...resolveDevDesktopWindowsCuaEnv({
      platform: process.platform,
      repoRoot,
      env: process.env,
    }),
  };
}

function run(command, args) {
  return new Promise((resolveRun, rejectRun) => {
    // On Windows, shell:true only joins arguments with spaces; when the repo path contains spaces (e.g. E:\Z Code\...)
    // cmd truncates the script path of node <script> into E:\Z and reports Cannot find module, so quotes are added first.
    const spawnArgs = process.platform === "win32" ? quoteArgsForWindowsShell(args) : args;
    // Join into one command string on Windows: same command line, no Node DEP0190 warning.
    const useShell = process.platform === "win32";
    const child = spawn(useShell ? [command, ...spawnArgs].join(" ") : command, useShell ? [] : spawnArgs, {
      cwd: repoRoot,
      env: withPinnedNodePath(
        {
          ...process.env,
          SPARK_ENV: requestedEnv,
          SPARK_DESKTOP_AGENT_BYTECODE: agentBytecode ? "1" : "0",
          ...computerUseDevEnv,
        },
        process.execPath,
      ),
      stdio: "inherit",
      // Windows .cmd/.bat executables (pnpm.cmd, npm.cmd, etc.) require shell: true
      shell: process.platform === "win32",
    });

    child.on("error", rejectRun);
    child.on("exit", (code, signal) => {
      if (code === 0) {
        resolveRun();
        return;
      }
      rejectRun(
        new Error(
          signal
            ? `${command} exited with signal ${signal}`
            : `${command} exited with code ${code ?? "unknown"}`,
        ),
      );
    });
  });
}

try {
  if (process.platform === "darwin" && hasComputerUseProducer) {
    await run(process.execPath, [
      resolve(repoRoot, "scripts/build-cua-helper-app.mjs"),
      "--allow-unsigned-launcher-local-dev",
    ]);
  }
  // The public dev scripts delegate here instead of invoking the package's
  // `dev` lifecycle directly, so pnpm will not run `pre-dev` automatically.
  // Preserve its runtime-asset preparation and stale `out` cleanup explicitly
  // before rebuilding bundles or starting Electron.
  await run(pnpmCommand, ["--filter", "@spark/desktop", "pre-dev"]);
  // On Windows, use "node" (resolved via PATHEXT) to avoid "C:\Program Files\..." space issues
  await run(process.platform === "win32" ? "node" : process.execPath, [
    resolve(repoRoot, "scripts/build-desktop-agent-cli.mjs"),
  ]);
  if (agentBytecode) {
    await run(process.platform === "win32" ? "node" : process.execPath, [
      resolve(repoRoot, "scripts/build-desktop-agent-bytecode.mjs"),
    ]);
  }
  await run(pnpmCommand, ["--filter", "@spark/desktop", "dev:runtime"]);
} catch (error) {
  console.error(error instanceof Error ? error.message : error);
  process.exit(1);
}
