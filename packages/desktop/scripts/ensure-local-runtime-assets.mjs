#!/usr/bin/env node
import { isRuntimeHostReady } from "../../../scripts/build-windows-runtime-host.mjs";

import { existsSync, rmSync } from "node:fs";
import { join, resolve } from "node:path";
import process from "node:process";
import {
  resolveNativeSearchBuildPlan,
  resolveNativeSearchReleasePlan,
} from "../../../scripts/native-search-tools-config.mjs";
import { verifyBuiltNativeSearchTools } from "../../../scripts/native-search-tools-verify.mjs";
import { runCommand } from "../../../scripts/spawn-command.mjs";
import { getTargetPlatform } from "./target-platform.mjs";

const desktopRoot = resolve(import.meta.dirname, "..");
const target = getTargetPlatform();
const bundledToolsRoot = join(desktopRoot, "bundled-tools", target.key);
const pnpmCommand = process.platform === "win32" ? "pnpm.cmd" : "pnpm";
const nativeSearchReleasePlan = resolveNativeSearchReleasePlan({
  platform: target.os,
  arch: target.arch,
});
const nativeSearchBuildPlan = nativeSearchReleasePlan.enabled
  ? resolveNativeSearchBuildPlan({
      platform: target.os,
      arch: target.arch,
      outputDir: bundledToolsRoot,
    })
  : undefined;
// The Windows Chrome import entry is not enabled, and the default dev start should not treat the optional helper as a required local resource.
// When explicitly opted in, keep using the original on-demand build, to avoid deleting code needed for a future restoration.
const shouldRequireWindowsBrowserImportHelper =
  target.os === "win32" && process.env.SPARK_ENABLE_WINDOWS_BROWSER_IMPORT === "1";
// The CUA permission floating window relies on spark-window-bounds to read the system settings window bounds in order to snap. This Swift artifact is
// excluded by .gitignore (the repo hygiene gate forbids committing artifacts); the production chain prepare:runtime-assets builds it on darwin,
// and the dev chain must also ensure it - after a fresh checkout, a worktree switch or clearing resources, the binary is missing, and the watcher spawn
// fails open after ENOENT: the floating window still shows, only no longer follows the system settings window, with no error at all, so the problem can only be found by reading logs.
// When Xcode CLT is missing the build script itself warns and exits 0; here it is still kept as not ready, at worst running a one-second script once more per dev start.
const shouldRequireMacosWindowBounds = target.os === "darwin";

function isNativeSearchReady() {
  if (!nativeSearchBuildPlan) return true;
  const requiredPaths = nativeSearchReleasePlan.runtimeToolIds.map(
    (toolId) => nativeSearchBuildPlan.binaries[toolId],
  );
  if (requiredPaths.some((binaryPath) => !binaryPath || !existsSync(binaryPath))) {
    return false;
  }

  try {
    verifyBuiltNativeSearchTools({
      bfsPath: nativeSearchBuildPlan.bfsPath,
      rgPath: nativeSearchBuildPlan.rgPath,
      ugrepPath: nativeSearchBuildPlan.ugrepPath,
      platform: nativeSearchBuildPlan.platform,
      arch: nativeSearchBuildPlan.arch,
    });
    return true;
  } catch (error) {
    // The native sidecar is not in Git, and after switching branches an outdated file (version, architecture or ABI) may remain.
    // Reuse the official build verifier to decide ready, to avoid continuing to run old artifacts merely because the path exists.
    console.warn(
      `[ensure-local-runtime-assets] embedded search validation failed: ${error instanceof Error ? error.message : String(error)}`,
    );
    // When the ABI or feature contract check fails, clear the generated output, ensuring the next prepare unpacks again from the repo archive.
    for (const binaryPath of requiredPaths) {
      rmSync(binaryPath, { force: true });
    }
    return false;
  }
}

const REQUIRED_LOCAL_RUNTIME_ASSETS = [
  ...(target.os === "win32"
    ? [
        {
          label: "Windows runtime host",
          script: "prepare:windows-runtime-host",
          isReady: () => isRuntimeHostReady(join(bundledToolsRoot, "runtime-host"), target.arch),
        },
      ]
    : []),
  ...(nativeSearchReleasePlan.enabled
    ? [
        {
          label: "embedded search",
          script: "prepare:native-search",
          isReady: isNativeSearchReady,
        },
      ]
    : []),
  ...(shouldRequireWindowsBrowserImportHelper
    ? [
        {
          label: "Windows browser import helper",
          script: "prepare:browser-import-helper",
          isReady: () =>
            existsSync(join(bundledToolsRoot, "browser-import", "spark-browser-import-helper.exe")),
        },
      ]
    : []),
  ...(target.os === "win32"
    ? [
        {
          // The Windows entries of preinstalled tools are all provided by this shim; when it is missing the entries cannot be written.
          label: "Windows preinstalled entry shim",
          script: "prepare:preinstalled-entry-shim",
          isReady: () =>
            existsSync(
              join(
                bundledToolsRoot,
                "preinstalled-entry-shim",
                "spark-preinstalled-entry-shim.exe",
              ),
            ),
        },
      ]
    : []),
  ...(shouldRequireMacosWindowBounds
    ? [
        {
          label: "macOS window bounds helper",
          script: "prepare:macos-window-bounds",
          isReady: () =>
            existsSync(
              join(desktopRoot, "resources", "macos-window-bounds", "spark-window-bounds"),
            ),
        },
      ]
    : []),
];

const missingAssets = [];
for (const asset of REQUIRED_LOCAL_RUNTIME_ASSETS) {
  if (!(await asset.isReady())) {
    missingAssets.push(asset);
  }
}

if (missingAssets.length === 0) {
  console.log(`[ensure-local-runtime-assets] all local runtime assets are ready for ${target.key}`);
  process.exit(0);
}

// The dev state needs to find missing local sidecars/helpers before Electron starts, instead of reporting an error only when they are really used.
// Here, before Electron starts, only the embedded search sidecar and platform helper needed by the current dev path are self-checked.
// The Agent bundle is built later by build-desktop-agent-cli, and the dev-state resolver prefers the workspace dist,
// so it is outside the scope of this self-check.
for (const asset of missingAssets) {
  console.log(
    `[ensure-local-runtime-assets] preparing ${asset.label} because local runtime asset is missing or incomplete`,
  );
  runCommand(pnpmCommand, [asset.script], {
    cwd: desktopRoot,
    env: process.env,
  });
}
