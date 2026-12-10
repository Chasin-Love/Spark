import { createHash } from "node:crypto";
import { lstat, mkdir, readFile, rm } from "node:fs/promises";
import { basename, dirname, join } from "node:path";
import {
  createAgentStateId,
  modelSelectionSchema,
  type BuiltInSubagentModelSelectionOverrides,
  type BuiltInSubagentName,
  type DataSyncImportItem,
  type DataSyncItemDependencies,
  type DataSyncImportResultItem,
  type DataSyncListItem,
  type DataSyncModelOverrideSummary,
  type ModelSelection,
  type SubagentDataSyncPayload,
} from "@spark/shared";
import { migrateSubagentStateFile, migrateUserSubagentMarkdown } from "@spark/shared/node";
import {
  pathExists,
  readJsonObjectFileForUpdate,
  updateJsonObjectFile,
  writeFileAtomically,
} from "#src/fs/atomicFileUtils.js";
import { createServiceLogger } from "#src/logger/serviceLogger.js";
import { checkRemoteSyncDirectoriesWriteAccess } from "#src/remote-sync/remoteSyncWriteAccess.js";
import { parseSubagentMarkdown } from "#src/subagents/subagentMarkdown.js";
import { normalizeSubagentModelSelection } from "#src/subagents/subagentModelSelection.js";
import {
  resolveSubagentStateFile,
  resolveUserHomeDir,
  resolveUserSubagentRoot,
} from "#src/subagents/subagentStorage.js";
import {
  collectAgentMarkdownPaths,
  normalizeBuiltInSelectionOverrides,
} from "#src/subagents/subagentsService.js";
import type { IDataSyncCategoryService } from "./contract.js";
import { errorMessage, stableStringify } from "./syncUtils.js";

const logger = createServiceLogger("subagent-data-sync");

const AGENT_FILE_NAME = /^[^/\\]+\.(md|markdown)$/iu;

const BUILT_IN_AGENT_NAMES: readonly BuiltInSubagentName[] = ["general-purpose", "Explore"];

interface ResolvedUserSubagent {
  key: string;
  name: string;
  description: string;
  filePath: string;
  dependencies?: DataSyncItemDependencies;
  /** The file bytes after migration. */
  content: Buffer;
}

function hashContent(content: Uint8Array): string {
  return createHash("sha256").update(content).digest("hex");
}

function toSubagentKey(name: string): string {
  return name.trim().toLowerCase();
}

/**
 * Dependencies recognize only the string names the runtime supports (see CLI `parseAgentMcpServers`): the object form of MCP is inline config and does not depend on the target side.
 * skills have already been normalized into a string list by parseSubagentMarkdown.
 */
function resolveDependencies(agent: {
  skills?: readonly string[];
  mcpServers?: readonly unknown[];
}): DataSyncItemDependencies | undefined {
  const mcpServers = (agent.mcpServers ?? [])
    .filter((spec): spec is string => typeof spec === "string")
    .map((spec) => spec.trim())
    .filter(Boolean);
  const skills = agent.skills ?? [];
  if (mcpServers.length === 0 && skills.length === 0) return undefined;
  return {
    ...(mcpServers.length > 0 ? { mcpServers } : {}),
    ...(skills.length > 0 ? { skills: [...skills] } : {}),
  };
}

function toUserAgentStateId(key: string): string {
  return createAgentStateId({ name: key, scope: "user", source: "user" });
}

/** The alignment key of a built-in agent model override row: the state ID carries the `built-in:` prefix, so it never equals the key of a user subagent. */
function toBuiltInOverrideKey(name: BuiltInSubagentName): string {
  return createAgentStateId({ name, scope: "built-in", source: "built-in" });
}

const BUILT_IN_OVERRIDE_KEYS = new Set(BUILT_IN_AGENT_NAMES.map(toBuiltInOverrideKey));

interface ResolvedBuiltInOverride {
  key: string;
  name: BuiltInSubagentName;
  modelSelection: ModelSelection;
  hash: string;
}

