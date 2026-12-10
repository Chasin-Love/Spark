import { readFileSync } from "node:fs";
import { build, type Plugin } from "esbuild";
import {
  REMOTE_SERVER_NATIVE_EXTERNALS,
  validateRemoteServerBundle,
} from "./buildRemoteValidation.js";
import { loadBuiltinProviderConfig } from "../../scripts/builtin-provider-config.mjs";
import { stageThirdPartyNotices } from "../../scripts/third-party-notices.mjs";

const { version, forgeCompatibility } = JSON.parse(readFileSync("../../package.json", "utf-8")) as {
  version: string;
  forgeCompatibility?: { minCompatibleVersion?: string };
};
const minCompatibleVersion = forgeCompatibility?.minCompatibleVersion ?? version;
const { content: sparkBuiltinProviderConfigJson } = await loadBuiltinProviderConfig();

/**
 * Let esbuild bundle node-pty's JS code normally, but keep .node native
 * addon files as external requires. node-pty's loadNativeModule() searches
 * for `./build/Release/pty.node` relative to itself, which matches our
 * deploy layout on the remote.
 *
 * CJS rather than ESM: node-pty uses __dirname heavily internally and ESM has no such variable,
 * so CJS output supports it natively with no polyfill needed.
 */
const nativeAddonPlugin: Plugin = {
  name: "native-addon",
  setup(build) {
    // Mark all .node files as external — they can't be bundled
    build.onResolve({ filter: /\.node$/ }, (args) => ({
      path: args.path,
      external: true,
    }));
  },
};

const buildResult = await build({
  entryPoints: ["src/entry-stdio.ts"],
  bundle: true,
  outfile: "dist/remote/forge-server.cjs",
  platform: "node",
  format: "cjs",
  target: "node22",
  plugins: [nativeAddonPlugin],
  external: REMOTE_SERVER_NATIVE_EXTERNALS,
  // CJS has no import.meta.url; inject an equivalent variable via banner,
  // then replace it globally with define, so the source need not care about the final bundle format.
  banner: {
    js: 'var __import_meta_url = require("url").pathToFileURL(__filename).href; var __import_meta_dirname = __dirname;',
  },
  define: {
    "import.meta.url": "__import_meta_url",
    "import.meta.dirname": "__import_meta_dirname",
    __SPARK_VERSION__: JSON.stringify(version),
    __SPARK_MIN_COMPATIBLE_VERSION__: JSON.stringify(minCompatibleVersion),
    __SPARK_BUILTIN_PROVIDER_CONFIG_JSON__: JSON.stringify(sparkBuiltinProviderConfigJson),
  },
  metafile: true,
});

const remoteBundleSource = readFileSync("dist/remote/forge-server.cjs", "utf-8");
const bundledInputs = Object.keys(buildResult.metafile.inputs);
validateRemoteServerBundle({ bundledInputs, source: remoteBundleSource });
// Fix: the remote single-file bundle inlines third-party code, so dist/remote must also ship complete declarations.
await stageThirdPartyNotices("dist/remote");

console.log("Built dist/remote/forge-server.cjs");
