import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { pathToFileURL } from "node:url";
import { defineConfig } from "tsup";
// the tsup config itself gets bundled; the build tool must keep the original file location, not be relocated after inlining.
const { loadBuiltinProviderConfig } = await import(
  pathToFileURL(resolve(import.meta.dirname, "../../scripts/builtin-provider-config.mjs")).href
);
const { stageThirdPartyNotices } = await import(
  pathToFileURL(resolve(import.meta.dirname, "../../scripts/third-party-notices.mjs")).href
);

// the tsup config may load from a different cwd; resolve the repo root package.json from the config file's own directory.
const rootPackageJsonPath = resolve(import.meta.dirname, "../../package.json");
const { version, zcodeCompatibility } = JSON.parse(readFileSync(rootPackageJsonPath, "utf-8")) as {
  version: string;
  zcodeCompatibility?: { minCompatibleVersion?: string };
};
const minCompatibleVersion = zcodeCompatibility?.minCompatibleVersion ?? version;

const { environment: zcodeEnv, content: sparkBuiltinProviderConfigJson } =
  await loadBuiltinProviderConfig();

export const SERVER_HTTP_DEFINES = {
  __ZCODE_VERSION__: JSON.stringify(version),
  __ZCODE_MIN_COMPATIBLE_VERSION__: JSON.stringify(minCompatibleVersion),
  __ZCODE_ENV__: JSON.stringify(zcodeEnv),
  __ZCODE_BUILTIN_PROVIDER_CONFIG_JSON__: JSON.stringify(sparkBuiltinProviderConfigJson),
};

function createSharedDefines() {
  return SERVER_HTTP_DEFINES;
}

export const SERVER_HTTP_EXTERNAL_DEPENDENCIES = [
  "ssh2",
  "node-pty",
  "@napi-rs/keyring",
  "undici",
  "axios",
  "form-data",
  "combined-stream",
  "proxy-from-env",
  "follow-redirects",
  "yazl",
  // Bugfix: node-forge internally uses a dynamic require("crypto"); once inlined into the server ESM bundle Node reports
  // Dynamic require of "crypto" is not supported; keep the same externalization policy here as the desktop main/host build.
  "node-forge",
  "yaml",
  // the services feedback-log compression chain pulls in the CJS package yazl; once inlined into the ESM bundle
  // the runtime hits a dynamic require("fs") and entry-http crashes at startup; keep it external for Node to load natively.
  "yazl",
  // Bugfix: node-forge (the appCaCert self-signed CA chain) internally uses a dynamic require("crypto");
  // as in the desktop tsup.config, it must be externalized for Node to load natively.
  "node-forge",
  // Fix: the cloud-content ZIP extraction chain (services/cloud-content) pulls in the CJS package yauzl; once inlined into the ESM bundle
  // entry-http.js fails at load with Dynamic require of "fs" is not supported; as on desktop, externalize it for Node to load natively.
  "yauzl",
];

export default defineConfig({
  // the HTTP server artifact is externalized yet inlines third-party code, so complete declarations must ship next to dist (Web/unified distribution copies dist directly).
  onSuccess: async () => {
    await stageThirdPartyNotices(resolve(import.meta.dirname, "dist"));
  },
  entry: { "entry-http": "src/entry-http.ts" },
  outDir: "dist",
  format: "esm",
  platform: "node",
  // node:sqlite has only the prefixed builtin entry; if tsup strips the node: prefix it wrongly loads the third-party sqlite package.
  removeNodeProtocol: false,
  target: "node22",
  // workspace packages' exports point at .ts sources, which the node runtime cannot load directly, so they must be bundled in
  noExternal: [
    "@spark/shared",
    "@spark/rpc",
    "@spark/services",
    "@spark/services/node",
    "@spark/client",
  ],
  // ssh2 / node-pty contain .node native addons that esbuild cannot process.
  // once CJS dependencies like undici / axios are inlined into the ESM bundle, the runtime reaches
  // dynamic requires like require("assert") / require("util") / require("url"), which under Node's ESM wrapper fail outright with Dynamic require not supported.
  // keep them external for the HTTP server so Node loads them natively; the remote single-file bundle is still inlined by build-remote.ts.
  external: SERVER_HTTP_EXTERNAL_DEPENDENCIES,
  define: createSharedDefines(),
  // esbuild does not understand es2025 in tsconfig.json; a dedicated tsconfig.build.json silences the warning
  tsconfig: "tsconfig.build.json",
});
