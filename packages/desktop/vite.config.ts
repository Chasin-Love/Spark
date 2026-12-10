import { createRequire } from "node:module";
import { mkdirSync, writeFileSync } from "node:fs";
import { dirname, extname, isAbsolute, resolve } from "node:path";
import { pathToFileURL } from "node:url";
import { defineConfig, loadEnv, type Plugin } from "vite";
import react from "@vitejs/plugin-react";
import tailwindcss from "@tailwindcss/vite";
import { resolveSparkEndpointOrigin } from "@spark/shared/zcodeEndpoint";
import { pdfJsCMapsPlugin } from "../ui/vite/pdfJsCMapsPlugin.js";
import { getBuildMetadata } from "./scripts/build-metadata.mjs";
import { resolveDesktopProductFlavor } from "./scripts/desktop-product-identity.mjs";

// Dynamically load the build tool at the repo root, avoiding its import.meta.dirname being relocated to desktop after the config is bundled.
// Build-time optional capabilities (ARMS, event reporting, auto-update), see docs/desktop/build-time-optional-capabilities.md
const { resolveBuildTimeConfig, createBuildTimeConfigDefines } = await import(
  pathToFileURL(resolve(__dirname, "../../scripts/build-time-config.mjs")).href
);
const buildTimeConfigDefines = createBuildTimeConfigDefines(
  await resolveBuildTimeConfig(process.env),
);

const buildMetadata = getBuildMetadata();
const desktopRequire = createRequire(import.meta.url);

interface IstanbulInstrumenter {
  instrumentSync(sourceCode: string, filename: string): string;
  lastFileCoverage(): unknown;
  lastSourceMap(): object | null;
}

interface IstanbulLibInstrument {
  createInstrumenter(options: {
    autoWrap: boolean;
    compact: boolean;
    coverageGlobalScope: string;
    coverageGlobalScopeFunc: boolean;
    esModules: boolean;
    parserPlugins: string[];
    preserveComments: boolean;
    produceSourceMap: boolean;
  }): IstanbulInstrumenter;
}

const { createInstrumenter } = desktopRequire("istanbul-lib-instrument") as IstanbulLibInstrument;

function resolveInstalledPackageRoot(packageName: string): string {
  return dirname(desktopRequire.resolve(`${packageName}/package.json`));
}

export const desktopRendererDependencyAliases = {
  // The pnpm hoisted/package-local layout changes with install configuration; hardcoding node_modules subpaths
  // would make Rolldown dependency optimization resolve entries like react/jsx-runtime to nonexistent locations.
  // Resolve the real install root through Node, keeping a single React runtime while staying compatible with different node-linkers.
  react: resolveInstalledPackageRoot("react"),
  "react-dom": resolveInstalledPackageRoot("react-dom"),
  "lucide-react": resolveInstalledPackageRoot("lucide-react"),
} as const;

function resolveSparkEnv(value: string | undefined): "test" | "production" {
  return value?.trim().toLowerCase() === "production" ? "production" : "test";
}

function createE2EUIRendererCoveragePlugin(repoRoot: string): Plugin {
  const sourceRoots = [
    resolve(repoRoot, "packages/ui/src"),
    resolve(repoRoot, "packages/desktop/src/renderer"),
  ].map(normalizePathForVite);
  const instrumenter = createInstrumenter({
    autoWrap: true,
    compact: false,
    coverageGlobalScope: "globalThis",
    coverageGlobalScopeFunc: false,
    esModules: true,
    parserPlugins: ["typescript", "jsx"],
    preserveComments: true,
    produceSourceMap: true,
  });
  const baselineCoverage: Record<string, unknown> = {};
  const baselinePath = resolve(
    repoRoot,
    "packages/desktop/out/renderer/e2e-coverage-baseline.json",
  );

  return {
    name: "spark:e2e-ui-source-coverage",
    enforce: "pre",
    transform(sourceCode, id, options) {
      if (options?.ssr || id.startsWith("\0")) {
        return null;
      }
      const filename = stripViteRequestQuery(id);
      const absoluteFilename = isAbsolute(filename) ? filename : resolve(repoRoot, filename);
      const normalizedFilename = normalizePathForVite(absoluteFilename);
      if (!shouldInstrumentE2EUISource(normalizedFilename, sourceRoots)) {
        return null;
      }

      // Post-transform instrumentation depends on the merged sourcemap of Vite/React/esbuild,
      // which back-projects coverage points of the generated JS onto TS source lines such as imports and interfaces.
      // Here we instrument the original TS/TSX AST first, then hand it to Vite to compile, ensuring the coverage map only contains real runtime code.
      const code = instrumenter.instrumentSync(sourceCode, normalizedFilename);
      baselineCoverage[normalizedFilename] = JSON.parse(
        JSON.stringify(instrumenter.lastFileCoverage()),
      );
      return {
        code,
        map: instrumenter.lastSourceMap(),
      };
    },
    closeBundle() {
      // Reading only the page's __coverage__ would make never-loaded lazy chunks disappear and shrink the denominator.
      // The coverage build leaves the zero-hit maps of the full renderer graph for the suite reporter to merge.
      mkdirSync(dirname(baselinePath), { recursive: true });
      writeFileSync(baselinePath, `${JSON.stringify(baselineCoverage, null, 2)}\n`, "utf-8");
    },
  };
}

