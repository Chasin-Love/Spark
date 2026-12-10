import { z } from "zod";
import { sparkPluginMentionItemsSchema } from "#src/forge-protocol/plugin-host-queries/contract.js";

// The slot catalog and dynamic values (docs/plugins/extension-host.md sections 6, 16.2 and 16.3).
// EXTENSION_SLOTS is the only definition of slot ids: manifest validation, rendering and docs all read it, and slot ids are not hard-coded elsewhere.

/**
 * What opens after an entry is clicked (the manifest `slots[...][].target` can have only one of these keys):
 * view is an extension view, command is an extension command, surface is the plugin's MCP App page (`ui.surfaces[].id`),
 * and tool is a tool of the plugin's MCP server. The targets of the first two are in the extension process.
 */
export const SLOT_TARGET_KINDS = ["view", "command", "surface", "tool"] as const;
export type SlotTargetKind = (typeof SLOT_TARGET_KINDS)[number];

/** A target that lives in the extension process: such entries are unavailable while the extension process is stopped (section 16.1). */
export function isExtensionTargetKind(kind: SlotTargetKind): kind is "view" | "command" {
  return kind === "view" || kind === "command";
}

/** The extension name of a file.viewer entry: starts with `.`, followed by letters, digits, `.`, `_`, `-` (such as `.csv`, `.tar.gz`); case-insensitive. */
export const fileExtensionSchema = z
  .string()
  .regex(/^\.[A-Za-z0-9][A-Za-z0-9._-]{0,31}$/, "a file extension starts with a dot, e.g. .csv");
export const fileExtensionsSchema = z.array(fileExtensionSchema).min(1).max(20);

export interface ExtensionSlotDef {
  /** The target kinds this slot accepts; entries of other kinds are judged unavailable. */
  targets: readonly SlotTargetKind[];
  /** The typical scope of the dynamic value, used only for docs and default rendering, and not restricting the scope of slots.update. */
  scope: "app" | "workspace" | "session";
  maxItemsPerPlugin: number;
  /**
   * The fields of this slot's entries beyond the common fields (fileExtensions in section 16.5). Entries are still validated as strict objects:
   * if an entry of another slot writes these fields, it is judged unavailable as an unknown field.
   */
  itemFields?: z.ZodRawShape;
  /**
   * The return value schema of a command target (section 16.3, "a command may return a JSON value"): the Window Host validates the command return value against it.
   * When absent, the command return value is ignored (for example a click on composer.status).
   */
  commandResult?: z.ZodType;
}

export const EXTENSION_SLOTS = {
  // The composer toolbar, left of the context usage ring; shown only when text is set. A click runs an extension command.
  "composer.status": { targets: ["command"], scope: "session", maxItemsPerPlugin: 1 },
  // The "Extensions" section of the right panel's "New tab" start page. A click opens an extension view.
  "sidePane.launcher": { targets: ["view"], scope: "workspace", maxItemsPerPlugin: 5 },
  // After "Plugin marketplace" in the left navigation, one item per plugin (section 16.4). A click opens an extension view or MCP App page in the right panel.
  "nav.primary": { targets: ["view", "surface"], scope: "app", maxItemsPerPlugin: 1 },
  // When a file is opened, the viewer is chosen by extension (section 16.5): an extension view tab, or an MCP App page plus open_document.
  "file.viewer": {
    targets: ["view", "surface"],
    scope: "workspace",
    maxItemsPerPlugin: 5,
    itemFields: { fileExtensions: fileExtensionsSchema },
  },
  // The composer `@` panel, one group per entry (section 16.6). A command is an extension command (argument { query }, returning an array of candidates),
  // and a tool is a tool of the plugin's MCP server (CLI plugins/mentionItems). The candidate schema is the same as the CLI's tool result.
  "composer.mention": {
    targets: ["command", "tool"],
    scope: "session",
    maxItemsPerPlugin: 3,
    commandResult: sparkPluginMentionItemsSchema,
  },
} as const satisfies Record<string, ExtensionSlotDef>;

export type ExtensionSlotId = keyof typeof EXTENSION_SLOTS;
export const EXTENSION_SLOT_IDS = Object.keys(EXTENSION_SLOTS) as ExtensionSlotId[];
export const extensionSlotIdSchema = z.enum(
  EXTENSION_SLOT_IDS as [ExtensionSlotId, ...ExtensionSlotId[]],
);

export function isExtensionSlotId(value: string): value is ExtensionSlotId {
  return Object.hasOwn(EXTENSION_SLOTS, value);
}

/** The length limit of a dynamic value: a slot is a narrow place, and long text belongs in an extension view. */
export const SLOT_TEXT_MAX_LENGTH = 40;
export const SLOT_TOOLTIP_MAX_LENGTH = 200;

