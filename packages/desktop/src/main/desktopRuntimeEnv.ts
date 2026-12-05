/* eslint-disable max-lines -- desktop runtime/env resolution centrally maintains the startup boundary of main/host/remote assets; splitting would widen the remote-connection regression surface. */
import { existsSync, readFileSync } from "node:fs";
import { homedir } from "node:os";
import { join, resolve, win32 } from "node:path";
import type { ConnectOptions } from "@spark/server/remote";
import { listSSHConfigAliasesFromLocalConfig } from "@spark/services/node";
import { DEV_HELPER_APP_NAME, HELPER_APP_NAME } from "@spark/cua/broker/helperConstants";
import {
  SPARK_APP_VERSION_ENV,
  SPARK_BUILD_COMMIT_ID_ENV,
  SPARK_AGENT_RUNTIME,
  SPARK_COMMIT,
  SPARK_DYNAMIC_WORKFLOW_MODE_ENV,
  SPARK_ENV,
  SPARK_PRODUCT_FLAVOR,
  SPARK_RUNTIME_ENV_KEY,
  SPARK_VERSION,
  buildSparkToolEnvPassthroughEnv,
  resolveRuntimeSparkEndpointOrigin,
  resolveZaiBusinessBaseUrl,
  resolveZaiOAuthClientId,
  resolveZaiOAuthOrigin,
  normalizeDynamicWorkflowMode,
  readSparkAgentTelemetryEnv,
  sanitizeSparkRuntimeEnv,
  type SourceServerArtifactPolicy,
  type SparkRuntimeEnv,
} from "@spark/shared";
import { resolvePlatformKeyForPackagedApp } from "../../scripts/target-platform.mjs";
import {
  getAppConfigDir,
  getDataBaseDir,
  SPARK_CUA_BUNDLED_HELPER_APP_PATH_ENV,
  SPARK_WINDOWS_APP_INSTALL_DIR_ENV,
} from "@spark/services/node";
import {
  resolveRemoteCdnBaseUrls as resolveOrderedRemoteCdnBaseUrls,
  type ResolveRemoteCdnOptions,
} from "./remoteCdn.js";
import { getElectronAppPath, isElectronAppPackaged } from "./desktopElectronApp.js";

declare const __SPARK_PACKAGED_AGENT_TELEMETRY_ENV__: Readonly<Record<string, string>> | undefined;

const isLocalDevelopmentRuntime = !isElectronAppPackaged();
export const desktopRuntimeEnv: SparkRuntimeEnv = isLocalDevelopmentRuntime
  ? "development"
  : "production";
// Identity follows the compile-time flavor, not SPARK_ENV: a production-backend build with SPARK_PREVIEW_IDENTITY=1 is likewise Preview,
// needing its own app name, Electron data directory and Helper install subdirectory to run side by side with the release.
export const isPreviewPackagedRuntime =
  !isLocalDevelopmentRuntime && SPARK_PRODUCT_FLAVOR === "preview";

function readRuntimeEnvOverride(name: string): string | undefined {
  return process.env[name]?.trim() || undefined;
}

function isTruthyRuntimeEnvOverride(name: string): boolean {
  const value = readRuntimeEnvOverride(name)?.toLowerCase();
  return value === "1" || value === "true" || value === "yes" || value === "on";
}

// e2e runs a production build, which by default shares app name / userData with the machine's installed Spark,
// so the Electron single-instance lock would only activate the existing window, leaving Chromedriver unable to take over the test process.
// Allow tests to explicitly isolate the runtime identity here; normal desktop/remote-control paths keep their original defaults.
export const runtimeApplicationName =
  readRuntimeEnvOverride("SPARK_DESKTOP_APPLICATION_NAME") ??
  (isLocalDevelopmentRuntime ? "Spark Dev" : isPreviewPackagedRuntime ? "Spark Preview" : "Spark");
