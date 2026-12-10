import { resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { build } from "esbuild";
import { describe, expect, it } from "vitest";

const packageRoot = fileURLToPath(new URL("..", import.meta.url));

function normalizePath(value: string): string {
  return value.replaceAll("\\", "/");
}

// This dependency-boundary guard originally lived on browser-use-plugin/test/bundle-boundary.test.ts (entry was
// src/mcp/server.ts of browser-use). After the node_repl host was extracted into this package the entry moved, and the guard had to move
// with it: staying on the browser-use side would point at the deleted src/mcp/, while this package is the artifact the plugin host actually imports.
// Relative path depth is unchanged (both packages are apps/spark-cli/packages/*), so the ../contracts,
// ../../../../packages/shared prefixes below stay valid as-is.
describe("node_repl MCP bundle boundary", () => {
  it("只依赖 core 的 REPL 引擎，不带入 Agent、工具或工作流编译器", async () => {
    const result = await build({
      absWorkingDir: packageRoot,
      bundle: true,
      entryPoints: ["src/server.ts"],
      format: "esm",
      legalComments: "none",
      metafile: true,
      platform: "node",
      target: "node24",
      write: false,
    });
    const inputs = Object.keys(result.metafile.inputs).map((path) =>
      normalizePath(resolve(packageRoot, path)),
    );
    const coreRoot = `${normalizePath(resolve(packageRoot, "../core/dist"))}/`;
    const coreInputs = inputs.filter((path) => path.startsWith(coreRoot));
    expect(coreInputs.length).toBeGreaterThan(0);
    // Bug cause: taking NodeReplSession from the barrel alone also pulls in the whole business dependency set via top-level side effects.
    // Check the dependency boundary rather than a fixed bundle size, allowing the REPL itself to add implementation files.
    expect(coreInputs.find((path) => !path.startsWith(`${coreRoot}repl/`))).toBeUndefined();
    expect(
      inputs.find((path) => /(?:^|\/)(?:dynamic-workflow|typescript)\//u.test(path)),
    ).toBeUndefined();

    const contractRoot = `${normalizePath(resolve(packageRoot, "../contracts/dist"))}/`;
    const contractInputs = inputs
      .filter((path) => path.startsWith(contractRoot))
      .map((path) => path.slice(contractRoot.length));
    expect(contractInputs.sort()).toEqual([
      "interfaces/mcp.port.js",
      "tools/json-schema.js",
      "tools/node-repl.js",
    ]);

    const sharedRoot = `${normalizePath(resolve(packageRoot, "../../../../packages/shared/src"))}/`;
    const sharedInputs = inputs.filter((path) => path.startsWith(sharedRoot));
    expect(sharedInputs.length).toBeGreaterThan(0);
    // The same barrel, even when only taking constants, initializes schemas of other domains; each Worker would pay this cost again.
    expect(
      sharedInputs.find((path) => !path.startsWith(`${sharedRoot}browser-use/`)),
    ).toBeUndefined();
  });
});
