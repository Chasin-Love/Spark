// Plugin Secrets Adapter - the private file for sensitive options and all project options (plugin-compat.md "Sensitive Option Storage").
//
// Startup and dynamic MCP share the read and layered merge rules; which keys count as sensitive values when saving is decided by bootstrap.
// No error message or returned diagnostic reason carries a value.

import { readFile } from "node:fs/promises";
import { dirname, join, resolve, win32 } from "node:path";
import { z } from "zod";
import { atomicWritePrivateTextFile, backupCorruptFile, withFileLock } from "@spark/shared/node";

import type { PluginOptionLayer } from "./config-factory.js";

export const PLUGIN_SECRETS_FILE_NAME = "plugin-secrets.json";
const PLUGIN_SECRETS_FILE_VERSION = 1;
const JSON_INDENT = 2;
const WINDOWS_PLATFORM = "win32";

const pluginOptionValueSchema = z.union([z.string(), z.number(), z.boolean()]);
const pluginSecretValuesSchema = z.record(
  z.string(),
  z.record(z.string(), pluginOptionValueSchema),
);
const pluginSecretsFileSchema = z
  .object({
    version: z.literal(PLUGIN_SECRETS_FILE_VERSION),
    user: pluginSecretValuesSchema,
    workspaces: z.record(z.string(), pluginSecretValuesSchema),
  })
  .strict();

export type PluginSecretValue = z.infer<typeof pluginOptionValueSchema>;
/** pluginId → key → value。 */
export type PluginSecretValues = z.infer<typeof pluginSecretValuesSchema>;
export type PluginSecretsFile = z.infer<typeof pluginSecretsFileSchema>;
export type PluginSecretsScope = { kind: "user" } | { kind: "workspace"; root: string };

/** Read result: when it cannot be read it is always treated as an empty file, and the reason distinguishes only "corrupt" and "I/O failure".*/
export type PluginSecretsReadResult =
  | { status: "ok"; file: PluginSecretsFile }
  | { status: "unreadable"; reason: "corrupt" | "io"; file: PluginSecretsFile };

export function createEmptyPluginSecretsFile(): PluginSecretsFile {
  return { version: PLUGIN_SECRETS_FILE_VERSION, user: {}, workspaces: {} };
}

/**
 * The comparison key between a plugin config path and the workspace root: Windows is case-insensitive, and separators are unified to \`/\`.
 * The workspace config path match and the workspace key of the private file share this one rule.
 */
export function normalizePluginConfigPathForComparison(
  path: string,
  platform: NodeJS.Platform = process.platform,
): string {
  if (platform !== WINDOWS_PLATFORM) return resolve(path);
  return win32.resolve(path).replaceAll("\\", "/").toLowerCase();
}

/**
 * The read path (lockless): writes are an atomic rename, and a reader sees only the old file or the new file.
 * When corrupt, back up first and then treat as empty; a backup failure does not affect reading (the original file is still there and will be backed up again before the next write).
 */
export async function readPluginSecretsFile(path: string): Promise<PluginSecretsReadResult> {
  let raw: string;
  try {
    raw = await readFile(path, "utf8");
  } catch (error) {
    if (getErrorCode(error) === "ENOENT") {
      return { status: "ok", file: createEmptyPluginSecretsFile() };
    }
    return { status: "unreadable", reason: "io", file: createEmptyPluginSecretsFile() };
  }
  const parsed = parsePluginSecretsFile(raw);
  if (parsed) return { status: "ok", file: parsed };
  await backupCorruptFile(path).catch(() => undefined);
  return { status: "unreadable", reason: "corrupt", file: createEmptyPluginSecretsFile() };
}

/**
 * Read-modify-write inside the file lock. A corrupt file is backed up first (on failure it throws, and does not overwrite evidence that cannot be read) and then treated as empty;
 * read errors other than corruption are thrown up. When the content is unchanged and the original file is valid nothing is written to disk, to avoid creating a file for a no-op.
 */