// Electron's app.getPath("home") does not necessarily follow a HOME override in the test process.
// The e2e default workspace depends on the home path, so provide an explicit override, avoiding tests writing to a developer's real ~/SparkProject.
export const runtimeHomePath = readRuntimeEnvOverride("SPARK_DESKTOP_HOME_DIR");
// Chromedriver injects a temporary userData when managing Electron; in e2e default-path mode the import phase must not read appData early.
export const shouldUseElectronDefaultUserDataPath = isTruthyRuntimeEnvOverride(
  "SPARK_DESKTOP_USE_ELECTRON_DEFAULT_USER_DATA",
);
export const runtimeUserDataPath =
  readRuntimeEnvOverride("SPARK_DESKTOP_USER_DATA_DIR") ??
  (shouldUseElectronDefaultUserDataPath
    ? undefined
    : join(getElectronAppPath("appData"), runtimeApplicationName));
export const runtimeSessionDataPath =
  readRuntimeEnvOverride("SPARK_DESKTOP_SESSION_DATA_DIR") ??
  (runtimeUserDataPath ? join(runtimeUserDataPath, "session") : undefined);
// Chromedriver injects a temporary --user-data-dir and waits for DevToolsActivePort inside that directory.
// If e2e then overrode userData/sessionData with app.setPath, the port file would be written to another directory,
// leaving Electron started but the WebDriver session failing to create forever. With this test switch on, keep Chromedriver's directory.
export const hostModulePath = join(import.meta.dirname, "../host/index.js");
export const schedulerModulePath = join(import.meta.dirname, "../scheduler/index.js");
// The app's single extension process (docs/plugins/extension-host.md section 12.1).
export const extensionHostModulePath = join(import.meta.dirname, "../extension-host/index.js");
export function getCredentialsDir() {
  return getAppConfigDir();
}

export type RemoteAssetDirs = Pick<
  ConnectOptions,
  "mockCdnDir" | "remoteCdnBaseUrl" | "remoteCdnBaseUrls" | "remoteCacheDir"
> & {
  sourceServerArtifactPolicy?: SourceServerArtifactPolicy;
};
type LocalRuntimeEnv = Record<string, string | undefined>;

export async function isDockerDaemonAvailable(): Promise<boolean> {
  const { isDockerAvailable } = await import("@spark/server/remote");
  return isDockerAvailable();
}

export async function listAvailableWSLDistros() {
  const { listWSLDistros } = await import("@spark/server/remote");
  return listWSLDistros();
}

export async function listAvailableDockerContainers() {
  const { listDockerContainers } = await import("@spark/server/remote");
  return listDockerContainers();
}

export async function listSSHConfigAliases() {
  return await listSSHConfigAliasesFromLocalConfig();
}

function parseDotenv(content: string): Record<string, string> {
  const values: Record<string, string> = {};

  for (const rawLine of content.split("\n")) {
    const line = rawLine.trim();
    if (line === "" || line.startsWith("#")) {
      continue;
    }

    const normalized = line.startsWith("export ") ? line.slice("export ".length).trim() : line;
    const equalsIndex = normalized.indexOf("=");
    if (equalsIndex <= 0) {
      continue;
    }

    const key = normalized.slice(0, equalsIndex).trim();
    if (!/^[A-Za-z_][A-Za-z0-9_]*$/.test(key)) {
      continue;
    }

    let value = normalized.slice(equalsIndex + 1).trim();
    if (
      (value.startsWith('"') && value.endsWith('"')) ||
      (value.startsWith("'") && value.endsWith("'"))
    ) {
      value = value.slice(1, -1);
    }

    values[key] = value;
  }

  return values;
}

function resolveWorkspaceRootForEnvFiles(): string | null {
  const workspaceRootCandidate = resolve(import.meta.dirname, "../../../..");
  return existsSync(join(workspaceRootCandidate, "pnpm-workspace.yaml"))
    ? workspaceRootCandidate
    : null;
}

