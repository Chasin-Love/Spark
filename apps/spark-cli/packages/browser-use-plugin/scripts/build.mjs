import { chmod, mkdir } from "node:fs/promises";
import { dirname, resolve } from "node:path";
import { pathToFileURL } from "node:url";
import { build } from "esbuild";

const defaultPackageRoot = resolve(import.meta.dirname, "..");
const executableFileMode = 0o755;

// When esbuild bundles with format: "esm", it replaces require() in CJS dependencies with a __require shim:
//   typeof require !== "undefined" ? require : (name) => { throw Error('Dynamic require of "' + name + '" is not supported') }
// there is no require in ESM module scope, so this shim always takes the throwing branch.
// @spark/core eager-imports the CJS yaml via tool/handlers/write.js -> memory/origin-session.js,
// and the internal require("process") of yaml hits the shim exactly, so dist/mcp/server.js throws at **module evaluation time**
// with `Dynamic require of "process" is not supported`; the plugin host await import() fails directly,
// showing as mcp.server.closed / mcp.server.failed, 0 tools registered, and mcp__node_repl__js completely invisible on the model side.
// Here a real createRequire is injected, landing the shim on a usable require (the artifact stays ESM).
// Added to both bundles: browser-client currently has no CJS dependency, but it is also an ESM artifact; once one gets
// dragged in later, it would blow up at load time the same way.
const nodeRequireBanner = `import { createRequire as __zcodeCreateRequire } from "node:module";
const require = __zcodeCreateRequire(import.meta.url);`;

const createBundleOptions = ({ entryPoint, outfile }) => ({
  banner: {
    js: nodeRequireBanner,
  },
  bundle: true,
  entryPoints: [entryPoint],
  format: "esm",
  legalComments: "none",
  outfile,
  platform: "node",
  target: "node24",
  external: ["sharp"],
});

/**
 * The build entry shared by direct script runs and smoke tests, guaranteeing tests validate the artifact with the same esbuild options as the release.
 */
export const buildBrowserUsePluginBundles = async ({
  packageRoot = defaultPackageRoot,
  browserClientOutfile = resolve(packageRoot, "scripts", "browser-client.mjs"),
} = {}) => {
  // The node_repl host artifact is built and carried by @spark/node-repl-host itself; this package only ships browser-client.
  await mkdir(dirname(browserClientOutfile), { recursive: true });
  await build(
    createBundleOptions({
      entryPoint: resolve(packageRoot, "src", "browser-client.ts"),
      outfile: browserClientOutfile,
    }),
  );
  await chmod(browserClientOutfile, executableFileMode);
  return { browserClientOutfile };
};

const entryPath = process.argv[1];
if (entryPath && import.meta.url === pathToFileURL(entryPath).href) {
  await buildBrowserUsePluginBundles();
}