/**
 * The unread marker (section 18.1 H11): a positive integer is the unread count, and "dot" only means there is new content. Currently only nav.primary renders it.
 * The limit only prevents misuse; when displayed, anything above 99 becomes 99+.
 */
export const SLOT_BADGE_MAX_COUNT = 9999;
export const slotBadgeSchema = z.union([
  z.number().int().min(1).max(SLOT_BADGE_MAX_COUNT),
  z.literal("dot"),
]);
export type SlotBadge = z.infer<typeof slotBadgeSchema>;

export const slotValueSchema = z.strictObject({
  text: z.string().max(SLOT_TEXT_MAX_LENGTH).optional(),
  tooltip: z.string().max(SLOT_TOOLTIP_MAX_LENGTH).optional(),
  visible: z.boolean().optional(),
  badge: slotBadgeSchema.optional(),
});
export type SlotValue = z.infer<typeof slotValueSchema>;

/** The patch of slots.update: a field set to null clears that field. */
export const slotItemPatchSchema = z.strictObject({
  text: z.string().max(SLOT_TEXT_MAX_LENGTH).nullable().optional(),
  tooltip: z.string().max(SLOT_TOOLTIP_MAX_LENGTH).nullable().optional(),
  visible: z.boolean().nullable().optional(),
  badge: slotBadgeSchema.nullable().optional(),
});
export type SlotItemPatch = z.infer<typeof slotItemPatchSchema>;

const SLOT_VALUE_FIELDS = ["text", "tooltip", "visible", "badge"] as const;

/** Merges a patch into the current value of a scope; when the result is empty it returns null (deleting that scope's value). */
export function applySlotPatch(
  current: SlotValue | undefined,
  patch: SlotItemPatch,
): SlotValue | null {
  const next: Record<string, unknown> = { ...current };
  for (const field of SLOT_VALUE_FIELDS) {
    if (!(field in patch)) continue;
    const value = patch[field];
    if (value === null || value === undefined) delete next[field];
    else next[field] = value;
  }
  return Object.keys(next).length > 0 ? (next as SlotValue) : null;
}

// Scopes

export const workspaceRefSchema = z.strictObject({
  workspacePath: z.string().min(1),
  workspaceIdentity: z.string().min(1).optional(),
});
export type WorkspaceRef = z.infer<typeof workspaceRefSchema>;

const sessionIdSchema = z.string().min(1).max(200);

/** The scope passed in by an extension. Passing sessionId is enough, and the host fills in the workspace. When omitted it is "app". */
export const scopeInputSchema = z.union([
  z.literal("app"),
  z.strictObject({ workspace: workspaceRefSchema }),
  z.strictObject({ sessionId: sessionIdSchema }),
]);
export type ScopeInput = z.infer<typeof scopeInputSchema>;

/** The scopes the host passes to the extension (command calls, view instances, events) are always in the filled-in form. */
export const resolvedScopeSchema = z.discriminatedUnion("kind", [
  z.strictObject({ kind: z.literal("app") }),
  z.strictObject({ kind: z.literal("workspace"), workspace: workspaceRefSchema }),
  z.strictObject({
    kind: z.literal("session"),
    workspace: workspaceRefSchema,
    sessionId: sessionIdSchema,
  }),
]);
export type ResolvedScope = z.infer<typeof resolvedScopeSchema>;

/** The storage key of a dynamic value: `app`, `ws:<workspaceKey>`, `session:<sessionId>`. */
export type SlotScopeKey = "app" | `ws:${string}` | `session:${string}`;

export function workspaceScopeKey(workspace: WorkspaceRef): `ws:${string}` {
  // The same rule as resolveWorkspaceKey: identity first, falling back to path when absent.
  return `ws:${workspace.workspaceIdentity?.trim() || workspace.workspacePath}`;
}

export function slotScopeKey(scope: ScopeInput | ResolvedScope | undefined): SlotScopeKey {
  if (scope === undefined || scope === "app") return "app";
  if ("kind" in scope) {
    if (scope.kind === "app") return "app";
    if (scope.kind === "workspace") return workspaceScopeKey(scope.workspace);
    return `session:${scope.sessionId}`;
  }
  if ("sessionId" in scope) return `session:${scope.sessionId}`;
  return workspaceScopeKey(scope.workspace);
}

/**
 * Merged field by field at render time: priority session > workspace > App.
 * keys are given from low to high; missing scopes are skipped.
 */
export function mergeSlotValues(
  values: Readonly<Record<string, SlotValue>> | undefined,
  keys: readonly SlotScopeKey[],
): SlotValue {
  const merged: SlotValue = {};
  if (!values) return merged;
  for (const key of keys) {
    const value = values[key];
    if (!value) continue;
    for (const field of SLOT_VALUE_FIELDS) {
      if (value[field] !== undefined) (merged as Record<string, unknown>)[field] = value[field];
    }
  }
  return merged;
}
