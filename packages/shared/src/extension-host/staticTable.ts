import { z } from "zod";
import {
  EXTENSION_API_VERSION,
  extensionGlobalId,
  extensionIconNameSchema,
  extensionLocalIdSchema,
  extensionViewScopeSchema,
  localizedTextSchema,
  resolveActivationEvents,
  validateExtensionManifest,
  type ExtensionManifest,
} from "#src/extension-host/manifest.js";
import {
  manifestIssueSchema,
  parseManifestSlots,
  type ManifestIssue,
  type ParsedSlotItem,
} from "#src/extension-host/manifestSlots.js";
import { SLOT_TARGET_KINDS, extensionSlotIdSchema } from "#src/extension-host/slots.js";
import {
  extensionActivationHoldSchema,
  extensionGrantSchema,
  extensionProtocolsSchema,
  normalizeGrants,
} from "#src/extension-host/grants.js";

// The static table (docs/plugins/extension-host.md section 16.1): static declarations in the manifest, with the only owner being the Window Host's
// extensions-service. The Window Host reads each plugin's plugin.json, and validates and generates with the pure functions here:
// - Static table: pushed whole to the Renderer (with rev). All plugins are in the table, including plugins without an extension key.
// - Extension declaration: contains only valid, compatible extensions, and is pushed to the extension process. The extension process no longer reads plugin.json.
// Run state (activating / active / failed) and slot dynamic values still belong to the extension process (contributions.ts).

/** The location of plugin.json, with the same priority as when the CLI discovers plugins (the manifest directory convention of adapters/plugins/index.ts). */
export const PLUGIN_MANIFEST_CANDIDATES = [
  [".spark-plugin", "plugin.json"],
  [".forge-plugin", "plugin.json"],
  [".claude-plugin", "plugin.json"],
  [".codex-plugin", "plugin.json"],
] as const;

const pluginIdSchema = z.string().min(1);

/** An extension command (global id `<pluginId>/<commandId>`). */
export const staticCommandSchema = z.strictObject({
  id: z.string().min(1),
  pluginId: pluginIdSchema,
  title: localizedTextSchema,
});
export type StaticCommand = z.infer<typeof staticCommandSchema>;

/** An extension view (global id `<pluginId>/<viewId>`). */
export const staticViewSchema = z.strictObject({
  id: z.string().min(1),
  pluginId: pluginIdSchema,
  title: localizedTextSchema,
  icon: extensionIconNameSchema.optional(),
  /** "app": the instance is not rebuilt with the session or workspace of the sidebar target (section 18.1 H5); when absent it follows the sidebar target. */
  scope: extensionViewScopeSchema.optional(),
});
export type StaticView = z.infer<typeof staticViewSchema>;

/** The manifest state of the extension key. invalid carries the field path; incompatible carries the required API version. */
export const staticExtensionSchema = z.discriminatedUnion("state", [
  z.strictObject({
    state: z.literal("ok"),
    main: z.string().optional(),
    /** Explicit declarations plus activation events derived automatically from commands and views. */
    activationEvents: z.array(z.string()),
    commands: z.array(staticCommandSchema),
    views: z.array(staticViewSchema),
    /** The tiers declared in the manifest, with covered ones removed (write covers read, section 17.7). Both the capability gateway and the authorization UI read it. */
    grants: z.array(extensionGrantSchema),
    /** The protocol versions declared in the manifest; an empty object when none are declared (section 17.6). */
    protocols: extensionProtocolsSchema,
  }),
  z.strictObject({ state: z.literal("invalid"), path: z.string(), reason: z.string() }),
  z.strictObject({ state: z.literal("incompatible"), required: z.string(), reason: z.string() }),
]);
export type StaticExtension = z.infer<typeof staticExtensionSchema>;

/**
 * The open target of an entry. id: for view and command it is the global id (`<pluginId>/<localId>`);
 * for surface it is `ui.surfaces[].id`; for tool it is the tool name of the plugin's MCP server.
 */
export const staticSlotTargetSchema = z.strictObject({
  kind: z.enum(SLOT_TARGET_KINDS),
  id: z.string().min(1),
});
export type StaticSlotTarget = z.infer<typeof staticSlotTargetSchema>;

