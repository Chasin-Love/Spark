import { mkdir, stat } from "node:fs/promises";
import { join, normalize } from "node:path";
import type {
  Logger,
  McpConfigurationSnapshot,
  McpServerConfig,
  PluginMetadata,
  PluginDiagnostic,
} from "@spark/contracts";
import { DefaultRuntimeConfig } from "@spark/contracts";
import {
  readPluginSecretsFile,
  resolvePluginSecretOverrides,
  resolvePluginSecretsPath,
} from "../config/plugin-secrets.adapter.js";
import type { PluginOptionLayer } from "../config/config-factory.js";
import { parseConfigFileToRuntimePatchWithDiagnostics } from "../config/schema.js";
import {
  normalizeMcpServersShape,
  pluginMcpSources,
  resolvePluginMcpServers,
} from "../plugins/mcp.js";
import { sanitizePluginId } from "../plugins/helpers.js";
import {
  createLiveFileReader,
  readEnabledPlugins,
  readLiveConfig,
  type LivePluginCandidate,
} from "../plugins/live-inventory.js";
import { normalizeProjectMcpServer } from "../config/project-config.adapter.js";

export interface McpConfigurationLoaderOptions {
  configPaths: string[];
  userConfigPath?: string;
  fallbackPaths?: Record<string, string>;
  pluginStorageRoot: string;
  pluginRoots: LivePluginCandidate[];
  explicitServers?: Record<string, McpServerConfig>;
  workingDirectory: string;
  env?: Record<string, string | undefined>;
  defaultEnabledPlugins?: ReadonlySet<string>;
  logger?: Logger;
}

type StablePlugins = Map<string, { id: string; servers: Record<string, McpServerConfig> }>;