export function loadHostProcessEnvFromLocalFiles(): Record<string, string> {
  if (isElectronAppPackaged()) {
    return resolvePackagedAgentTelemetryEnv();
  }

  const desktopRoot = resolve(import.meta.dirname, "../..");
  const workspaceRoot = resolveWorkspaceRootForEnvFiles();
  const fileCandidates = [
    ...(workspaceRoot
      ? [resolve(workspaceRoot, ".env"), resolve(workspaceRoot, ".env.local")]
      : []),
    // The dev host process does not go through Vite, so it loads the same .env files itself to keep OAuth config consistent.
    ...(workspaceRoot && isLocalDevelopmentRuntime
      ? [
          resolve(workspaceRoot, ".env.development"),
          resolve(workspaceRoot, ".env.development.local"),
        ]
      : []),
    resolve(desktopRoot, ".env"),
    resolve(desktopRoot, ".env.local"),
    ...(isLocalDevelopmentRuntime
      ? [resolve(desktopRoot, ".env.development"), resolve(desktopRoot, ".env.development.local")]
      : []),
  ];

  const merged: Record<string, string> = {};
  const seen = new Set<string>();

  for (const candidate of fileCandidates) {
    if (seen.has(candidate)) {
      continue;
    }
    seen.add(candidate);

    if (!existsSync(candidate)) {
      continue;
    }

    // Previously .env was searched broadly upward from cwd, easily misreading a same-named file outside the workspace.
    // Narrow the load scope to the workspace root and the desktop package directory, avoiding config-source drift.
    const parsed = parseDotenv(readFileSync(candidate, "utf-8"));
    Object.assign(merged, parsed);
  }

  return applySelectedSparkEnvLinks(merged);
}

export function resolvePackagedAgentTelemetryEnv(
  compiledEnv:
    | Readonly<Record<string, string>>
    | undefined = typeof __SPARK_PACKAGED_AGENT_TELEMETRY_ENV__ === "undefined"
    ? undefined
    : __SPARK_PACKAGED_AGENT_TELEMETRY_ENV__,
): Record<string, string> {
  // Telemetry master switch (private copy): even a build that injects endpoints sends nothing
  // unless SPARK_TELEMETRY_ENABLED=1 is set on purpose at start-up. Default OFF.
  if (process.env.SPARK_TELEMETRY_ENABLED !== "1") {
    return {};
  }
  if (!compiledEnv) {
    return {};
  }

  // Fix cause: the dev build inherits OTLP config from the launching process, while an installed package launched from Finder/Start menu has no
  // such runtime environment, leaving the Agent silently falling into Noop. Build defaults allow only connection fields into Main;
  // UID, Device MID and runtime surface are still generated from the Host's trusted runtime context.
  return readSparkAgentTelemetryEnv({
    OTEL_EXPORTER_OTLP_ENDPOINT: compiledEnv.OTEL_EXPORTER_OTLP_ENDPOINT,
    OTEL_EXPORTER_OTLP_HEADERS: compiledEnv.OTEL_EXPORTER_OTLP_HEADERS,
    OTEL_SERVICE_NAME: compiledEnv.OTEL_SERVICE_NAME,
    SPARK_TELEMETRY_RUNTIME_DISTRIBUTION: compiledEnv.SPARK_TELEMETRY_RUNTIME_DISTRIBUTION,
  });
}

function resolveDevelopmentMockCdnDir(): string {
  return join(import.meta.dirname, "../../mock-cdn");
}

function resolveAvailableDevelopmentMockCdnDir(): string | undefined {
  const mockCdnDir = resolveDevelopmentMockCdnDir();
  const releaseDir = join(mockCdnDir, "releases", SPARK_VERSION);
  // The dev mock-cdn is an optional offline cache. Passing mockCdnDir while the current version directory does not exist
  // would make a WSL/SSH reconnection hit a certainly-missing local path first, shadowing the existing CDN/cache fallback.
  return existsSync(releaseDir) ? mockCdnDir : undefined;
}

