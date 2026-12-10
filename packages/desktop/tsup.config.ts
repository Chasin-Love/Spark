import { readFileSync, existsSync } from "node:fs";
import { resolve } from "node:path";
import { pathToFileURL } from "node:url";
import { defineConfig } from "tsup";
import { getBuildMetadata } from "./scripts/build-metadata.mjs";
import { resolveDesktopProductFlavor } from "./scripts/desktop-product-identity.mjs";
const { copyGenUiRuntimeAssets } = await import(
  pathToFileURL(resolve(import.meta.dirname, "scripts/gen-ui-runtime-assets.mjs")).href
);
// tsup bundles the config file first; load the build tool dynamically, avoiding its import.meta.dirname being relocated to desktop.
const { loadBuiltinProviderConfig } = await import(
  pathToFileURL(resolve(import.meta.dirname, "../../scripts/builtin-provider-config.mjs")).href
);
const { resolveBuildTimeConfig, createBuildTimeConfigDefines } = await import(
  pathToFileURL(resolve(import.meta.dirname, "../../scripts/build-time-config.mjs")).href
);
// Build-time optional capabilities (ARMS, event reporting, auto-update), see docs/desktop/build-time-optional-capabilities.md
const buildTimeConfigDefines = createBuildTimeConfigDefines(
  await resolveBuildTimeConfig(process.env),
);

const buildMetadata = getBuildMetadata();

function resolveSparkEnv(value: string | undefined): "test" | "production" {
  return value?.trim().toLowerCase() === "production" ? "production" : "test";
}

// Load .env files manually; tsup, unlike Vite, does not read .env.* automatically; these files only provide link constants.
function loadEnvFiles(): Record<string, string> {
  const vars: Record<string, string> = {};
  const files = ["../../.env"];
  if (process.env.NODE_ENV === "production") {
    files.push("../../.env.production");
  } else {
    files.push("../../.env.development", "../../.env.development.local");
  }
  for (const file of files) {
    if (existsSync(file)) {
      for (const line of readFileSync(file, "utf-8").split("\n")) {
        const match = line.match(/^(\w+)=(.*)$/);
        if (match) vars[match[1]] = match[2];
      }
    }
  }
  // Real environment variables take highest priority
  if (process.env.SPARK_ENV) vars.SPARK_ENV = process.env.SPARK_ENV;
  if (process.env.SPARK_BASE_URL) vars.SPARK_BASE_URL = process.env.SPARK_BASE_URL;
  if (process.env.VITE_SPARK_BASE_URL) vars.VITE_SPARK_BASE_URL = process.env.VITE_SPARK_BASE_URL;
  // OAuth origin/client_id are read by the host runtime; the override entry is kept here for observing a unified env source during dev builds.
  if (process.env.ZAI_OAUTH_CLIENT_ID) vars.ZAI_OAUTH_CLIENT_ID = process.env.ZAI_OAUTH_CLIENT_ID;
  if (process.env.ZAI_OAUTH_ORIGIN) vars.ZAI_OAUTH_ORIGIN = process.env.ZAI_OAUTH_ORIGIN;
  if (process.env.ZAI_BUSINESS_BASE_URL) {
    vars.ZAI_BUSINESS_BASE_URL = process.env.ZAI_BUSINESS_BASE_URL;
  }
  if (process.env.ZAI_BUSINESS_LOGIN_URL) {
    vars.ZAI_BUSINESS_LOGIN_URL = process.env.ZAI_BUSINESS_LOGIN_URL;
  }
  if (process.env.CDN_DOMAIN) vars.CDN_DOMAIN = process.env.CDN_DOMAIN;
  if (process.env.OSS_PATH_PREFIX) vars.OSS_PATH_PREFIX = process.env.OSS_PATH_PREFIX;
  if (process.env.VITE_ZAI_OAUTH_CLIENT_ID) {
    vars.VITE_ZAI_OAUTH_CLIENT_ID = process.env.VITE_ZAI_OAUTH_CLIENT_ID;
  }
  if (process.env.VITE_ZAI_OAUTH_ORIGIN) {
    vars.VITE_ZAI_OAUTH_ORIGIN = process.env.VITE_ZAI_OAUTH_ORIGIN;
  }
  return vars;
}

