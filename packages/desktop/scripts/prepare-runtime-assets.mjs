#!/usr/bin/env node

import process from "node:process";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { resolveNativeSearchReleasePlan } from "../../../scripts/native-search-tools-config.mjs";
import { runCommand } from "../../../scripts/spawn-command.mjs";
import { getTargetPlatform } from "./target-platform.mjs";
import { isRealComputerUseProducerInstalled } from "./computer-use-producer.mjs";

const scriptDir = dirname(fileURLToPath(import.meta.url));
const desktopRoot = resolve(scriptDir, "..");
const pnpmCommand = process.platform === "win32" ? "pnpm.cmd" : "pnpm";
const target = getTargetPlatform();
const nativeSearchReleasePlan = resolveNativeSearchReleasePlan({
  platform: target.os,
  arch: target.arch,
});
// The Windows Chrome import entry is not enabled, and continuing to compile the helper in the default build would add CI time and release signing surface.
// Keep the explicit switch, so that when the entry is restored later the existing native implementation and supply-chain verification can still be reused.
const shouldPrepareWindowsBrowserImportHelper =
  target.os === "win32" && process.env.SPARK_ENABLE_WINDOWS_BROWSER_IMPORT === "1";
// The Windows Computer Use Helper is provided by the real producer; the open-source placeholder package has no Helper runtime, so preparation is skipped.
const shouldPrepareWindowsCuaHelper =
  target.os === "win32" && isRealComputerUseProducerInstalled({ desktopPackageRoot: desktopRoot });
// The snap data source of the CUA permission floating window. macOS only; when swiftc is missing the script itself degrades to a skip (the floating window fails open
// to the bottom of the screen and is still usable), so attaching it unconditionally on darwin does not make the build fragile.
const shouldPrepareMacosWindowBounds = target.os === "darwin";

// The local desktop package no longer bundles the glm native binary (prepare:glm), and instead bundles the agent's JS bundle (prepare:agent-bundle),
// which is executed at runtime by the app's Electron Node runtime. Source Server resources are handled by the separate stage:remote-assets entry.
const localRuntimeScripts = [
  "prepare:agent-bundle",
  ...(target.os === "win32" ? ["prepare:windows-runtime-host"] : []),
  ...(shouldPrepareWindowsCuaHelper ? ["prepare:windows-cua-helper"] : []),
  ...(nativeSearchReleasePlan.enabled ? ["prepare:native-search"] : []),
  ...(shouldPrepareWindowsBrowserImportHelper ? ["prepare:browser-import-helper"] : []),
  // The Windows entries of preinstalled tools are all provided by this shim; when it is missing the entries cannot be written.
  ...(target.os === "win32" ? ["prepare:preinstalled-entry-shim"] : []),
  ...(shouldPrepareMacosWindowBounds ? ["prepare:macos-window-bounds"] : []),
];

function runTimedPnpmScript(scriptName) {
  const startMs = Date.now();
  console.log(`[ci][timer] prepare-runtime-assets:${scriptName} start`);
  try {
    runCommand(pnpmCommand, [scriptName], {
      cwd: desktopRoot,
      env: process.env,
    });
  } finally {
    console.log(
      `[ci][timer] prepare-runtime-assets:${scriptName} end duration_ms=${Date.now() - startMs}`,
    );
  }
}

for (const scriptName of localRuntimeScripts) {
  runTimedPnpmScript(scriptName);
}