function shouldInstrumentE2EUISource(filename: string, sourceRoots: string[]) {
  return (
    isCoverageSourceFile(filename) &&
    !filename.includes("/node_modules/") &&
    !isDeclarationFile(filename) &&
    !isTestSourceFile(filename) &&
    sourceRoots.some((sourceRoot) => isInsidePath(filename, sourceRoot))
  );
}

function isCoverageSourceFile(filename: string) {
  return [".cts", ".cjs", ".js", ".jsx", ".mjs", ".mts", ".ts", ".tsx"].includes(extname(filename));
}

function isDeclarationFile(filename: string) {
  return /\.d\.[cm]?ts$/u.test(filename);
}

function isTestSourceFile(filename: string) {
  return /\.(?:spec|test)\.[cm]?[jt]sx?$/u.test(filename);
}

function isInsidePath(filename: string, directory: string) {
  return filename === directory || filename.startsWith(`${directory}/`);
}

function normalizePathForVite(path: string) {
  return path.replaceAll("\\", "/");
}

function stripViteRequestQuery(id: string) {
  return id.split("?")[0] ?? id;
}

function createReactScanDevPlugin(): Plugin {
  const scriptPath = normalizePathForVite(desktopRequire.resolve("react-scan/dist/auto.global.js"));
  return {
    name: "spark:react-scan",
    apply: "serve",
    transformIndexHtml: {
      order: "post",
      handler(_html, context) {
        if (context.path !== "/index.html") return [];
        // Scan must install its hook before React loads; an ordinary head script guarantees the order, avoiding an async import missing the first mount.
        return [{ tag: "script", attrs: { src: `/@fs/${scriptPath}` }, injectTo: "head-prepend" }];
      },
    },
  };
}

