#!/usr/bin/env node

/* eslint-disable max-lines */
// This script aggregates the packaging entry, retry policy, timing and artifact verification logic, and splitting files in the short term would affect CI stability.
// Keep the centralized implementation for now, and later split modules by "argument parsing / build execution / artifact verification".

import { spawn } from "node:child_process";
import { readdirSync, readFileSync, statSync } from "node:fs";
import { existsSync } from "node:fs";
import { createRequire } from "node:module";
import process from "node:process";
import { dirname, join, resolve } from "node:path";
import { pathToFileURL } from "node:url";
import { collectRuntimeModuleClosureEntries } from "./runtime-dependency-closure.mjs";
import { resolveDesktopProductIdentity } from "./desktop-product-identity.mjs";
import {
  findDesktopNativePackageViolations,
  parseAsarListWithPackState,
} from "./desktop-native-package-policy.mjs";
import {
  resolveSpawnRuntimeOptions,
  runCommand,
  runCommandAndReadStdout,
} from "../../../scripts/spawn-command.mjs";
import { resolveIntranetDepsBaseUrl } from "../../../scripts/intranetDefaults.mjs";
import { stampMacosUpdateManifests } from "./macos-update-manifest.mjs";

const desktopRoot = resolve(import.meta.dirname, "..");
const workspaceRoot = resolve(desktopRoot, "../..");
const requireFromBundle = createRequire(import.meta.url);
const asarCliPath = resolve(
  dirname(requireFromBundle.resolve("@electron/asar/package.json")),
  "bin",
  "asar.js",
);
const runtimeModuleLookupRoots = [
  desktopRoot,
  workspaceRoot,
  resolve(desktopRoot, "node_modules", ".pnpm", "node_modules"),
  resolve(workspaceRoot, "node_modules", ".pnpm", "node_modules"),
];
const pnpmCommand = "pnpm";
const DEFAULT_TARGET_OS = "mac";
const DEFAULT_TARGET_ARCH = "arm64";
const desktopDistDir = process.env.SPARK_DESKTOP_DIST_DIR || "dist";
const desktopDistRoot = resolve(desktopRoot, desktopDistDir);
const desktopProductIdentity = resolveDesktopProductIdentity(process.env);

const osAliasMap = new Map([
  ["mac", "mac"],
  ["macos", "mac"],
  ["darwin", "mac"],
  ["osx", "mac"],
  ["win", "win"],
  ["windows", "win"],
  ["win32", "win"],
  ["linux", "linux"],
]);

const archAliasMap = new Map([
  ["x64", "x64"],
  ["amd64", "x64"],
  ["x86_64", "x64"],
  ["arm64", "arm64"],
  ["aarch64", "arm64"],
]);

const osBuilderFlagMap = {
  mac: "--mac",
  win: "--win",
  linux: "--linux",
};

const archBuilderFlagMap = {
  x64: "--x64",
  arm64: "--arm64",
};

