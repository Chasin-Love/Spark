import { createHash } from "node:crypto";
import { dirname, join } from "node:path";
import type {
  DataSyncImportItem,
  DataSyncImportResult,
  DataSyncImportResultItem,
  DataSyncListItem,
  HookDataSyncPayload,
} from "@spark/shared";
import {
  WORKSPACE_HOOK_EVENT_NAMES,
  workspaceHookMatcherConfigSchema,
  workspaceHooksConfigSchema,
  type WorkspaceHookDefinition,
  type WorkspaceHookEventName,
} from "@spark/shared/workspace-hook-discovery";
import { readJsonObjectFileForUpdate, updateJsonObjectFile } from "#src/fs/atomicFileUtils.js";
import { checkRemoteSyncDirectoryWriteAccess } from "#src/remote-sync/remoteSyncWriteAccess.js";
import { resolveUserHomeDir } from "#src/subagents/subagentStorage.js";
import type { IDataSyncCategoryService } from "./contract.js";
import { errorMessage, stableStringify } from "./syncUtils.js";

type HookGroup = { matcher?: string; hooks: WorkspaceHookDefinition[] };
/** The raw hooks object after schema validation: merged directly on the original object, and unknown fields (pass-through fields by definition) are kept as is. */
type RawHooks = Record<string, unknown> & {
  enabled?: boolean;
  events?: Partial<Record<WorkspaceHookEventName, HookGroup[]>>;
};

interface HookEntry {
  key: string;
  event: WorkspaceHookEventName;
  matcher?: string;
  group: HookGroup;
  index: number;
}

/** Syncs only the hooks of the user-level `~/.spark/cli/config.json`; read-only sources under `~/.agents` and `~/.claude` are not read. */
function userConfigPath(): string {
  return join(resolveUserHomeDir(), ".spark", "cli", "config.json");
}

function sha256(value: string): string {
  return createHash("sha256").update(value).digest("hex");
}

/** Alignment key: event + matcher + type + command; process adds args, and command adds shell. Changing the command makes it a new item. */
function toHookKey(
  event: WorkspaceHookEventName,
  matcher: string | undefined,
  definition: WorkspaceHookDefinition,
): string {
  const variant = definition.type === "process" ? definition.args : definition.shell;
  return sha256(
    JSON.stringify([event, matcher ?? null, definition.type, definition.command, variant ?? null]),
  );
}

/**
 * Content hash: JSON of the whole definition with keys sorted, after excluding enabled. Two definitions with the same key can differ only in the remaining fields
 * (timeout, async, status text, pass-through fields); enabled is handled by the general enabled-state rule and does not take part in comparison.
 */
function hashHookDefinition(definition: WorkspaceHookDefinition): string {
  const { enabled: _enabled, ...comparable } = definition;
  return sha256(stableStringify(comparable));
}