const env = loadEnvFiles();
const { environment: sparkEnv } = await loadBuiltinProviderConfig();
// Installer identity and backend environment are separate axes: SPARK_PREVIEW_IDENTITY=1 lets a production-backend build still package and run as Spark Preview.
const sparkProductFlavor = resolveDesktopProductFlavor({ ...process.env, SPARK_ENV: sparkEnv });
console.log(`[tsup] SPARK_ENV=${sparkEnv} SPARK_PRODUCT_FLAVOR=${sparkProductFlavor}`);

function parseCsvEnv(value: string | undefined): string[] {
  return (value ?? "")
    .split(",")
    .map((entry) => entry.trim())
    .filter(Boolean);
}

export function resolveBuildRemoteCdnReleaseRoots(runtimeEnv: Record<string, string | undefined>) {
  const domains = parseCsvEnv(runtimeEnv.CDN_DOMAIN);
  const pathPrefixes = parseCsvEnv(runtimeEnv.OSS_PATH_PREFIX || "zcode/electron/releases");
  if (domains.length === 0) {
    return [];
  }
  if (pathPrefixes.length !== 1 && pathPrefixes.length !== domains.length) {
    throw new Error(
      `OSS_PATH_PREFIX must contain one value or match CDN_DOMAIN count (${domains.length}), got ${pathPrefixes.length}`,
    );
  }

  return domains.map((domain, index) => {
    const pathPrefix = pathPrefixes.length === 1 ? pathPrefixes[0] : pathPrefixes[index];
    return `https://${domain}/${pathPrefix}`.replace(/\/+$/, "");
  });
}

export function resolveBuildPackagedAgentTelemetryEnv(
  runtimeEnv: Record<string, string | undefined>,
): Record<string, string> {
  const endpoint = runtimeEnv.SPARK_PACKAGED_AGENT_OTEL_ENDPOINT?.trim();
  const headers = runtimeEnv.SPARK_PACKAGED_AGENT_OTEL_HEADERS?.trim();
  const serviceName =
    runtimeEnv.SPARK_PACKAGED_AGENT_OTEL_SERVICE_NAME?.trim() || "zcode-cli-agent";

  if (!endpoint && !headers) {
    if (
      runtimeEnv.CI &&
      (runtimeEnv.CI_COMMIT_TAG || runtimeEnv.CI_COMMIT_BRANCH === "release/current")
    ) {
      throw new Error("Packaged Agent OTLP configuration is required for release builds");
    }
    return {};
  }
  if (!endpoint || !headers) {
    throw new Error(
      "SPARK_PACKAGED_AGENT_OTEL_ENDPOINT and SPARK_PACKAGED_AGENT_OTEL_HEADERS must be configured together",
    );
  }
  if (endpoint.length > 2_048) {
    throw new Error("SPARK_PACKAGED_AGENT_OTEL_ENDPOINT exceeds 2048 characters");
  }
  if (headers.length > 8_192 || /[\r\n]/u.test(headers)) {
    throw new Error("SPARK_PACKAGED_AGENT_OTEL_HEADERS is invalid");
  }
  if (!/^[A-Za-z0-9._:-]{1,128}$/u.test(serviceName)) {
    throw new Error("SPARK_PACKAGED_AGENT_OTEL_SERVICE_NAME is invalid");
  }

  let parsedEndpoint: URL;
  try {
    parsedEndpoint = new URL(endpoint);
  } catch {
    throw new Error("SPARK_PACKAGED_AGENT_OTEL_ENDPOINT must be a valid HTTP(S) URL");
  }
  if (
    !["http:", "https:"].includes(parsedEndpoint.protocol) ||
    parsedEndpoint.username ||
    parsedEndpoint.password
  ) {
    throw new Error("SPARK_PACKAGED_AGENT_OTEL_ENDPOINT must be a valid HTTP(S) URL");
  }
  if (
    resolveSparkEnv(runtimeEnv.SPARK_ENV) === "production" &&
    parsedEndpoint.protocol !== "https:"
  ) {
    throw new Error("SPARK_PACKAGED_AGENT_OTEL_ENDPOINT must use HTTPS in production");
  }

  return {
    OTEL_EXPORTER_OTLP_ENDPOINT: parsedEndpoint.toString(),
    OTEL_EXPORTER_OTLP_HEADERS: headers,
    OTEL_SERVICE_NAME: serviceName,
    // Only an Agent built into the official Desktop installer can be trusted by the build chain as packaged;
    // source/development_bundle is not guessed at runtime; when not explicitly injected it stays unknown.
    SPARK_TELEMETRY_RUNTIME_DISTRIBUTION: "packaged",
  };
}

