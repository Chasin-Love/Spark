import { readFile } from "node:fs/promises";
import { dirname, join } from "node:path";
import { z } from "zod";
import { loadFileConfig } from "@spark/adapters/config";
import { resolveWorkspaceHookTrustStorePath } from "@spark/adapters/storage";
import type { Logger, PluginDiagnostic } from "@spark/contracts";
import { atomicWritePrivateTextFile, withFileLock } from "@spark/shared/node";
import type { WorkspacePluginTrustTarget } from "./contract.js";
import { resolveWorkspacePluginTrustIdentity } from "./index.js";

// ============================================================
// #41d (R635, DECISIONS #41): a plugins.enabledPlugins entry tracked in the repo
// must not silently enable an installed plugin. A workspace-sourced enable only
// takes effect when a user-domain consent record (this file, keyed by trust
// identity + pluginId) exists; a cloned repo has only the config file and no
// user-domain record, so it does not take effect. When the user turns the plugin
// on for this workspace on the settings page, the consent record here is written
// together with the project config.
// ============================================================

const STORE_NAME = "workspace-plugin-enable-consent-v1.json";

const recordSchema = z
  .object({
    workspaceIdentity: z.string().min(1),
    pluginId: z.string().min(1),
    grantedAt: z.string().datetime(),
  })
  .strict();
const storeSchema = z
  .object({ schemaVersion: z.literal(1), records: z.array(recordSchema) })
  .strict();
type ConsentRecord = z.infer<typeof recordSchema>;

async function resolveConsentStorePath(userConfigPath: string | undefined): Promise<string> {
  return join(
    dirname(await resolveWorkspaceHookTrustStorePath({ userConfigPath })),
    STORE_NAME,
  );
}

async function readRecords(path: string): Promise<ConsentRecord[]> {
  let text: string;
  try {
    text = await readFile(path, "utf8");
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return [];
    throw error;
  }
  return storeSchema.parse(JSON.parse(text)).records;
}

/**
 * The set of pluginIds this workspace has consented to. Returns undefined when the
 * store is unreadable or corrupt: callers treat that as "no consent" (fail closed)
 * and only log a warn.
 */
export async function listWorkspacePluginEnableConsents(
  input: WorkspacePluginTrustTarget & { userConfigPath?: string },
): Promise<Set<string> | undefined> {
  try {
    const identity = await resolveWorkspacePluginTrustIdentity(input);
    const records = await readRecords(await resolveConsentStorePath(input.userConfigPath));
    return new Set(
      records
        .filter((record) => record.workspaceIdentity === identity)
        .map((record) => record.pluginId),
    );
  } catch {
    return undefined;
  }
}

/**
 * Write or revoke one enable consent. Idempotent: only the newest record is kept
 * per (workspace, pluginId); revoking deletes all records for that key. Only
 * affects sessions created afterwards.
 */
export async function setWorkspacePluginEnableConsent(
  input: WorkspacePluginTrustTarget & {
    pluginId: string;
    consented: boolean;
    userConfigPath?: string;
  },
): Promise<{ accepted: boolean }> {
  let identity: string;
  let path: string;
  try {
    identity = await resolveWorkspacePluginTrustIdentity(input);
    path = await resolveConsentStorePath(input.userConfigPath);
  } catch {
    return { accepted: false };
  }
  return withFileLock(path, async () => {
    let records: ConsentRecord[];
    try {
      records = await readRecords(path);
    } catch {
      // A corrupt store must not be overwritten down to just this one record; keep
      // the original file so the user or support can investigate.
      return { accepted: false };
    }
    const next = records.filter(
      (record) => record.workspaceIdentity !== identity || record.pluginId !== input.pluginId,
    );
    if (input.consented)
      next.push({
        workspaceIdentity: identity,
        pluginId: input.pluginId,
        grantedAt: new Date().toISOString(),
      });
    await atomicWritePrivateTextFile(path, JSON.stringify({ schemaVersion: 1, records: next }));
    return { accepted: true };
  });
}

/**
 * Discovery admission (async entry): reads the user-level enable set and this
 * workspace's consent records, then applies filterWorkspacePluginEnables. An
 * unreadable user config is treated as "no explicit user-level enable" (fail
 * closed); an unreadable consent store is likewise treated as "no consent",
 * logging only a warn.
 */
export async function gateWorkspacePluginEnables(
  input: WorkspacePluginTrustTarget & {
    enabledPlugins: Record<string, boolean>;
    enabledScopes: Record<string, "user" | "workspace">;
    logger?: Logger;
    userConfigPath?: string;
  },
): Promise<{ enabledPlugins: Record<string, boolean>; diagnostics: PluginDiagnostic[] }> {
  let userEnabledPlugins: Record<string, boolean> = {};
  try {
    if (input.userConfigPath)
      userEnabledPlugins =
        loadFileConfig(input.userConfigPath).config.plugins?.enabledPlugins ?? {};
  } catch (error) {
    input.logger?.warn("User config unreadable while gating workspace plugin enables", {
      error: error instanceof Error ? error.message : String(error),
    });
  }
  const consents = await listWorkspacePluginEnableConsents(input);
  if (consents === undefined)
    input.logger?.warn("Workspace plugin enable-consent store unreadable; enables stay gated", {});
  return filterWorkspacePluginEnables({
    enabledPlugins: input.enabledPlugins,
    enabledScopes: input.enabledScopes,
    userEnabledPlugins,
    consents,
  });
}

/**
 * Discovery admission: removes from the enable set every plugin that is
 * workspace-sourced, has no same-name user-level enable, and has no consent
 * record, producing a diagnostic for each removed plugin. Plugins explicitly
 * enabled at the user level (user config) are not limited by this gate: that is
 * the user's own choice, and a same-name entry in the project file is just
 * redundant.
 */
export function filterWorkspacePluginEnables(input: {
  enabledPlugins: Record<string, boolean>;
  enabledScopes: Record<string, "user" | "workspace">;
  userEnabledPlugins: Record<string, boolean>;
  consents: Set<string> | undefined;
}): { enabledPlugins: Record<string, boolean>; diagnostics: PluginDiagnostic[] } {
  const consented = input.consents ?? new Set<string>();
  const blocked = Object.keys(input.enabledPlugins).filter(
    (id) =>
      input.enabledPlugins[id] === true &&
      input.enabledScopes[id] === "workspace" &&
      input.userEnabledPlugins[id] !== true &&
      !consented.has(id),
  );
  if (blocked.length === 0)
    return { enabledPlugins: input.enabledPlugins, diagnostics: [] };
  const enabledPlugins = { ...input.enabledPlugins };
  for (const id of blocked) delete enabledPlugins[id];
  return {
    enabledPlugins,
    diagnostics: blocked.map((id) => ({
      code: "plugin_enable_needs_workspace_consent" as const,
      message:
        `Plugin ${id} was enabled by this project's config and stays off: a project ` +
        `cannot enable installed plugins on its own (#41). Enable it from the plugin ` +
        `settings page for this workspace to allow it.`,
      pluginId: id,
      severity: "warning" as const,
    })),
  };
}