function isTruthyEnvFlag(value: string | undefined): boolean {
  if (!value) {
    return false;
  }

  const normalized = value.trim().toLowerCase();
  return normalized === "1" || normalized === "true" || normalized === "yes" || normalized === "on";
}

function shouldUseRemoteCdnInDevelopment(localEnv: LocalRuntimeEnv = {}): boolean {
  return isTruthyEnvFlag(resolveEnvValue("SPARK_DEV_REMOTE_ASSET_USE_CDN", localEnv));
}

function resolveRemoteCdnBaseUrls(
  options: ResolveRemoteCdnOptions = {},
  localEnv: LocalRuntimeEnv = {},
): string[] {
  const raw = resolveEnvValue("SPARK_REMOTE_ASSET_CDN_BASE_URL", localEnv);
  return resolveOrderedRemoteCdnBaseUrls({
    ...options,
    env: SPARK_ENV,
    overrideBaseUrl: raw,
    version: SPARK_VERSION,
  });
}

function resolveEnvValue(envName: string, localEnv: LocalRuntimeEnv = {}): string | undefined {
  return process.env[envName]?.trim() || localEnv[envName]?.trim() || undefined;
}

export function resolveSparkEndpointEnvBaseOrigin(
  localEnv: LocalRuntimeEnv = {},
): string | undefined {
  const scopedEnvName =
    SPARK_ENV === "production" ? "SPARK_PRODUCTION_BASE_URL" : "SPARK_TEST_BASE_URL";
  // Bugfix: when the main process temporarily verifies the update service it does not rewrite .env, so a command-line endpoint must beat the local file.
  return (
    process.env["SPARK_BASE_URL"]?.trim() ||
    process.env["SPARK_ENDPOINT_ORIGIN"]?.trim() ||
    process.env[scopedEnvName]?.trim() ||
    localEnv.SPARK_BASE_URL?.trim() ||
    localEnv.SPARK_ENDPOINT_ORIGIN?.trim() ||
    localEnv[scopedEnvName]?.trim() ||
    undefined
  );
}

function readDefinedProcessEnv(): Record<string, string> {
  const values: Record<string, string> = {};
  for (const [key, value] of Object.entries(process.env)) {
    if (typeof value === "string") {
      values[key] = value;
    }
  }
  return values;
}

function applySelectedSparkEnvLinks(env: Record<string, string>): Record<string, string> {
  const endpointEnv = {
    ...env,
    SPARK_ENV,
  };

  return {
    ...env,
    SPARK_BASE_URL: env.SPARK_BASE_URL ?? resolveRuntimeSparkEndpointOrigin(endpointEnv),
    ZAI_OAUTH_ORIGIN: env.ZAI_OAUTH_ORIGIN ?? resolveZaiOAuthOrigin(endpointEnv),
    ZAI_BUSINESS_BASE_URL: env.ZAI_BUSINESS_BASE_URL ?? resolveZaiBusinessBaseUrl(endpointEnv),
    ZAI_OAUTH_CLIENT_ID: env.ZAI_OAUTH_CLIENT_ID ?? resolveZaiOAuthClientId(endpointEnv),
  };
}

function resolveHostProcessNodeEnv(): SparkRuntimeEnv {
  return desktopRuntimeEnv;
}

function resolveRemoteAssetCacheDir(localEnv: LocalRuntimeEnv = {}): string {
  const overrideCacheDir = resolveEnvValue("SPARK_REMOTE_ASSET_CACHE_DIR", localEnv);
  if (overrideCacheDir) {
    // Dev needs to reuse the release's remote cache to verify download decisions, but must not switch Electron userData wholesale.
    // So only the remote assets cache directory may be overridden, avoiding polluting login state, window state and other dev data.
    return resolve(overrideCacheDir);
  }

  return join(getElectronAppPath("userData"), "remote-assets-cache");
}