export async function updatePluginSecretsFile(
  path: string,
  mutate: (file: PluginSecretsFile) => PluginSecretsFile,
): Promise<void> {
  await withFileLock(path, async () => {
    const current = await readPluginSecretsFileForWrite(path);
    const next = prunePluginSecretsFile(mutate(current.file));
    if (!current.corrupt && JSON.stringify(next) === JSON.stringify(current.file)) return;
    await atomicWritePrivateTextFile(path, `${JSON.stringify(next, null, JSON_INDENT)}\n`);
  });
}

/** All private values of the plugins under a scope; a workspace is matched by the normalized root.*/
export function getPluginSecretsForScope(
  file: PluginSecretsFile,
  scope: PluginSecretsScope,
): PluginSecretValues {
  if (scope.kind === "user") return file.user;
  const target = normalizePluginConfigPathForComparison(scope.root);
  const merged: PluginSecretValues = {};
  // Keys are compared normalized, compatible with case or separator differences left by manual editing.
  for (const [root, values] of Object.entries(file.workspaces)) {
    if (normalizePluginConfigPathForComparison(root) !== target) continue;
    for (const [pluginId, pluginValues] of Object.entries(values)) {
      merged[pluginId] = { ...merged[pluginId], ...pluginValues };
    }
  }
  return merged;
}

/** Writes the private values of one plugin at one scope: delete clearKeys first, then write values (consistent with the merge semantics of config.json).*/
export function setPluginSecrets(
  file: PluginSecretsFile,
  scope: PluginSecretsScope,
  pluginId: string,
  values: Record<string, PluginSecretValue>,
  clearKeys: readonly string[],
): PluginSecretsFile {
  const clear = new Set(clearKeys);
  const current = getPluginSecretsForScope(file, scope)[pluginId] ?? {};
  const nextPluginValues = {
    ...Object.fromEntries(Object.entries(current).filter(([key]) => !clear.has(key))),
    ...values,
  };
  if (scope.kind === "user") {
    return { ...file, user: { ...file.user, [pluginId]: nextPluginValues } };
  }
  const target = normalizePluginConfigPathForComparison(scope.root);
  const scopeValues = { ...getPluginSecretsForScope(file, scope), [pluginId]: nextPluginValues };
  return {
    ...file,
    workspaces: {
      ...withoutWorkspaceRoot(file.workspaces, target),
      [target]: scopeValues,
    },
  };
}

/** Deletes the private values of one plugin: a specified scope, or \`"all"\` (user and all workspaces, used for uninstall).*/
export function removePluginSecrets(
  file: PluginSecretsFile,
  pluginId: string,
  scope: PluginSecretsScope | "all",
): PluginSecretsFile {
  const removeFrom = (values: PluginSecretValues): PluginSecretValues =>
    Object.fromEntries(Object.entries(values).filter(([id]) => id !== pluginId));
  if (scope === "all") {
    return {
      ...file,
      user: removeFrom(file.user),
      workspaces: Object.fromEntries(
        Object.entries(file.workspaces).map(([root, values]) => [root, removeFrom(values)]),
      ),
    };
  }
  if (scope.kind === "user") return { ...file, user: removeFrom(file.user) };
  const target = normalizePluginConfigPathForComparison(scope.root);
  return {
    ...file,
    workspaces: Object.fromEntries(
      Object.entries(file.workspaces).map(([root, values]) => [
        root,
        normalizePluginConfigPathForComparison(root) === target ? removeFrom(values) : values,
      ]),
    ),
  };
}

function withoutWorkspaceRoot(
  workspaces: PluginSecretsFile["workspaces"],
  normalizedRoot: string,
): PluginSecretsFile["workspaces"] {
  return Object.fromEntries(
    Object.entries(workspaces).filter(
      ([root]) => normalizePluginConfigPathForComparison(root) !== normalizedRoot,
    ),
  );
}

/** Removes empty plugin entries and empty workspace entries, so that no empty shell is left after an uninstall or clear.*/
function prunePluginSecretsFile(file: PluginSecretsFile): PluginSecretsFile {
  const pruneValues = (values: PluginSecretValues): PluginSecretValues =>
    Object.fromEntries(
      Object.entries(values).filter(([, pluginValues]) => Object.keys(pluginValues).length > 0),
    );
  return {
    version: PLUGIN_SECRETS_FILE_VERSION,
    user: pruneValues(file.user),
    workspaces: Object.fromEntries(
      Object.entries(file.workspaces)
        .map(([root, values]) => [root, pruneValues(values)] as const)
        .filter(([, values]) => Object.keys(values).length > 0),
    ),
  };
}

