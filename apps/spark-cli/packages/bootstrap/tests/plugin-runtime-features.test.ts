import { describe, expect, it } from "vitest";
import type { PluginLoadOutcome, PluginMetadata } from "@spark/contracts";
import { resolvePluginRuntimeFeatures } from "../src/app/plugin-runtime-features.js";
import { resolveBuiltInNodeReplMcpServers } from "../src/app/built-in-node-repl.js";

function plugin(id: string, enabled: boolean, rootPath = "/tmp/plugin"): PluginMetadata {
  const [name = id, marketplace = "test"] = id.split("@");
  return {
    commandRootCount: 0,
    components: [],
    dataPath: "/tmp/plugin-data",
    declaredMcpServerNames: [],
    enabled,
    hookDetails: [],
    id,
    manifestPath: `${rootPath}/.zcode-plugin/plugin.json`,
    marketplace,
    mcpServerNames: [],
    name,
    rootPath,
    skillCount: 0,
    skillRootCount: 0,
    source: "official",
  };
}

function outcome(plugins: PluginMetadata[]): Pick<PluginLoadOutcome, "plugins"> {
  return { plugins };
}

describe("resolvePluginRuntimeFeatures", () => {
  it("enables browser-use without exposing the legacy core node_repl tools", () => {
    expect(
      resolvePluginRuntimeFeatures(outcome([plugin("browser-use@zcode-plugins-official", true)])),
    ).toEqual({
      browserUse: true,
      browserDocumentationRoot: "/tmp/plugin/docs",
    });
  });

  it("exposes only the stateless modern node_repl runtime, served from the host root", () => {
    const enabledServers = resolveBuiltInNodeReplMcpServers({
      pluginOutcome: outcome([
        plugin("node-repl-host@zcode-plugins-official", true, "/tmp/host"),
        plugin("browser-use@zcode-plugins-official", true),
      ]),
      workingDirectory: "/workspace",
    });
    expect(enabledServers.node_repl).toMatchObject({
      command: process.execPath,
      cwd: "/workspace",
      env: { ELECTRON_RUN_AS_NODE: "1", SPARK_PLUGIN_ROOT: "/tmp/plugin" },
      timeoutMs: 600_000,
      isolation: "workspace",
      protocolVersion: "2026-07-28",
      // The builtin origin decides that the adapter auto-restarts after an unexpected process exit (docs/mcp-stateless-node-repl.md).
      source: { kind: "builtin" },
      type: "stdio",
    });
    // Products come from the host own root, no longer from the browser-use root.
    expect(
      enabledServers.node_repl?.type === "stdio"
        ? enabledServers.node_repl.args?.at(-1)
        : undefined,
    ).toBe("/tmp/host/dist/mcp/server.js");
    expect(enabledServers.browser_use).toBeUndefined();
  });

  it("does not register node_repl when the shared host is missing", () => {
    // A missing host can only safely not register: there is no host to run, and never fall back to an old product inside some plugin package.
    expect(
      resolveBuiltInNodeReplMcpServers({
        pluginOutcome: outcome([plugin("browser-use@zcode-plugins-official", true)]),
        workingDirectory: "/workspace",
      }),
    ).toEqual({});
  });

  it("serves Computer Use without the Browser Use package", () => {
    // Regression (2026-09-11): host products used to come only from the browser-use rootPath, so with the browser-use package missing,
    // even an enabled CUA could not get a host. With the three packages independent, the two capabilities are symmetric.
    const servers = resolveBuiltInNodeReplMcpServers({
      pluginOutcome: outcome([
        plugin("node-repl-host@zcode-plugins-official", true, "/tmp/host"),
        plugin("computer-use@zcode-plugins-official", true, "/tmp/cua-plugin"),
      ]),
      workingDirectory: "/workspace",
    });
    expect(servers.node_repl).toMatchObject({
      env: { SPARK_CUA_PLUGIN_ROOT: "/tmp/cua-plugin" },
      type: "stdio",
    });
    // When browser-use is absent, do not inject its root; the host learns from this that the browser half is unavailable.
    expect(
      servers.node_repl?.type === "stdio" ? servers.node_repl.env?.SPARK_PLUGIN_ROOT : undefined,
    ).toBeUndefined();
  });

  it("enables the CUA SDK without registering core node_repl tools", () => {
    expect(
      resolvePluginRuntimeFeatures(outcome([plugin("computer-use@zcode-plugins-official", true)])),
    ).toEqual({ computerUse: true });
  });

  // Regression: with browser-use off, node_repl was still registered, the host still pulled up the stdio subprocess,
  // and the 3 high-privilege tools like mcp__node_repl__js still entered the model tool pool (production-log evidence:
  // with runtimeFeatureBrowserUse=false and zero user MCP config, mcp.startup still showed serverCount=1 / toolCount=3).
  // The root cause: here only "browser-use package exists" was judged, missing plugin.enabled;
  // while the same pluginOutcome in resolvePluginRuntimeFeatures does judge enabled - the two paths diverged in semantics.
  it("does not register node_repl when the browser-use plugin is disabled", () => {
    expect(
      resolveBuiltInNodeReplMcpServers({
        pluginOutcome: outcome([
          plugin("node-repl-host@zcode-plugins-official", true, "/tmp/host"),
          plugin("browser-use@zcode-plugins-official", false),
        ]),
        workingDirectory: "/workspace",
      }),
    ).toEqual({});
  });

  it("keeps the shared host and CUA runtime roots separate", () => {
    const servers = resolveBuiltInNodeReplMcpServers({
      pluginOutcome: outcome([
        plugin("node-repl-host@zcode-plugins-official", true, "/tmp/host"),
        plugin("browser-use@zcode-plugins-official", false, "/tmp/browser-plugin"),
        plugin("computer-use@zcode-plugins-official", true, "/tmp/cua-plugin"),
      ]),
      workingDirectory: "/workspace",
    });

    // browser-use disabled: inject only the CUA root, the two domains independent of each other.
    expect(servers.node_repl).toMatchObject({
      env: { SPARK_CUA_PLUGIN_ROOT: "/tmp/cua-plugin" },
      type: "stdio",
    });
    expect(
      servers.node_repl?.type === "stdio" ? servers.node_repl.env?.SPARK_PLUGIN_ROOT : undefined,
    ).toBeUndefined();
  });

  it("does not register node_repl when the browser-use plugin is absent", () => {
    expect(
      resolveBuiltInNodeReplMcpServers({
        pluginOutcome: outcome([plugin("browser@third-party", true)]),
        workingDirectory: "/workspace",
      }),
    ).toEqual({});
  });

  it("keeps browser-use disabled for disabled or non-official plugins", () => {
    expect(
      resolvePluginRuntimeFeatures(outcome([plugin("browser-use@zcode-plugins-official", false)])),
    ).toEqual({});
    expect(resolvePluginRuntimeFeatures(outcome([plugin("browser@third-party", true)]))).toEqual(
      {},
    );
  });
});