export function createMcpConfigurationLoader(options: McpConfigurationLoaderOptions) {
  // The shared reader holds the file-reading fallback base and warn dedup; they commit only when the result is adopted.
  const reader = createLiveFileReader({
    label: "MCP configuration",
    logger: options.logger,
  });
  // The stable execution config is kept only across an atomic install's uncommitted window; parse failures, disabling, and uninstall never fall back.
  let stablePlugins: StablePlugins = new Map();

  async function load() {
    const pass = reader.begin();
    const { json, warnings } = pass;
    const { files, merged } = await readLiveConfig(pass, options);
    // The on-disk config is recomputed from its sources every time; an old merged result must not be the base, or a deleted server would resurrect.
    let servers: Record<string, McpServerConfig> = {};
    // Fix reason: project config once entered the loader as-is, so a project's plugins.dirs could register and start untrusted plugin MCPs.
    // Project files and startup config share the whitelist and normalizeProjectConfig, dropping Hook declarations and plugins.dirs.
    for (const { path, user, base, patch } of files) {
      let configured = patch.mcp?.servers;
      const fallback = options.fallbackPaths?.[path];
      if (!Object.keys(configured ?? {}).length && fallback) {
        const legacy = await json(fallback, (value) => {
          const result = parseConfigFileToRuntimePatchWithDiagnostics({
            mcp: { servers: value.mcpServers ?? {} },
          });
          if (result.diagnostics.some((item) => item.severity === "error"))
            throw new Error("Invalid legacy MCP configuration");
        });
        configured = parseConfigFileToRuntimePatchWithDiagnostics({
          mcp: { servers: legacy?.mcpServers ?? {} },
        }).config.mcp?.servers;
      }
      // Fix reason: on-disk servers used to carry no source, so the workspace guard had to infer it. The fallback file's reading rules differ from
      // the guard's declaration rules, and when inference failed it allowed the config through, executing commands in an untrusted workspace.
      // Sources are marked by the file that declares them: a project file and its fallback are workspace, a user config and its fallback are user.
      for (const [name, server] of Object.entries(configured ?? {})) {
        servers[name] = user
          ? { ...server, source: { kind: "user" } }
          : { ...normalizeProjectMcpServer(server, base), source: { kind: "workspace" } };
      }
    }
    const enabled = merged.features?.mcp ?? DefaultRuntimeConfig.features.mcp;
    const plugins = { ...DefaultRuntimeConfig.plugins, ...merged.plugins };
    // Private options used to stack only onto the startup view and were lost when the dynamic loader reread. Both paths share the rules, and save and clear are watched.
    const secretsPath = resolvePluginSecretsPath(options.pluginStorageRoot);
    pass.files.add(secretsPath);
    const secrets = await readPluginSecretsFile(secretsPath);
    if (secrets.status === "unreadable") {
      warnings.push([
        "Plugin private options file is unreadable",
        { path: secretsPath, reason: secrets.reason },
      ]);
    }
    const layers: PluginOptionLayer[] = [
      ...files.filter((file) => file.user),
      ...files.filter((file) => !file.user && file.loaded),
    ].map(({ user, path, base, patch }) => ({
      scope: user ? "user" : "workspace",
      path,
      ...(user ? {} : { workspaceRoot: base }),
      options: patch.plugins?.options ?? {},
    }));
    plugins.options = { ...plugins.options };
    for (const { pluginId, key, value } of resolvePluginSecretOverrides(layers, secrets.file)) {
      plugins.options[pluginId] = { ...plugins.options[pluginId], [key]: value };
    }
    const pluginServers: Record<string, McpServerConfig> = {};
    const nextStablePlugins: StablePlugins = new Map();
    for (const { candidate, loaded, stable, watched } of await readEnabledPlugins(pass, {
      plugins,
      pluginStorageRoot: options.pluginStorageRoot,
      pluginRoots: options.pluginRoots,
      defaultEnabledPlugins: options.defaultEnabledPlugins,
    })) {
      if (!stable) {
        const previous = stablePlugins.get(candidate.rootPath);
        if (previous?.id === loaded.id) {
          nextStablePlugins.set(candidate.rootPath, previous);
          Object.assign(pluginServers, previous.servers);
        }
        continue;
      }
      try {
        const diagnostics: PluginDiagnostic[] = [];
        const context = { loaded, diagnostics };
        const definitions = Object.assign(
          {},
          ...(await Promise.all(
            pluginMcpSources(context).map(async (source) => {
              if (typeof source !== "string") return source;
              const value = await json(source, undefined, watched);
              return value === undefined ? {} : normalizeMcpServersShape(value, context);
            }),
          )),
        );
        const dataPath = join(options.pluginStorageRoot, "data", sanitizePluginId(loaded.id));
        const resolved = resolvePluginMcpServers({
          allowedEnvNames: plugins.allowedEnvNames,
          loaded,
          definitions,
          diagnostics,
          dataPath,
          env: options.env ?? process.env,
          options: plugins.options[loaded.id] ?? {},
          workingDirectory: options.workingDirectory,
        });
        // First hot-enable does not go through full plugin startup; the cwd is prepared before publishing, and a failure only withdraws the current plugin.
        // These servers are not started and no directories are created while MCP is shut down.
        if (enabled && Object.keys(resolved).length > 0) await mkdir(dataPath, { recursive: true });
        for (const diagnostic of diagnostics)
          warnings.push(["Plugin MCP configuration diagnostic", { ...diagnostic }]);
        nextStablePlugins.set(candidate.rootPath, { id: loaded.id, servers: resolved });
        Object.assign(pluginServers, resolved);
      } catch (error) {
        // Plugin-level errors like variable declarations do not belong to a single server and must not block additions and removals from other config sources.
        warnings.push([
          "Plugin MCP preparation failed",
          { pluginId: loaded.id, error: String(error) },
        ]);
      }
    }
    servers = { ...pluginServers, ...(options.explicitServers ?? servers) };
    const filesystem = servers.filesystem;
    // Config reload happens in the real execution environment; only the current workspace is filled in, and the directory grants from first creation must not be lost.
    if (
      !options.explicitServers &&
      filesystem?.type === "stdio" &&
      filesystem.args?.some((arg) => arg.includes("@modelcontextprotocol/server-filesystem")) &&
      (
        await stat(options.workingDirectory).catch((error: NodeJS.ErrnoException) => {
          // A failing optional directory read only skips the append. Before the fix, a non-ENOENT error failed the whole load and the config could not be published.
          if (error.code !== "ENOENT" && error.code !== "ENOTDIR")
            warnings.push([
              "MCP filesystem workspace unavailable",
              { path: options.workingDirectory, error: String(error) },
            ]);
          return undefined;
        })
      )?.isDirectory()
    ) {
      const key = (value: string) => {
        const path = normalize(value.trim()).replace(/[\\/]+$/, "");
        return process.platform === "win32" ? path.toLowerCase() : path;
      };
      if (!filesystem.args.some((arg) => key(arg) === key(options.workingDirectory))) {
        servers.filesystem = {
          ...filesystem,
          args: [...filesystem.args, options.workingDirectory],
        };
      }
    }
    // Returns the unshaped result: the config source shared within the process hands it to each session's own prepare.
    // servers and pluginServers share the same objects; official CUA trust is judged by object identity, so callers must not deep-copy.
    return {
      configuration: { enabled, servers } satisfies McpConfigurationSnapshot,
      pluginServers,
      files: pass.files,
      /** After the caller adopts this result, commit the fallback base and the stable plugin config, and record only newly appearing load warns.*/
      commit() {
        pass.commit();
        stablePlugins = nextStablePlugins;
      },
    };
  }

  return { load };
}