const artifactExtensionsByOs = {
  mac: [".dmg", ".zip"],
  win: [".exe"],
  linux: [".AppImage", ".deb", ".rpm", ".pkg.tar.zst"],
};
const artifactArchHintsByArch = {
  x64: ["x64", "x86_64", "amd64"],
  arm64: ["arm64", "aarch64"],
};
const commandStdoutMaxBuffer = 64 * 1024 * 1024;
const requiredRuntimeModules = [
  "module-details-from-path",
  "pngjs",
  // Bugfix: the telemetry OTLP exporter depends on sdk-metrics at the startup stage; dev-state hoisting would hide
  // electron-builder missing packages. The final artifact must have this closure verified mechanically, and an installer that can be generated but cannot start must not flow out.
  "@opentelemetry/sdk-metrics",
  // Same convention as the afterPack injection list: verify that the OTLP proto export chain (exporter -> otlp-transformer -> protobufjs) entered the package completely,
  // and an artifact with missing packages fails directly at the packaging stage, rather than waiting for a startup crash after installation.
  "@opentelemetry/exporter-trace-otlp-proto",
  "@opentelemetry/exporter-metrics-otlp-proto",
  // Bugfix: at runtime @arms/rum-core continues to require('@babel/runtime/helpers/*') from the CJS entry.
  // It hangs @babel/runtime on peerDependencies, which the pnpm workspace dev state can usually resolve,
  // but if the production package does not bring that peer runtime into app.asar, the installed app crashes directly at the main process startup stage.
  // Here @babel/runtime is brought into the bundle and verified mechanically, to keep bad packages from continuing to flow out.
  "@babel/runtime",
  // The proxy probe in services requires("undici") at runtime.
  // If only the pngjs/ssh2 dependencies were verified here, the packaging chain would let through a bad package that "can be generated but whose main process lacks undici at startup".
  // Here undici is brought into the mechanical verification, so the bundle stage can already stop the problem.
  "undici",
  // The app self-signed CA generation uses node-forge, which internally dynamically require("crypto"), and inlining it into the ESM main bundle would crash,
  // so it is kept as an external dependency; the production package must explicitly verify that the package exists in app.asar, to avoid a missing pack causing a startup crash.
  "node-forge",
  // Main statically depends on PKIjs; collect its full closure and verify the artifact, to avoid missing packages after pnpm dedup.
  "pkijs",
  // Aligned with tsup external, keeping the CommonJS runtime boundary of the ZIP unpacker.
  "yauzl",
  // Bugfix: to avoid the Electron ESM dynamic require crash, the Feishu SDK is kept as an external dependency,
  // and the production package must explicitly verify that this scoped package exists in app.asar.
  "@larksuiteoapi/node-sdk",
  // The pnpm collector of 26.17.0 may still miss deduped transitive dependencies; the final package verifies the full closure from the updater entry.
  "electron-updater",
  // If the key dependency chain of ssh2 (asn1/bcrypt-pbkdf/tweetnacl) is missing,
  // connecting to a remote workspace throws MODULE_NOT_FOUND directly at the keyParser stage.
  // Here the key dependency chain of ssh2 is brought into the mechanical verification, to keep bad packages from flowing out.
  "asn1",
  "bcrypt-pbkdf",
  "tweetnacl",
];
const electronBuilderRetryCount = 3;
const electronBuilderRetryDelayMs = 5_000;
const electronBuilderHeartbeatIntervalMs = 30_000;
// Spark: the official Electron releases are the default. A mirror is used only when the user sets one.
export const DEFAULT_ELECTRON_MIRROR = "https://github.com/electron/electron/releases/download/";
export const NPMMIRROR_ELECTRON_BUILDER_BINARIES_MIRROR =
  "https://registry.npmmirror.com/-/binary/electron-builder-binaries/";
export const OFFICIAL_ELECTRON_BUILDER_BINARIES_MIRROR =
  "https://github.com/electron-userland/electron-builder-binaries/releases/download/";

function isMisconfiguredNpmMirrorElectronRuntimeMirror(mirror) {
  return mirror
    .trim()
    .replace(/\/+$/, "")
    .toLowerCase()
    .includes("npmmirror.com/binaries/electron");
}

/**
 * v122: the NSIS include must be the version whose customRemoveFiles calls an un.* function in the uninstaller
 * pass. The pre-fix file (re-unpacked over the deltas when an old Setup kit runs again) only fails minutes into
 * makensis with "Call must be used with function names starting with un.", so check it up front and say why.
 */
export function assertNsisInstallerScriptCurrent(
  scriptPath = resolve(desktopRoot, "build", "installer.nsh"),
) {
  let content;
  try {
    content = readFileSync(scriptPath, "utf8");
  } catch (error) {
    if (error && error.code === "ENOENT") return; // no custom include: nothing to guard
    throw error;
  }
  if (content.includes("un.SparkMigrateLegacyInstallManifest")) return;
  console.error(
    `[bundle] ${scriptPath} is the pre-fix version: it calls SparkMigrateLegacyInstallManifest without the un. ` +
      "prefix that the uninstaller pass requires. An old Setup kit re-unpacked over the delta files. " +
      "Re-run the latest B7c delivery bat to restore the fixed file, then bundle again.",
  );
  process.exit(1);
}

export function resolveElectronMirror(env = process.env) {
  const existingMirror =
    env.NPM_CONFIG_ELECTRON_MIRROR ||
    env.npm_config_electron_mirror ||
    env.npm_package_config_electron_mirror ||
    env.ELECTRON_MIRROR;
  if (existingMirror?.trim()) {
    return existingMirror.trim();
  }

  return DEFAULT_ELECTRON_MIRROR;
}

