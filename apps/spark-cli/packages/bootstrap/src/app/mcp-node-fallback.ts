import { join } from "node:path";
import type { Logger } from "@spark/contracts";
import { createMcpNodeFallbackProvider, type McpNodeFallbackProvider } from "@spark/adapters/mcp";
import { bundleBaseDirs } from "./bundled-plugins.js";

/** Where the bundled npm sits relative to spark.cjs; the same convention as the desktop prepare:agent-bundle staging directory. */
const BUNDLED_NPM_RELATIVE_SEGMENTS = ["node-runtime", "npm"] as const;

export interface McpNodeFallbackRuntime {
  /** The entry-file directory, the bundle own directory (in priority order). */
  baseDirs: readonly string[];
  /** `process.versions.electron`; undefined means the agent is not running on Electron Node. */
  electronVersion: string | undefined;
  execPath: string;
}

export interface ResolveMcpNodeFallbackProviderOptions {
  cliStorageRoot: string;
  logger?: Logger;
  /** Test-injected; by default read the current process. */
  runtime?: McpNodeFallbackRuntime;
}

/**
 * Offer the fallback only when the agent itself runs on Electron Node (the desktop): a pure Node CLI, SEA, and the remote
 * do not need it, and the remote follows prependRunningNodeDirectory. Spec in docs/design/v2/mcp-node-fallback.md.
 */
export function resolveMcpNodeFallbackProvider(
  options: ResolveMcpNodeFallbackProviderOptions,
): McpNodeFallbackProvider | undefined {
  const runtime = options.runtime ?? currentRuntime();
  if (!runtime.electronVersion) return undefined;
  return createMcpNodeFallbackProvider({
    execPath: runtime.execPath,
    logger: options.logger,
    npmRootCandidates: bundledNpmRootCandidates(runtime.baseDirs),
    storageRoot: options.cliStorageRoot,
  });
}

export function bundledNpmRootCandidates(baseDirs: readonly string[]): string[] {
  return [...new Set(baseDirs.map((dir) => join(dir, ...BUNDLED_NPM_RELATIVE_SEGMENTS)))];
}

function currentRuntime(): McpNodeFallbackRuntime {
  return {
    baseDirs: bundleBaseDirs(),
    electronVersion: process.versions.electron,
    execPath: process.execPath,
  };
}