/** Only built-in agents with an override set are entries; those inheriting the default are not listed, and so are neither pushed nor cleared. */
function resolveBuiltInOverrides(
  overrides: BuiltInSubagentModelSelectionOverrides,
): Map<string, ResolvedBuiltInOverride> {
  const resolved = new Map<string, ResolvedBuiltInOverride>();
  for (const name of BUILT_IN_AGENT_NAMES) {
    const modelSelection = normalizeSubagentModelSelection(overrides[name]);
    if (!modelSelection) continue;
    const key = toBuiltInOverrideKey(name);
    resolved.set(key, {
      key,
      name,
      modelSelection,
      hash: createHash("sha256").update(stableStringify(modelSelection)).digest("hex"),
    });
  }
  return resolved;
}

function toModelOverrideSummary(selection: ModelSelection): DataSyncModelOverrideSummary {
  const reasoningLevel = selection.options?.reasoningLevel;
  return { modelId: selection.modelId, ...(reasoningLevel ? { reasoningLevel } : {}) };
}

/**
 * This side's user subagents, aligned by name lowercased. The root directory is resolved by this side's config.json storage.dir, and the two sides may differ.
 * Finish this side's markdown migration before reading bytes: migration only rewrites the old Provider identity, and an unmigrated side and a migrated side
 * actually have the same content, and without migrating first they would be misjudged as "content differs". On a duplicate name, keep the first file in the ordering.
 */
async function resolveUserSubagents(): Promise<{
  root: string;
  agents: Map<string, ResolvedUserSubagent>;
}> {
  const root = await resolveUserSubagentRoot();
  const migration = await migrateUserSubagentMarkdown(root);
  for (const failure of migration.failures) {
    logger.warn(undefined, "The user Subagent Markdown migration failed, calculating from the original file", failure);
  }
  const agents = new Map<string, ResolvedUserSubagent>();
  for (const filePath of await collectAgentMarkdownPaths(root)) {
    const content = await readFile(filePath);
    const parsed = parseSubagentMarkdown({
      content: content.toString("utf-8"),
      path: filePath,
      scope: "user",
    }).agent;
    if (!parsed) continue;
    const key = toSubagentKey(parsed.name);
    if (agents.has(key)) continue;
    const model = parsed.modelSelection?.modelId;
    const dependencies = resolveDependencies(parsed);
    agents.set(key, {
      key,
      name: parsed.name,
      description: model ? `${model} · ${parsed.description}` : parsed.description,
      filePath,
      ...(dependencies ? { dependencies } : {}),
      content,
    });
  }
  return { root, agents };
}

/** Read-only display: when the state file is missing or corrupted, treat everything as enabled with no built-in overrides. Writes go through updateJsonObjectFile. */
async function readSubagentState(): Promise<{
  disabled: Set<string>;
  builtInOverrides: Map<string, ResolvedBuiltInOverride>;
}> {
  const stateFile = await resolveSubagentStateFile();
  try {
    await migrateSubagentStateFile(stateFile);
    const parsed = JSON.parse(await readFile(stateFile, "utf-8")) as {
      disabledAgentIds?: unknown;
      builtInModelSelectionOverrides?: unknown;
    };
    return {
      disabled: new Set(
        Array.isArray(parsed.disabledAgentIds)
          ? parsed.disabledAgentIds.filter((id): id is string => typeof id === "string")
          : [],
      ),
      builtInOverrides: resolveBuiltInOverrides(
        normalizeBuiltInSelectionOverrides(parsed.builtInModelSelectionOverrides),
      ),
    };
  } catch {
    return { disabled: new Set(), builtInOverrides: new Map() };
  }
}