export function resolveDesktopTsupBundleSecurityOptions(
  runtimeEnv: Record<string, string | undefined> = process.env,
) {
  const isProduction = runtimeEnv.NODE_ENV === "production";
  const isE2ECoverageBuild = runtimeEnv.SPARK_E2E_COVERAGE === "1";
  return {
    // The release package's main/host/preload were previously not minified with NODE_ENV=production,
    // leaving large amounts of source comments and formatting newlines in the artifacts, increasing reverse-engineering and internal-implementation exposure risk.
    keepNames: isProduction && !isE2ECoverageBuild,
    minify: isProduction && !isE2ECoverageBuild,
    // Release packages ship no sourcemap; continuing to emit sourceMappingURL would expose invalid mapping paths.
    // The E2E coverage build only goes into the isolated app cache; the map must be kept to restore V8 bundle ranges
    // to TypeScript source; normal release builds stay sourcemap-free.
    sourcemap: isE2ECoverageBuild || !isProduction,
  };
}

type DesktopTsupEsbuildOptions = {
  chunkNames?: string;
  legalComments?: "none" | "inline" | "eof" | "linked" | "external";
};

export function applyDesktopTsupEsbuildSecurityOptions(options: DesktopTsupEsbuildOptions) {
  // Under production minification esbuild may keep license/legal comments by default;
  // a release package must not leave source comments or sourcemap entry comments in main/host/preload.
  options.legalComments = "none";
}

const desktopTsupBundleSecurityOptions = resolveDesktopTsupBundleSecurityOptions();

// 47e: the off-peak test gateway is dev/E2E code. Production builds (NODE_ENV=production) swap it for a stub
// that cannot start. E2E builds always set VITE_SPARK_E2E_STORE_BRIDGE=1, so they keep the real one.
export function shouldStripOffPeakMockGateway(runtimeEnv: Record<string, string | undefined> = process.env): boolean {
  return runtimeEnv.NODE_ENV === "production" && runtimeEnv.VITE_SPARK_E2E_STORE_BRIDGE !== "1";
}

export function createOffPeakMockStripPlugin() {
  const stub = resolve(import.meta.dirname, "../services/src/session/offPeakMockGateway.stub.ts");
  return {
    name: "spark-strip-offpeak-mock-gateway",
    setup(build: { onResolve: (opts: { filter: RegExp }, cb: (args: { importer: string }) => { path: string } | undefined) => void }) {
      build.onResolve({ filter: /(^|\/)offPeakMockGateway(\.js)?$/ }, (args) =>
        args.importer.endsWith("offPeakMockGateway.stub.ts") ? undefined : { path: stub },
      );
    },
  };
}

const offPeakMockStripOptions = shouldStripOffPeakMockGateway()
  ? { esbuildPlugins: [createOffPeakMockStripPlugin()] }
  : {};

export function resolvePreinstalledToolsTestBuild(
  env: Record<string, string | undefined>,
): boolean {
  return env.VITE_SPARK_E2E_STORE_BRIDGE === "1";
}