/** Available slot entries (unavailable entries appear only in the plugin's problems). */
export const staticSlotItemSchema = z.strictObject({
  /** The entry global id: `<pluginId>/<itemId>`. */
  id: z.string().min(1),
  pluginId: pluginIdSchema,
  slot: extensionSlotIdSchema,
  order: z.number().int(),
  icon: extensionIconNameSchema.optional(),
  title: localizedTextSchema.optional(),
  target: staticSlotTargetSchema,
  /** Present only on file.viewer entries: lowercase, deduplicated extensions (section 16.5). */
  fileExtensions: z.array(z.string().min(2)).optional(),
});
export type StaticSlotItem = z.infer<typeof staticSlotItemSchema>;

export const staticPluginSchema = z.strictObject({
  pluginId: pluginIdSchema,
  name: z.string().min(1),
  version: z.string().optional(),
  /** The extension key of the manifest; null when there is no such key. */
  extension: staticExtensionSchema.nullable(),
  /**
   * Waiting for confirmation after installing from the plugin store (section 17.7, P3b): pending waits for the user to confirm, and declined means the user chose not to activate.
   * Neither enters the extension declaration, and the Renderer does not show its view / command entries. Absence means normal activation.
   */
  activation: extensionActivationHoldSchema.optional(),
  slotItems: z.array(staticSlotItemSchema),
  /** Unavailable entries and unreadable manifests, each with a field path. It affects only the corresponding entry, and the rest of the plugin works as usual. */
  problems: z.array(manifestIssueSchema),
  /** The ignored part (unknown slot ids, forward compatibility), used only as a diagnostic. */
  ignored: z.array(manifestIssueSchema),
});
export type StaticPlugin = z.infer<typeof staticPluginSchema>;

/** The whole static table: rev increases monotonically within one Window Host, and the receiver replaces the whole table. */
export const extensionStaticTableSchema = z.strictObject({
  rev: z.number().int().nonnegative(),
  plugins: z.array(staticPluginSchema),
});
export type ExtensionStaticTable = z.infer<typeof extensionStaticTableSchema>;

/** A single extension the Window Host hands to the extension process: only a valid, compatible extension has one (section 16.1). */
export const extensionDeclarationSchema = z.strictObject({
  pluginId: pluginIdSchema,
  version: z.string().optional(),
  rootPath: z.string().min(1),
  /** The plugin's persistent data directory (section 18.1 H6), from the CLI's plugins/list; absent when an old CLI does not report it, and extension activation fails. */
  dataPath: z.string().min(1).optional(),
  main: z.string().optional(),
  activationEvents: z.array(z.string()),
  /** The declared local ids of commands and views: ctx.commands.register / ctx.views.register recognize only these. */
  commands: z.array(extensionLocalIdSchema),
  views: z.array(extensionLocalIdSchema),
  /** The local ids of slot entries available to this plugin: ctx.slots.update recognizes only these. */
  slotItems: z.array(extensionLocalIdSchema),
});
export type ExtensionDeclaration = z.infer<typeof extensionDeclarationSchema>;

export const extensionDeclarationsSchema = z.strictObject({
  plugins: z.array(extensionDeclarationSchema),
});
export type ExtensionDeclarations = z.infer<typeof extensionDeclarationsSchema>;

/** The result of the Window Host reading plugin.json. missing: none of the candidate locations has a manifest (a plugin may have no plugin.json). */
export type PluginManifestRead =
  | { status: "missing" }
  | { status: "unreadable"; path: string; reason: string }
  | { status: "ok"; manifest: unknown };

export interface PluginManifestSource {
  pluginId: string;
  name: string;
  version?: string;
  rootPath: string;
  dataPath?: string;
}

export interface ResolvedPluginManifest {
  entry: StaticPlugin;
  /** A valid, compatible extension declaration; null when there is no extension key, the manifest is invalid or incompatible. */
  declaration: ExtensionDeclaration | null;
}

function isPlainObject(value: unknown): value is Record<string, unknown> {
  return Boolean(value) && typeof value === "object" && !Array.isArray(value);
}

/** The view or command referenced by a view or command entry must be declared in a valid, compatible extension; otherwise only that entry is unavailable. */
function checkExtensionTarget(
  parsed: ParsedSlotItem,
  extension: StaticExtension | null,
  manifest: ExtensionManifest | null,
): ManifestIssue | null {
  const { kind, id } = parsed.target;
  if (kind !== "view" && kind !== "command") return null;
  const path = `${parsed.path}.target.${kind}`;
  if (!extension) return { path, reason: `the plugin has no extension for this ${kind}` };
  if (extension.state !== "ok") return { path, reason: `the extension is ${extension.state}` };
  const declared =
    kind === "view"
      ? (manifest?.contributes?.views ?? []).some((view) => view.id === id)
      : (manifest?.contributes?.commands ?? []).some((command) => command.id === id);
  return declared ? null : { path, reason: `${kind} is not declared: ${id}` };
}