/** The inline description shows the full command: for the process type args are joined on, and arguments containing whitespace or quotes are quoted. */
function describeCommand(definition: WorkspaceHookDefinition): string {
  if (definition.type !== "process" || !definition.args?.length) return definition.command;
  const args = definition.args.map((arg) =>
    arg === "" || /[\s"']/u.test(arg) ? JSON.stringify(arg) : arg,
  );
  return [definition.command, ...args].join(" ");
}

/** Strictly parse hooks: missing is treated as empty; when the structure is invalid it throws, and neither read nor write may treat it as an empty config. */
function parseRawHooks(value: unknown, path: string): RawHooks {
  if (value === undefined) return {};
  const parsed = workspaceHooksConfigSchema.safeParse(value);
  if (!parsed.success) {
    throw new Error(`hooks in ${path} are invalid: ${parsed.error.issues[0]?.message ?? ""}`);
  }
  return value as RawHooks;
}

/** Expanded in the fixed event order, by group and in the order definitions appear; on a duplicate key within one side, take the first. */
function collectHookEntries(hooks: RawHooks): Map<string, HookEntry> {
  const entries = new Map<string, HookEntry>();
  for (const event of WORKSPACE_HOOK_EVENT_NAMES) {
    for (const group of hooks.events?.[event] ?? []) {
      group.hooks.forEach((definition, index) => {
        const key = toHookKey(event, group.matcher, definition);
        if (entries.has(key)) return;
        entries.set(key, {
          key,
          event,
          ...(group.matcher !== undefined ? { matcher: group.matcher } : {}),
          group,
          index,
        });
      });
    }
  }
  return entries;
}

async function readUserHooks(): Promise<RawHooks> {
  const path = userConfigPath();
  return parseRawHooks((await readJsonObjectFileForUpdate(path)).hooks, path);
}

/** Validates entries from the peer: the event is valid, the definition conforms to the schema, and the recomputed key matches the request. */
function validatePayloadItem(
  key: string,
  payloadItem: HookDataSyncPayload["items"][number] | undefined,
): string | null {
  if (!payloadItem) return "hook is missing from the sync payload";
  if (!(WORKSPACE_HOOK_EVENT_NAMES as readonly string[]).includes(payloadItem.event)) {
    return `invalid hook event: ${String(payloadItem.event)}`;
  }
  const group = workspaceHookMatcherConfigSchema.safeParse({
    ...(payloadItem.matcher !== undefined ? { matcher: payloadItem.matcher } : {}),
    hooks: [payloadItem.definition],
  });
  if (!group.success) return "invalid hook definition";
  if (toHookKey(payloadItem.event, payloadItem.matcher, payloadItem.definition) !== key) {
    return "hook definition does not match the sync key";
  }
  return null;
}

/**
 * Applies one import on the hooks obtained by re-reading before write. Creating only appends to the group with the same matcher in `events[event]`
 * (creating a group if none), carrying the source's enabled; overwrite replaces that definition in place and keeps the target side's enabled.
 * Other hooks, groups and fields are untouched.
 */
function applyImportItem(
  hooks: RawHooks,
  entries: Map<string, HookEntry>,
  item: DataSyncImportItem,
  payloadItem: HookDataSyncPayload["items"][number] | undefined,
): DataSyncImportResultItem {
  const invalid = validatePayloadItem(item.key, payloadItem);
  if (invalid || !payloadItem) return { key: item.key, status: "failed", error: invalid ?? "" };
  const definition = structuredClone(payloadItem.definition);
  const existing = entries.get(item.key);
  if (item.mode === "createOnly") {
    // A definition with the same key appeared on the target side after the list loaded: do not write, and hint to refresh and retry.
    if (existing) return { key: item.key, status: "conflict" };
    const events = (hooks.events ??= {});
    const groups = (events[payloadItem.event] ??= []);
    let group = groups.find((candidate) => candidate.matcher === payloadItem.matcher);
    if (group) {
      group.hooks.push(definition);
    } else {
      group = {
        ...(payloadItem.matcher !== undefined ? { matcher: payloadItem.matcher } : {}),
        hooks: [definition],
      };
      groups.push(group);
    }
    entries.set(item.key, {
      key: item.key,
      event: payloadItem.event,
      ...(payloadItem.matcher !== undefined ? { matcher: payloadItem.matcher } : {}),
      group,
      index: group.hooks.length - 1,
    });
    return { key: item.key, status: "created" };
  }
  const current = existing?.group.hooks[existing.index];
  if (
    !existing ||
    !current ||
    !item.expectedTargetHash ||
    hashHookDefinition(current) !== item.expectedTargetHash
  ) {
    return { key: item.key, status: "conflict" };
  }
  // General enabled-state rule: on overwrite the other fields are replaced with the source's, keeping the target side's enabled (also not written when the target side has not set it).
  const { enabled: _sourceEnabled, ...replacement } = definition;
  existing.group.hooks[existing.index] = (
    current.enabled !== undefined ? { ...replacement, enabled: current.enabled } : replacement
  ) as WorkspaceHookDefinition;
  return { key: item.key, status: "updated" };
}

function planImport(
  config: Record<string, unknown>,
  path: string,
  params: { payload: HookDataSyncPayload; items: DataSyncImportItem[] },
): { next: Record<string, unknown>; results: DataSyncImportResultItem[]; changed: boolean } {
  const hooks = structuredClone(parseRawHooks(config.hooks, path));
  const entries = collectHookEntries(hooks);
  const payloadByKey = new Map(params.payload.items.map((item) => [item.key, item]));
  const results = params.items.map((item) =>
    applyImportItem(hooks, entries, item, payloadByKey.get(item.key)),
  );
  const changed = results.some(
    (result) => result.status === "created" || result.status === "updated",
  );
  if (!changed) return { next: config, results, changed };
  // Root-level enabled only turns on, never off: when the source is on, turn the target on; when the source is off or unset, keep the target's original value.
  if (params.payload.rootEnabled) hooks.enabled = true;
  return { next: { ...config, hooks }, results, changed };
}

/** Data sync methods of the hooks category, registered on the user-config-sync channel (the same implementation on both sides). Workspace trust records are not synced. */
export function createHookDataSyncMethods(): IDataSyncCategoryService<HookDataSyncPayload> {
  return {
    async listSyncItems() {
      const entries = collectHookEntries(await readUserHooks());
      const items: DataSyncListItem[] = [...entries.values()].map((entry) => {
        const definition = entry.group.hooks[entry.index]!;
        return {
          key: entry.key,
          name: entry.matcher !== undefined ? `${entry.event} · ${entry.matcher}` : entry.event,
          description: describeCommand(definition),
          // Hashing JSON entries is cheap, so return directly; no signature is carried, and the dialog does not cache.
          contentHash: hashHookDefinition(definition),
          enabled: definition.enabled !== false,
        };
      });
      return { items, homeDir: resolveUserHomeDir() };
    },

    async getSyncContentHashes(params) {
      const entries = collectHookEntries(await readUserHooks());
      const hashes: Record<string, string> = {};
      for (const key of params.keys) {
        const entry = entries.get(key);
        if (entry) hashes[key] = hashHookDefinition(entry.group.hooks[entry.index]!);
      }
      return { hashes };
    },

    async checkSyncWriteAccess() {
      return await checkRemoteSyncDirectoryWriteAccess(dirname(userConfigPath()));
    },

    async exportSyncItems(params) {
      const hooks = await readUserHooks();
      const entries = collectHookEntries(hooks);
      return {
        sourceHomeDir: resolveUserHomeDir(),
        rootEnabled: hooks.enabled === true,
        items: params.keys.map((key) => {
          const entry = entries.get(key);
          if (!entry) throw new Error(`hook sync item not found: ${key}`);
          return {
            key,
            event: entry.event,
            ...(entry.matcher !== undefined ? { matcher: entry.matcher } : {}),
            definition: structuredClone(entry.group.hooks[entry.index]!),
          };
        }),
      };
    },

    async importSyncItems(params): Promise<DataSyncImportResult> {
      const path = userConfigPath();
      try {
        // First do a trial run on the current content: when there are no write items (conflict, validation failure), do not touch the file.
        const preview = planImport(await readJsonObjectFileForUpdate(path), path, params);
        if (!preview.changed) return { results: preview.results };
        let results = preview.results;
        // Re-read before write -> merge only the selected definitions -> atomic replace; when the file is corrupted or the hooks are invalid, throw and do not write.
        await updateJsonObjectFile(path, (current) => {
          const planned = planImport(current, path, params);
          results = planned.results;
          return planned.next;
        });
        return { results };
      } catch (error) {
        const message = errorMessage(error);
        return {
          results: params.items.map((item) => ({
            key: item.key,
            status: "failed",
            error: message,
          })),
        };
      }
    },
  };
}
