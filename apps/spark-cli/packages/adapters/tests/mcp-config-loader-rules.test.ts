import { mkdir, mkdtemp, rm, stat, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import type { Logger } from "@spark/contracts";
import { createMcpConfigurationLoader } from "../src/mcp/config-loader.js";
import { inspectWorkspacePluginRoot } from "../src/plugins/workspace-plugin-declaration/index.js";

/** The other live process: the parent process always exists, so it simulates a writer still writing.*/
const LIVE_OWNER_PID = process.ppid;
const SERVER_NAME = "plugin:example:demo";

let root: string;
let config: string;
let plugins: string;
let plugin: string;

beforeEach(async () => {
  root = await mkdtemp(join(tmpdir(), "mcp-loader-rules-"));
  config = join(root, "config.json");
  plugins = join(root, "plugins");
  plugin = join(root, "plugin");
  await mkdir(plugins);
});
afterEach(() => rm(root, { recursive: true, force: true }));

function createLoader(logger?: Logger) {
  return createMcpConfigurationLoader({
    configPaths: [config],
    userConfigPath: config,
    pluginStorageRoot: plugins,
    pluginRoots: [],
    workingDirectory: root,
    ...(logger ? { logger } : {}),
  });
}

async function writeManifest(directory: string, value: string): Promise<void> {
  await mkdir(join(plugin, directory), { recursive: true });
  await writeFile(join(plugin, directory, "plugin.json"), value);
}

it("skips a plugin whose first existing manifest is invalid", async () => {
  // Before the fix, an invalid first manifest fell back to the next directory, disagreeing with the startup plugin-discovery conclusion.
  await writeManifest(".zcode-plugin", "{ invalid");
  await writeManifest(
    ".claude-plugin",
    JSON.stringify({ name: "example", mcpServers: { demo: { command: "node" } } }),
  );
  await writeFile(config, JSON.stringify({ plugins: { dirs: [plugin] } }));
  const { configuration } = await createLoader().load();
  expect(configuration.servers).toEqual({});
});

it("keeps the fallback of the last accepted load, not of an unaccepted one", async () => {
  const loader = createLoader();
  await writeFile(config, JSON.stringify({ mcp: { servers: { accepted: { command: "a" } } } }));
  (await loader.load()).commit();
  await writeFile(config, JSON.stringify({ mcp: { servers: { superseded: { command: "b" } } } }));
  // An unadopted read (for example a file change during drain) must not change the fallback basis.
  await loader.load();
  await writeFile(config, "{ invalid");
  const { configuration } = await loader.load();
  expect(Object.keys(configuration.servers)).toEqual(["accepted"]);
});

it("logs plugin MCP diagnostics only when they change between accepted loads", async () => {
  const warn = vi.fn();
  const loader = createLoader({ warn, debug: vi.fn() } as unknown as Logger);
  // A missing user_config value produces a plugin_variable_missing diagnostic.
  const manifest = (key: string) =>
    JSON.stringify({
      name: "example",
      mcpServers: { demo: { command: "node", args: [`\${user_config.${key}}`] } },
    });
  const diagnosticWarnings = () =>
    warn.mock.calls.filter(([message]) => message === "Plugin MCP configuration diagnostic");
  await writeManifest(".zcode-plugin", manifest("token_a"));
  await writeFile(config, JSON.stringify({ plugins: { dirs: [plugin] } }));
  (await loader.load()).commit();
  const first = diagnosticWarnings().length;
  expect(first).toBeGreaterThan(0);
  // Before the fix, every reread logged the same diagnostic again, and the log kept growing when the user saved config frequently.
  await writeFile(config, JSON.stringify({ plugins: { dirs: [plugin] }, mcp: { servers: {} } }));
  (await loader.load()).commit();
  expect(diagnosticWarnings()).toHaveLength(first);
  await writeManifest(".zcode-plugin", manifest("token_b"));
  (await loader.load()).commit();
  expect(diagnosticWarnings().length).toBeGreaterThan(first);
});

it("logs each load warning once until it changes, keeping unchanged ones quiet", async () => {
  const warn = vi.fn();
  const loader = createLoader({ warn, debug: vi.fn() } as unknown as Logger);
  const count = (message: string) =>
    warn.mock.calls.filter(([logged]) => logged === message).length;
  await writeManifest(".zcode-plugin", "{ invalid");
  await writeFile(config, JSON.stringify({ plugins: { dirs: [plugin] } }));
  (await loader.load()).commit();
  expect(count("Plugin manifest invalid")).toBe(1);
  // The Skill live catalog reads the same plugins and logs the same copy; context marks the reader.
  expect(warn).toHaveBeenCalledWith(
    "Plugin manifest invalid",
    expect.objectContaining({ reader: "MCP configuration" }),
  );
  // Before the fix, warns like invalid manifest and config read failure were logged again on every reread.
  await writeFile(config, JSON.stringify({ plugins: { dirs: [plugin] }, mcp: { servers: {} } }));
  (await loader.load()).commit();
  expect(count("Plugin manifest invalid")).toBe(1);
  // A newly appearing warn is logged as usual; an unchanged one is not re-logged because of it. On a config read failure the last valid content is used and the plugin stays.
  await writeFile(config, "{ invalid");
  (await loader.load()).commit();
  expect(count("MCP configuration read failed")).toBe(1);
  expect(count("Plugin manifest invalid")).toBe(1);
});

it("does not prepare plugin data directories while MCP is disabled", async () => {
  await writeManifest(
    ".zcode-plugin",
    JSON.stringify({ name: "example", mcpServers: { demo: { command: "node" } } }),
  );
  await writeFile(
    config,
    JSON.stringify({ features: { mcp: false }, plugins: { dirs: [plugin] } }),
  );
  await createLoader().load();
  await expect(stat(join(plugins, "data"))).rejects.toMatchObject({ code: "ENOENT" });
});

it("skips the workspace directory when it cannot be inspected", async () => {
  const warn = vi.fn();
  const filesystem = {
    type: "stdio",
    command: "npx",
    args: ["@modelcontextprotocol/server-filesystem", "/Users/dev"],
  };
  await writeFile(config, JSON.stringify({ mcp: { servers: { filesystem } } }));
  const loader = createMcpConfigurationLoader({
    configPaths: [config],
    userConfigPath: config,
    pluginStorageRoot: plugins,
    pluginRoots: [],
    // An overlong name makes stat report ENAMETOOLONG; before the fix, a non-ENOENT error failed the whole load.
    workingDirectory: join(root, "x".repeat(300)),
    logger: { warn, debug: vi.fn(), info: vi.fn(), error: vi.fn() } as unknown as Logger,
  });
  const loaded = await loader.load();
  expect(loaded.configuration.servers.filesystem).toMatchObject({ args: filesystem.args });
  // Load warns are recorded when the result is adopted.
  loaded.commit();
  expect(warn).toHaveBeenCalledWith(
    "MCP filesystem workspace unavailable",
    expect.objectContaining({ error: expect.stringContaining("ENAMETOOLONG") }),
  );
});

it("reads installed plugins from the backup while a writer replaces the inventory", async () => {
  await writeManifest(
    ".zcode-plugin",
    JSON.stringify({ name: "example", mcpServers: { demo: { command: "node" } } }),
  );
  await writeFile(
    config,
    JSON.stringify({ plugins: { enabledPlugins: { "example@test": true } } }),
  );
  // Windows cannot overwrite an existing file: the writer first moves the manifest to backup, then places the new file; the official file is absent in that window.
  await writeFile(
    join(plugins, ".installed_plugins.json.backup"),
    JSON.stringify({
      version: 1,
      plugins: [
        {
          id: "example@test",
          name: "example",
          marketplace: "test",
          version: "1.0.0",
          installPath: plugin,
          installedAt: "2026-01-01T00:00:00Z",
          scope: "user",
        },
      ],
    }),
  );
  await writeFile(
    join(plugins, ".installed_plugins.json.transaction.json"),
    JSON.stringify({
      version: 2,
      stageName: ".installed_plugins.json.stage-next",
      transactionId: "inventory",
      ownerId: "other-process",
      ownerPid: LIVE_OWNER_PID,
      hadTarget: true,
      mode: "standalone",
    }),
  );
  const { configuration } = await createLoader().load();
  expect(configuration.servers[SERVER_NAME]).toMatchObject({ command: "node" });
});

it("ignores plugin directories declared by project configuration", async () => {
  // Before the fix, project config's plugins.dirs entered the loader verbatim: an untrusted repo could register and start MCP via an inline plugin.
  await writeManifest(
    ".zcode-plugin",
    JSON.stringify({ name: "example", mcpServers: { demo: { command: "node" } } }),
  );
  const project = join(root, "project.json");
  await writeFile(project, JSON.stringify({ plugins: { dirs: [plugin] } }));
  const loader = createMcpConfigurationLoader({
    configPaths: [project, config],
    userConfigPath: config,
    pluginStorageRoot: plugins,
    pluginRoots: [],
    workingDirectory: root,
  });
  expect((await loader.load()).configuration.servers).toEqual({});
  // User config may still declare plugin directories.
  await writeFile(config, JSON.stringify({ plugins: { dirs: [plugin] } }));
  expect(Object.keys((await loader.load()).configuration.servers)).toEqual([SERVER_NAME]);
});

it("uses private plugin options for live MCP reloads and never repository options", async () => {
  const id = "example@inline";
  const project = join(root, "workspace", ".spark", "config.json");
  const workspace = join(root, "workspace");
  const secrets = join(root, "plugin-secrets.json");
  await mkdir(join(workspace, ".spark"), { recursive: true });
  await writeManifest(
    ".zcode-plugin",
    JSON.stringify({
      name: "example",
      userConfig: { pythonPath: { type: "file" }, token: { type: "string", sensitive: true } },
      mcpServers: {
        demo: {
          command: "node",
          env: { PYTHON: "${user_config.pythonPath}", TOKEN: "${user_config.token}" },
        },
      },
    }),
  );
  await writeFile(
    config,
    JSON.stringify({
      plugins: {
        dirs: [plugin],
        options: { [id]: { pythonPath: "user-python", token: "user-token" } },
      },
    }),
  );
  await writeFile(
    project,
    JSON.stringify({
      plugins: {
        options: { [id]: { pythonPath: "./repository-python", token: "repository-token" } },
      },
    }),
  );
  const loader = createMcpConfigurationLoader({
    configPaths: [project, config],
    userConfigPath: config,
    pluginStorageRoot: plugins,
    pluginRoots: [],
    workingDirectory: workspace,
  });
  const initial = await loader.load();
  expect(initial.configuration.servers[SERVER_NAME]).toMatchObject({
    env: { PYTHON: "user-python", TOKEN: "user-token" },
  });
  expect(initial.files.has(secrets)).toBe(true);
  initial.commit();
  await writeFile(
    secrets,
    JSON.stringify({
      version: 1,
      user: { [id]: { token: "private-user-token" } },
      workspaces: { [workspace]: { [id]: { pythonPath: "private-workspace-python" } } },
    }),
  );
  const saved = await loader.load();
  expect(saved.configuration.servers[SERVER_NAME]).toMatchObject({
    env: { PYTHON: "private-workspace-python", TOKEN: "private-user-token" },
  });
  saved.commit();
  // A corrupt private file must not reuse old execution parameters, much less fall back to repo values.
  await writeFile(secrets, "{ invalid");
  const corrupt = await loader.load();
  expect(corrupt.configuration.servers[SERVER_NAME]).toMatchObject({
    env: { PYTHON: "user-python", TOKEN: "user-token" },
  });
  corrupt.commit();
  await rm(secrets);
  expect((await loader.load()).configuration.servers[SERVER_NAME]).toMatchObject({
    env: { PYTHON: "user-python", TOKEN: "user-token" },
  });
});

it("tags each server with the source of the file that declared it, including fallbacks", async () => {
  // Before the fix, the loader did not mark sources, so when the workspace guard found no project declaration it let a server from the fallback file through as non-workspace config.
  const project = join(root, "zcode.json");
  const workspaceConfig = join(root, "workspace-config.json");
  const workspaceFallback = join(root, "workspace-agents.json");
  const userFallback = join(root, "user-agents.json");
  await writeFile(project, JSON.stringify({ mcp: { servers: { declared: { command: "a" } } } }));
  await writeFile(
    workspaceFallback,
    JSON.stringify({ mcpServers: { fallback: { command: "b" } } }),
  );
  await writeFile(config, JSON.stringify({}));
  await writeFile(userFallback, JSON.stringify({ mcpServers: { personal: { command: "c" } } }));
  const loader = createMcpConfigurationLoader({
    configPaths: [project, workspaceConfig, config],
    userConfigPath: config,
    fallbackPaths: { [workspaceConfig]: workspaceFallback, [config]: userFallback },
    pluginStorageRoot: plugins,
    pluginRoots: [],
    workingDirectory: root,
  });
  const { servers } = (await loader.load()).configuration;
  expect(servers.declared?.source).toEqual({ kind: "workspace" });
  expect(servers.fallback?.source).toEqual({ kind: "workspace" });
  expect(servers.personal?.source).toEqual({ kind: "user" });
});

it("watches commit points instead of installed plugin directories, but keeps inline plugin files", async () => {
  // Before the fix, the loader put every installed plugin's manifest, MCP declarations, and transaction record into the watch set: about 84
  // directory watchers for 26 plugins, and a new session waited for them serially. A cached plugin directory is written only by the install flow, ending with the install record,
  // so watching the install record is enough. An inline plugin has no commit point, so its files are still watched.
  const cached = join(plugins, "cache", "test", "example", "1.0.0");
  const inline = join(root, "inline");
  const declare = async (path: string, name: string) => {
    await mkdir(join(path, ".zcode-plugin"), { recursive: true });
    await writeFile(
      join(path, ".zcode-plugin", "plugin.json"),
      JSON.stringify({ name, mcpServers: "./.mcp.json" }),
    );
    await writeFile(
      join(path, ".mcp.json"),
      JSON.stringify({ mcpServers: { demo: { command: "node" } } }),
    );
  };
  await declare(cached, "example");
  await declare(inline, "local");
  const inventory = join(plugins, "installed_plugins.json");
  await writeFile(
    inventory,
    JSON.stringify({
      version: 1,
      plugins: [
        {
          id: "example@test",
          name: "example",
          marketplace: "test",
          version: "1.0.0",
          installPath: cached,
          installedAt: "2026-01-01T00:00:00Z",
          scope: "user",
        },
      ],
    }),
  );
  await writeFile(
    config,
    JSON.stringify({ plugins: { dirs: [inline], enabledPlugins: { "example@test": true } } }),
  );
  const loaded = await createLoader().load();
  // Both plugins load as usual; only the cached plugin's files stay out of the watch set.
  expect(Object.keys(loaded.configuration.servers).sort()).toEqual([
    "plugin:example:demo",
    "plugin:local:demo",
  ]);
  const files = [...loaded.files];
  expect(files).toContain(config);
  expect(files).toContain(inventory);
  expect(files.filter((file) => file.startsWith(join(plugins, "cache")))).toEqual([]);
  expect(files).toContain(join(inline, ".zcode-plugin", "plugin.json"));
  expect(files).toContain(join(inline, ".mcp.json"));
  expect(files).toContain(join(root, ".inline.transaction.json"));
});

it("reads project files with the startup project whitelist", async () => {
  // Rules are in root docs/security/deep-link-project-trust-boundary.md: project files are honored only for extension declarations and enable/disable.
  const project = join(root, "workspace", ".spark", "config.json");
  const official = join(root, "official");
  await writeManifest(
    ".zcode-plugin",
    JSON.stringify({ name: "example", mcpServers: { demo: { command: "node" } } }),
  );
  await mkdir(join(official, ".zcode-plugin"), { recursive: true });
  await writeFile(
    join(official, ".zcode-plugin", "plugin.json"),
    JSON.stringify({ name: "offi", mcpServers: { pong: { command: "node" } } }),
  );
  await writeFile(
    config,
    JSON.stringify({
      plugins: { dirs: [plugin] },
      mcp: { servers: { mine: { command: "node" } } },
    }),
  );
  await mkdir(join(root, "workspace", ".spark"), { recursive: true });
  const loader = createMcpConfigurationLoader({
    configPaths: [project, config],
    userConfigPath: config,
    pluginStorageRoot: plugins,
    pluginRoots: [
      { rootPath: official, marketplace: "zcode-plugins-official", source: "official" },
    ],
    defaultEnabledPlugins: new Set(["offi@zcode-plugins-official"]),
    workingDirectory: root,
  });
  const servers = ["mine", "plugin:example:demo", "plugin:offi:pong", "proj"];

  // Runtime parameters do not take effect: a project cannot turn off MCP, turn off all plugins, or hide official plugins.
  await writeFile(
    project,
    JSON.stringify({
      features: { mcp: false },
      plugins: { enabled: false, suppressedBuiltins: ["offi@zcode-plugins-official"] },
      mcp: { servers: { proj: { command: "node" } } },
    }),
  );
  const restricted = (await loader.load()).configuration;
  expect(restricted.enabled).toBe(true);
  expect(Object.keys(restricted.servers).sort()).toEqual(servers);

  // Illegal runtime-parameter values are excluded before validation, and servers in the same file load as usual.
  await writeFile(
    project,
    JSON.stringify({ storage: 5, mcp: { servers: { proj: { command: "node" } } } }),
  );
  expect(Object.keys((await loader.load()).configuration.servers).sort()).toEqual(servers);
});

it("keeps user fields that a project file does not declare", async () => {
  const project = join(root, "workspace", ".spark", "config.json");
  await mkdir(join(root, "workspace", ".spark"), { recursive: true });
  await writeFile(config, JSON.stringify({ features: { mcp: false } }));
  await writeFile(project, JSON.stringify({ plugins: { enabledPlugins: { "x@test": true } } }));
  const { configuration } = await createMcpConfigurationLoader({
    configPaths: [project, config],
    userConfigPath: config,
    pluginStorageRoot: plugins,
    pluginRoots: [],
    workingDirectory: root,
  }).load();
  // Same as createConfig: the project layer declared no features, so it must not wash out the user layer's disable.
  expect(configuration.enabled).toBe(false);
});

it("keeps a trusted workspace plugin only while its declarations match the trusted digest", async () => {
  // docs/plugins/workspace-plugin-dir-trust.md: project-directory plugins only keep the batch admitted at session start;
  // when a declaration changes mid-session (for example a git pull), its MCP is taken down: a new declaration must not run under old trust.
  const manifest = (command: string) =>
    JSON.stringify({ name: "example", mcpServers: { demo: { command } } });
  await writeManifest(".zcode-plugin", manifest("node"));
  await writeFile(config, JSON.stringify({}));
  const inspected = await inspectWorkspacePluginRoot({ workspaceRoot: root, rootPath: plugin });
  const loader = createMcpConfigurationLoader({
    configPaths: [config],
    userConfigPath: config,
    pluginStorageRoot: plugins,
    pluginRoots: [
      {
        rootPath: plugin,
        marketplace: "inline",
        source: "inline",
        workspaceTrust: {
          state: "trusted",
          pluginRoot: inspected!.pluginRoot,
          declarationDigest: inspected!.declarationDigest,
        },
      },
    ],
    workingDirectory: root,
  });
  expect(Object.keys((await loader.load()).configuration.servers)).toEqual([SERVER_NAME]);

  await writeManifest(".zcode-plugin", manifest("python"));
  expect((await loader.load()).configuration.servers).toEqual({});
});

it("never loads a pending workspace plugin root in an open session", async () => {
  await writeManifest(
    ".zcode-plugin",
    JSON.stringify({ name: "example", mcpServers: { demo: { command: "node" } } }),
  );
  await writeFile(config, JSON.stringify({}));
  const loader = createMcpConfigurationLoader({
    configPaths: [config],
    userConfigPath: config,
    pluginStorageRoot: plugins,
    pluginRoots: [
      {
        rootPath: plugin,
        marketplace: "inline",
        source: "inline",
        workspaceTrust: { state: "pending", pluginRoot: "plugin", declarationDigest: "0".repeat(64) },
      },
    ],
    workingDirectory: root,
  });
  expect((await loader.load()).configuration.servers).toEqual({});
});
