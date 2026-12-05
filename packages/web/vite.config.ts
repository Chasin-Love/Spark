import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { defineConfig, loadEnv } from "vite";
import react from "@vitejs/plugin-react";
import tailwindcss from "@tailwindcss/vite";
import { pdfJsCMapsPlugin } from "../ui/vite/pdfJsCMapsPlugin.js";
import { thirdPartyNoticesVitePlugin } from "../../scripts/third-party-notices.mjs";
import { resolveRemoteFrontendVersion } from "./vite/remoteFrontendVersion.mjs";
// Bugfix: the Vite config executes during Node load and must not import the @spark/shared root entry.
// the root entry contains NodeNext-style source re-exports; Node would look up real .js files and fail during bootstrap.
import {
  resolveBigModelApiOrigin,
  resolveRuntimeSparkEndpointOrigin,
  resolveZaiOAuthClientId,
  resolveZaiOAuthOrigin,
} from "@spark/shared/zcodeEndpoint";

const HERE = fileURLToPath(new URL(".", import.meta.url));
const REPO_ROOT = resolve(HERE, "../..");
const { version, zcodeCompatibility } = JSON.parse(
  readFileSync(resolve(REPO_ROOT, "package.json"), "utf-8"),
) as { version: string; zcodeCompatibility?: { minCompatibleVersion?: string } };
const minCompatibleVersion = zcodeCompatibility?.minCompatibleVersion ?? version;

function resolveSparkEnv(value: string | undefined): "test" | "production" {
  return value?.trim().toLowerCase() === "production" ? "production" : "test";
}