function createSharedDefines() {
  return {
    __SPARK_PREINSTALL_TEST_BUILD__: JSON.stringify(resolvePreinstalledToolsTestBuild(process.env)),
    __SPARK_VERSION__: JSON.stringify(buildMetadata.appVersion),
    __SPARK_MIN_COMPATIBLE_VERSION__: JSON.stringify(buildMetadata.minCompatibleVersion),
    __SPARK_COMMIT__: JSON.stringify(buildMetadata.buildCommitId),
    __SPARK_BUILD_TIME__: JSON.stringify(buildMetadata.buildTime),
    __SPARK_ENV__: JSON.stringify(sparkEnv),
    __SPARK_PRODUCT_FLAVOR__: JSON.stringify(sparkProductFlavor),
    ...buildTimeConfigDefines,
    // Computer Use Helper build identity - helperInstaller reads it to decide which Helper bundle to download.
    // When missing, the installer throws "Packaged Spark is missing its embedded Computer Use Helper build identity".
    // Injected via the SPARK_CUA_HELPER_BUILD_ID env at CI build time; empty in dev takes the fallback (the dev helper is not downloaded).
    __SPARK_CUA_HELPER_BUILD_ID__: JSON.stringify(
      process.env.SPARK_CUA_HELPER_BUILD_ID?.trim() ?? "",
    ),
    // Bugfix: the remote runtime CDN root was previously hardcoded in the main bundle, so an OSS/CDN switch required a code change.
    // Now it is injected at build time from CI's CDN_DOMAIN/OSS_PATH_PREFIX; without configuration the old default is kept.
    __SPARK_REMOTE_CDN_RELEASE_ROOTS__: JSON.stringify(resolveBuildRemoteCdnReleaseRoots(env)),
  };
}

// v142: the delivery id (vNNN) from the UI build label, baked into main so the private update check
// knows which delivery this build runs. Read at build time; empty string when the file is unreadable.
function readSparkDeliveryId(): string {
  try {
    const label = readFileSync(resolve(import.meta.dirname, "../ui/src/lib/sparkBuildLabel.ts"), "utf-8");
    const match = label.match(/SPARK_DELIVERY_ID = "([^"]+)"/);
    return match?.[1] ?? "";
  } catch {
    return "";
  }
}

function createMainDefines() {
  return {
    ...createSharedDefines(),
    // v142: private update check. Repo and token come from the build machine's environment (the BUILD bat
    // sets them on his laptop before tsup runs); without them the baked values are empty and the check
    // stays off. The token is never read from anywhere else and never written to a settings or log file.
    __SPARK_PRIVATE_UPDATE_REPO__: JSON.stringify(process.env.SPARK_PRIVATE_UPDATE_REPO?.trim() ?? ""),
    __SPARK_PRIVATE_UPDATE_TOKEN__: JSON.stringify(process.env.SPARK_PRIVATE_UPDATE_TOKEN?.trim() ?? ""),
    __SPARK_DELIVERY_ID__: JSON.stringify(readSparkDeliveryId()),
    // Official installers cannot inherit the GitLab Runner or developer terminal environment. Here only the low-privilege write config CI provides is
    // compiled into Desktop Main, then passed along the existing Main -> Host -> Agent security boundary.
    __SPARK_PACKAGED_AGENT_TELEMETRY_ENV__: JSON.stringify(
      resolveBuildPackagedAgentTelemetryEnv(process.env),
    ),
  };
}

const desktopNodeRuntimeExternals = [
  "electron",
  "node-pty",
  "@napi-rs/keyring",
  "ssh2",
  "undici",
  "@larksuiteoapi/node-sdk",
  "yaml",
  // node-forge uses dynamic require("crypto") internally; inlined into the ESM main/host bundle, Electron reports
  // Dynamic require of "crypto" is not supported. Like undici, it stays a runtime external dependency.
  "node-forge",
  // The ZIP unpacker depends on CommonJS require("fs") internally; it cannot be inlined into the ESM main/host artifacts.
  "yauzl",
];

function createDevReadyMarkerHook(
  target: "main" | "host" | "preload" | "scheduler" | "extension-host",
): string {
  // CLI-level --onSuccess fires per sub-build in multi-config watch mode.
  // Previously, when preload succeeded first it wrote the ready marker early, and Electron would still start with main/host unfinished.
  // Now each config writes its own marker after success, letting the dev start script wait precisely for all builds to complete.
  return `node scripts/write-dev-ready-marker.mjs ${target}`;
}