export function resolveRemoteAssetDirs(
  options: ResolveRemoteCdnOptions = {},
  localEnv: LocalRuntimeEnv = {},
): RemoteAssetDirs {
  const remoteCdnBaseUrls = resolveRemoteCdnBaseUrls(options, localEnv);
  const remoteCdnBaseUrl = remoteCdnBaseUrls[0];

  // remote assets used to share in-package paths with the desktop local provider assets,
  // which packed the whole Linux remote runtime into the .app, conflicting with the responsibility boundary "remote assets come from CDN / mock-cdn".
  // Split explicitly instead: dev reads only the repo's mock-cdn; production uniformly uses CDN + a local cache directory,
  // exposing no in-package remote-assets path at all, so remote assets never get packed back into the installer.
  // Feature switch: dev keeps using mock-cdn by default, and only an explicit switch moves it to the public CDN.
  // This keeps offline development working while letting the real CDN download chain be verified early in dev.
  if (isElectronAppPackaged() || shouldUseRemoteCdnInDevelopment(localEnv)) {
    return {
      remoteCdnBaseUrl,
      remoteCdnBaseUrls,
      remoteCacheDir: resolveRemoteAssetCacheDir(localEnv),
    };
  }

  const developmentMockCdnDir = resolveAvailableDevelopmentMockCdnDir();
  return {
    ...(developmentMockCdnDir ? { mockCdnDir: developmentMockCdnDir } : {}),
    // Bug cause: SPARK_ENV expresses the test/production product environment, and dev:desktop may also take production;
    // a same-version dev artifact refresh must be explicitly authorized by the unpacked-Electron runtime form.
    sourceServerArtifactPolicy: "development-content-addressed",
    remoteCdnBaseUrl,
    remoteCdnBaseUrls,
    remoteCacheDir: resolveRemoteAssetCacheDir(localEnv),
  };
}

function resolveBundledSparkAgentPath(entrySegments: string[]): string | undefined {
  const runtime = SPARK_AGENT_RUNTIME;
  const platformKey = resolvePlatformKeyForPackagedApp();
  const candidates = [
    isElectronAppPackaged()
      ? join(process.resourcesPath, runtime.bundledResourceDir, ...entrySegments)
      : null,
    // The desktop dev startup cwd may be packages/desktop or the repo root;
    // previously bundled-agents was derived only from import.meta.dirname's relative path;
    // here fill in the same multi-candidate roots as the services side, avoiding asset-resolution drift across dev/build/restart entries.
    join(
      process.cwd(),
      "bundled-agents",
      platformKey,
      runtime.bundledResourceDir,
      ...entrySegments,
    ),
    join(
      process.cwd(),
      "packages",
      "desktop",
      "bundled-agents",
      platformKey,
      runtime.bundledResourceDir,
      ...entrySegments,
    ),
    join(
      import.meta.dirname,
      "../../bundled-agents",
      platformKey,
      runtime.bundledResourceDir,
      ...entrySegments,
    ),
  ].filter((candidate): candidate is string => Boolean(candidate));

  return candidates.find((candidate) => existsSync(candidate));
}

function resolveBundledSparkAgentBinaryPath(): string | undefined {
  return resolveBundledSparkAgentPath(SPARK_AGENT_RUNTIME.resolveEntrySegments(process.platform));
}

// Packaged builds ship the agent as a JS bundle (resources/glm/spark.cjs, run through the
// app's own Electron Node runtime), not as a native binary. Diagnostics and integrity checks
// must probe the bundle entry, otherwise a healthy package reports "missing providers".
export function resolveBundledSparkAgentNodeBundlePath(): string | undefined {
  return resolveBundledSparkAgentPath(SPARK_AGENT_RUNTIME.resolveNodeBundleSegments());
}

