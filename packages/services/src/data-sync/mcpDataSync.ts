import { createHash } from "node:crypto";
import { dirname } from "node:path";
import type {
  DataSyncImportItem,
  DataSyncImportResult,
  DataSyncImportResultItem,
  McpDataSyncPayload,
  McpServerConfig,
} from "@spark/shared";
import { updateJsonObjectFile } from "#src/fs/atomicFileUtils.js";
import {
  cloneMcpConfig,
  collectEffectiveUserMcpRecords,
  getUserZcodeMcpConfigPath,
  normalizeMcpNameKey,
  readServerEnabled,
  readZcodeServerMap,
  resolveUserHomeDir,
  rewriteFilesystemMcpConfig,
  setServerEnabled,
  writeZcodeServerMap,
  type McpPathRewrite,
  type UserMcpRecord,
} from "#src/mcp-sync/mcpSyncService.js";
import { checkRemoteSyncDirectoryWriteAccess } from "#src/remote-sync/remoteSyncWriteAccess.js";
import type { IDataSyncCategoryService } from "./contract.js";
import { errorMessage, stableStringify } from "./syncUtils.js";

/** Enabled-state fields excluded from comparison (including the legacy enable). */
const ENABLED_STATE_KEYS = new Set(["enabled", "enable"]);
const COMPAT_CONFIG_ERROR =
  "target uses the ~/.agents/mcp.json compatibility config; pushing would disable it";

interface ResolvedUserMcp {
  byKey: Map<string, UserMcpRecord>;
  /** There is no server at all in `.spark`, and what actually takes effect is `~/.agents/mcp.json`. */
  usesCompatConfig: boolean;
}

/** Aligned by lowercase server name; on the same key keep the first. */
async function resolveUserMcp(): Promise<ResolvedUserMcp> {
  const records = await collectEffectiveUserMcpRecords();
  const byKey = new Map<string, UserMcpRecord>();
  for (const record of records) {
    const key = normalizeMcpNameKey(record.name);
    if (!byKey.has(key)) byKey.set(key, record);
  }
  return { byKey, usesCompatConfig: records[0]?.source === "agents" };
}

/** Hash of the normalized JSON (keys sorted, enabled state excluded). */
function hashMcpConfig(config: unknown): string {
  const comparable =
    config && typeof config === "object" && !Array.isArray(config)
      ? Object.fromEntries(Object.entries(config).filter(([key]) => !ENABLED_STATE_KEYS.has(key)))
      : config;
  return createHash("sha256").update(stableStringify(comparable)).digest("hex");
}

/**
 * Applies one import on the server map obtained by re-reading before write. Changes only that server:
 * creating carries the source's enabled state and keeps the original-case name; overwrite keeps the name and enabled state already on the target side.
 */
function applyImportItem(
  servers: Record<string, Record<string, unknown>>,
  item: DataSyncImportItem,
  payloadItem: McpDataSyncPayload["items"][number] | undefined,
  paths: McpPathRewrite,
): DataSyncImportResultItem {
  const failed = (error: string) => ({ key: item.key, status: "failed" as const, error });
  if (!payloadItem) return failed("mcp server is missing from the sync payload");
  if (normalizeMcpNameKey(payloadItem.name) !== item.key) {
    return failed("mcp server name does not match the sync key");
  }
  const existingName = Object.keys(servers).find((name) => normalizeMcpNameKey(name) === item.key);
  const config = rewriteFilesystemMcpConfig(
    payloadItem.name,
    cloneMcpConfig(payloadItem.config),
    paths,
  );
  if (item.mode === "createOnly") {
    // A server with the same name appeared on the target side after the list loaded: do not write, and hint to refresh and retry.
    if (existingName !== undefined) return { key: item.key, status: "conflict" };
    servers[payloadItem.name] = setServerEnabled(config, payloadItem.enabled) as Record<
      string,
      unknown
    >;
    return { key: item.key, status: "created" };
  }
  if (existingName === undefined) return { key: item.key, status: "conflict" };
  const existing = servers[existingName]!;
  if (!item.expectedTargetHash || hashMcpConfig(existing) !== item.expectedTargetHash) {
    return { key: item.key, status: "conflict" };
  }
  servers[existingName] = setServerEnabled(config, readServerEnabled(existing)) as Record<
    string,
    unknown
  >;
  return { key: item.key, status: "updated" };
}

