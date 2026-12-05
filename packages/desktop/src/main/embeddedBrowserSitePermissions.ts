import type {
  EmbeddedBrowserSitePermissionRecord,
  EmbeddedBrowserSitePermissionStore,
} from "./embeddedBrowserPermissionPolicy.js";

/**
 * The module-level manager of built-in browser site consent records:
 * - the permission check/request handlers need synchronous reads (the Electron check handler has no async variant),
 *   so records stay resident in memory while persistence (store) writes asynchronously on the write path;
 * - the settings page's "site permissions" and "clear browser data" read and write through the same module, keeping the decision criteria consistent.
 * A module-level singleton in the same pattern as getPluginSandboxHost: single instance in the main process, no concurrent write races.
 */
let record: EmbeddedBrowserSitePermissionRecord = {};
let store: EmbeddedBrowserSitePermissionStore | null = null;
let logger: { warn: (...args: unknown[]) => void } | null = null;

export async function initEmbeddedBrowserSitePermissions(input: {
  store?: EmbeddedBrowserSitePermissionStore;
  logger: { warn: (...args: unknown[]) => void };
}): Promise<void> {
  store = input.store ?? null;
  logger = input.logger;
  record = {};
  if (store) {
    try {
      record = await store.load();
    } catch (error) {
      input.logger.warn("[embedded-browser-permission] site permission store load failed:", error);
    }
  }
}

export function getEmbeddedBrowserSitePermission(
  origin: string,
  permission: string,
): "allow" | "deny" | undefined {
  return record[origin]?.[permission];
}

export function getEmbeddedBrowserSitePermissionSnapshot(): EmbeddedBrowserSitePermissionRecord {
  return structuredClone(record);
}

export async function writeEmbeddedBrowserSitePermission(
  origin: string,
  permission: string,
  state: "allow" | "deny",
): Promise<void> {
  record[origin] = { ...record[origin], [permission]: state };
  await persist();
}

/** state "ask" means delete that record (back to asking every time). */
export async function removeEmbeddedBrowserSitePermission(
  origin: string,
  permission: string,
): Promise<void> {
  const permissions = record[origin];
  if (!permissions) return;
  const next = { ...permissions };
  delete next[permission];
  if (Object.keys(next).length === 0) delete record[origin];
  else record[origin] = next;
  await persist();
}

export async function removeEmbeddedBrowserSitePermissionOrigin(origin: string): Promise<void> {
  delete record[origin];
  await persist();
}

export async function clearEmbeddedBrowserSitePermissions(): Promise<void> {
  record = {};
  await persist();
}

async function persist(): Promise<void> {
  if (!store) return;
  try {
    await store.persist(record);
  } catch (error) {
    // The in-memory record has taken effect; a persist failure only degrades to falling back to "ask every time" after restart, without blocking the decision.
    logger?.warn("[embedded-browser-permission] site permission store persist failed:", error);
  }
}

/** Test only: isolate module-level state. */
export function resetEmbeddedBrowserSitePermissionsForTest(): void {
  record = {};
  store = null;
  logger = null;
}