export function createSubagentDataSyncMethods(): IDataSyncCategoryService<SubagentDataSyncPayload> {
  async function importOne(
    item: DataSyncImportItem,
    payloadItem: SubagentDataSyncPayload["items"][number] | undefined,
    root: string,
    current: Map<string, ResolvedUserSubagent>,
  ): Promise<DataSyncImportResultItem & { createdPath?: string }> {
    const failed = (error: string) => ({ key: item.key, status: "failed" as const, error });
    if (!payloadItem) return failed("subagent is missing from the sync payload");
    if (!AGENT_FILE_NAME.test(payloadItem.fileName)) {
      return failed(`invalid subagent file name: ${payloadItem.fileName}`);
    }
    const content = Buffer.from(payloadItem.content);
    const parsed = parseSubagentMarkdown({
      content: content.toString("utf-8"),
      path: payloadItem.fileName,
      scope: "user",
    }).agent;
    if (!parsed || toSubagentKey(parsed.name) !== item.key) {
      return failed("subagent name does not match the sync key");
    }
    const existing = current.get(item.key);
    try {
      if (item.mode === "createOnly") {
        // A subagent with the same name appeared on the target side after the list loaded: do not write, and hint to refresh and retry.
        if (existing) return { key: item.key, status: "conflict" };
        const targetPath = join(root, payloadItem.fileName);
        if (await pathExists(targetPath))
          return failed(`target path already exists: ${targetPath}`);
        await mkdir(root, { recursive: true });
        await writeFileAtomically(targetPath, content);
        return { key: item.key, status: "created", createdPath: targetPath };
      }
      if (!existing || !item.expectedTargetHash) return { key: item.key, status: "conflict" };
      if (hashContent(existing.content) !== item.expectedTargetHash) {
        return { key: item.key, status: "conflict" };
      }
      // Replace the actual file corresponding to that name on the target side (the file name may differ from the source), without creating a new file.
      const { mode } = await lstat(existing.filePath);
      await writeFileAtomically(existing.filePath, content, mode);
      return { key: item.key, status: "updated" };
    } catch (error) {
      return failed(errorMessage(error));
    }
  }

  return {
    async listSyncItems() {
      const [{ agents }, { disabled, builtInOverrides }] = await Promise.all([
        resolveUserSubagents(),
        readSubagentState(),
      ]);
      const userItems: DataSyncListItem[] = [...agents.values()].map((agent) => ({
        key: agent.key,
        name: agent.name,
        description: agent.description,
        signature: { fileCount: 1, totalBytes: agent.content.byteLength },
        // A single markdown file, whose bytes were already read at list time; return the hash directly, with no separate request at comparison time.
        contentHash: hashContent(agent.content),
        enabled: !disabled.has(toUserAgentStateId(agent.key)),
        ...(agent.dependencies ? { dependencies: agent.dependencies } : {}),
      }));
      // Built-in agent model overrides and user subagents are placed in the same list (ungrouped), and the hash is returned directly.
      const overrideItems: DataSyncListItem[] = [...builtInOverrides.values()].map((override) => ({
        key: override.key,
        name: override.name,
        contentHash: override.hash,
        enabled: true,
        builtInModelOverride: toModelOverrideSummary(override.modelSelection),
      }));
      return { items: [...userItems, ...overrideItems], homeDir: resolveUserHomeDir() };
    },

    async getSyncContentHashes(params) {
      const [{ agents }, { builtInOverrides }] = await Promise.all([
        resolveUserSubagents(),
        readSubagentState(),
      ]);
      const hashes: Record<string, string> = {};
      for (const key of params.keys) {
        const agent = agents.get(key);
        const hash = agent ? hashContent(agent.content) : builtInOverrides.get(key)?.hash;
        if (hash) hashes[key] = hash;
      }
      return { hashes };
    },

    async checkSyncWriteAccess() {
      return await checkRemoteSyncDirectoriesWriteAccess([
        await resolveUserSubagentRoot(),
        dirname(await resolveSubagentStateFile()),
      ]);
    },

    async exportSyncItems(params) {
      const [{ agents }, { disabled, builtInOverrides }] = await Promise.all([
        resolveUserSubagents(),
        readSubagentState(),
      ]);
      return {
        sourceHomeDir: resolveUserHomeDir(),
        builtInModelOverrides: params.keys
          .filter((key) => BUILT_IN_OVERRIDE_KEYS.has(key))
          .map((key) => {
            const override = builtInOverrides.get(key);
            if (!override) throw new Error(`subagent sync item not found: ${key}`);
            return { key, name: override.name, modelSelection: override.modelSelection };
          }),
        items: params.keys
          .filter((key) => !BUILT_IN_OVERRIDE_KEYS.has(key))
          .map((key) => {
            const agent = agents.get(key);
            if (!agent) throw new Error(`subagent sync item not found: ${key}`);
            return {
              key,
              name: agent.name,
              fileName: basename(agent.filePath),
              content: new Uint8Array(agent.content),
              enabled: !disabled.has(toUserAgentStateId(key)),
            };
          }),
      };
    },

    async importSyncItems(params) {
      // The target side likewise migrates first and then computes the hash, consistent with the expectedTargetHash given at list time.
      const { root, agents } = await resolveUserSubagents();
      const payloadByKey = new Map(params.payload.items.map((item) => [item.key, item]));
      const results: Array<DataSyncImportResultItem & { createdPath?: string }> = [];
      for (const item of params.items) {
        if (BUILT_IN_OVERRIDE_KEYS.has(item.key)) continue;
        results.push(await importOne(item, payloadByKey.get(item.key), root, agents));
      }
      await applyCreatedEnabledState(results, payloadByKey);
      const overrideResults = await importBuiltInModelOverrides(
        params.items.filter((item) => BUILT_IN_OVERRIDE_KEYS.has(item.key)),
        params.payload.builtInModelOverrides,
      );
      return {
        results: [
          ...results.map(({ createdPath: _createdPath, ...result }) => result),
          ...overrideResults,
        ],
      };
    },
  };
}