export default defineConfig([
  {
    name: "main",
    entry: {
      "main/index": "src/main/index.ts",
      "preinstalled-tools/process": "src/preinstalled-tools/process.ts",
      "main/browserWebmRecorder": "src/main/browserView/electronBrowserWebmRecorder.ts",
      "main/zcodeDataSizeWorker": "src/main/zcodeDataSizeWorker.ts",
      // The scan Worker for the resource manager's "Storage" tab: main holds the StorageService, traversal runs in a separate thread, for new Worker(new URL()) resolution.
      "main/storageScanWorker": "src/main/storageScanWorker.ts",
    },
    outDir: "out",
    format: "esm",
    platform: "node",
    // node:sqlite only has the prefixed builtin entry; tsup stripping node: would wrongly load the third-party sqlite package.
    removeNodeProtocol: false,
    target: "node22",
    // If undici were inlined directly into the main ESM bundle, at runtime it would hit its internal CommonJS require("assert"),
    // and Electron loading the main artifact would report Dynamic require of "assert" is not supported.
    // desktop keeps undici as an external dependency; the remote single-file bundle inlines it separately.
    external: desktopNodeRuntimeExternals,
    noExternal: [
      "@spark/server",
      "@spark/shared",
      "@spark/rpc",
      "@spark/services",
      "@spark/client",
      // The Provider Refactor's workspace package exports TypeScript source; the Electron production runtime has no
      // TS loader, so it must be inlined with the Desktop bundle, leaving no bare package reference pointing at src/index.ts.
      "@spark/provider",
      "@spark/provider-node",
      // services is already inlined into main, but its producer import was once kept as a bare package reference;
      // electron-builder then excludes node_modules/@spark, so the installer fails at startup with ERR_MODULE_NOT_FOUND.
      // The producer's JS broker must be inlined along with services; the native addon still only lives in the standalone Helper.
      "@spark/cua",
    ],
    define: createMainDefines(),
    // Fix reason: when main and host both watch and share the out root, the default chunk names overwrite each other,
    // possibly making main's import point at a chunk host just rewrote, triggering an occasional "missing named export" startup error.
    // Here chunks are output into per-target directories, keeping artifacts isolated under concurrent builds.
    esbuildOptions(options) {
      applyDesktopTsupEsbuildSecurityOptions(options);
      options.chunkNames = "main/chunk-[hash]";
    },
    onSuccess: createDevReadyMarkerHook("main"),
    ...desktopTsupBundleSecurityOptions,
    ...offPeakMockStripOptions,
  },
  {
    name: "preload",
    entry: {
      "preload/embeddedBrowserJavaScriptDialog": "src/preload/embeddedBrowserJavaScriptDialog.ts",
      "preload/codingPlanWebview": "src/preload/codingPlanWebview.ts",
      "preload/rewardsWebview": "src/preload/rewardsWebview.ts",
      "preload/browserVideoRecorder": "src/preload/browserVideoRecorder.ts",
      "preload/index": "src/preload/index.ts",
      "preload/resourceManager": "src/preload/resourceManager.ts",
      "preload/cuaPermissionPanel": "src/preload/cuaPermissionPanel.ts",
      "preload/pluginSandbox": "src/preload/pluginSandbox/index.ts",
    },
    outDir: "out",
    format: "cjs",
    platform: "node",
    // node:sqlite only has the prefixed builtin entry; tsup stripping node: would wrongly load the third-party sqlite package.
    removeNodeProtocol: false,
    target: "node22",
    external: ["electron"],
    noExternal: ["@spark/shared"],
    outExtension: () => ({ js: ".cjs" }),
    define: createSharedDefines(),
    esbuildOptions(options) {
      applyDesktopTsupEsbuildSecurityOptions(options);
    },
    onSuccess: createDevReadyMarkerHook("preload"),
    ...desktopTsupBundleSecurityOptions,
    ...offPeakMockStripOptions,
  },
  {
    // The window.zcode / window.openai alias scripts inside the plugin iframe (a thin wrapper over the official ext-apps `App`): IIFE, browser platform,
    // same-origin served by the spark-sandbox:// protocol handler.
    name: "plugin-sandbox-alias",
    loader: { ".css": "text" },
    entry: {
      "plugin-sandbox-alias": "src/renderer/src/plugin-sandbox/alias.ts",
      "gen-ui": "src/renderer/src/plugin-sandbox/genUi.ts",
    },
    // It cannot go in out/renderer: the vite renderer build's emptyOutDir would wipe the alias scripts written earlier.
    outDir: "out/plugin-sandbox",
    onSuccess: () => copyGenUiRuntimeAssets(resolve("out/plugin-sandbox")),
    format: "iife",
    platform: "browser",
    target: "es2022",
    // The sandbox page has no node_modules: the SDK (ext-apps / client / core / zod) must all be bundled into the IIFE.
    noExternal: [/.*/],
    outExtension: () => ({ js: ".js" }),
    define: createSharedDefines(),
    esbuildOptions(options) {
      applyDesktopTsupEsbuildSecurityOptions(options);
    },
    ...desktopTsupBundleSecurityOptions,
    ...offPeakMockStripOptions,
  },
  {
    name: "host",
    entry: {
      "host/index": "src/host/index.ts",
      "host/tasksStorageWorker": "src/host/database-startup/tasksStorageWorker.ts",
    },
    outDir: "out",
    format: "esm",
    platform: "node",
    // node:sqlite only has the prefixed builtin entry; tsup stripping node: would wrongly load the third-party sqlite package.
    removeNodeProtocol: false,
    target: "node22",
    // host shares the same services graph as main; continuing to inline undici would trigger the same dynamic require crash in the Electron ESM runtime.
    // Here it is likewise kept as an external dependency, avoiding desktop dev-mode and packaged host process startup failures.
    external: desktopNodeRuntimeExternals,
    noExternal: [
      "@spark/server",
      "@spark/shared",
      "@spark/rpc",
      "@spark/services",
      "@spark/client",
      "@spark/provider",
      "@spark/provider-node",
      "@spark/cua",
    ],
    define: createSharedDefines(),
    // Same chunk isolation strategy as main, avoiding host/main artifacts overwriting each other.
    esbuildOptions(options) {
      applyDesktopTsupEsbuildSecurityOptions(options);
      options.chunkNames = "host/chunk-[hash]";
    },
    onSuccess: createDevReadyMarkerHook("host"),
    ...desktopTsupBundleSecurityOptions,
    ...offPeakMockStripOptions,
  },
  {
    name: "scheduler",
    entry: { "scheduler/index": "src/scheduler/index.ts" },
    outDir: "out",
    format: "esm",
    platform: "node",
    // node:sqlite only has the prefixed builtin entry; tsup stripping node: would wrongly load the third-party sqlite package.
    removeNodeProtocol: false,
    target: "node22",
    // Same shape as host: the resident cron scheduler process reuses @spark/services (tasks-index + cron),
    // and likewise keeps undici etc. as external dependencies, avoiding the Electron ESM runtime's dynamic require crash.
    external: desktopNodeRuntimeExternals,
    noExternal: [
      "@spark/server",
      "@spark/shared",
      "@spark/rpc",
      "@spark/services",
      "@spark/client",
      "@spark/provider",
      "@spark/provider-node",
      "@spark/cua",
    ],
    define: createSharedDefines(),
    esbuildOptions(options) {
      applyDesktopTsupEsbuildSecurityOptions(options);
      options.chunkNames = "scheduler/chunk-[hash]";
    },
    onSuccess: createDevReadyMarkerHook("scheduler"),
    ...desktopTsupBundleSecurityOptions,
    ...offPeakMockStripOptions,
  },
  {
    // The app's only extension process (docs/plugins/extension-host.md §12.1). Extension code is dynamically imported at runtime by plugin path
    // and does not enter this bundle; only the host itself (rpc, shared) and the MCP SDK used by extension views are bundled here
    // (§8: the in-process MCP Client and the low-level Server of approach one). The SDK is inlined into the artifact, so the installer does not depend on the node_modules layout.
    name: "extension-host",
    entry: { "extension-host/index": "src/extension-host/index.ts" },
    outDir: "out",
    format: "esm",
    platform: "node",
    removeNodeProtocol: false,
    target: "node22",
    external: desktopNodeRuntimeExternals,
    noExternal: ["@spark/shared", "@spark/rpc", /^@modelcontextprotocol\//],
    define: createSharedDefines(),
    esbuildOptions(options) {
      applyDesktopTsupEsbuildSecurityOptions(options);
      options.chunkNames = "extension-host/chunk-[hash]";
    },
    onSuccess: createDevReadyMarkerHook("extension-host"),
    ...desktopTsupBundleSecurityOptions,
    ...offPeakMockStripOptions,
  },
]);
