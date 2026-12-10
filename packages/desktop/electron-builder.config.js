/* eslint-disable max-lines -- Electron Builder config keeps related packaging hooks together so build order stays explicit. */
import { cpSync, existsSync, mkdirSync, mkdtempSync, rmSync } from "node:fs";
import { readdir, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { createRequire } from "node:module";
import { HELPER_APP_NAME } from "@spark/cua/broker/helperConstants";
import { runCommand, runCommandAndReadStdout } from "../../scripts/spawn-command.mjs";
import { loadBuiltinProviderConfig } from "../../scripts/builtin-provider-config.mjs";
import { noticesFileName, stageElectronNotices } from "../../scripts/third-party-notices.mjs";
import { resolveNativeSearchReleasePlan } from "../../scripts/native-search-tools-config.mjs";
import { getBuildMetadata } from "./scripts/build-metadata.mjs";
import { collectRuntimeModuleClosureEntries } from "./scripts/runtime-dependency-closure.mjs";
import {
  resolvePackagedNodePtyPrebuildPath,
  restoreTargetNodePtyPrebuild,
} from "./scripts/node-pty-package-assets.mjs";
import { cleanupPackagedSourcemaps } from "./scripts/packaged-sourcemap-cleanup.mjs";
import { pruneIncompatiblePlatformPackages } from "./scripts/packaged-platform-dependency-prune.mjs";
import { getTargetPlatform } from "./scripts/target-platform.mjs";
import {
  resolveDesktopArtifactSuffix,
  resolveDesktopProductIdentity,
} from "./scripts/desktop-product-identity.mjs";
import { createWindowsPowerShellSecurityArgs } from "./scripts/powershell-command.mjs";
import { writeWindowsUpdatePublisher } from "./scripts/windows-update-publisher.mjs";
import {
  isSharpRequiredByComputerUse,
  verifyStagedSharp,
} from "./scripts/sharp-package-assets.mjs";
import { isRealComputerUseProducerInstalled } from "./scripts/computer-use-producer.mjs";
import {
  MAC_ELECTRON_LANGUAGES,
  findMissingMacElectronLocales,
  resolveMacElectronFrameworkResourcesDir,
} from "./scripts/mac-electron-locales.mjs";
import { verifyStagedKoffi } from "./scripts/koffi-package-assets.mjs";
import {
  finalizePackagedWindowsCuaHelper,
  resolveElectronBuilderWindowsTarget,
} from "./scripts/windows-cua-helper-assets.mjs";
import {
  findDesktopNativePackageViolations,
  createDesktopNativePackagePrunePatterns,
  parseAsarListWithPackState,
} from "./scripts/desktop-native-package-policy.mjs";
import { replaceAppAsarFromStaging } from "./scripts/app-asar-repack.mjs";
import {
  patchNsisInstallSectionFile,
  patchNsisInstallUtilFile,
  restoreNsisInstallSectionFileSync,
} from "./scripts/patch-nsis-install-section.mjs";

const buildMetadata = getBuildMetadata();
const targetPlatform = getTargetPlatform();
// Reason for the fix: the Windows Chrome import entry is temporarily hidden, and the default installer should no longer carry, sign or verify the native helper.
// The code and the full supply chain are kept behind an explicit opt-in, to make future restoration easy without affecting the current release flow.
const shouldPackageWindowsBrowserImportHelper =
  targetPlatform.os === "win32" && process.env.SPARK_ENABLE_WINDOWS_BROWSER_IMPORT === "1";
const builtinProviderConfig = await loadBuiltinProviderConfig();
const desktopProductIdentity = resolveDesktopProductIdentity({
  ...process.env,
  SPARK_ENV: builtinProviderConfig.environment,
});
const nativeSearchReleasePlan = resolveNativeSearchReleasePlan({
  platform: targetPlatform.os,
  arch: targetPlatform.arch,
});
const rawMacSigningIdentity = process.env.APPLE_SIGNING_IDENTITY || process.env.CSC_NAME;
const macSigningIdentity =
  rawMacSigningIdentity?.replace(/^Developer ID Application:\s*/, "") ?? null;
const shouldEnableMacSigning =
  process.env.SPARK_ENABLE_MAC_SIGN === "1" && Boolean(macSigningIdentity);
const workspaceRoot = resolve(import.meta.dirname, "../..");
const desktopPackageRoot = import.meta.dirname;
// The Computer Use Helper (macOS .app, Windows runtime) is packaged only with a real producer; under the open-source placeholder package, bundled resources and verification are skipped.
const shouldPackageComputerUseHelper = isRealComputerUseProducerInstalled({ desktopPackageRoot });
const HELPER_FILENAME = "spark-browser-import-helper.exe";
// The Windows entry shim of the preinstalled tools is copied into the user's preinstalled bin directory and run directly by the Agent, so it must be signed with the same signature as the App.
const PREINSTALLED_ENTRY_SHIM = "preinstalled-entry-shim/spark-preinstalled-entry-shim.exe";
const BROWSER_IMPORT_HELPER = `browser-import/${HELPER_FILENAME}`;
const runtimeModuleLookupRoots = [
  desktopPackageRoot,
  workspaceRoot,
  resolve(desktopPackageRoot, "node_modules", ".pnpm", "node_modules"),
  resolve(workspaceRoot, "node_modules", ".pnpm", "node_modules"),
];
const desktopDistDir = process.env.SPARK_DESKTOP_DIST_DIR || "dist";
const bundledCuaHelperSource = resolve(
  desktopPackageRoot,
  "bundled-cua-helper",
  targetPlatform.arch,
  HELPER_APP_NAME,
);
const DEFAULT_ELECTRON_MIRROR = "https://npmmirror.com/mirrors/electron/";
// `pnpm exec asar` depends on `.bin/asar`, but when @electron/asar is only a transitive dependency of electron-builder,
// Linux CI (pnpm hoisted) often cannot resolve that binary, and `asar list` exits 1 without running.
// Depend explicitly on @electron/asar and run the CLI directly with Node, to avoid failing to find all shims across platforms.
const requireFromConfig = createRequire(import.meta.url);
let nsisInstallSectionPatched = false;
let nsisInstallSectionOriginalSource = null;
let nsisInstallSectionPath = null;
const desktopElectronVersion = requireFromConfig("./package.json").devDependencies.electron;
const asarCliPath = resolve(
  dirname(requireFromConfig.resolve("@electron/asar/package.json")),
  "bin",
  "asar.js",
);
const REQUIRED_ASAR_RUNTIME_MODULES = [
  "module-details-from-path",
  "@opentelemetry/api-logs",
  // Bugfix: the telemetry OTLP exporter loads sdk-metrics during startup. In pnpm dev state it can be resolved from the
  // workspace root, but electron-builder does not reliably copy this hoisted dependency, causing the installer to crash at startup.
  // Inject sdk-metrics as a closure root, and recursively bring along all of its OpenTelemetry runtime dependencies.
  "@opentelemetry/sdk-metrics",
  // Bugfix: the main process's local TTFT / renderer action tracing exporter uses the OTLP proto export chain. Under the pnpm hoisted layout
  // electron-builder packs otlp-transformer into app.asar but misses copying its transitive dependency protobufjs, and the installed app reports at startup
  // Cannot find module protobufjs/minimal (reproduced on the open-source 3.14.0 arm64 DMG). Take the two proto exporters
  // as closure roots to inject, recursively bringing along the whole chain of otlp-transformer, protobufjs and @protobufjs/*.
  "@opentelemetry/exporter-trace-otlp-proto",
  "@opentelemetry/exporter-metrics-otlp-proto",
  "pngjs",
  // Bugfix: the proxy connectivity probe of @spark/services dynamically require("undici") to get ProxyAgent.
  // Although tsup merges the services code into the main/host artifacts, it does not inline this runtime-required package,
  // and electron-builder output may also miss the hoisted undici, so in the end the mac installer reports at startup Cannot find module "undici".
  // Here undici is force-injected into app.asar just like the other fallback dependencies, to keep the main process from crashing directly in an installed app.
  "undici",
  // node-forge was always written only in the verification list of bundle.mjs and relied on electron-builder to pack it into app.asar itself;
  // this is the same class of hidden risk as yauzl missing pend - a module required by verification must have someone responsible for filling it in. node-forge has no sub-dependencies,
  // and when it is already in the artifact the afterPack scan skips it, not changing the existing packaging result.
  "node-forge",
  // Main statically depends on PKIjs; collect its full closure and verify the artifact, to avoid missing packages after pnpm dedup.
  "pkijs",
  // Since 2.7.0 services added a feedback log compression chain and introduced yazl; 2.6.0 had no such startup-time dependency,
  // under the pnpm hoisted layout yazl may go into app.asar, but its sub-dependency buffer-crc32 does not reliably enter the artifact with the package;
  // here yazl is explicitly injected as a closure root, so that recursive dependency collection also fills in the dependencies the ZIP packaging chain needs.
  "yazl",
  // After yauzl became a direct production dependency of desktop/services, pnpm list --prod dedups the top-level yauzl node
  // into an empty node without sub-dependencies; the pnpm collector of electron-builder goes by the empty node registered first,
  // skipping the later one that carries the full subtree, so app.asar has yauzl but not its runtime dependency pend,
  // which is reported only at the bundle verification stage as "missing runtime dependency pend". Here yauzl is injected as a closure root,
  // consistent with the verification list of bundle.mjs, so that recursive dependency collection fills pend into the artifact as well.
  "yauzl",
  // Bugfix: after the Feishu SDK was externalized by desktop main/host, the installer must be able to resolve it from app.asar at runtime.
  // The scoped package is injected explicitly here, to avoid it being fine in dev state and only reporting Cannot find module when the production package starts.
  "@larksuiteoapi/node-sdk",
  // In production, although ssh2 is packed into app.asar, its dependency chain is occasionally missed by electron-builder when copying.
  // An online error has already appeared: Cannot find module 'asn1' (Require stack: ssh2 keyParser).
  // Here the key dependency chain of ssh2 is injected together, to keep remote SSH connections from failing outright for a missing package in an installed app.
  "asn1",
  "bcrypt-pbkdf",
  "tweetnacl",
  // The pnpm collector of 26.17.0 may still miss deduped transitive dependencies. Expand the full closure from the updater entry,
  // which together with the existing afterPack fill-in and the final artifact verification prevents MODULE_NOT_FOUND from only being exposed after installation.
  "electron-updater",
  // electron-updater -> builder-util-runtime -> debug requires "ms" at runtime.
  // Under the pnpm hoisted layout electron-builder occasionally misses copying this leaf dependency; 3.4.0 (built by ci/cua-v0.3.17)
  // has already triggered, online, the installer reporting at startup Cannot find module 'ms' (Require stack: debug/src/common.js),
  // and the auto-update chain crashes directly. ms is a leaf package, and injecting it explicitly lets debug resolve stably inside app.asar.
  "ms",
];
// pacman dependencies must use package names from the official Arch repositories. The historical default set of electron-builder contains
// the removed libappindicator-gtk3/http-parser, and lacks the runtime libraries Electron actually needs; explicitly
// maintain a minimal runtime closure, to avoid pacman -U failing to resolve dependencies or a missing library being exposed only at startup.
const PACMAN_RUNTIME_DEPENDENCIES = [
  "gtk3",
  "nss",
  "libxss",
  "libxtst",
  "libnotify",
  "alsa-lib",
  "mesa",
  "xdg-utils",
];

const WINDOWS_INSTALL_MANIFEST_NAME = ".spark-install-manifest";

async function writeWindowsInstallManifest(context) {
  if (context.electronPlatformName !== "win32") return;

  const root = context.appOutDir;
  const files = [];
  const visit = async (directory, relativeDirectory = "") => {
    for (const entry of await readdir(directory, { withFileTypes: true })) {
      const relativePath = relativeDirectory ? `${relativeDirectory}/${entry.name}` : entry.name;
      const absolutePath = join(directory, entry.name);
      if (entry.isDirectory()) {
        await visit(absolutePath, relativePath);
      } else if (entry.isFile() || entry.isSymbolicLink()) {
        files.push(relativePath.replaceAll("/", "\\"));
      }
    }
  };

  await visit(root);
  files.sort();
  await writeFile(join(root, WINDOWS_INSTALL_MANIFEST_NAME), `${files.join("\r\n")}\r\n`, "utf8");
}

function resolveElectronDownloadMirror(env = process.env) {
  const existingMirror =
    env.SPARK_ELECTRON_RUNTIME_MIRROR ||
    env.NPM_CONFIG_ELECTRON_MIRROR ||
    env.npm_config_electron_mirror ||
    env.npm_package_config_electron_mirror ||
    env.ELECTRON_MIRROR;
  if (existingMirror?.trim()) {
    return existingMirror.trim();
  }

  return DEFAULT_ELECTRON_MIRROR;
}

function assertPackagedMacElectronLocales(context) {
  if (context.electronPlatformName !== "darwin") return;
  // The .app name follows electron-builder's productFilename, from the same source as the asar path in the same file.
  const resourcesDir = resolveMacElectronFrameworkResourcesDir(
    join(context.appOutDir, `${context.packager.appInfo.productFilename}.app`),
  );
  const missing = findMissingMacElectronLocales(resourcesDir);
  if (missing.length > 0) {
    // When the language pack names do not match, electron-builder silently deletes all lproj, and 3.16.2 lost the video menu copy because of that.
    throw new Error(
      `Packaged Spark is missing Electron locales: ${missing.map((l) => `${l}.lproj`).join(", ")} in ${resourcesDir}`,
    );
  }
}

function assertPackagedCuaHelper(context) {
  if (targetPlatform.os !== "darwin" || !shouldPackageComputerUseHelper) return;
  const appPath = join(
    context.appOutDir,
    `${desktopProductIdentity.productName}.app`,
    "Contents",
    "Resources",
    "cua-helper",
    HELPER_APP_NAME,
  );
  if (!existsSync(appPath)) {
    throw new Error(`Packaged Spark is missing bundled Computer Use Helper: ${appPath}`);
  }
}
const shouldEnableWindowsVsign =
  process.platform === "win32" && process.env.SPARK_ENABLE_WINDOWS_SIGN === "1";
const commandStdoutMaxBuffer = 64 * 1024 * 1024;
// The artifact suffix marks only the backend environment (_TEST); identity is distinguished by productName, and the Preview package of the production backend has no suffix.
const desktopArtifactEnvSuffix = resolveDesktopArtifactSuffix(process.env);

// Preview is an internal signed test package. When CI explicitly turns on macOS signing and there is no identity, it must fail before generating an unsigned package,
// to avoid "the artifact exists" being mistaken for having gone through the same signing chain as the production build.
if (
  desktopProductIdentity.flavor === "preview" &&
  process.env.SPARK_ENABLE_MAC_SIGN === "1" &&
  !macSigningIdentity
) {
  throw new Error(
    "Spark Preview macOS packaging requires APPLE_SIGNING_IDENTITY or CSC_NAME when SPARK_ENABLE_MAC_SIGN=1",
  );
}

const PACKAGING_PRUNE_PATTERNS = [
  "!**/*.map",
  "!**/*.pdb",
  "!**/__tests__/**",
  "!**/test/**",
  "!**/tests/**",
  "!**/example/**",
  "!**/examples/**",
  "!**/README*",
  "!**/CHANGELOG*",
  "!**/CONTRIBUTING*",
  "!**/CODE_OF_CONDUCT*",
  "!**/SECURITY*",
  // The pnpm collector of 26.17 collects packages by the lockfile's all-platform graph, which brings pure build-time dependencies into app.asar
  // (reconciled package by package against the 26.8.1 artifact asar on 2026-10-26: +24MB uncompressed). All of the following have been verified to have zero runtime references:
  // - shadcn is a component scaffolding CLI that @spark/ui wrongly declared in the production slot, together with @ts-morph/ts-morph,
  //   the @babel ecosystem and the caniuse-lite/browserslist/baseline-browser-mapping data packages;
  // - node-gyp/node-addon-api are the build toolchain of the CUA native modules;
  // - cpu-features/nan are optional native acceleration of ssh2, and when absent ssh2 degrades automatically.
  // @babel/runtime may be required at runtime by in-package libraries, so it is re-included right after the whole directory exclusion.
  "!node_modules/shadcn/**",
  "!node_modules/@ts-morph/**",
  "!node_modules/ts-morph/**",
  "!node_modules/@babel/**",
  "node_modules/@babel/runtime/**",
  "!node_modules/caniuse-lite/**",
  "!node_modules/browserslist/**",
  "!node_modules/baseline-browser-mapping/**",
  "!node_modules/node-gyp/**",
  "!node_modules/node-addon-api/**",
  "!node_modules/cpu-features/**",
  "!node_modules/nan/**",
];

function buildDesktopArtifactName(platformName, extension = "${ext}") {
  // Test-environment artifacts must be distinguished from the official installer file names, to avoid mixing them up in upload, download or manual acceptance.
  return `\${productName}-\${version}-${platformName}-\${arch}${desktopArtifactEnvSuffix}.${extension}`;
}

function runAsarCommand(args) {
  runCommand(process.execPath, [asarCliPath, ...args], {
    cwd: import.meta.dirname,
    env: process.env,
  });
}

function runAsarCommandAndReadStdout(args) {
  return runCommandAndReadStdout(process.execPath, [asarCliPath, ...args], {
    cwd: import.meta.dirname,
    env: process.env,
    // app.asar is large in the current desktop package, and the asar list output may exceed the default buffer and trigger ENOBUFS.
    // The buffer is enlarged explicitly here, so that "checking whether injection is needed" does not instead make the packaging flow be judged as failed.
    maxBuffer: commandStdoutMaxBuffer,
    stdio: ["ignore", "pipe", "inherit"],
  });
}

function runTimedSync(label, fn) {
  const startMs = Date.now();
  console.log(`[ci][timer] ${label} start`);
  try {
    return fn();
  } finally {
    console.log(`[ci][timer] ${label} end duration_ms=${Date.now() - startMs}`);
  }
}

async function runTimedAsync(label, fn) {
  const startMs = Date.now();
  console.log(`[ci][timer] ${label} start`);
  try {
    return await fn();
  } finally {
    console.log(`[ci][timer] ${label} end duration_ms=${Date.now() - startMs}`);
  }
}

function resolveAppAsarPath(context) {
  if (context.electronPlatformName === "darwin") {
    const appName = `${context.packager?.appInfo?.productFilename ?? "Spark"}.app`;
    return resolve(context.appOutDir, appName, "Contents", "Resources", "app.asar");
  }

  return resolve(context.appOutDir, "resources", "app.asar");
}

function resolvePackagedResourcesDir(context) {
  if (context.electronPlatformName === "darwin") {
    const appName = `${context.packager?.appInfo?.productFilename ?? "Spark"}.app`;
    return resolve(context.appOutDir, appName, "Contents", "Resources");
  }

  return resolve(context.appOutDir, "resources");
}

function normalizeAsarEntry(entry) {
  return entry.trim().replaceAll("\\", "/");
}

function resolveMissingRuntimeModules(appAsarPath) {
  const asarEntries = runAsarCommandAndReadStdout(["list", appAsarPath])
    .split("\n")
    .map(normalizeAsarEntry)
    .filter(Boolean);
  const asarEntrySet = new Set(asarEntries);

  const runtimeModules = collectRuntimeModuleClosureEntries(
    REQUIRED_ASAR_RUNTIME_MODULES,
    runtimeModuleLookupRoots,
  );
  const resolvableRuntimeModules = runtimeModules.filter((entry) => {
    if (!entry.sourceModulePath) {
      // Under different platforms/install layouts, some runtime dependencies may be pruned or not land in this packaging workspace.
      // Throwing directly in the copy stage used to interrupt the packaging of the whole platform; now it records a warning and skips that module,
      // so afterPack handles only dependencies that can really be resolved in the current environment, avoiding a whole CI failure because of one missing optional dependency.
      console.warn(
        `[afterPack] runtime module not found, skip injection: ${entry.moduleName}; searched=${runtimeModuleLookupRoots
          .map((lookupRoot) => resolve(lookupRoot, "node_modules", entry.moduleName))
          .join(", ")}`,
      );
      return false;
    }
    return true;
  });
  return resolvableRuntimeModules.filter((entry) => {
    const { moduleName } = entry;
    const moduleRoot = `/node_modules/${moduleName}`;
    if (asarEntrySet.has(moduleRoot)) {
      return false;
    }
    for (const entry of asarEntrySet) {
      if (entry.startsWith(`${moduleRoot}/`)) {
        return false;
      }
    }
    return true;
  });
}

async function injectHoistedRuntimeModulesIntoAsar(context) {
  const appAsarPath = resolveAppAsarPath(context);
  if (!existsSync(appAsarPath)) {
    throw new Error(`打包产物缺少 app.asar: ${appAsarPath}`);
  }

  const missingRuntimeModules = runTimedSync("afterPack:scan-missing-runtime-modules", () =>
    resolveMissingRuntimeModules(appAsarPath),
  );
  if (missingRuntimeModules.length === 0) {
    // afterPack used to fully extract/pack app.asar every time, rewriting it repeatedly even when the runtime dependencies were already complete.
    // This fixed-ly lengthened every packaging by ten-plus to tens of seconds. Now a missing-package scan is done first, and the rewrite flow runs only when a package is really missing.
    console.log("[afterPack] runtime modules already complete, skip app.asar rewrite");
    return;
  }
  console.log(`[afterPack] missing runtime modules count=${missingRuntimeModules.length}`);

  // CI points TMPDIR at .tmp inside the project, and GitLab get_sources/clean may clear that directory before the script starts.
  // Rewriting app.asar in afterPack also depends on mkdtempSync, so it must create the parent directory itself as a fallback, to avoid the later signing stage seeing only that the .app has disappeared.
  mkdirSync(tmpdir(), { recursive: true });
  const stagingDir = mkdtempSync(resolve(tmpdir(), "spark-app-asar-"));
  try {
    runTimedSync("afterPack:asar-extract", () =>
      runAsarCommand(["extract", appAsarPath, stagingDir]),
    );

    const stagingNodeModulesDir = resolve(stagingDir, "node_modules");
    mkdirSync(stagingNodeModulesDir, { recursive: true });

    runTimedSync("afterPack:copy-runtime-modules", () => {
      for (const runtimeModule of missingRuntimeModules) {
        const { moduleName, sourceModulePath } = runtimeModule;
        const targetModulePath = resolve(stagingNodeModulesDir, moduleName);

        if (!sourceModulePath) {
          throw new Error(
            `未找到运行时依赖 ${moduleName}，已搜索: ${runtimeModuleLookupRoots
              .map((lookupRoot) => resolve(lookupRoot, "node_modules", moduleName))
              .join(", ")}`,
          );
        }

        // Under the pnpm hoisted layout, electron-builder may pack the main package into app.asar,
        // while missing the runtime dependencies it also has to look up in the root node_modules when resolving.
        // Before, require-in-the-middle missed module-details-from-path, and this time @fiahfy/icns missed pngjs,
        // and in the end all of them trigger Cannot find module in the installed app and make the main process crash at startup.
        // Here the dependency closure is filled in recursively by package.json, to avoid filling only one missing package at a time and exposing the next sub-dependency after going live.
        // Explicit dependencies in package.json, the package's own node_modules mirror and files include alone did not make it enter the asar reliably,
        // so app.asar is rewritten directly in the afterPack stage, filling these runtime packages in first, and then handing over to the later signing and packaging.
        mkdirSync(dirname(targetModulePath), { recursive: true });
        rmSync(targetModulePath, { force: true, recursive: true });
        cpSync(sourceModulePath, targetModulePath, { recursive: true });
      }
    });

    await runTimedAsync("afterPack:asar-pack", () =>
      replaceAppAsarFromStaging({
        sourceDir: stagingDir,
        appAsarPath,
        targetPlatformKey: targetPlatform.key,
        runAsarCommand,
      }),
    );
  } finally {
    rmSync(stagingDir, { force: true, recursive: true });
  }
}

async function stripPackagedSourcemapReferences(context) {
  // The files rule of electron-builder can exclude .map files, but cannot remove the comments at the end of JS/CSS
  // that point to a sourcemap; after afterPack injects runtime dependencies it may also bring third-party sourceMappingURL back in.
  // Here app.asar and unpacked/extraResources are cleaned uniformly, ensuring the final release package does not expose a sourcemap path entry.
  await cleanupPackagedSourcemaps({
    appAsarPath: resolveAppAsarPath(context),
    resourcesDir: resolvePackagedResourcesDir(context),
    runAsarCommand,
    runTimedSync,
    runTimedAsync,
    replaceAppAsarFromStaging: ({ sourceDir, appAsarPath }) =>
      replaceAppAsarFromStaging({
        sourceDir,
        appAsarPath,
        targetPlatformKey: targetPlatform.key,
        runAsarCommand,
      }),
    pruneStagingDirectory:
      targetPlatform.key === "win32-x64" &&
      process.env.SPARK_PRUNE_PACKAGED_PLATFORM_DEPENDENCIES === "1"
        ? (stagingDir) => pruneIncompatiblePlatformPackages(stagingDir, targetPlatform)
        : null,
  });
}

function assertPackagedNativeResourcePolicy(context) {
  const appAsarPath = resolveAppAsarPath(context);
  const entries = parseAsarListWithPackState(
    runAsarCommandAndReadStdout(["list", "--is-pack", appAsarPath]),
  );
  const violations = findDesktopNativePackageViolations(entries, targetPlatform.key);
  if (violations.length > 0) {
    // supportedArchitectures lets the workspace prepare multi-platform dependencies, but the installer may carry only target-platform resources.
    // Before, the native files of other platforms of Canvas and node-pty were written into asar/unpacked at the same time, enlarging the package by hundreds of MiB.
    throw new Error(`桌面 native 资源边界校验失败:\n- ${violations.join("\n- ")}`);
  }
}

function assertPackagedNodePtyPrebuild(context) {
  const targetBinaryPath = resolvePackagedNodePtyPrebuildPath({
    resourcesDir: resolvePackagedResourcesDir(context),
    platformKey: targetPlatform.key,
  });
  if (!existsSync(targetBinaryPath))
    throw new Error(`node-pty 预编译产物缺失: ${targetBinaryPath}`);
}

function assertPackagedCuaSharp(context) {
  if (!isSharpRequiredByComputerUse({ desktopPackageRoot })) return;
  const problems = [
    [
      "packages/browser-use-plugin",
      verifyStagedSharp({
        resourcesDir: resolvePackagedResourcesDir(context),
        targetPlatform,
        pluginRelativePath: "packages/browser-use-plugin",
      }),
    ],
    [
      "packages/spark-cua-plugin",
      verifyStagedSharp({
        resourcesDir: resolvePackagedResourcesDir(context),
        targetPlatform,
        pluginRelativePath: "packages/spark-cua-plugin",
      }),
    ],
  ].flatMap(([pluginPath, pluginProblems]) =>
    pluginProblems.map((problem) => `${pluginPath}: ${problem}`),
  );
  if (problems.length > 0) {
    throw new Error(
      `node_repl sharp runtime is incomplete in the packaged app:\n- ${problems.join("\n- ")}`,
    );
  }
}

function assertPackagedCuaKoffi(context) {
  const problems = verifyStagedKoffi({
    resourcesDir: resolvePackagedResourcesDir(context),
    targetPlatform,
  });
  if (problems.length > 0) {
    throw new Error(
      `CUA plugin koffi runtime is incomplete in the packaged app:\n- ${problems.join("\n- ")}`,
    );
  }
}

function assertSignedWindowsHelper(context, relativeHelperPath) {
  if (context.electronPlatformName !== "win32" || !shouldEnableWindowsVsign) return;
  const helperPath = resolve(context.appOutDir, "resources", relativeHelperPath);
  const appExecutablePath = resolve(
    context.appOutDir,
    `${context.packager.appInfo.productFilename}.exe`,
  );
  const script = [
    "$helper=Microsoft.PowerShell.Security\\Get-AuthenticodeSignature -LiteralPath $sparkArg0;",
    "$app=Microsoft.PowerShell.Security\\Get-AuthenticodeSignature -LiteralPath $sparkArg1;",
    "if($helper.Status -ne 'Valid' -or $app.Status -ne 'Valid'){",
    "[Console]::Error.WriteLine(('Authenticode status invalid: helper={0} ({1}); app={2} ({3})' -f $helper.Status,$helper.StatusMessage,$app.Status,$app.StatusMessage));",
    "exit 23};",
    "if($null -eq $helper.SignerCertificate -or $null -eq $app.SignerCertificate){",
    "[Console]::Error.WriteLine('Authenticode signer certificate missing');exit 24};",
    "if($helper.SignerCertificate.Thumbprint -ne $app.SignerCertificate.Thumbprint){",
    "[Console]::Error.WriteLine(('Authenticode signer mismatch: helper={0}; app={1}' -f $helper.SignerCertificate.Thumbprint,$app.SignerCertificate.Thumbprint));",
    "exit 25};",
  ].join("");
  // Reason for the Bugfix: whether an EXE under extraResources enters electron-builder's default signing traversal changes with version;
  // meanwhile Windows PowerShell's `-Command` does not put a trailing path into `$args`, so the old verification always falsely reported exit 23.
  // The release state now uses EncodedCommand, and explicitly loads the system Security module from PSHOME, to avoid the
  // PSModulePath inherited by pwsh making Windows PowerShell 5.1 load an incompatible module by mistake.
  runCommand(
    "powershell.exe",
    createWindowsPowerShellSecurityArgs(script, [helperPath, appExecutablePath]),
  );
}

function signWindowsHelper(context, relativeHelperPath) {
  if (context.electronPlatformName !== "win32" || !shouldEnableWindowsVsign) return;
  const helperPath = resolve(context.appOutDir, "resources", relativeHelperPath);
  runCommand("powershell.exe", [
    "-NoLogo",
    "-NoProfile",
    "-NonInteractive",
    "-ExecutionPolicy",
    "Bypass",
    "-File",
    resolve(workspaceRoot, "scripts/sign-windows.ps1"),
    "-FilePath",
    helperPath,
  ]);
}

// Reason for the CR-01 fix: an ordinary NSIS build provides only APP_64/APP_ARM64 (archive paths) and no APP_DIR_*;
// installer.nsh cannot derive the helper source by itself. afterPack runs before makensis, and here the helper under the actual
// appOutDir is written into a generated define file named by architecture, which NSIS includes by architecture at compile time.
export function installerProcessHelperDefineLine(appOutDir) {
  const helperPath = join(
    appOutDir,
    "resources",
    "tools",
    "runtime-host",
    "zcode-installer-process-helper.exe",
  );
  // The File directive of NSIS accepts only absolute paths with backslashes; in a quoted string $ and " need escaping, which is defensive handling.
  const escaped = helperPath.replaceAll("$", "$$").replaceAll('"', '$\\"');
  return `!define SPARK_INSTALLER_PROCESS_HELPER "${escaped}"\n`;
}

async function writeInstallerProcessHelperDefine(context, archName) {
  const helperPath = resolve(
    context.appOutDir,
    "resources",
    "tools",
    "runtime-host",
    "zcode-installer-process-helper.exe",
  );
  if (!existsSync(helperPath)) {
    throw new Error(`Installer process helper missing after pack: ${helperPath}`);
  }
  mkdirSync(join(desktopPackageRoot, "build", "generated"), { recursive: true });
  await writeFile(
    join(desktopPackageRoot, "build", "generated", `spark-process-helper-${archName}.nsh`),
    installerProcessHelperDefineLine(context.appOutDir),
    "utf8",
  );
}

/** @type {import("electron-builder").Configuration} */
export default {
  appId: desktopProductIdentity.appId,
  // Linux deb packaging (fpm) validates the homepage, author.email and maintainer in the package metadata.
  // In a CI environment, if these fields are missing it fails right at the artifact stage. Here they are filled in uniformly in the build config, to avoid depending on external injection.
  extraMetadata: {
    version: buildMetadata.appVersion,
    sparkProductFlavor: desktopProductIdentity.flavor,
    homepage: "http://localhost",
    author: {
      name: "Chasin Love",
      email: "spark@localhost",
    },
  },
  // The macOS signing stage runs codesign on every language pack under Electron Framework one by one.
  // All languages by default produce a large number of locale.pak signing calls, noticeably lengthening the packaging time.
  // Here only the languages the current product needs are kept, reducing the number of signed files and shortening the total CI time.
  // The builder matches language pack file names exactly: on Windows/Linux it is locales/en-US.pak, and on macOS see mac.electronLanguages.
  electronLanguages: ["en-US", "zh-CN"],
  // The builder's dependency tree derivation is unstable; read package.json explicitly, to avoid dev and installer versions diverging.
  electronVersion: desktopElectronVersion,
  // An old Windows protocol registration may inject --inspect-brk before the app JS rewrites the registry.
  // Turn off the native Inspector argument before signing, covering the first launch after an upgrade; keep the RunAsNode the Agent needs.
  ...(targetPlatform.os === "win32"
    ? { electronFuses: { enableNodeCliInspectArguments: false } }
    : {}),
  electronDownload: {
    // ELECTRON_MIRROR is a global environment variable of @electron/get, and it overrides the mirrorOptions that dmg-builder and the like
    // generic artifact passes in itself, so the builder auxiliary packages are wrongly joined to the Electron runtime mirror directory.
    // Here electron-builder's dedicated config is used instead, affecting only the Electron runtime zip download.
    mirror: resolveElectronDownloadMirror(),
  },
  productName: desktopProductIdentity.productName,
  directories: {
    // macOS arm64/x64 CI may share the same checkout and package in parallel.
    // The output root directory may be isolated by architecture, to avoid one job cleaning dist and deleting the .app another job is signing.
    output: desktopDistDir,
    buildResources: "build",
  },
  files: [
    "out/**/*",
    "package.json",
    // app.asar packs the desktop runtime node_modules in as well, and the .map / README that the dependency packages carry
    // would by default also enter the installer as is. Here a single trim is done uniformly at the main package layer, removing only non-runtime files, and LICENSE is still kept.
    ...PACKAGING_PRUNE_PATTERNS,
    ...createDesktopNativePackagePrunePatterns(targetPlatform.key),
    "!node_modules/@spark/**",
    "!node_modules/react/**",
    "!node_modules/react-dom/**",
  ],
  asarUnpack: [
    "node_modules/@napi-rs/keyring-*/**/*.node",
    // The target prebuild of node-pty also contains helper executables such as spawn-helper / winpty-agent.exe,
    // so the whole target directory must be unpacked; the directories of other platforms are already trimmed by the files rule.
    `node_modules/node-pty/prebuilds/${targetPlatform.key}/**`,
  ],
  beforePack: async (context) => {
    runTimedSync("beforePack:restoreTargetNodePtyPrebuild", () =>
      restoreTargetNodePtyPrebuild({ desktopPackageRoot, targetPlatform }),
    );
    if (context.electronPlatformName !== "win32" || nsisInstallSectionPatched) {
      return;
    }

    nsisInstallSectionPath = resolve(
      dirname(requireFromConfig.resolve("app-builder-lib/package.json")),
      "templates",
      "nsis",
      "installSection.nsh",
    );
    const patchResult = await runTimedAsync("beforePack:patchNsisInstallSection", () =>
      patchNsisInstallSectionFile(nsisInstallSectionPath),
    );
    nsisInstallSectionOriginalSource = patchResult.originalSource;
    if (patchResult.changed) {
      // electron-builder compiles NSIS later inside the current process; after the whole build process exits, restore the upstream template in node_modules
      // to avoid leaving the customized content of one packaging permanently in the dev dependencies.
      process.once("exit", () => {
        restoreNsisInstallSectionFileSync({
          filePath: nsisInstallSectionPath,
          originalSource: nsisInstallSectionOriginalSource,
        });
      });
    }
    const installUtilPath = resolve(dirname(nsisInstallSectionPath), "include", "installUtil.nsh");
    const utilPatch = await patchNsisInstallUtilFile(installUtilPath);
    if (utilPatch.changed) {
      process.once("exit", () => {
        restoreNsisInstallSectionFileSync({
          filePath: installUtilPath,
          originalSource: utilPatch.originalSource,
        });
      });
    }
    nsisInstallSectionPatched = true;
  },
  afterExtract: async (context) => {
    // Fix: the macOS rename stage deletes the archive's top-level license, so the target platform original must be kept in afterExtract.
    const framework = context.packager.info.framework;
    const resources =
      context.electronPlatformName === "darwin"
        ? resolve(context.appOutDir, framework.distMacOsAppName, "Contents", "Resources")
        : resolve(context.appOutDir, "resources");
    // In 26.17.0, before afterExtract the LICENSE/Chromium notices of macOS have already been moved into the app Resources;
    // Windows/Linux still keep the license files in the root of appOutDir. The source directory must follow the Builder's platform layout,
    // otherwise macOS would keep reading the LICENSE.electron.txt that has already been moved and fail before signing.
    const extractedLicenseRoot =
      context.electronPlatformName === "darwin" ? resources : context.appOutDir;
    await stageElectronNotices(extractedLicenseRoot, resources, framework.version);
  },
  afterPack: async (context) => {
    const actualWindowsTarget =
      context.electronPlatformName === "win32"
        ? resolveElectronBuilderWindowsTarget({
            electronPlatformName: context.electronPlatformName,
            arch: context.arch,
            configuredTargetPlatform: targetPlatform,
          })
        : null;
    await runTimedAsync("afterPack:injectHoistedRuntimeModulesIntoAsar", () =>
      injectHoistedRuntimeModulesIntoAsar(context),
    );
    await runTimedAsync("afterPack:stripPackagedSourcemapReferences", () =>
      stripPackagedSourcemapReferences(context),
    );
    runTimedSync("afterPack:assertPackagedNativeResourcePolicy", () =>
      assertPackagedNativeResourcePolicy(context),
    );
    runTimedSync("afterPack:assertPackagedNodePtyPrebuild", () =>
      assertPackagedNodePtyPrebuild(context),
    );
    runTimedSync("afterPack:assertPackagedCuaSharp", () => assertPackagedCuaSharp(context));
    runTimedSync("afterPack:assertPackagedCuaKoffi", () => assertPackagedCuaKoffi(context));
    runTimedSync("afterPack:assertPackagedCuaHelper", () => assertPackagedCuaHelper(context));
    runTimedSync("afterPack:assertPackagedMacElectronLocales", () =>
      assertPackagedMacElectronLocales(context),
    );
    if (actualWindowsTarget && shouldPackageComputerUseHelper) {
      await runTimedAsync("afterPack:finalizePackagedWindowsCuaHelper", () =>
        finalizePackagedWindowsCuaHelper({
          resourcesDir: resolvePackagedResourcesDir(context),
          targetPlatform: actualWindowsTarget,
          electronVersion: desktopElectronVersion,
        }),
      );
      await runTimedAsync("afterPack:writeWindowsInstallManifest", () =>
        writeWindowsInstallManifest(context),
      );
    }
    if (context.electronPlatformName === "win32") {
      // An ordinary package has no APP_DIR_* macro; before makensis the per-architecture helper define is written to disk (see the function comment).
      await writeInstallerProcessHelperDefine(
        context,
        actualWindowsTarget?.arch ?? targetPlatform.arch,
      );
      signWindowsHelper(context, "tools/runtime-host/zcode-runtime-host.exe");
      signWindowsHelper(context, "tools/runtime-host/zcode-installer-process-helper.exe");
    }
    if (shouldPackageWindowsBrowserImportHelper) {
      runTimedSync("afterPack:signWindowsBrowserImportHelper", () =>
        signWindowsHelper(context, BROWSER_IMPORT_HELPER),
      );
    }
    if (targetPlatform.os === "win32") {
      // electron-builder does not report an error when an extraResources source file is missing; without the shim, the Windows preinstalled entries cannot be written at all.
      const shimPath = resolve(context.appOutDir, "resources", PREINSTALLED_ENTRY_SHIM);
      if (!existsSync(shimPath)) {
        throw new Error(`Preinstalled entry shim is missing in the packaged app: ${shimPath}`);
      }
      runTimedSync("afterPack:signPreinstalledEntryShim", () =>
        signWindowsHelper(context, PREINSTALLED_ENTRY_SHIM),
      );
    }
  },
  afterSign: async (context) => {
    if (context.electronPlatformName === "win32") {
      assertSignedWindowsHelper(context, "tools/runtime-host/zcode-runtime-host.exe");
      assertSignedWindowsHelper(context, "tools/runtime-host/zcode-installer-process-helper.exe");
      runTimedSync("afterSign:assertSignedPreinstalledEntryShim", () =>
        assertSignedWindowsHelper(context, PREINSTALLED_ENTRY_SHIM),
      );
    }
    if (shouldPackageWindowsBrowserImportHelper) {
      runTimedSync("afterSign:assertSignedWindowsBrowserImportHelper", () =>
        assertSignedWindowsHelper(context, BROWSER_IMPORT_HELPER),
      );
    }
    if (context.electronPlatformName === "win32" && shouldEnableWindowsVsign) {
      await runTimedAsync("afterSign:writeWindowsUpdatePublisher", () =>
        writeWindowsUpdatePublisher({
          appOutDir: context.appOutDir,
          executableName: context.packager.appInfo.productFilename,
        }),
      );
    }
  },
  extraResources: [
    // Spark: the update animation (cut7), local files only, loaded by privateUpdateFx / index.ts from resources/spark-update-fx.
    { from: "resources/spark-update-fx", to: "spark-update-fx" },
    // Spark v148: the welcome animation, local files only, loaded by privateWelcomeFx / index.ts from resources/spark-welcome-fx.
    { from: "resources/spark-welcome-fx", to: "spark-welcome-fx" },
    ...(targetPlatform.os === "win32"
      ? [
          {
            from: `bundled-tools/${targetPlatform.key}/runtime-host/zcode-runtime-host.exe`,
            to: "tools/runtime-host/zcode-runtime-host.exe",
          },
          {
            from: `bundled-tools/${targetPlatform.key}/runtime-host/zcode-installer-process-helper.exe`,
            to: "tools/runtime-host/zcode-installer-process-helper.exe",
          },
        ]
      : []),
    { from: resolve(workspaceRoot, noticesFileName), to: noticesFileName },
    ...(targetPlatform.os === "darwin"
      ? [
          ...(shouldPackageComputerUseHelper
            ? [
                {
                  from: bundledCuaHelperSource,
                  to: `cua-helper/${HELPER_APP_NAME}`,
                },
              ]
            : []),
          {
            // The snap data source of the CUA permission floating window (CGWindowListCopyWindowInfo, which needs no TCC permission).
            // The main process resolves by process.resourcesPath; when missing the watcher fails open, and the floating window is still usable
            // only without snapping, so no existence assertion is made here.
            from: "resources/macos-window-bounds/spark-window-bounds",
            to: "macos-window-bounds/spark-window-bounds",
          },
        ]
      : []),
    {
      // The official package cannot rely on the repository directory to read built-in fallback configs such as community and feedback.
      // Place them explicitly in resources/config, consistent with the main process's process.resourcesPath resolution.
      from: resolve(workspaceRoot, "config/default.json"),
      to: "config/default.json",
    },
    {
      // The Spark Built-in Config of the Provider Registry is the only built-in source of static Provider/Model facts.
      // Ship it with the package explicitly, to avoid the official Host falling back to the old Catalog/Preset hardcode.
      from: builtinProviderConfig.sourcePath,
      to: "config/provider/zcode-builtin.json",
    },
    {
      // App icon: placed into the resources directory after packaging, and the main process loads it through process.resourcesPath
      from: "build/icon.png",
      to: "icon.png",
    },
    ...(targetPlatform.os === "linux"
      ? [
          {
            // The AppImage user-level hicolor icon installation uses a real 512x512 resource, to avoid the nominal directory size being inconsistent with the PNG IHDR.
            from: "build/icons/512x512.png",
            to: "icon_512x512.png",
          },
        ]
      : []),
    {
      // Windows standalone icon: both dev and packaged states go through the same set of taskbar/window icon resources.
      from: "build/icon_windows.png",
      to: "icon_windows.png",
    },
    ...(targetPlatform.os === "win32"
      ? [
          {
            // Windows tray icon: in the packaged state the Tray can reliably read only the standalone resources under resources.
            // The window PNG is not reused here, to avoid the notification area degrading into a blurry scaled image at high DPI.
            from: "build/icon.ico",
            to: "tray_icon.ico",
          },
        ]
      : []),
    ...(targetPlatform.os === "win32"
      ? [
          {
            // Entry shim of the preinstalled tools; Main resolves it by process.resourcesPath and hands it to the preinstalled process.
            from: `bundled-tools/${targetPlatform.key}/preinstalled-entry-shim/spark-preinstalled-entry-shim.exe`,
            to: PREINSTALLED_ENTRY_SHIM,
          },
        ]
      : []),
    ...(targetPlatform.os === "win32" && shouldPackageComputerUseHelper
      ? [
          {
            // Root cause: electron-builder skips the node_modules under the from root directory; the main tree and the dependency tree must be mapped separately,
            // otherwise the installer has the manifest/entry but lacks express/Sharp when the Helper starts.
            from: `bundled-tools/${targetPlatform.key}/cua-helper`,
            to: "tools/cua-helper",
            filter: ["**/*", "!node_modules{,/**/*}"],
          },
          {
            from: `bundled-tools/${targetPlatform.key}/cua-helper/node_modules`,
            to: "tools/cua-helper/node_modules",
            filter: ["**/*", "!**/*.map"],
          },
        ]
      : []),
    {
      // The agent runtime assets, packaged into resources/glm.
      // What the desktop ships built in is the agent's JS bundle (glm/spark.cjs, generated by prepare:agent-bundle),
      // and the Host process runs `spark.cjs app-server --stdio` with the Electron Node runtime that comes with the app (ELECTRON_RUN_AS_NODE),
      // no longer shipping a standalone Node binary with the package. Remote SSH/WSL still use the native binary (no Electron).
      from: `bundled-agents/${targetPlatform.key}/glm`,
      to: "glm",
      filter: ["**/*", "!**/*.map"],
    },
    {
      // The agent shell used to depend entirely on the host system PATH, and when started from the GUI it often could not get the rg the user installed.
      // Here ripgrep is packed into resources/tools as a built-in desktop runtime tool,
      // and later host/server append that directory to PATH; the user's version takes priority, and the bundled rg is the fallback when it is missing.
      from: `bundled-tools/${targetPlatform.key}/ripgrep`,
      to: "tools/ripgrep",
      filter: ["**/*"],
    },
    ...nativeSearchReleasePlan.extraResourceToolIds.map((toolId) => ({
      from: `bundled-tools/${targetPlatform.key}/${toolId}`,
      to: `tools/${toolId}`,
      filter: ["**/*"],
    })),
  ],
  // When the pnpm dependency graph is incomplete, merely logging a warning and continuing to generate the installer is forbidden; afterPack can only fill in resolvable dependencies,
  // and production dependencies the collector has confirmed missing must stop at the packaging stage.
  allowMissingDependencies: false,
  // postinstall first reuses the prebuilt Windows artifacts shipped with node-pty, and for other platforms runs electron-rebuild on demand.
  // The packaging stage uniformly reuses the native files prepared at install time, to avoid electron-builder triggering another uncontrolled round of local compilation.
  npmRebuild: false,
  // OAuth deep link protocol registration (on macOS after packaging, CFBundleURLTypes must be declared in Info.plist)
  protocols: [
    {
      // The display name of the protocol handler used to be a lowercase scheme, so the protocol description in the packaged artifact could not show the product name.
      // The display name follows the installer identity; the scheme stays spark, so the last one to register among the two apps becomes the default handler.
      name: desktopProductIdentity.productName,
      schemes: ["spark"],
    },
  ],
  mac: {
    minimumSystemVersion: "13.0.0",
    target: ["dmg", "zip"],
    category: "public.app-category.developer-tools",
    artifactName: buildDesktopArtifactName("mac"),
    // The macOS language packs are en.lproj / zh_CN.lproj, and keeping the top-level "en-US" would match none of them and delete them all,
    // and the copy that Chromium ships goes missing with it (the video control menu keeps only icons, and the playback speed submenu is blank).
    electronLanguages: MAC_ELECTRON_LANGUAGES,
    extendInfo: {
      NSAppleEventsUsageDescription: `${desktopProductIdentity.productName} needs Apple Events access to coordinate local automation workflows with user-approved desktop apps.`,
      // When this key is missing macOS silently refuses CoreBluetooth enumeration, and the built-in browser's Web Bluetooth
      // device picker list is always empty (measured: normal when Chrome has the Bluetooth privacy permission).
      NSBluetoothAlwaysUsageDescription: `${desktopProductIdentity.productName} needs Bluetooth access to list nearby devices when a website you open in the embedded browser requests one.`,
      // Voice input (docs/chat/composer-voice-input.md): when this key is missing askForMediaAccess fails directly.
      NSMicrophoneUsageDescription: `${desktopProductIdentity.productName} needs microphone access to turn your speech into text when you use voice input.`,
    },
    // The pre-signing script uses native codesign, which requires the full "Developer ID Application: ..." identity string;
    // but the mac.identity of electron-builder under 26.x rejects names carrying this prefix.
    // Here the prefix is normalized only on the electron-builder side, to avoid local pre-signing and the final .app signing fighting each other.
    // z-code used to have only a local unsigned packaging config, and even if CI injected the certificate variables,
    // electron-builder would not switch automatically to the release parameters of hardened runtime / entitlement.
    // Here they are gathered explicitly into environment switches, ensuring local development is not tied down by signing config, and CI release turns them on as needed.
    identity: shouldEnableMacSigning ? macSigningIdentity : null,
    // macOS artifacts use a two-stage pipeline of "signing at the build stage + a separate notarization stage".
    // If the built-in notarize of electron-builder is not turned off explicitly here, it would read the Apple credentials at the build stage and try to notarize directly,
    // and force APPLE_APP_SPECIFIC_PASSWORD, causing the build to fail early before producing the DMG.
    notarize: false,
    hardenedRuntime: shouldEnableMacSigning,
    gatekeeperAssess: false,
    entitlements: "build/entitlements.mac.plist",
    entitlementsInherit: "build/entitlements.mac.inherit.plist",
    // The runtime executables have already been signed in the separate pre-signing stage before packaging,
    // and if electron-builder keeps deep-scanning these directories when signing the main app, it noticeably lengthens the macOS codesign time.
    // Here the absolute path is matched by "any prefix + Contents/Resources", to avoid ^Contents/... failing to hit in CI.
    // After a hit, repeated signing/traversal of the already pre-signed directories can be skipped, while the signatures of the main app and the frameworks are kept.
    // The CUA Helper has already finished Developer ID signing and notarization stapling in a separate job;
    // if electron-builder signs the nested Helper again it would change the CDHash and invalidate the staple in the end user's package.
    signIgnore: [
      "[/\\\\]Contents[/\\\\]Resources[/\\\\]cua-helper([/\\\\]|$)",
      "[/\\\\]Contents[/\\\\]Resources[/\\\\]glm([/\\\\]|$)",
      "[/\\\\]Contents[/\\\\]Resources[/\\\\]tools([/\\\\]|$)",
    ],
  },
  win: {
    icon: "build/icon.ico",
    target: ["nsis"],
    artifactName: buildDesktopArtifactName("win"),
    verifyUpdateCodeSignature: true,
    signExts: [".node", ".dll"],
    // Bugfix: Windows CI used to rely entirely on the built-in signtool.exe of electron-builder,
    // and once the runner's certificate chain requires switching to vsigntool, the packaging stage would get stuck at the built-in signing step.
    // Here, through a custom sign hook, all Windows executables are switched uniformly to the vsigntool wrapper in the repository,
    // which both keeps electron-builder's signing timing and stays consistent with the signing infrastructure on the CI machines.
    ...(shouldEnableWindowsVsign
      ? {
          signtoolOptions: {
            sign: "./scripts/sign-windows-hook.cjs",
          },
        }
      : {}),
  },
  linux: {
    target: ["AppImage", "deb", "rpm", "pacman"],
    artifactName: buildDesktopArtifactName("linux"),
    // The desktop package name is a scoped package (@spark/desktop), and electron-builder by default would push the
    // Linux executable/Icon to @sparkdesktop. Some desktop environments cannot hit the
    // hicolor icon by this icon name and finally fall back to the system gear. Here it is fixed to a stable lowercase name, so that Icon=spark
    // stays consistent with /usr/share/icons/hicolor/*/apps/spark.png.
    executableName: desktopProductIdentity.linuxExecutableName,
    category: "Development",
    maintainer: "Spark <spark@localhost>",
  },
  deb: {
    // The production version and Preview must be two dpkg packages; changing only the executable name would still make the installer treat the other version as an upgrade replacement.
    packageName: desktopProductIdentity.linuxPackageName,
  },
  pacman: {
    // Keep the same flavor isolation as deb/rpm, to avoid Preview/Production being overwritten by pacman as the same package.
    packageName: desktopProductIdentity.linuxPackageName,
    // Explicitly list the Electron runtime dependencies resolvable in the official Arch repositories, replacing electron-builder's
    // stale default set, to avoid the install stage failing directly because of removed package names.
    depends: PACMAN_RUNTIME_DEPENDENCIES,
    // Electron Builder names the pacman target .pacman by default; the standard extension of native Arch packages is .pkg.tar.zst.
    artifactName: buildDesktopArtifactName("linux", "pkg.tar.zst"),
  },
  rpm: {
    // Same constraint as deb: the production version and Preview must be two independent rpm packages, otherwise dnf would treat the other flavor as an upgrade replacement.
    // The rpm is distributed for RHEL 8+ (glibc 2.28); the glibc floor of the whole package is raised to 2.28 by the node-pty prebuild and bfs/ugrep,
    // while the Electron 41 main binary references only up to 2.25, and no higher. Producing an rpm with fpm requires the build machine to provide rpmbuild and xz.
    packageName: desktopProductIdentity.linuxPackageName,
    // The default rpm Requires of electron-builder (gtk3/nss/libXtst and so on) does not include the mesa-libgbm and alsa-lib that the Electron ELF actually
    // lists in DT_NEEDED; in a minimal rockylinux:8 container, after installation the measured startup reports
    // libgbm.so.1 missing. Here fpm appends -d (accumulated after the default Requires), and depends cannot be used -
    // depends would replace the whole default Requires set.
    fpm: ["-d", "mesa-libgbm", "-d", "alsa-lib"],
  },
  dmg: {
    // The runtime resources the current installer carries (especially the agent node_modules) already exceed the default DMG size estimate.
    // When relying on automatic capacity before, the generated DMG mount volume was only about 1.9Gi, and during the copy of the .app the space ran out
    // and the Electron Framework main binary was lost, so after installation startup directly reported DYLD Library missing.
    // The DMG capacity is enlarged explicitly, to avoid "the Framework directory exists but the core files are missing" caused by a truncated copy.
    size: "3200m",
    // Use a custom installation background image.
    background: "build/dmg_background.png",
    // The installer disk icon uniformly uses installer-specific assets, to avoid reusing the app icon causing insufficient recognizability of the installer.
    icon: "build/icon_installer.icns",
    contents: [
      // The dmgbuild of dmg-builder@1.2.5 runs ditto <path> for every type:"file" entry,
      // and path is resolved as a real source file. .background.tiff / .VolumeIcon.icns are hidden files
      // that dmgbuild generates by itself inside the image, not source files; listing them in contents was tolerated by the old dmgbuild,
      // and on the new dmgbuild ditto directly reports "Cannot get the real path" (2026-10-23
      // CI x64 DMG actual case). The coordinates of hidden files are left to dmgbuild's default placement, and are no longer listed explicitly.
      { x: 130, y: 220 },
      { x: 410, y: 220, type: "link", path: "/Applications" },
    ],
  },
  nsis: {
    oneClick: false,
    allowToChangeInstallationDirectory: true,
    // v142 (his decision 4): per-user install, never machine-wide - no admin prompt, installs under the user profile.
    perMachine: false,
    // The Windows install flow uses a standalone install icon, decoupled from the app runtime icon.
    installerIcon: "build/icon_installer.ico",
    uninstallerIcon: "build/icon_installer.ico",
    installerHeaderIcon: "build/icon_installer.ico",
    // v146 (prepared, not shipped): own wizard side art (164x314 BMP) instead of the default Electron one.
    installerSidebar: "build/installerSidebar.bmp",
    uninstallerSidebar: "build/uninstallerSidebar.bmp",
  },
  detectUpdateChannel: false,
  publish: {
    provider: "generic",
    // The current OSS/CDN returns 206 for multi-Range requests, but the Content-Type is still application/x-msdownload,
    // and electron-updater would fall back directly to a full-package download for lack of multipart/byteranges. With multiple range turned off it still uses differential download,
    // only fetching the diff blocks sequentially with a single Range, to avoid Windows users' updates degrading from about 15MB to a 300MB+ full package.
    useMultipleRangeRequest: false,
    // The new client at runtime uses the server-side manifest provider; here only what electron-builder requires is kept,
    // a generic publish placeholder, to avoid the packaged artifact continuing to carry a configurable old stable feed.
    url: "http://localhost:8081",
  },
};
