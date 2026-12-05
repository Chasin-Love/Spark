import { existsSync } from "node:fs";
import { readFile } from "node:fs/promises";
import { dirname, join, resolve } from "node:path";
import {
  SPARK_OFFICIAL_PLUGIN_MARKETPLACE,
  SPARK_PLUGIN_HOST_COMMAND,
  type McpServerConfig,
} from "@spark/contracts";
import { SPARK_PLUGIN_ID_ENV_KEY } from "@spark/shared";
import {
  createOfficialPluginCacheRetryBudget,
  type OfficialPluginCacheRetryBudget,
  writeTextFileAtomicallyWithRetry,
} from "./official-plugin-cache-fs.js";

type SeaModule = typeof import("node:sea");

const MCP_SERVER_RELATIVE_PATH = ["dist", "mcp", "server.js"] as const;

export function createBundledMcpRuntimeConfig(input: {
  cwd: string;
  env?: Record<string, string>;
  relativeServerPath?: readonly string[];
  rootPath: string;
  timeoutMs?: number;
}): McpServerConfig | undefined {
  const hostPrefixArgs = officialPluginHostPrefixArgs();
  if (!hostPrefixArgs) return undefined;
  return {
    args: [
      ...hostPrefixArgs,
      join(input.rootPath, ...(input.relativeServerPath ?? MCP_SERVER_RELATIVE_PATH)),
    ],
    command: process.execPath,
    cwd: input.cwd,
    env: {
      ...input.env,
      // In the desktop packaged state process.execPath is Spark Helper; missing the Node mode would misroute into Electron main.
      ELECTRON_RUN_AS_NODE: "1",
    },
    timeoutMs: input.timeoutMs,
    type: "stdio",
  };
}

interface OfficialRuntimeManifestInput {
  sourceManifestContents?: string;
  pluginName: string;
  retryBudget?: OfficialPluginCacheRetryBudget;
  rootPath: string;
}

