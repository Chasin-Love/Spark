import { readFile } from "node:fs/promises";
import { dirname, join } from "node:path";
import { z } from "zod";
import { resolveWorkspaceHookTrustStorePath } from "@spark/adapters/storage";
import { atomicWritePrivateTextFile, withFileLock } from "@spark/shared/node";

// ============================================================
// Hook commands of third-party plugins run only after consent is given per plugin.
// The record key is pluginId plus the digest of the hook declaration at consent time: if a plugin
// update changes its hook declaration, the digest differs, the old consent stops counting and the
// user must confirm again. Hooks of the official marketplace do not go through here.
// The settings page shows the plugin's hook commands; after the user confirms, the consent is
// written to this store. It only affects sessions created afterwards.
// ============================================================

const STORE_NAME = "plugin-hook-consent-v1.json";

const recordSchema = z
  .object({
    pluginId: z.string().min(1),
    hookDigest: z.string().min(1),
    grantedAt: z.string().datetime(),
  })
  .strict();
const storeSchema = z
  .object({ schemaVersion: z.literal(1), records: z.array(recordSchema) })
  .strict();
type ConsentRecord = z.infer<typeof recordSchema>;

/** Same directory as the Hook/plugin trust store; a project configuration cannot rewrite the user store root. */
async function resolveStorePath(userConfigPath: string | undefined): Promise<string> {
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
 * All current hook consent records (pluginId to the consented declaration digest), handed to plugin
 * discovery admission. Read only.
 * When the store cannot be read or is corrupt it returns undefined: the caller treats that as "no
 * consent" (fail closed) and only logs a warning.
 */
export async function listPluginHookConsents(input: {
  userConfigPath?: string;
}): Promise<Record<string, string> | undefined> {
  try {
    const records = await readRecords(await resolveStorePath(input.userConfigPath));
    return Object.fromEntries(records.map((record) => [record.pluginId, record.hookDigest]));
  } catch {
    return undefined;
  }
}

/**
 * Writes or revokes one hook consent. Idempotent: only the newest record of a plugin is kept; revoking
 * deletes all records of that plugin. It only affects sessions created afterwards.
 */
export async function setPluginHookConsent(input: {
  pluginId: string;
  hookDigest?: string;
  consented: boolean;
  userConfigPath?: string;
}): Promise<{ accepted: boolean }> {
  // A consent must be bound to the digest of the hook declaration that was shown; a consent without a digest is meaningless.
  if (input.consented && !input.hookDigest) return { accepted: false };
  let path: string;
  try {
    path = await resolveStorePath(input.userConfigPath);
  } catch {
    return { accepted: false };
  }
  return withFileLock(path, async () => {
    let records: ConsentRecord[];
    try {
      records = await readRecords(path);
    } catch {
      // A corrupt store must not be overwritten so that only this one record is left; keep the original file for the user or support to inspect.
      return { accepted: false };
    }
    const next = records.filter((record) => record.pluginId !== input.pluginId);
    if (input.consented)
      next.push({
        pluginId: input.pluginId,
        hookDigest: input.hookDigest ?? "",
        grantedAt: new Date().toISOString(),
      });
    await atomicWritePrivateTextFile(path, JSON.stringify({ schemaVersion: 1, records: next }));
    return { accepted: true };
  });
}
