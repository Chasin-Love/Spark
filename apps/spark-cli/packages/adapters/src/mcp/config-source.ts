import { createHash } from "node:crypto";
import { dirname } from "node:path";
import type {
  Logger,
  McpConfigurationSnapshot,
  McpConfigurationSource,
  McpServerConfig,
} from "@spark/contracts";
import { mcpConfigKey } from "@spark/contracts";
import {
  createMcpConfigurationLoader,
  type McpConfigurationLoaderOptions,
} from "./config-loader.js";
import {
  createRefcountedRegistry,
  createWatchedEntry,
  WATCHED_SOURCE_DEBOUNCE_MS,
  type WatchedEntry,
} from "../watch/watched-source.js";

/** One save often produces multiple raw / all events; trailing debounce merges them into one disk read.*/
export const MCP_CONFIG_EVENT_DEBOUNCE_MS = WATCHED_SOURCE_DEBOUNCE_MS;

export interface McpConfigurationSourceOptions extends McpConfigurationLoaderOptions {
  /** Each session's own reshaping (built-in server, computerUse, explicit enabled, broker); must be copied before modification.*/
  prepare?(
    servers: Record<string, McpServerConfig>,
    pluginServers: Record<string, McpServerConfig>,
    enabled: boolean,
  ): McpConfigurationSnapshot;
}

export interface McpConfigSourceRegistry {
  /** Sessions with identical inputs in the same process share one set of watchers and read results; each returns a view that can be released idempotently.*/
  acquire(options: McpConfigurationSourceOptions): Promise<McpConfigurationSource>;
  /** All entries are force-closed on process exit; a late view release after that does nothing.*/
  close(): void;
}

type LoadedConfiguration = Awaited<
  ReturnType<ReturnType<typeof createMcpConfigurationLoader>["load"]>
>;

type SharedConfigEntry = WatchedEntry<LoadedConfiguration>;

/** A single caller's config source (TUI, headless, tests): a private registry; releasing a view closes all its resources.*/
export async function createDynamicMcpConfigSource(
  options: McpConfigurationSourceOptions,
): Promise<McpConfigurationSource> {
  return createMcpConfigSourceRegistry().acquire(options);
}

/**
 * Keys and loader inputs come from the same options, so coverage matches. The Set is first turned into an ordered array: handed over directly,
 * mcpConfigKey would always be "{}". Only the official root directory is used by the loader. Env values are kept as hashes only.
 */
function sourceKey(options: McpConfigurationLoaderOptions): string {
  const byKey = ([left]: [string, unknown], [right]: [string, unknown]) =>
    left < right ? -1 : left > right ? 1 : 0;
  return createHash("sha256")
    .update(
      JSON.stringify([
        options.configPaths,
        options.userConfigPath ?? null,
        Object.entries(options.fallbackPaths ?? {}).toSorted(byKey),
        options.pluginStorageRoot,
        // Fix reason: plugins in trusted project directories are also loader inputs. When the key held only the official root, sessions created before and after
        // trusting shared the same source, so new sessions after trusting still got no plugin MCP or skills (confirmed by WPL-014 runtime logs).
        options.pluginRoots
          .filter((root) => root.source === "official" || root.workspaceTrust?.state === "trusted")
          .map((root) => [
            root.rootPath,
            root.marketplace,
            root.workspaceTrust?.state === "trusted" ? root.workspaceTrust.declarationDigest : null,
          ]),
        mcpConfigKey(options.explicitServers),
        options.workingDirectory,
        Object.entries(options.env ?? process.env).toSorted(byKey),
        [...(options.defaultEnabledPlugins ?? [])].toSorted(),
      ]),
    )
    .digest("hex");
}

export function createMcpConfigSourceRegistry(
  registryOptions: { logger?: Logger } = {},
): McpConfigSourceRegistry {
  return createRefcountedRegistry<
    McpConfigurationSourceOptions,
    SharedConfigEntry,
    McpConfigurationSource
  >({
    label: "MCP configuration source",
    key: ({ prepare: _prepare, ...loaderOptions }) => sourceKey(loaderOptions),
    // Fix reason: an entry outlives the session that created it; carrying the prepare closure would keep that session's app scope from being reclaimed.
    create: ({ prepare: _prepare, ...loaderOptions }) =>
      createSharedConfigEntry({
        ...loaderOptions,
        logger: registryOptions.logger ?? loaderOptions.logger,
      }),
    view: (entry, options, release) =>
      createConfigView(entry, options.prepare, release, options.logger),
  });
}

function createConfigView(
  entry: SharedConfigEntry,
  prepare: McpConfigurationSourceOptions["prepare"],
  release: () => void,
  logger: Logger | undefined,
): McpConfigurationSource {
  const snapshot = () => {
    const loaded = entry.current();
    return prepare
      ? prepare(loaded.configuration.servers, loaded.pluginServers, loaded.configuration.enabled)
      : loaded.configuration;
  };
  let current = snapshot();
  let currentKey = mcpConfigKey(current);
  let closed = false;
  const listeners = new Set<() => void>();
  // Entries notify on every adoption; views with unchanged content do not notify sessions, avoiding redundant reconciles.
  const unlisten = entry.listen(() => {
    const next = snapshot();
    const nextKey = mcpConfigKey(next);
    if (nextKey === currentKey) return;
    logger?.debug("MCP configuration snapshot published", {
      serverNames: Object.keys(next.servers),
    });
    current = next;
    currentKey = nextKey;
    // Iterate over a copy: a callback unsubscribing must not skip the remaining subscribers.
    for (const listener of Array.from(listeners)) listener();
  });
  return {
    getSnapshot: () => current,
    subscribe(listener) {
      if (closed) return () => {};
      listeners.add(listener);
      return () => {
        listeners.delete(listener);
      };
    },
    close() {
      // One app shutdown goes through beginShutdown multiple times; release the reference only once.
      if (closed) return;
      closed = true;
      listeners.clear();
      unlisten();
      release();
    },
  };
}

/** First load and later file events call the same loader; the watcher never parses or merges config.*/
function createSharedConfigEntry(
  options: McpConfigurationLoaderOptions,
): Promise<SharedConfigEntry> {
  const loader = createMcpConfigurationLoader(options);
  return createWatchedEntry({
    load: () => loader.load(),
    // Missing directories only search upward for anchors within these roots.
    bounds: [
      options.workingDirectory,
      dirname(options.pluginStorageRoot),
      ...(options.userConfigPath ? [dirname(options.userConfigPath)] : []),
    ],
    label: "MCP configuration",
    logger: options.logger,
  });
}
