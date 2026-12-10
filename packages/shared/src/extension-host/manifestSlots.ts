import { z } from "zod";
import {
  extensionIconNameSchema,
  extensionLocalIdSchema,
  firstManifestIssue,
  formatManifestPath,
  localizedTextSchema,
} from "#src/extension-host/manifest.js";
import {
  EXTENSION_SLOTS,
  isExtensionSlotId,
  type ExtensionSlotDef,
  type ExtensionSlotId,
  type SlotTargetKind,
} from "#src/extension-host/slots.js";

// The manifest top-level `slots` (docs/plugins/extension-host.md section 16.2): entry items grouped by slot id,
// written the same way for plugins with an extension and plugins with only an MCP App. Fault tolerance rules:
// - Unknown slot id: ignored with a diagnostic recorded (forward compatibility), without affecting other parts of the plugin.
// - Unknown field in an entry, over the per-plugin limit, target not accepted by the slot: only that entry is unavailable, with the field path.
// Whether the view or command a target references is available depends on the extension key, and is checked by staticTable.ts.

/** MCP App page id (`ui.surfaces[].id`) and MCP tool name: only the length is limited, and the format is defined by their respective sources. */
const externalTargetIdSchema = z.string().min(1).max(128);

/** A target can have only one key (section 16.2). */
export const manifestSlotTargetSchema = z
  .strictObject({
    view: extensionLocalIdSchema.optional(),
    command: extensionLocalIdSchema.optional(),
    surface: externalTargetIdSchema.optional(),
    tool: externalTargetIdSchema.optional(),
  })
  .refine(
    (target) => Object.keys(target).length === 1,
    "target must have exactly one of view, command, surface, tool",
  );

export type ManifestSlotTarget = z.infer<typeof manifestSlotTargetSchema>;

export const manifestSlotItemSchema = z.strictObject({
  id: extensionLocalIdSchema,
  target: manifestSlotTargetSchema,
  title: localizedTextSchema.optional(),
  icon: extensionIconNameSchema.optional(),
  order: z.number().int().min(-1000).max(1000).optional(),
});
/** The common fields plus the slot's own fields (`itemFields`, such as fileExtensions of file.viewer). */
export type ManifestSlotItem = z.infer<typeof manifestSlotItemSchema> & {
  fileExtensions?: string[];
};

/**
 * The form of the manifest top-level `slots` (type package section 17.9): slot id -> array of entries. When parsing, an unknown slot id only records a diagnostic,
 * and only known slots are listed here, for plugin authors writing manifests.
 */
export type ManifestSlots = { readonly [K in ExtensionSlotId]?: readonly ManifestSlotItem[] };

/** A manifest issue: field path + reason. */
export const manifestIssueSchema = z.strictObject({ path: z.string(), reason: z.string() });
export type ManifestIssue = z.infer<typeof manifestIssueSchema>;

export interface ParsedSlotItem {
  slot: ExtensionSlotId;
  /** The entry's field path, such as `slots["composer.status"][0]`. */
  path: string;
  item: ManifestSlotItem;
  /** id is the original value written in the manifest (for view and command it is the local id). */
  target: { kind: SlotTargetKind; id: string };
}

export interface ParsedSlots {
  items: ParsedSlotItem[];
  /** Unavailable entries, each with its field path. */
  problems: ManifestIssue[];
  /** The ignored part (unknown slot ids), used only as a diagnostic. */
  ignored: ManifestIssue[];
}

function isPlainObject(value: unknown): value is Record<string, unknown> {
  return Boolean(value) && typeof value === "object" && !Array.isArray(value);
}

function targetOf(item: ManifestSlotItem): { kind: SlotTargetKind; id: string } {
  const [kind, id] = Object.entries(item.target)[0] as [SlotTargetKind, string];
  return { kind, id };
}

/** Parses the manifest top-level `slots`. raw is the original value of `slots` in plugin.json (undefined when absent). */
export function parseManifestSlots(raw: unknown): ParsedSlots {
  const parsed: ParsedSlots = { items: [], problems: [], ignored: [] };
  if (raw === undefined) return parsed;
  if (!isPlainObject(raw)) {
    parsed.problems.push({ path: "slots", reason: "slots must be an object keyed by slot id" });
    return parsed;
  }
  // The entry global id is `<pluginId>/<itemId>`, and must also be unique across slots.
  const ids = new Set<string>();
  for (const [slot, entries] of Object.entries(raw)) {
    const slotPath = formatManifestPath("slots", [slot]);
    if (!isExtensionSlotId(slot)) {
      parsed.ignored.push({ path: slotPath, reason: `unknown slot: ${slot}` });
      continue;
    }
    if (!Array.isArray(entries)) {
      parsed.problems.push({ path: slotPath, reason: "slot items must be an array" });
      continue;
    }
    const def: ExtensionSlotDef = EXTENSION_SLOTS[slot];
    entries.forEach((entry, index) => {
      const path = formatManifestPath("slots", [slot, index]);
      if (index >= def.maxItemsPerPlugin) {
        parsed.problems.push({
          path,
          reason: `${slot} accepts at most ${def.maxItemsPerPlugin} item(s) per plugin`,
        });
        return;
      }
      const schema = def.itemFields
        ? manifestSlotItemSchema.extend(def.itemFields)
        : manifestSlotItemSchema;
      const result = schema.safeParse(entry);
      if (!result.success) {
        parsed.problems.push(firstManifestIssue(result.error, path));
        return;
      }
      const item = result.data as ManifestSlotItem;
      if (ids.has(item.id)) {
        parsed.problems.push({ path: `${path}.id`, reason: `duplicate slot item id: ${item.id}` });
        return;
      }
      ids.add(item.id);
      const target = targetOf(item);
      if (!def.targets.includes(target.kind)) {
        parsed.problems.push({
          path: `${path}.target.${target.kind}`,
          reason: `${slot} does not accept a ${target.kind} target`,
        });
        return;
      }
      parsed.items.push({ slot, path, item, target });
    });
  }
  return parsed;
}