export function createElectronRuntimeMirrorEnv(mirror) {
  return {
    SPARK_ELECTRON_RUNTIME_MIRROR: mirror,
    // The Electron runtime environment variables of @electron/get are read globally.
    // If passed to the electron-builder main process, they would override the mirrorOptions of generic artifacts such as dmg-builder.
    ELECTRON_MIRROR: "",
    NPM_CONFIG_ELECTRON_MIRROR: "",
    npm_config_electron_mirror: "",
    npm_package_config_electron_mirror: "",
  };
}

function resolveDefaultElectronBuilderBinariesMirror(env = process.env) {
  // Fix: when no internal-network dependency source is configured (for example an open-source build), resolving the internal address throws and packaging fails outright;
  // in that case it falls back to the official release download address of electron-builder. Internal build behavior is unchanged.
  try {
    return `${resolveIntranetDepsBaseUrl(env)}/electron-builder-binaries/`;
  } catch {
    return OFFICIAL_ELECTRON_BUILDER_BINARIES_MIRROR;
  }
}

export function resolveElectronBuilderBinariesMirror(env = process.env) {
  const existingMirror =
    env.NPM_CONFIG_ELECTRON_BUILDER_BINARIES_MIRROR ||
    env.npm_config_electron_builder_binaries_mirror ||
    env.npm_package_config_electron_builder_binaries_mirror ||
    env.ELECTRON_BUILDER_BINARIES_MIRROR;
  if (existingMirror?.trim()) {
    if (isMisconfiguredNpmMirrorElectronRuntimeMirror(existingMirror)) {
      // If the electron-builder binaries mirror is configured as the Electron runtime mirror,
      // the directory structures of the two kinds of resources differ, and dmg-builder would be joined under the runtime directory and get a 404.
      return NPMMIRROR_ELECTRON_BUILDER_BINARIES_MIRROR;
    }

    return existingMirror.trim();
  }

  return resolveDefaultElectronBuilderBinariesMirror(env);
}

export function createElectronBuilderBinariesMirrorEnv(mirror) {
  return {
    // 26.17.0 rejects non-localhost HTTP tool mirrors by default. Only an explicit HTTP builder subprocess is let through,
    // and for HTTPS the loose switch in the parent environment is cleared, to avoid widening it to other download chains.
    ELECTRON_BUILDER_BINARIES_ALLOW_HTTP: /^http:\/\//i.test(mirror.trim()) ? "true" : "",
    // DOWNLOAD_OVERRIDE_URL of electron-builder has a higher priority than the mirror.
    // If CI wrongly configures it to the Electron runtime directory, it would bypass the mirror fallback entirely and keep getting 404.
    ELECTRON_BUILDER_BINARIES_DOWNLOAD_OVERRIDE_URL: "",
    ELECTRON_BUILDER_BINARIES_MIRROR: mirror,
    NPM_CONFIG_ELECTRON_BUILDER_BINARIES_DOWNLOAD_OVERRIDE_URL: "",
    NPM_CONFIG_ELECTRON_BUILDER_BINARIES_MIRROR: mirror,
    npm_config_electron_builder_binaries_download_override_url: "",
    npm_config_electron_builder_binaries_mirror: mirror,
    npm_package_config_electron_builder_binaries_download_override_url: "",
    npm_package_config_electron_builder_binaries_mirror: mirror,
  };
}

export function createBundleProcessEnvs({ os, arch, electronMirror, electronBuilderMirror }) {
  const commonEnv = {
    SPARK_TARGET_OS: os,
    SPARK_TARGET_ARCH: arch,
    ...createElectronRuntimeMirrorEnv(electronMirror),
  };
  const clearedElectronBuilderEnv = createElectronBuilderBinariesMirrorEnv("");

  return {
    // Asset preparation and ordinary compilation must not inherit the Builder's HTTP authorization or tool mirror.
    buildEnv: {
      ...commonEnv,
      ...clearedElectronBuilderEnv,
    },
    electronBuilderEnv: {
      ...commonEnv,
      ...createElectronBuilderBinariesMirrorEnv(electronBuilderMirror),
    },
  };
}