/**
 * Enabled state: a newly created item carries the source's disabled state (disabledAgentIds in `agents-state.json`, keyed by name, no path conversion needed);
 * updated items are left alone, keeping the target side's state. The model overrides of plugin agents are local machine state, neither read nor written; for the overrides of built-in agents see
 * importBuiltInModelOverrides。
 * When writing the state file fails (for example a corrupted file), delete the newly created items of this run that need a state change and mark them as failed, so no subagent with the wrong state appears on the remote.
 *
 * Fix: it used to handle only newly created items disabled at the source, and a same-name disabled ID left on the target side (for example left by a previously deleted subagent) was not cleared,
 * so a newly created item enabled at the source was still disabled on the remote; the list hash does not include the enabled state, and it still showed "Synced".
 * Now first read the target side's current disabled set, and handle only newly created items whose source state differs from the target state (source disabled -> add, source enabled -> delete),
 * Same as commandDataSync. Not written for all newly created items: when the state file is corrupted it is read as all enabled, and newly created items enabled at the source are not written and are created as usual.
 */
async function applyCreatedEnabledState(
  results: Array<DataSyncImportResultItem & { createdPath?: string }>,
  payloadByKey: Map<string, SubagentDataSyncPayload["items"][number]>,
): Promise<void> {
  const currentDisabled = (await readSubagentState()).disabled;
  const entries = results.flatMap((result) => {
    if (result.status !== "created" || !result.createdPath) return [];
    const id = toUserAgentStateId(result.key);
    const disabled = payloadByKey.get(result.key)?.enabled === false;
    return disabled === currentDisabled.has(id) ? [] : [{ result, id, disabled }];
  });
  if (entries.length === 0) return;
  const stateFile = await resolveSubagentStateFile();
  try {
    await migrateSubagentStateFile(stateFile);
    await updateJsonObjectFile(stateFile, (state) => {
      const disabledIds = new Set(
        Array.isArray(state.disabledAgentIds)
          ? state.disabledAgentIds.filter((id): id is string => typeof id === "string")
          : [],
      );
      for (const { id, disabled } of entries) {
        if (disabled) disabledIds.add(id);
        else disabledIds.delete(id);
      }
      return { ...state, disabledAgentIds: [...disabledIds].sort() };
    });
  } catch (error) {
    for (const { result } of entries) {
      await rm(result.createdPath!, { force: true });
      result.status = "failed";
      result.error = errorMessage(error);
    }
  }
}

interface BuiltInOverrideCandidate {
  item: DataSyncImportItem;
  name: BuiltInSubagentName;
  selection: ModelSelection;
}