/** Data sync methods of the MCP category, composed into the mcp-sync channel by createMcpSyncService (the same implementation on both sides). */
export function createMcpDataSyncMethods(): IDataSyncCategoryService<McpDataSyncPayload> {
  return {
    async listSyncItems() {
      const { byKey, usesCompatConfig } = await resolveUserMcp();
      return {
        // The hash is not returned in list: the source side must rewrite by the target side's home before comparing, see getSyncContentHashes.
        items: [...byKey].map(([key, record]) => ({
          key,
          name: record.name,
          enabled: record.enabled,
        })),
        homeDir: resolveUserHomeDir(),
        ...(usesCompatConfig ? { importBlockedReason: "target-compat-config" as const } : {}),
      };
    },

    async getSyncContentHashes(params) {
      const { byKey } = await resolveUserMcp();
      const sourceHomeDir = resolveUserHomeDir();
      const hashes: Record<string, string> = {};
      for (const key of params.keys) {
        const record = byKey.get(key);
        if (!record) continue;
        // Source side: first rewrite the config to target-side paths and then compute, so a filesystem-type MCP is not judged inconsistent because the home differs.
        const config: McpServerConfig = params.targetHomeDir
          ? rewriteFilesystemMcpConfig(record.name, cloneMcpConfig(record.config), {
              sourceHomeDir,
              targetHomeDir: params.targetHomeDir,
              sourceWorkspacePath: params.workspace?.sourceWorkspacePath,
              targetWorkspacePath: params.workspace?.targetWorkspacePath,
            })
          : record.config;
        hashes[key] = hashMcpConfig(config);
      }
      return { hashes };
    },

    async checkSyncWriteAccess() {
      return await checkRemoteSyncDirectoryWriteAccess(dirname(getUserZcodeMcpConfigPath()));
    },

    async exportSyncItems(params) {
      const { byKey } = await resolveUserMcp();
      return {
        sourceHomeDir: resolveUserHomeDir(),
        // Passed only by entry points that carry project context; the workspace rewrite is done only when the target side has both.
        ...(params.workspace
          ? {
              sourceWorkspacePath: params.workspace.sourceWorkspacePath,
              targetWorkspacePath: params.workspace.targetWorkspacePath,
            }
          : {}),
        items: params.keys.map((key) => {
          const record = byKey.get(key);
          if (!record) throw new Error(`mcp sync item not found: ${key}`);
          return {
            key,
            name: record.name,
            config: cloneMcpConfig(record.config),
            enabled: record.enabled,
          };
        }),
      };
    },

    async importSyncItems(params): Promise<DataSyncImportResult> {
      const failAll = (error: string): DataSyncImportResult => ({
        results: params.items.map((item) => ({ key: item.key, status: "failed", error })),
      });
      try {
        // When the remote uses only the ~/.agents compatible config, writing .spark would invalidate it as a whole: reject the whole category.
        if ((await resolveUserMcp()).usesCompatConfig) return failAll(COMPAT_CONFIG_ERROR);
        const payloadByKey = new Map(params.payload.items.map((item) => [item.key, item]));
        const paths: McpPathRewrite = {
          sourceHomeDir: params.payload.sourceHomeDir,
          sourceWorkspacePath: params.payload.sourceWorkspacePath,
          targetHomeDir: resolveUserHomeDir(),
          targetWorkspacePath: params.payload.targetWorkspacePath,
        };
        let results: DataSyncImportResultItem[] = [];
        // Re-read before write -> change only the selected server -> atomic replace (0600); when the file is corrupted, throw and do not write.
        await updateJsonObjectFile(getUserZcodeMcpConfigPath(), (config) => {
          const servers = { ...readZcodeServerMap(config) };
          results = params.items.map((item) =>
            applyImportItem(servers, item, payloadByKey.get(item.key), paths),
          );
          const changed = results.some(
            (result) => result.status === "created" || result.status === "updated",
          );
          return changed ? writeZcodeServerMap(config, servers) : config;
        });
        return { results };
      } catch (error) {
        return failAll(errorMessage(error));
      }
    },
  };
}