export function shouldFallbackElectronBuilderBinariesMirror(output, mirror, env = process.env) {
  const normalizedOutput = output.toLowerCase();
  const normalizedMirror = mirror.trim().replace(/\/+$/, "");
  const normalizedDefaultMirror = resolveDefaultElectronBuilderBinariesMirror(env).replace(
    /\/+$/,
    "",
  );
  const isMissingBuilderBinary =
    normalizedOutput.includes("status code 404") || normalizedOutput.includes("response code 404");
  const isDefaultDepsMirror = normalizedMirror === normalizedDefaultMirror;
  // After the concurrent download failures of 26.17 + @electron/get are aggregated by AsyncTaskManager, only a generic
  // "HTTPError: Response code 404" remains, without the full mirror URL; when the default internal mirror lacks the new tool directory,
  // it must still be able to switch to the public mirror and retry, otherwise it only surfaces at the ZIP/DMG stage as Cannot cleanup.
  const isDefaultDepsMirrorMissing =
    isDefaultDepsMirror && normalizedOutput.includes("electron-builder-binaries/");
  const isDefaultDepsMirrorGenericTool404 = isDefaultDepsMirror && isMissingBuilderBinary;
  const isMisconfiguredNpmMirrorElectronRuntime =
    normalizedOutput.includes("npmmirror.com/binaries/electron/") &&
    !normalizedOutput.includes("electron-builder-binaries/");

  return (
    isMissingBuilderBinary &&
    (isDefaultDepsMirrorMissing ||
      isDefaultDepsMirrorGenericTool404 ||
      isMisconfiguredNpmMirrorElectronRuntime)
  );
}

export function resolveElectronBuilderBinariesFallbackMirror(output, mirror, env = process.env) {
  if (!shouldFallbackElectronBuilderBinariesMirror(output, mirror, env)) {
    return null;
  }

  // CI once misconfigured ELECTRON_BUILDER_BINARIES_MIRROR to the Electron runtime mirror directory,
  // which lacks builder helper packages such as dmg-builder/appimage/nsis. The registry.npmmirror binary
  // electron-builder-binaries path contains these files; prefer the domestic source to avoid macOS packaging cache misses.
  return NPMMIRROR_ELECTRON_BUILDER_BINARIES_MIRROR;
}