/** Check item by item against the target side's current values on the state file content; when no item passes the check, changed is false. */
function planBuiltInOverrideImport(
  state: Record<string, unknown>,
  candidates: readonly BuiltInOverrideCandidate[],
): { results: DataSyncImportResultItem[]; next: Record<string, unknown>; changed: boolean } {
  const current = resolveBuiltInOverrides(
    normalizeBuiltInSelectionOverrides(state.builtInModelSelectionOverrides),
  );
  const raw = state.builtInModelSelectionOverrides;
  const overrides: Record<string, unknown> =
    raw && typeof raw === "object" && !Array.isArray(raw) ? { ...raw } : {};
  const results = candidates.map(({ item, name, selection }): DataSyncImportResultItem => {
    const existing = current.get(item.key);
    const conflict =
      item.mode === "createOnly"
        ? Boolean(existing)
        : !existing || !item.expectedTargetHash || existing.hash !== item.expectedTargetHash;
    if (conflict) return { key: item.key, status: "conflict" };
    overrides[name] = selection;
    return { key: item.key, status: item.mode === "createOnly" ? "created" : "updated" };
  });
  return {
    results,
    next: { ...state, builtInModelSelectionOverrides: overrides },
    changed: results.some((result) => result.status !== "conflict"),
  };
}

/**
 * Import of built-in agent model overrides (docs/remote/data-sync.md, "Subagents"): after migration, check item by item against the target side's current values,
 * and write only the items that pass the check; disabled state, plugin overrides and unknown fields are kept as is. When no item passes the check, the file is not written.
 * With createOnly, an existing override on the target side, and with overwrite, a target item hash that differs from expectedTargetHash, both return conflict.
 * Whether the target side has the corresponding Provider and model is not validated, consistent with the model in the user subagent frontmatter.
 * When the state file is corrupted or the write fails, all these items fail and the file is unchanged.
 */
async function importBuiltInModelOverrides(
  items: DataSyncImportItem[],
  payload: SubagentDataSyncPayload["builtInModelOverrides"],
): Promise<DataSyncImportResultItem[]> {
  if (items.length === 0) return [];
  const payloadByKey = new Map(payload.map((item) => [item.key, item]));
  const results = new Map<string, DataSyncImportResultItem>();
  const candidates: BuiltInOverrideCandidate[] = [];
  for (const item of items) {
    const payloadItem = payloadByKey.get(item.key);
    const selection = modelSelectionSchema.safeParse(payloadItem?.modelSelection).data;
    if (
      !payloadItem ||
      !selection ||
      !BUILT_IN_AGENT_NAMES.includes(payloadItem.name) ||
      toBuiltInOverrideKey(payloadItem.name) !== item.key
    ) {
      results.set(item.key, {
        key: item.key,
        status: "failed",
        error: "built-in subagent model override is missing or invalid in the sync payload",
      });
      continue;
    }
    candidates.push({
      item,
      name: payloadItem.name,
      selection: normalizeSubagentModelSelection(selection)!,
    });
  }
  if (candidates.length > 0) {
    const stateFile = await resolveSubagentStateFile();
    try {
      await migrateSubagentStateFile(stateFile);
      // Fix: the check used to be written inside the callback of updateJsonObjectFile, which writes the file whatever the callback returns,
      // so when all items conflicted the remote state file was still rewritten (content unchanged, bytes and mtime changed), violating "a conflict does not write".
      // The fix is the same as hookDataSync: first do a trial run on the current content, and do not touch the file when there are no write items; when there are, re-check inside the read-modify-write.
      let planned = planBuiltInOverrideImport(
        await readJsonObjectFileForUpdate(stateFile),
        candidates,
      );
      if (planned.changed) {
        await updateJsonObjectFile(stateFile, (state) => {
          planned = planBuiltInOverrideImport(state, candidates);
          return planned.next;
        });
      }
      for (const result of planned.results) results.set(result.key, result);
    } catch (error) {
      for (const { item } of candidates) {
        results.set(item.key, { key: item.key, status: "failed", error: errorMessage(error) });
      }
    }
  }
  return items.map((item) => results.get(item.key)!);
}
