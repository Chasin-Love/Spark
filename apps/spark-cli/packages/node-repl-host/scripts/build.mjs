import { mkdir, readFile, writeFile } from "node:fs/promises";
import { dirname, resolve } from "node:path";
import { pathToFileURL } from "node:url";
import { build } from "esbuild";

const packageRoot = resolve(import.meta.dirname, "..");

// See the same-named fix in browser-use-plugin/scripts/build.mjs: in the esbuild esm output,
// the __require shim has no require available in ESM scope; CJS dependencies dragged in by @spark/core (yaml ->
// require("process")) throw at **module evaluation time**, and the plugin host await import() fails directly,
// showing as 0 tools registered, with mcp__node_repl__js completely invisible on the model side. Inject a real createRequire.
const nodeRequireBanner = `import { createRequire as __zcodeCreateRequire } from "node:module";
const require = __zcodeCreateRequire(import.meta.url);`;

// On the formal package, Computer Use was once completely
// unavailable - every CUA call either waited for the MCP client timeout (measured 60/110/120s), or returned after a full ~64s
// 「permission broker socket is not accepting connections yet」。
//
// Chain: the lazy start (at the `lazy start` comment in services/src/node.ts) moved the darwin Helper
// install/launch from the host to self-launch-on-first-SDK-CUA-call, and that path runs in **this package** -
// `helperInstaller` therefore entered the formal package with this bundle. But `__SPARK_CUA_HELPER_BUILD_ID__` was previously
// injected **only** by packages/desktop/tsup.config.ts (Electron main / app.asar); the esbuild call in
// this file has no define at all. So in the formal package the producer `SPARK_CUA_HELPER_BUILD_ID`
// collapses to an empty string (see the fallback in zcode-cua/src/broker/shared/cua-version.ts),
// `resolveExpectedCuaHelperBuildId()` returns null, and helperInstaller hits the fail-closed guard:
//
//   "Packaged Spark is missing its embedded Computer Use Helper build identity;
//    refusing an unpinned Helper install"
//
// Result: the Helper neither installs nor starts, not one log line is written, and this throw is translated by the MCP layer into a timeout with no landing point -
// so it stayed invisible. Evidence: in host logs, `[cua-product-helper]` had 5 lines on 09-11 (host path, with define)
// and 0 lines on 09-14; `~/.spark/computer-use/logs/` was never created; renaming an installed Helper
// did not reinstall it either. Dev is unaffected (ALLOW_UNSIGNED_LOCAL + non-production runtime bypass the guard),
// so it only shows in the formal package; no local test can reproduce it.
//
// The value keeps the same source as the desktop side: CI injects the SPARK_CUA_HELPER_BUILD_ID env; dev is an empty string taking the fallback
// (dev Helpers skip download/pin verification). See the comment on the same-named define in packages/desktop/tsup.config.ts.
const resolveCuaHelperBuildId = (env = process.env) =>
  env.SPARK_CUA_HELPER_BUILD_ID?.trim() ?? "";

export const buildNodeReplHostBundle = async ({
  outfile = resolve(packageRoot, "dist", "mcp", "server.js"),
  cuaHelperBuildId = resolveCuaHelperBuildId(),
} = {}) => {
  await mkdir(dirname(outfile), { recursive: true });
  await build({
    banner: { js: nodeRequireBanner },
    bundle: true,
    define: {
      __SPARK_CUA_HELPER_BUILD_ID__: JSON.stringify(cuaHelperBuildId),
    },
    entryPoints: [resolve(packageRoot, "src", "server.ts")],
    format: "esm",
    legalComments: "none",
    outfile,
    platform: "node",
    target: "node24",
    external: ["sharp"],
  });
  // Build-time guard: once the define name drifts (renamed, swallowed by a refactor like createSharedDefines),
  // the artifact silently falls back to an empty string, and the symptom only shows in the formal package as a timeout. Fail here at once; never let it slip to users again.
  if (cuaHelperBuildId) {
    const bundled = await readFile(outfile, "utf8");
    if (!bundled.includes(cuaHelperBuildId)) {
      throw new Error(
        `[node-repl-host] SPARK_CUA_HELPER_BUILD_ID=${cuaHelperBuildId} 未折叠进 ${outfile}：` +
          "__SPARK_CUA_HELPER_BUILD_ID__ define 没有生效，正式包的 Helper 安装会被 fail-closed 拒绝。",
      );
    }
  }
  // Reason for the fix: the official plugin seed reuses cache by version, while the build id of server.js changes every pipeline with the version number unchanged.
  // Writes a build-identity file for comparison with the bootstrap buildIdentityPath, so a desktop upgrade triggers a re-seed.
  // Written at the dist root of the outfile (default dist/build-identity.json); the temp output of tests does not rewrite the real dist.
  await writeFile(
    resolve(dirname(outfile), "..", "build-identity.json"),
    `${JSON.stringify({ cuaHelperBuildId })}\n`,
  );
  return { outfile, cuaHelperBuildId };
};

// This was originally written as `file://${process.argv[1]}`.
// On Windows argv[1] is `C:\...\build.mjs`, while import.meta.url is `file:///C:/.../build.mjs`;
// the two are never equal - the script was imported as a plain module and exited doing nothing: the build "succeeded" with no artifacts,
// until the dev guard reported "build succeeded without required MCP runtime".
// The same-named script of browser-use and other repo entries all use pathToFileURL; I missed this one during the package extraction.
const entryPath = process.argv[1];
if (entryPath && import.meta.url === pathToFileURL(entryPath).href) {
  const { outfile } = await buildNodeReplHostBundle();
  console.log(`[node-repl-host] ${outfile}`);
}