function escapeRegExp(value) {
  return value.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

export function artifactNameMatchesArch(fileName, archHint) {
  // In some environments the installer appends a suffix after the architecture (such as mac-arm64_TEST.dmg).
  // The size audit must accept "_" as the separator after the architecture, otherwise the package is generated but the audit stage falsely reports the artifact as not found.
  return new RegExp(`-${escapeRegExp(archHint.toLowerCase())}(?:[._-])`, "i").test(fileName);
}

function printHelp() {
  console.log(`桌面端打包脚本

用法:
  pnpm bundle:desktop
  pnpm bundle:desktop -- --os mac --arch x64
  pnpm bundle:desktop -- linux arm64

参数:
  --os, -o <mac|win|linux>     目标操作系统，默认 mac
  --arch, -a <x64|arm64>       目标 CPU 架构，默认 arm64
  --skip-prepare               跳过 prepare:runtime-assets
  --skip-build                 跳过 pnpm build
  --dry-run                    只打印最终命令，不执行打包
  -h, --help                   查看帮助

环境变量:
  SPARK_TARGET_OS              与 --os 等价
  SPARK_TARGET_ARCH            与 --arch 等价
`);
}

function normalizeOs(rawOs) {
  const normalizedOs = osAliasMap.get(rawOs.toLowerCase());
  if (!normalizedOs) {
    throw new Error(`不支持的目标操作系统: ${rawOs}`);
  }
  return normalizedOs;
}

function normalizeArch(rawArch) {
  const normalizedArch = archAliasMap.get(rawArch.toLowerCase());
  if (!normalizedArch) {
    throw new Error(`不支持的目标 CPU 架构: ${rawArch}`);
  }
  return normalizedArch;
}

function parseArgs(argv) {
  const options = {
    os: process.env.SPARK_TARGET_OS ?? null,
    arch: process.env.SPARK_TARGET_ARCH ?? null,
    skipPrepare: process.env.SPARK_SKIP_PREPARE === "1",
    skipBuild: process.env.SPARK_SKIP_BUILD === "1",
    dryRun: false,
    positionals: [],
  };

  for (let index = 0; index < argv.length; index += 1) {
    const arg = argv[index];

    if (arg === "--") {
      continue;
    }

    if (arg === "-h" || arg === "--help") {
      printHelp();
      process.exit(0);
    }

    if (arg === "--dry-run") {
      options.dryRun = true;
      continue;
    }

    if (arg === "--skip-prepare") {
      options.skipPrepare = true;
      continue;
    }

    if (arg === "--skip-build") {
      options.skipBuild = true;
      continue;
    }

    if (arg === "-o" || arg === "--os") {
      options.os = argv[index + 1] ?? null;
      index += 1;
      continue;
    }

    if (arg.startsWith("--os=")) {
      options.os = arg.slice("--os=".length);
      continue;
    }

    if (arg === "-a" || arg === "--arch") {
      options.arch = argv[index + 1] ?? null;
      index += 1;
      continue;
    }

    if (arg.startsWith("--arch=")) {
      options.arch = arg.slice("--arch=".length);
      continue;
    }

    if (arg.startsWith("-")) {
      throw new Error(`不支持的参数: ${arg}`);
    }

    options.positionals.push(arg);
  }

  const positionalOs = options.positionals[0];
  const positionalArch = options.positionals[1];

  if (options.positionals.length > 2) {
    throw new Error(`参数过多: ${options.positionals.join(" ")}`);
  }

  const resolvedOs = normalizeOs(options.os ?? positionalOs ?? DEFAULT_TARGET_OS);
  const resolvedArch = normalizeArch(options.arch ?? positionalArch ?? DEFAULT_TARGET_ARCH);

  return {
    os: resolvedOs,
    arch: resolvedArch,
    skipPrepare: options.skipPrepare,
    skipBuild: options.skipBuild,
    dryRun: options.dryRun,
  };
}

function run(command, args, envPatch = {}) {
  console.log(`[bundle] > ${command} ${args.join(" ")}`);

  runCommand(command, args, {
    cwd: desktopRoot,
    env: {
      ...process.env,
      ...envPatch,
    },
  });
}

function findBuiltArtifact(os, arch) {
  const distRoot = desktopDistRoot;
  const extensions = artifactExtensionsByOs[os] ?? [];
  const candidates = [];

  const archHints = artifactArchHintsByArch[arch] ?? [arch];

  for (const entry of readdirSync(distRoot, { withFileTypes: true })) {
    if (!entry.isFile()) {
      continue;
    }

    const fullPath = join(distRoot, entry.name);
    const lowerName = entry.name.toLowerCase();
    const matchesExtension = extensions.some((extension) =>
      lowerName.endsWith(extension.toLowerCase()),
    );
    const matchesArch = archHints.some((archHint) => artifactNameMatchesArch(lowerName, archHint));

    if (!matchesExtension || !matchesArch) {
      continue;
    }

    candidates.push({
      path: fullPath,
      mtimeMs: statSync(fullPath).mtimeMs,
    });
  }

  if (candidates.length === 0) {
    throw new Error(`未找到 ${os}/${arch} 的打包产物文件，无法执行体积审计`);
  }

  candidates.sort((left, right) => right.mtimeMs - left.mtimeMs);
  return candidates[0].path;
}
function runAndReadStdout(command, args) {
  return runCommandAndReadStdout(command, args, {
    cwd: desktopRoot,
    env: process.env,
    // `asar list app.asar` outputs a large number of file paths for the current desktop package,
    // and the default 1MiB stdout buffer of Node.js spawnSync is not enough, causing ENOBUFS directly.
    // Enlarge the buffer explicitly, to avoid "the check logic failing to read its own output" misreporting a normal package as a failure.
    maxBuffer: commandStdoutMaxBuffer,
    stdio: ["ignore", "pipe", "inherit"],
  });
}

function sleep(ms) {
  return new Promise((resolvePromise) => {
    setTimeout(resolvePromise, ms);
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

function shouldRetryElectronBuilderFailure(output) {
  const normalizedOutput = output.toLowerCase();
  const transientSignals = [
    "github.com/electron-userland/electron-builder-binaries/releases/download",
    "electron-builder-binaries/",
    "nsis-resources-",
    'get "https://',
    " eof",
    "read: connection reset by peer",
    "connection reset by peer",
    "connectex",
    "timed out",
    "timeout",
    "socket hang up",
    "unexpected end of file",
    "err_electron_builder_cannot_execute",
  ];

  return transientSignals.some((signal) => normalizedOutput.includes(signal));
}

async function runElectronBuilderWithRetry(args, envPatch) {
  const retryEnvPatch = { ...envPatch };
  let didFallbackElectronBuilderMirror = false;

  for (let attempt = 1; attempt <= electronBuilderRetryCount; attempt += 1) {
    console.log(
      `[bundle] > ${pnpmCommand} ${args.join(" ")} ${attempt > 1 ? `(retry ${attempt}/${electronBuilderRetryCount})` : ""}`.trim(),
    );

    const mergedEnv = {
      ...process.env,
      ...retryEnvPatch,
    };
    const result = await new Promise((resolvePromise) => {
      const child = spawn(pnpmCommand, args, {
        cwd: desktopRoot,
        env: mergedEnv,
        stdio: ["inherit", "pipe", "pipe"],
        // spawn-command no longer exports resolveSpawnCommand, and we do not want pnpm rewritten to *.cmd here either.
        // Reuse the same set of runtime options directly, so Windows still resolves the shim through the shell, avoiding CI dry-run / real packaging crashing at module load.
        ...resolveSpawnRuntimeOptions(pnpmCommand),
      });

      let outputBuffer = "";
      const startedAt = Date.now();
      let lastOutputAt = startedAt;
      const heartbeatTimer = setInterval(() => {
        const now = Date.now();
        // The macOS codesign stage can go a long time with no stdout/stderr, so CI looks "hung".
        // The periodic heartbeat log confirms the process is still running, and gives the total elapsed time and the silent duration.
        console.log(
          `[bundle][heartbeat] electron-builder running elapsed_ms=${now - startedAt} idle_ms=${now - lastOutputAt}`,
        );
      }, electronBuilderHeartbeatIntervalMs);
      const appendOutput = (chunk, writeFn) => {
        const text = chunk.toString();
        outputBuffer += text;
        lastOutputAt = Date.now();
        writeFn(text);
      };

      child.stdout?.on("data", (chunk) =>
        appendOutput(chunk, (text) => process.stdout.write(text)),
      );
      child.stderr?.on("data", (chunk) =>
        appendOutput(chunk, (text) => process.stderr.write(text)),
      );

      child.on("error", (error) => {
        clearInterval(heartbeatTimer);
        resolvePromise({
          status: null,
          error,
          combinedOutput: `${outputBuffer}\n${error.message}`,
        });
      });

      child.on("close", (status) => {
        clearInterval(heartbeatTimer);
        resolvePromise({
          status,
          error: null,
          combinedOutput: outputBuffer,
        });
      });
    });

    if (!result.error && result.status === 0) {
      return;
    }

    const failureOutput = [
      result.combinedOutput,
      result.error?.message,
      typeof result.status === "number"
        ? `${pnpmCommand} ${args.join(" ")} failed with code ${result.status}`
        : null,
    ]
      .filter(Boolean)
      .join("\n");

    const currentElectronBuilderMirror = retryEnvPatch.ELECTRON_BUILDER_BINARIES_MIRROR ?? "";
    const fallbackElectronBuilderMirror = resolveElectronBuilderBinariesFallbackMirror(
      failureOutput,
      currentElectronBuilderMirror,
      process.env,
    );
    if (
      attempt < electronBuilderRetryCount &&
      !didFallbackElectronBuilderMirror &&
      fallbackElectronBuilderMirror
    ) {
      // A self-hosted mirror source may miss syncing resources for a new architecture,
      // or CI misconfigures the builder mirror to the Electron runtime mirror directory. A 404 is not a build code error;
      // here only known missing-file/misconfigured-mirror cases switch to registry.npmmirror, and other explicit mirrors keep the user's configuration.
      Object.assign(
        retryEnvPatch,
        createElectronBuilderBinariesMirrorEnv(fallbackElectronBuilderMirror),
      );
      didFallbackElectronBuilderMirror = true;
      console.warn(
        `[bundle] electron-builder 二进制镜像缺文件，切换到 registry.npmmirror 后重试 (${attempt}/${electronBuilderRetryCount})`,
      );
      await sleep(electronBuilderRetryDelayMs);
      continue;
    }

    const shouldRetry =
      attempt < electronBuilderRetryCount && shouldRetryElectronBuilderFailure(failureOutput);
    if (!shouldRetry) {
      if (result.error) {
        throw result.error;
      }

      throw new Error(
        `${pnpmCommand} ${args.join(" ")} failed with code ${result.status ?? "unknown"}`,
      );
    }

    // The Windows packaging machine is occasionally cut off by GitHub while downloading NSIS resources, and electron-builder
    // folds such transient network errors into ERR_ELECTRON_BUILDER_CANNOT_EXECUTE, so the pipeline misjudges recoverable jitter as a configuration failure.
    // Here only download-type signals are retried a limited number of times, which improves stability on the first-round cache miss and also avoids swallowing real build errors indefinitely.
    console.warn(
      `[bundle] electron-builder 下载资源失败，${electronBuilderRetryDelayMs}ms 后重试 (${attempt}/${electronBuilderRetryCount})`,
    );
    await sleep(electronBuilderRetryDelayMs);
  }
}

function resolveAppAsarPath(os, arch) {
  if (os === "mac") {
    return resolve(
      desktopRoot,
      desktopDistDir,
      arch === "arm64" ? "mac-arm64" : "mac",
      `${desktopProductIdentity.productName}.app`,
      "Contents",
      "Resources",
      "app.asar",
    );
  }

  if (os === "win") {
    return resolve(
      desktopRoot,
      desktopDistDir,
      arch === "arm64" ? "win-arm64-unpacked" : "win-unpacked",
      "resources",
      "app.asar",
    );
  }

  if (os === "linux") {
    return resolve(
      desktopRoot,
      desktopDistDir,
      arch === "arm64" ? "linux-arm64-unpacked" : "linux-unpacked",
      "resources",
      "app.asar",
    );
  }

  throw new Error(`不支持的目标操作系统: ${os}`);
}

function verifyPackagedRuntimeDependencies(os, arch) {
  const appAsarPath = resolveAppAsarPath(os, arch);
  if (!existsSync(appAsarPath)) {
    throw new Error(`打包产物缺少 app.asar: ${appAsarPath}`);
  }

  // Under the pnpm hoisted dependency layout, electron-builder may install the runtime code itself into app.asar,
  // but miss the sub-dependencies that it still looks up in the root node_modules when really resolving.
  // Earlier module-details-from-path was missed here, and this time @fiahfy/icns was missing pngjs,
  // and in each case the installer could be generated but the main process crashed with Cannot find module after the user launched it.
  // Here a mechanical verification is done after the bundle, to keep bad packages from continuing to flow out.
  const asarEntriesWithPackState = parseAsarListWithPackState(
    // pnpm exec mixes the workspace engine warning into stdout, and strict asar line parsing would misjudge it as a failure.
    // Run the pinned-version CLI directly, so stdout contains only the asar pack state, instead of loosening the parser to swallow unknown output.
    runAndReadStdout(process.execPath, [asarCliPath, "list", "--is-pack", appAsarPath]),
  );
  const asarEntries = asarEntriesWithPackState.map((entry) => entry.path);

  const targetPlatformKey = `${os === "mac" ? "darwin" : os === "win" ? "win32" : os}-${arch}`;
  const nativePackageViolations = findDesktopNativePackageViolations(
    asarEntriesWithPackState,
    targetPlatformKey,
  );
  if (nativePackageViolations.length > 0) {
    // Beyond afterPack, run one more mechanical verification on the final unpacked artifact, to avoid a later hook or builder
    // bringing back other platforms' native files, or writing unpacked files back into the app.asar payload.
    throw new Error(`打包产物包含越界 native 资源:\n- ${nativePackageViolations.join("\n- ")}`);
  }

  const runtimeModules = collectRuntimeModuleClosureEntries(
    requiredRuntimeModules,
    runtimeModuleLookupRoots,
  );
  const resolvableRuntimeModules = runtimeModules.filter((entry) => {
    if (!entry.sourceModulePath) {
      // afterPack injects according to the dependencies actually resolvable on the current platform; the bundle verification must keep the same scope.
      // Otherwise some CI install layouts would give the false report "the injection stage was skipped, but the verification stage still hard-fails".
      console.warn(
        `[bundle] runtime module not found in workspace, skip verify: ${entry.moduleName}; searched=${runtimeModuleLookupRoots
          .map((lookupRoot) => resolve(lookupRoot, "node_modules", entry.moduleName))
          .join(", ")}`,
      );
      return false;
    }
    return true;
  });

  for (const { moduleName } of resolvableRuntimeModules) {
    const moduleRoot = `/node_modules/${moduleName}`;
    // When @electron/asar lists directories on Windows it produces backslash paths through path.join,
    // and exact matching here used POSIX paths, so the module was in fact packed into app.asar but the verification still falsely reported it missing.
    // Normalize to forward slashes first, to keep Windows packaging machines from being wrongly hit by this mechanical verification.
    const hasModule = asarEntries.some(
      (entry) => entry === moduleRoot || entry.startsWith(`${moduleRoot}/`),
    );

    if (!hasModule) {
      // The verification also expands by dependency closure, ensuring that if the afterPack injection logic misses a sub-dependency, the bundle stage fails directly.
      throw new Error(`打包产物缺少运行时依赖 ${moduleName}: ${appAsarPath}`);
    }
  }
}

async function main() {
  const { os, arch, skipPrepare, skipBuild, dryRun } = parseArgs(process.argv.slice(2));
  const buildArgs = [
    "exec",
    "electron-builder",
    "--config",
    "electron-builder.config.js",
    osBuilderFlagMap[os],
    archBuilderFlagMap[arch],
  ];
  // Spark N7: SPARK_BUILDER_DIR_ONLY=1 builds the unpacked app folder (win-unpacked) only: no installer,
  // no registry or Start-menu entries, no installer size audit. Without it nothing changes.
  const dirOnly = process.env.SPARK_BUILDER_DIR_ONLY === "1";
  if (dirOnly) buildArgs.push("--dir");

  console.log(`[bundle] target=${os}/${arch}`);
  console.log(`[bundle] skipPrepare=${skipPrepare} skipBuild=${skipBuild}`);

  const { buildEnv, electronBuilderEnv } = createBundleProcessEnvs({
    os,
    arch,
    electronMirror: resolveElectronMirror(),
    electronBuilderMirror: resolveElectronBuilderBinariesMirror(),
  });

  if (dryRun) {
    console.log(`[bundle] dry-run: ${pnpmCommand} ${buildArgs.join(" ")}`);
    process.exit(0);
  }

  if (!skipPrepare) {
    run(pnpmCommand, ["prepare:runtime-assets"], buildEnv);
  }

  if (!skipBuild) {
    run(pnpmCommand, ["build"], buildEnv);
  }

  // v122: fail fast on a stale NSIS include before paying for a full electron-builder run. customRemoveFiles is
  // compiled into the uninstaller script, where NSIS only accepts calls to un.* functions; the pre-fix installer.nsh
  // (re-unpacked over the deltas by an old Setup kit) makes makensis abort minutes in with
  // "Call must be used with function names starting with un.".
  if (os === "win") {
    assertNsisInstallerScriptCurrent();
  }

  await runTimedAsync("bundle:electron-builder", () =>
    runElectronBuilderWithRetry(buildArgs, electronBuilderEnv),
  );
  await stampMacosUpdateManifests({ outputDir: desktopDistRoot, platform: os });

  runTimedSync("bundle:verify-runtime-dependencies", () =>
    verifyPackagedRuntimeDependencies(os, arch),
  );

  if (dirOnly) {
    console.log(`[bundle] dir-only build done: ${resolve(desktopDistRoot, "win-unpacked")}`);
    return;
  }

  const artifactPath = findBuiltArtifact(os, arch);
  runTimedSync("bundle:audit-bundle-size", () =>
    run(process.execPath, [
      resolve(desktopRoot, "scripts", "audit-bundle-size.mjs"),
      "--artifact-path",
      artifactPath,
    ]),
  );
}

const entryHref = process.argv[1] ? pathToFileURL(process.argv[1]).href : null;
if (entryHref === import.meta.url) {
  try {
    await main();
  } catch (error) {
    console.error(`[bundle] ${error instanceof Error ? error.message : String(error)}`);
    process.exit(1);
  }
}