export default defineConfig(({ command, mode }) => {
  // `.env*` only provides link constants; the current product environment is injected as SPARK_ENV by the start script or CI.
  const env = loadEnv(mode, "../..", "");
  const repoRoot = resolve(__dirname, "../..");
  const sparkEnv = resolveSparkEnv(env.SPARK_ENV);
  // Installer identity and backend environment are separate axes; the renderer uses it to decide whether to show the update entry.
  const sparkProductFlavor = resolveDesktopProductFlavor({
    ...process.env,
    ...env,
    SPARK_ENV: sparkEnv,
  });
  const e2eCoverageEnabled =
    env.SPARK_E2E_COVERAGE === "1" || process.env.SPARK_E2E_COVERAGE === "1";
  const e2eStoreBridgeEnabled =
    env.VITE_SPARK_E2E_STORE_BRIDGE === "1" || process.env.VITE_SPARK_E2E_STORE_BRIDGE === "1";
  const sparkEndpointOrigin = resolveSparkEndpointOrigin({
    env: sparkEnv,
    envBaseOrigin:
      env.SPARK_BASE_URL ??
      env.SPARK_ENDPOINT_ORIGIN ??
      (sparkEnv === "production" ? env.SPARK_PRODUCTION_BASE_URL : env.SPARK_TEST_BASE_URL),
  });
  const codingPlanWebviewOrigin =
    env.VITE_CODING_PLAN_WEBVIEW_ORIGIN ?? process.env.VITE_CODING_PLAN_WEBVIEW_ORIGIN ?? "";
  const plugins = [
    // Assembled only for the dev server, never injected into any build; the backend SPARK_ENV does not decide whether dev tools are on.
    // Spark: React Scan draws coloured boxes over every re-render and slows the app. It is now OFF unless
    // SPARK_REACT_SCAN=1 is set. (Before, it was ON for every dev run.)
    ...(command === "serve" && mode !== "production" && env.SPARK_REACT_SCAN === "1"
      ? [createReactScanDevPlugin()]
      : []),
    ...(e2eCoverageEnabled ? [createE2EUIRendererCoveragePlugin(repoRoot)] : []),
    pdfJsCMapsPlugin(),
    react(),
    tailwindcss(),
  ];

  return {
    root: "src/renderer",
    plugins,
    resolve: {
      alias: {
        // Fix the failed @ alias resolution in the UI component library.
        // Cause: desktop bundles packages/ui source directly, but the current Vite config does not know @ should point to packages/ui/src,
        // so internal imports in components like spinner and alert all break at build time.
        // Here the alias is added on the consumer side, which is steadier than editing component imports one by one and stays consistent with the web side.
        "@": resolve(__dirname, "../ui/src"),
        ...desktopRendererDependencyAliases,
        // Recharts reads d3-path's Path export through d3-shape; the hoisted node_modules
        // may keep a stale d3-shape/node_modules/d3-path@1.x, and Vite pre-bundling would hit the old package first and report Missing export.
        // Here d3-path is pinned to the root 3.x entry, ensuring desktop dependency optimization and runtime resolution agree.
        "d3-path": resolve(__dirname, "../../node_modules/d3-path/src/index.js"),
      },
      dedupe: ["react", "react-dom", "lucide-react"],
    },
    server: { port: 5174, strictPort: true },
    define: {
      __SPARK_VERSION__: JSON.stringify(buildMetadata.appVersion),
      __SPARK_MIN_COMPATIBLE_VERSION__: JSON.stringify(buildMetadata.minCompatibleVersion),
      __SPARK_COMMIT__: JSON.stringify(buildMetadata.buildCommitId),
      __SPARK_BUILD_TIME__: JSON.stringify(buildMetadata.buildTime),
      __SPARK_ENV__: JSON.stringify(sparkEnv),
      __SPARK_PRODUCT_FLAVOR__: JSON.stringify(sparkProductFlavor),
      ...buildTimeConfigDefines,
      __SPARK_LOCAL_DEVELOPMENT_RUNTIME__: JSON.stringify(mode !== "production"),
      "import.meta.env.VITE_SPARK_BASE_URL": JSON.stringify(sparkEndpointOrigin),
      // Compatible with the old renderer read name; new code uniformly reads VITE_SPARK_BASE_URL.
      "import.meta.env.VITE_SPARK_ENDPOINT_ORIGIN": JSON.stringify(sparkEndpointOrigin),
      "import.meta.env.VITE_CODING_PLAN_WEBVIEW_ORIGIN": JSON.stringify(codingPlanWebviewOrigin),
      "import.meta.env.VITE_REWARDS_WEBVIEW_ORIGIN": JSON.stringify(
        env.VITE_REWARDS_WEBVIEW_ORIGIN ?? process.env.VITE_REWARDS_WEBVIEW_ORIGIN ?? "",
      ),
      // Bugfix: the E2E store bridge can only be opened by the WDIO-specific variable, avoiding mistaking a SPARK_ENV=test product environment for a test run state.
      "import.meta.env.VITE_SPARK_E2E_STORE_BRIDGE": JSON.stringify(
        e2eStoreBridgeEnabled ? "1" : "",
      ),
    },
    // Electron loads pages over the file:// protocol; resource paths must be relative, otherwise ERR_FILE_NOT_FOUND
    base: "./",
    worker: {
      rollupOptions: {
        // The worker entry of @pierre/diffs relies on registering a message listener after import.
        // Its package sideEffects omission would let the production worker sub-build be tree-shaken to 0B;
        // only tree-shaking for the worker build is turned off, so the main bundle is unaffected.
        treeshake: false,
      },
    },
    build: {
      outDir: "../../out/renderer",
      emptyOutDir: true,
      // If a production package directly exposes sourceMappingURL, an attacker can restore business source on the client side.
      // Production uses a hidden sourcemap: the local/release flow keeps the .map, and the artifact does not expose the mapping entry.
      sourcemap: mode === "production" ? "hidden" : true,
      rollupOptions: {
        // Multiple entries: main window + process monitor + CUA permission drag floating window
        input: {
          index: resolve(__dirname, "src/renderer/index.html"),
          "resource-manager": resolve(__dirname, "src/renderer/resource-manager.html"),
          "cua-permission-panel": resolve(__dirname, "src/renderer/cua-permission-panel.html"),
          // The trusted shell of the plugin UI sandbox, served through spark-sandbox://
          "plugin-sandbox": resolve(__dirname, "src/renderer/plugin-sandbox.html"),
        },
      },
    },
  };
});