async function readPluginSecretsFileForWrite(
  path: string,
): Promise<{ file: PluginSecretsFile; corrupt: boolean }> {
  let raw: string;
  try {
    raw = await readFile(path, "utf8");
  } catch (error) {
    if (getErrorCode(error) === "ENOENT") {
      return { file: createEmptyPluginSecretsFile(), corrupt: false };
    }
    throw error;
  }
  const parsed = parsePluginSecretsFile(raw);
  if (parsed) return { file: parsed, corrupt: false };
  await backupCorruptFile(path);
  return { file: createEmptyPluginSecretsFile(), corrupt: true };
}

function parsePluginSecretsFile(raw: string): PluginSecretsFile | undefined {
  let value: unknown;
  try {
    value = JSON.parse(raw);
  } catch {
    return undefined;
  }
  const parsed = pluginSecretsFileSchema.safeParse(value);
  return parsed.success ? parsed.data : undefined;
}

function getErrorCode(error: unknown): string | undefined {
  if (typeof error !== "object" || error === null || !("code" in error)) return undefined;
  const code = (error as { code?: unknown }).code;
  return typeof code === "string" ? code : undefined;
}

/**
 * The private file is at the same level as the plugin storage directory \`plugins/\`. By default it is \`<cli storage root>/plugin-secrets.json\`;
 * when the caller overrides the plugin storage directory (tests, embedding) the file follows along, and is not written into the real user directory.
 */
export function resolvePluginSecretsPath(pluginStorageRoot: string): string {
  return join(dirname(pluginStorageRoot), PLUGIN_SECRETS_FILE_NAME);
}

/** Startup and dynamic reload share the same source priority; a repository file cannot be a source of runtime parameters.*/
export function resolvePluginSecretOverrides(
  layers: readonly PluginOptionLayer[],
  file: PluginSecretsFile,
) {
  const layerSecrets = layers.map((layer) => getPluginSecretsForScope(file, toSecretsScope(layer)));
  const overrides: Array<{
    pluginId: string;
    key: string;
    scope: PluginOptionLayer["scope"];
    value: PluginSecretValue;
  }> = [];
  for (const [pluginId, keys] of collectSecretKeys(layerSecrets)) {
    for (const key of keys) {
      const winner = resolveLayeredValue(layers, layerSecrets, pluginId, key);
      if (winner) overrides.push({ pluginId, key, ...winner });
    }
  }
  return overrides;
}

function toSecretsScope(layer: PluginOptionLayer): PluginSecretsScope {
  return layer.scope === "workspace" && layer.workspaceRoot
    ? { kind: "workspace", root: layer.workspaceRoot }
    : { kind: "user" };
}

function collectSecretKeys(layerSecrets: readonly PluginSecretValues[]): Map<string, Set<string>> {
  const touched = new Map<string, Set<string>>();
  for (const secrets of layerSecrets) {
    for (const [pluginId, values] of Object.entries(secrets)) {
      const keys = touched.get(pluginId) ?? new Set<string>();
      for (const key of Object.keys(values)) keys.add(key);
      touched.set(pluginId, keys);
    }
  }
  return touched;
}

function resolveLayeredValue(
  layers: readonly PluginOptionLayer[],
  layerSecrets: readonly PluginSecretValues[],
  pluginId: string,
  key: string,
): { scope: PluginOptionLayer["scope"]; value: PluginSecretValue } | undefined {
  for (let index = layers.length - 1; index >= 0; index -= 1) {
    const layer = layers[index];
    if (!layer) continue;
    const secret = layerSecrets[index]?.[pluginId]?.[key];
    if (secret !== undefined) return { scope: layer.scope, value: secret };
    // A project file provides no runtime options, and even if the caller passes an old config snapshot it cannot override the user's private values.
    const plain = layer.scope === "user" ? layer.options[pluginId]?.[key] : undefined;
    if (plain !== undefined) return { scope: layer.scope, value: plain };
  }
  return undefined;
}