export async function writeOfficialPluginRuntimeManifest(
  input: OfficialRuntimeManifestInput,
): Promise<void> {
  // LEGACY COMPAT: cache roots seeded before the marker rename still carry the old directory.
  const manifestPath = [".spark-plugin", ".zcode-plugin"]
    .map((marker) => join(input.rootPath, marker, "plugin.json"))
    .find((candidate) => existsSync(candidate)) ?? join(input.rootPath, ".spark-plugin", "plugin.json");
  const currentContents = await readFile(manifestPath, "utf8");
  // The entry in the cache may already have been overwritten by an old client; it must be regenerated from the built-in original manifest.
  const manifest = JSON.parse(input.sourceManifestContents ?? currentContents) as Record<
    string,
    unknown
  >;
  // skill-only / command-only official plugins carry no mcpServers and skip the rewrite outright.
  // Previously an unthinking asRecord(manifest.mcpServers) here would throw on undefined,
  // blocking the whole seed flow and taking listSparkSkills down with it (no plugin skills could be pulled).
  if (manifest.mcpServers === undefined) return;
  const mcpServers = asRecord(manifest.mcpServers);
  const hostPrefixArgs = officialPluginHostPrefixArgs();
  if (!hostPrefixArgs) return;

  // Keep the generic rewrite for other historical official-plugin MCPs; zcode-cua is currently skill/SDK-only,
  // never enters this branch, and never gets a standalone CUA MCP server generated.
  for (const [serverKey, serverRaw] of Object.entries(mcpServers)) {
    const mcpServer = asRecord(serverRaw);
    // HTTP/SSE plugins have no local entry; validating them as stdio would have image-search block the whole session initialization.
    if (mcpServer.type !== undefined && mcpServer.type !== "stdio") continue;
    const mcpServerEnv = isRecord(mcpServer.env) ? mcpServer.env : {};
    const serverArgs =
      input.sourceManifestContents === undefined
        ? [join(input.rootPath, ...MCP_SERVER_RELATIVE_PATH)]
        : mcpServer.args;
    if (
      !Array.isArray(serverArgs) ||
      !serverArgs.every((arg): arg is string => typeof arg === "string") ||
      serverArgs.length === 0
    ) {
      throw new Error("Official plugin manifest has invalid MCP server args.");
    }
    mcpServer.command = process.execPath;
    // The document plugins use dist/server.mjs; uniformly overwriting with dist/mcp/server.js would break startup.
    mcpServer.args = [
      ...hostPrefixArgs,
      ...serverArgs.map((arg) => arg.replaceAll("${SPARK_PLUGIN_ROOT}", input.rootPath)),
    ];
    mcpServer.env = {
      ...mcpServerEnv,
      // In the desktop packaged state process.execPath is Spark Helper.
      // An official-plugin MCP server missing the Node-mode env would misroute into Electron main, triggering desktop side effects like deep-link registration.
      ELECTRON_RUN_AS_NODE: "1",
      // Authoritatively write the plugin identity (pluginName@marketplace, from the local plugin registry; manifest/user env cannot override it).
      // Other official plugins still carry the unforgeable plugin identity; CUA broker credentials are injected by the shared
      // node_repl trusted config, no longer written into a standalone server.
      [SPARK_PLUGIN_ID_ENV_KEY]: `${input.pluginName}@${SPARK_OFFICIAL_PLUGIN_MARKETPLACE}`,
    };
    mcpServers[serverKey] = mcpServer;
  }
  manifest.mcpServers = mcpServers;

  const nextContents = `${JSON.stringify(manifest, null, 2)}\n`;
  // Unconditionally renaming an identical plugin.json at startup would amplify the transient file occupation of the Windows antivirus/indexer.
  // Byte-identical content leaves the file untouched; a real update still keeps the atomic failure semantics.
  if (nextContents === currentContents) return;
  await writeTextFileAtomicallyWithRetry(
    manifestPath,
    nextContents,
    input.retryBudget ?? createOfficialPluginCacheRetryBudget(),
  );
}

export function officialPluginHostPrefixArgs(): string[] | undefined {
  if (isSeaRuntime()) return [SPARK_PLUGIN_HOST_COMMAND];

  const entrypoint = process.argv[1];
  if (!entrypoint) return undefined;

  return [...process.execArgv, resolve(entrypoint), SPARK_PLUGIN_HOST_COMMAND];
}

function isSeaRuntime(): boolean {
  const getBuiltinModule = process.getBuiltinModule as ((id: "node:sea") => SeaModule) | undefined;
  try {
    return getBuiltinModule?.("node:sea").isSea() === true;
  } catch {
    return false;
  }
}

function asRecord(value: unknown): Record<string, unknown> {
  if (isRecord(value)) {
    return value as Record<string, unknown>;
  }
  throw new Error("Official plugin manifest has invalid mcpServers.");
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

/** The built-in skill pack (bundled-skills.ts) locates along the same set of candidate directories, so the two kinds of built-in assets come and go together under every run layout. */
export function candidateBaseDirs(): string[] {
  // Reason for the fix: the Electron app-server runs from resources/glm/spark.cjs, and the official-plugin assets are staged
  // with the desktop package into sibling packages/*-plugin. The candidate directories must look at the entry-file directory first, avoiding a production-state fallback to
  // the monorepo-only __dirname lookup assumption.
  return [...bundleBaseDirs(), process.cwd()];
}

/** The entry-file directory and the bundle own directory, excluding cwd: a bundled runtime asset (like npm) must not be replaced by a same-named directory in the workspace. */
export function bundleBaseDirs(): string[] {
  return [entrypointDir(), runtimeDir()].filter((dir): dir is string => typeof dir === "string");
}

function runtimeDir(): string | undefined {
  return typeof __dirname === "string" ? __dirname : undefined;
}

function entrypointDir(): string | undefined {
  return process.argv[1] ? dirname(process.argv[1]) : undefined;
}