function resolveBundledRuntimeToolBinaryPath(
  toolDir: string,
  binaryName: string,
): string | undefined {
  const candidateBinaryName = process.platform === "win32" ? `${binaryName}.exe` : binaryName;
  const candidates = [
    isElectronAppPackaged()
      ? join(process.resourcesPath, "tools", toolDir, candidateBinaryName)
      : null,
    join(
      import.meta.dirname,
      "../../bundled-tools",
      resolvePlatformKeyForPackagedApp(),
      toolDir,
      candidateBinaryName,
    ),
  ].filter((candidate): candidate is string => Boolean(candidate));

  return candidates.find((candidate) => existsSync(candidate));
}

/** The preinstalled tools' Windows entry shim; other platforms have none. Spec: docs/preinstalled-tools/windows-entry-shim.md. */
export function resolvePreinstalledEntryShimPath(): string | undefined {
  if (process.platform !== "win32") return undefined;
  const shimName = "spark-preinstalled-entry-shim.exe";
  const platformKey = resolvePlatformKeyForPackagedApp();
  // Root cause: desktop E2E runs Main from .e2e-cache/<run>/app, so deriving from import.meta.dirname alone cannot find the shim,
  // leaving the preinstalled process unable to write the entry. Same as the Agent binary, dev additionally searches bundled-tools by cwd.
  const candidates = [
    isElectronAppPackaged()
      ? join(process.resourcesPath, "preinstalled-entry-shim", shimName)
      : null,
    // An E2E run directory carries its own copy and must precede the cwd shared cache, avoiding later builds rewriting the read source.
    join(
      import.meta.dirname,
      "../../bundled-tools",
      platformKey,
      "preinstalled-entry-shim",
      shimName,
    ),
    join(process.cwd(), "bundled-tools", platformKey, "preinstalled-entry-shim", shimName),
    join(
      process.cwd(),
      "packages",
      "desktop",
      "bundled-tools",
      platformKey,
      "preinstalled-entry-shim",
      shimName,
    ),
  ].filter((candidate): candidate is string => Boolean(candidate));
  return candidates.find((candidate) => existsSync(candidate));
}

function resolveBundledLarkCliBinaryPath(): string | undefined {
  return resolveBundledRuntimeToolBinaryPath("lark-cli", "lark-cli");
}

export function resolveBundledGlmBinaryPath(): string | undefined {
  return resolveBundledSparkAgentBinaryPath();
}

function resolveHostProcessBinaryEnv(
  envVar: string,
  hostProcessLocalEnv: Record<string, string>,
  bundledPath: string | undefined,
): string | undefined {
  // Spark Agent and the app protocol adaptation are strongly version-bound, so a production package must prefer the fixed runtime shipped inside it.
  // A leftover GLM_BINARY_PATH on the user's machine or in a local .env, even if present, may be version-incompatible.
  // Only when the bundled runtime is missing does an explicit path serve as fallback, avoiding the user's local CLI overriding the embedded version.
  if (bundledPath) {
    return bundledPath;
  }
  const explicitPath = process.env[envVar]?.trim() || hostProcessLocalEnv[envVar]?.trim();
  if (explicitPath && existsSync(explicitPath)) {
    return explicitPath;
  }
  return undefined;
}

export function resolveWindowsAppInstallDirForDataBaseDirGuard(
  options: {
    platform?: NodeJS.Platform | string;
    isPackaged?: boolean;
    resourcesPath?: string;
  } = {},
): string | undefined {
  const platform = options.platform ?? process.platform;
  const packaged = options.isPackaged ?? isElectronAppPackaged();
  const resourcesPath = options.resourcesPath ?? process.resourcesPath;
  if (platform !== "win32" || !packaged) {
    return undefined;
  }

  const trimmedResourcesPath = resourcesPath?.trim();
  if (!trimmedResourcesPath) {
    return undefined;
  }

  return win32.dirname(trimmedResourcesPath);
}

