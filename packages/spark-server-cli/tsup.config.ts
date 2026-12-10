import { readFileSync } from "node:fs";
import { defineConfig } from "tsup";
import { resolve } from "node:path";
import { pathToFileURL } from "node:url";

const rootPackageJson = JSON.parse(
  readFileSync(resolve(import.meta.dirname, "../../package.json"), "utf8"),
) as { version: string; forgeCompatibility?: { minCompatibleVersion?: string } };
const minCompatibleVersion =
  rootPackageJson.forgeCompatibility?.minCompatibleVersion ?? rootPackageJson.version;

// the tsup config itself gets bundled; the build tool must keep the original file location, not be relocated after inlining.
const { loadBuiltinProviderConfig } = await import(
  pathToFileURL(resolve(import.meta.dirname, "../../scripts/builtin-provider-config.mjs")).href
);

const { content: sparkBuiltinProviderConfigJson } = await loadBuiltinProviderConfig();

export const SERVER_CLI_DEFINES = {
  __SPARK_VERSION__: JSON.stringify(rootPackageJson.version),
  __SPARK_MIN_COMPATIBLE_VERSION__: JSON.stringify(minCompatibleVersion),
  __SPARK_BUILTIN_PROVIDER_CONFIG_JSON__: JSON.stringify(sparkBuiltinProviderConfigJson),
};

export default defineConfig({
  entry: {
    "server-cli": "src/main.ts",
    "server-core": "src/server-core/entry.ts",
  },
  outDir: "dist",
  format: ["esm"],
  platform: "node",
  // node:sqlite has only the prefixed builtin entry; if tsup strips the node: prefix it wrongly loads the third-party sqlite package.
  removeNodeProtocol: false,
  target: "node22",
  sourcemap: true,
  splitting: false,
  banner: {
    js: 'import { fileURLToPath as __forgeFileURLToPath } from "node:url"; import { dirname as __forgeDirname } from "node:path"; const __filename = __forgeFileURLToPath(import.meta.url); const __dirname = __forgeDirname(__filename);',
  },
  noExternal: ["@spark/shared", "@spark/rpc", "@spark/services"],
  define: SERVER_CLI_DEFINES,
  external: [
    "node-pty",
    "@napi-rs/keyring",
    "ssh2",
    "yaml",
    // Bug cause: services' log archiving still indirectly uses yazl; inlined into ESM, require("fs") crashes at startup.
    // keep it external: staging collects the production dependency closure, then Node loads it as CJS.
    "yazl",
    // Bug cause: once the Feishu SDK is inlined into ESM, its CJS dependencies (qs -> object-inspect etc.) require Node builtins,
    // the first long connection throws Dynamic require; esbuild lazy-init runs only once, and retries get a half-initialized module,
    // so the remote bot shows "Lark.EventDispatcher is not a constructor". Keep it external like on Desktop Host,
    // with Node loading the CJS implementation while staging collects the same-source SDK from the workspace by bare artifact imports.
    "@larksuiteoapi/node-sdk",
    "node-forge",
    "undici",
    "axios",
    "form-data",
    "combined-stream",
    "proxy-from-env",
    "follow-redirects",
    "@lydell/node-pty-darwin-arm64",
    "@lydell/node-pty-darwin-x64",
    "@lydell/node-pty-linux-arm64",
    "@lydell/node-pty-linux-x64",
  ],
});