/** Validates one plugin's manifest and generates its entry in the static table and the (optional) extension declaration. A pure function, doing no IO. */
export function resolvePluginManifest(
  source: PluginManifestSource,
  read: PluginManifestRead,
  hostVersion: string = EXTENSION_API_VERSION,
): ResolvedPluginManifest {
  const { pluginId } = source;
  const entry: StaticPlugin = {
    pluginId,
    name: source.name,
    ...(source.version ? { version: source.version } : {}),
    extension: null,
    slotItems: [],
    problems: [],
    ignored: [],
  };
  if (read.status === "missing") return { entry, declaration: null };
  if (read.status === "unreadable") {
    entry.problems.push({ path: read.path, reason: read.reason });
    return { entry, declaration: null };
  }
  const raw = read.manifest;
  if (!isPlainObject(raw)) {
    entry.problems.push({ path: "plugin.json", reason: "plugin.json must be a JSON object" });
    return { entry, declaration: null };
  }

  let manifest: ExtensionManifest | null = null;
  if ("extension" in raw) {
    const validation = validateExtensionManifest(raw.extension, hostVersion);
    if (validation.status === "ok") {
      manifest = validation.manifest;
      entry.extension = {
        state: "ok",
        ...(manifest.main ? { main: manifest.main } : {}),
        activationEvents: [...resolveActivationEvents(manifest)],
        commands: (manifest.contributes?.commands ?? []).map((command) => ({
          id: extensionGlobalId(pluginId, command.id),
          pluginId,
          title: command.title,
        })),
        views: (manifest.contributes?.views ?? []).map((view) => ({
          id: extensionGlobalId(pluginId, view.id),
          pluginId,
          title: view.title,
          ...(view.icon ? { icon: view.icon } : {}),
          ...(view.scope ? { scope: view.scope } : {}),
        })),
        grants: normalizeGrants(manifest.grants ?? []),
        protocols: manifest.protocols ?? {},
      };
    } else if (validation.status === "invalid") {
      entry.extension = { state: "invalid", path: validation.path, reason: validation.reason };
    } else {
      entry.extension = {
        state: "incompatible",
        required: validation.required,
        reason: validation.reason,
      };
    }
  }

  const slots = parseManifestSlots(raw.slots);
  entry.problems.push(...slots.problems);
  entry.ignored.push(...slots.ignored);
  const usableItemIds: string[] = [];
  for (const parsed of slots.items) {
    const problem = checkExtensionTarget(parsed, entry.extension, manifest);
    if (problem) {
      entry.problems.push(problem);
      continue;
    }
    const { item, target } = parsed;
    usableItemIds.push(item.id);
    entry.slotItems.push({
      id: extensionGlobalId(pluginId, item.id),
      pluginId,
      slot: parsed.slot,
      order: item.order ?? 0,
      ...(item.icon ? { icon: item.icon } : {}),
      ...(item.title ? { title: item.title } : {}),
      // Extension names are case-insensitive: they are all lowercase in the static table, and the Renderer does only one lowercase lookup.
      ...(item.fileExtensions
        ? {
            fileExtensions: [
              ...new Set(item.fileExtensions.map((extension) => extension.toLowerCase())),
            ],
          }
        : {}),
      target: {
        kind: target.kind,
        id:
          target.kind === "view" || target.kind === "command"
            ? extensionGlobalId(pluginId, target.id)
            : target.id,
      },
    });
  }

  if (!manifest || entry.extension?.state !== "ok") return { entry, declaration: null };
  return {
    entry,
    declaration: {
      pluginId,
      ...(source.version ? { version: source.version } : {}),
      rootPath: source.rootPath,
      ...(source.dataPath ? { dataPath: source.dataPath } : {}),
      ...(manifest.main ? { main: manifest.main } : {}),
      activationEvents: entry.extension.activationEvents,
      commands: (manifest.contributes?.commands ?? []).map((command) => command.id),
      views: (manifest.contributes?.views ?? []).map((view) => view.id),
      slotItems: usableItemIds,
    },
  };
}

/** Finds an extension view by global id (only in valid, compatible extensions). */
export function findStaticView(
  table: ExtensionStaticTable | null,
  viewId: string,
): StaticView | undefined {
  for (const plugin of table?.plugins ?? []) {
    if (plugin.extension?.state !== "ok") continue;
    const view = plugin.extension.views.find((candidate) => candidate.id === viewId);
    if (view) return view;
  }
  return undefined;
}