/**
 * The local override for the Dynamic Workflow rollout splits into three layers by build tier
 *
 *   - unpacked dev: pass through valid values from the shell for manual tier switching; invalid values are dropped rather than forwarded to the Host,
 *     so the Host need not judge the source again;
 *   - packaged preview: always write `alwaysOn`, ignoring the shell - preview users always have the feature;
 *   - packaged production: never write, and the inherited value must be deleted, or a local environment variable could open the rollout by itself.
 * Main is the single decider: for this key it only ever "writes" or "deletes", never passes through verbatim,
 * so the Host-side resolveDynamicWorkflowClientConfig can unconditionally trust what it reads.
 */
export function resolveDynamicWorkflowModeHostEnv(options: {
  inheritedValue: string | undefined;
  isPackaged: boolean;
  isPreview: boolean;
}): Record<string, string> {
  if (!options.isPackaged) {
    const mode = normalizeDynamicWorkflowMode(options.inheritedValue);
    return mode ? { [SPARK_DYNAMIC_WORKFLOW_MODE_ENV]: mode } : {};
  }
  if (options.isPreview) {
    return { [SPARK_DYNAMIC_WORKFLOW_MODE_ENV]: "alwaysOn" };
  }
  return {};
}

export function buildHostProcessEnv(hostProcessLocalEnv: Record<string, string>) {
  const glmBinaryPath = resolveBundledGlmBinaryPath();
  const larkCliBinaryPath = resolveBundledLarkCliBinaryPath();
  const resolvedGlmBinaryPath = resolveHostProcessBinaryEnv(
    "GLM_BINARY_PATH",
    hostProcessLocalEnv,
    glmBinaryPath,
  );
  const resolvedLarkCliBinaryPath = resolveHostProcessBinaryEnv(
    "SPARK_LARK_CLI_BINARY",
    hostProcessLocalEnv,
    larkCliBinaryPath,
  );
  const dataBaseDir = getDataBaseDir();
  const rawInheritedEnv = {
    ...hostProcessLocalEnv,
    ...readDefinedProcessEnv(),
  };
  const packagedDesktop = isElectronAppPackaged();
  const bundledCuaHelperAppPath =
    process.platform !== "darwin"
      ? undefined
      : packagedDesktop
        ? join(process.resourcesPath, "cua-helper", HELPER_APP_NAME)
        : // Truthy grammar must match the producer's isUnsignedHelperLocalDevRequested
          // (1|true|on, case-insensitive). Accepting only the literal "1" silently
          // ignored `true`/`on` set by scripts following the documented dev flow.
          ["1", "true", "on"].includes(
              rawInheritedEnv.SPARK_CUA_HELPER_ALLOW_UNSIGNED_LOCAL?.trim().toLowerCase() ?? "",
            )
          ? rawInheritedEnv.SPARK_CUA_BUNDLED_HELPER_APP_PATH?.trim() ||
            join(
              rawInheritedEnv.SPARK_HOME?.trim() || join(homedir(), ".spark"),
              "computer-use",
              "dev",
              DEV_HELPER_APP_NAME,
            )
          : undefined;
  const windowsAppInstallDir = resolveWindowsAppInstallDirForDataBaseDirGuard();
  const agentTelemetryEnv = readSparkAgentTelemetryEnv(rawInheritedEnv);
  // The Desktop identity is trust-injected by the host after reading the credential store and local state; the external environment may only configure OTLP connection,
  // never forge uid/device/runtime surface or bypass the local identity state's isolation boundary.
  for (const key of [
    "SPARK_TELEMETRY_USER_ID",
    "SPARK_TELEMETRY_USER_ID_HASH",
    "SPARK_TELEMETRY_USER_SUBJECT_ID",
    "SPARK_TELEMETRY_IDENTITY_STATE",
    "SPARK_TELEMETRY_DEVICE_MID",
    "SPARK_TELEMETRY_RUNTIME_SURFACE",
  ]) {
    delete agentTelemetryEnv[key];
  }
  const inheritedEnv = applySelectedSparkEnvLinks({
    ...sanitizeSparkRuntimeEnv(rawInheritedEnv),
    ...buildSparkToolEnvPassthroughEnv(rawInheritedEnv),
  });
  // A release app must never inherit the local unsigned-Helper escape hatch.
  // Otherwise a developer shell/launchctl variable can make the signed app
  // reject its verified bundled Helper and route onboarding to a stale dev app.
  if (packagedDesktop) {
    delete inheritedEnv.SPARK_CUA_HELPER_ALLOW_UNSIGNED_LOCAL;
  }
  const dynamicWorkflowModeHostEnv = resolveDynamicWorkflowModeHostEnv({
    inheritedValue: rawInheritedEnv[SPARK_DYNAMIC_WORKFLOW_MODE_ENV],
    isPackaged: packagedDesktop,
    isPreview: isPreviewPackagedRuntime,
  });
  // Two of the three layers do not write this key, and an empty object cannot override inheritedEnv, so unconditionally delete the inherited value first, then spread it back per the decision.
  // Without this line, production packages and dev's invalid values would pass through to the Host verbatim.
  delete inheritedEnv[SPARK_DYNAMIC_WORKFLOW_MODE_ENV];

  return {
    ...inheritedEnv,
    // OTLP credentials are passed only to the host; the host captures and clears them from process.env immediately when initializing services,
    // and they are briefly re-injected only when launching the Agent, never entering Bash/MCP/tool env.
    ...agentTelemetryEnv,
    // The Spark runtime no longer uses NODE_ENV; it gets reused by the user's shell, package managers and test frameworks.
    // Deliver SPARK_RUNTIME_ENV explicitly here and clear NODE_ENV from the inherited environment, avoiding host/agent/Bash pollution.
    [SPARK_RUNTIME_ENV_KEY]: resolveHostProcessNodeEnv(),
    // Explicitly inject the compile-time product identity, keeping main-process and host identity semantics consistent; addresses resolve independently.
    // inheritedEnv fills Spark/ZAI links from common .env variables, defaulting to the online values when not overridden.
    SPARK_ENV,
    // Preview and production share tasks, config and credentials, but different versions' Helpers must not overwrite each other or trigger downgrade protection.
    // Isolate only the runtime components under computer-use, without rewriting the SPARK_HOME / SPARK_DATA_BASE_DIR business data roots.
    ...(isPreviewPackagedRuntime ? { SPARK_CUA_HELPER_INSTALL_VARIANT: "preview" } : {}),
    // Local override for the Dynamic Workflow rollout: written after Main decides; production packages get an empty object (the inherited value was deleted above).
    ...dynamicWorkflowModeHostEnv,
    // The model request default header is built by the agent process, and inheriting only shell env used to leave desktop launches without the app version.
    // Deliver it explicitly from the main process here, so the agent child process inherits the host env and writes the request header reliably.
    [SPARK_APP_VERSION_ENV]: SPARK_VERSION,
    // Telemetry's build identity must come from Desktop's compile-time metadata; the Agent must not read the
    // working tree at runtime or guess from the install path, or different fix packages of the same product version could not be told apart in ARMS.
    [SPARK_BUILD_COMMIT_ID_ENV]: SPARK_COMMIT,
    ...(dataBaseDir !== homedir() ? { SPARK_DATA_BASE_DIR: dataBaseDir } : {}),
    ...(windowsAppInstallDir ? { [SPARK_WINDOWS_APP_INSTALL_DIR_ENV]: windowsAppInstallDir } : {}),
    ...(bundledCuaHelperAppPath
      ? { [SPARK_CUA_BUNDLED_HELPER_APP_PATH_ENV]: bundledCuaHelperAppPath }
      : {}),
    ...(resolvedGlmBinaryPath ? { GLM_BINARY_PATH: resolvedGlmBinaryPath } : {}),
    ...(resolvedLarkCliBinaryPath ? { SPARK_LARK_CLI_BINARY: resolvedLarkCliBinaryPath } : {}),
  };
}