export default defineConfig(({ mode }) => {
  // `.env*` provides only link constants; the active product environment is injected by the start script or CI via SPARK_ENV.
  // the start script explicitly picks test/production through process.env; it must take precedence over .env files,
  // otherwise share:test could be misresolved to the wrong endpoint by mode's stale config.
  const env = { ...loadEnv(mode, REPO_ROOT, ""), ...process.env };
  const zcodeEnv = resolveSparkEnv(env.SPARK_ENV);
  const endpointEnv = {
    ...env,
    SPARK_ENV: zcodeEnv,
  };
  const zcodeEndpointOrigin = resolveRuntimeSparkEndpointOrigin(endpointEnv);
  const zaiOAuthOrigin = resolveZaiOAuthOrigin(endpointEnv);
  // remote control matches desktop/share pages: the BigModel auth domain must follow the product environment.
  const bigmodelOAuthOrigin = resolveBigModelApiOrigin(endpointEnv);
  // the ZAI OAuth client_id is a public identifier and may be injected into the browser bundle; secret/token must never go through VITE_.
  const zaiOAuthClientId = resolveZaiOAuthClientId(endpointEnv);

  return {
    plugins: [pdfJsCMapsPlugin(), react(), tailwindcss(), thirdPartyNoticesVitePlugin()],
    resolve: {
      alias: [
        // fixes the @ alias resolution failure in the UI component library.
        // cause: packages/ui sources are handed to Vite by the web app directly, but web itself never declared @ -> packages/ui/src,
        // so imports like "@/components/lib/utils" failed with module-not-found during the runtime build stage.
        // add the alias to the consumer's Vite config here, keeping the existing component sources untouched - minimal blast radius.
        { find: "@", replacement: resolve(__dirname, "../ui/src") },
        // Recharts depends on d3-shape@3.x, which needs the Path export of d3-path.
        // the hoisted node_modules may expose an old d3-path@1.x next to d3-shape to Vite pre-bundling,
        // failing both desktop and Web dev at the dependency optimization stage; point explicitly at the root 3.x entry to pin the resolution boundary.
        {
          find: "d3-path",
          replacement: resolve(__dirname, "../../node_modules/d3-path/src/index.js"),
        },
        // Bugfix: the default pdf.js build calls URL.parse (Chrome 126) and
        // Promise.withResolvers (Chrome 119) directly in both the main thread and the Worker. On Chrome/Edge 111-125 opening a string-URL PDF,
        // getUrlProp() throws TypeError and the session area crashes; the Worker is a separate global that main.tsx polyfills cannot reach.
        // switch to the same-version legacy build on Web only; its main-thread and Worker files each carry core-js polyfills.
        // must match precisely by regex: string keys match by prefix and would rewrite worker subpaths wrongly too.
        { find: /^pdfjs-dist$/, replacement: "pdfjs-dist/legacy/build/pdf.mjs" },
        {
          find: /^pdfjs-dist\/build\/pdf\.worker\.min\.mjs(?=$|\?)/,
          replacement: "pdfjs-dist/legacy/build/pdf.worker.min.mjs",
        },
      ],
    },
    server: {
      port: 5173,
      proxy: {
        // in local Web login debugging, the OAuth token exchange must hit the live same-origin endpoint first.
        // this dedicated proxy goes before the `/api` wildcard proxy, so it is not forwarded to the local server and 404s.
        "/api/v1/oauth": {
          target: zcodeEndpointOrigin,
          changeOrigin: true,
          secure: true,
        },
        "/api/v1/remote": {
          target: zcodeEndpointOrigin,
          changeOrigin: true,
          secure: true,
          ws: true,
        },
        // proxies /ws and /api requests to the server (default port 3030)
        "/ws": { target: "ws://localhost:3030", ws: true },
        "/api": { target: "http://localhost:3030" },
      },
    },
    optimizeDeps: {
      // fix: explicitly include the react entries in dependency pre-bundling, so rolldown does not return extensionless paths
      // when resolving `react/jsx-runtime` / `react/jsx-dev-runtime`, which caused load failures (UNLOADABLE_DEPENDENCY).
      include: ["react", "react-dom", "react/jsx-runtime", "react/jsx-dev-runtime"],
      // pdfjs-dist is pure ESM and needs no pre-bundling. The alias above made the dev dependency scanner treat the ?url worker
      // as a dependency to pre-bundle and crash, taking the pdf-viewer dynamic import to 504; excluded, it is served straight from source.
      exclude: ["pdfjs-dist"],
    },
    worker: {
      rollupOptions: {
        // the @pierre/diffs worker entry relies on registering its message listener after import.
        // its package's missing sideEffects declaration would tree-shake the production worker sub-build to 0B;
        // disable tree-shaking for the worker build only, leaving the main bundle unaffected.
        treeshake: false,
      },
    },
    define: {
      __ZCODE_VERSION__: JSON.stringify(
        resolveRemoteFrontendVersion(version, process.env.WEB_REMOTE_FRONTEND_VERSION),
      ),
      __ZCODE_MIN_COMPATIBLE_VERSION__: JSON.stringify(minCompatibleVersion),
      __ZCODE_COMMIT__: JSON.stringify(env.SPARK_COMMIT || "unknown"),
      __ZCODE_ENV__: JSON.stringify(zcodeEnv),
      "import.meta.env.VITE_ZCODE_BASE_URL": JSON.stringify(zcodeEndpointOrigin),
      // compatibility read name for the old Web runtime; new code uniformly reads VITE_ZCODE_BASE_URL.
      "import.meta.env.VITE_ZCODE_ENDPOINT_ORIGIN": JSON.stringify(zcodeEndpointOrigin),
      // explicitly inject the public OAuth config, so the Web side stops implicitly depending on source fallbacks under different modes.
      "import.meta.env.VITE_ZAI_OAUTH_CLIENT_ID": JSON.stringify(zaiOAuthClientId),
      "import.meta.env.VITE_ZAI_OAUTH_ORIGIN": JSON.stringify(zaiOAuthOrigin),
      "import.meta.env.VITE_BIGMODEL_OAUTH_ORIGIN": JSON.stringify(bigmodelOAuthOrigin),
    },
    build: {
      // production must not expose sourceMappingURL in the browser artifact, preventing client-side recovery of business source.
      sourcemap: mode === "production" ? "hidden" : true,
    },
  };
});
