import { z } from "zod";
import { slotValueSchema } from "#src/extension-host/slots.js";

// Contribution table (docs/plugins/extension-host.md sections 3.4, 6 and 16.1). The only owner is the extension process;
// the Window Host and Renderer keep only the latest snapshot and update it incrementally, without maintaining a second copy.
// Since P2a the contribution table has only run state and slot dynamic values; static declarations such as commands, views and slot entries live in the Window Host's static table
// (staticTable.ts), and the Renderer merges the two.

/** The run state of a single extension (section 12.2). Manifest states (invalid, incompatible) are in the static table. */
export const EXTENSION_RUN_STATES = ["resolved", "activating", "active", "failed"] as const;
export const extensionRunStateSchema = z.enum(EXTENSION_RUN_STATES);
export type ExtensionRunState = z.infer<typeof extensionRunStateSchema>;

export const extensionRunStatusSchema = z.strictObject({
  pluginId: z.string().min(1),
  state: extensionRunStateSchema,
  /** The reason for failed; shown on hover on the start page. */
  reason: z.string().optional(),
});
export type ExtensionRunStatus = z.infer<typeof extensionRunStatusSchema>;

const genSchema = z.number().int().nonnegative();
const revSchema = z.number().int().nonnegative();

/** The whole snapshot: the run state of each extension that the Window Host hands to the extension process, plus all current dynamic values. */
export const contributionSnapshotSchema = z.strictObject({
  kind: z.literal("snapshot"),
  gen: genSchema,
  rev: revSchema,
  extensions: z.array(extensionRunStatusSchema),
  /** Entry global id -> scope key -> dynamic value. */
  values: z.record(z.string(), z.record(z.string(), slotValueSchema)),
});
export type ContributionSnapshot = z.infer<typeof contributionSnapshotSchema>;

/** Dynamic value delta: pushed per "entry + scope", sharing rev with the snapshot. A value of null means delete. */
export const contributionDeltaSchema = z.strictObject({
  kind: z.literal("delta"),
  gen: genSchema,
  rev: revSchema,
  itemId: z.string().min(1),
  scopeKey: z.string().min(1),
  value: slotValueSchema.nullable(),
});
export type ContributionDelta = z.infer<typeof contributionDeltaSchema>;

export const contributionMessageSchema = z.discriminatedUnion("kind", [
  contributionSnapshotSchema,
  contributionDeltaSchema,
]);
export type ContributionMessage = z.infer<typeof contributionMessageSchema>;

/**
 * The receiver's only merge rule (shared by the Window Host and Renderer):
 * - Snapshot: a whole snapshot with a newer gen replaces; with the same gen only a larger rev is accepted.
 * - Delta: must have the same gen as the existing snapshot and a larger rev, otherwise it is discarded (a delta with no base is also discarded).
 * Returning null means discard, and the caller keeps the original state.
 */
export function applyContributionMessage(
  current: ContributionSnapshot | null,
  message: ContributionMessage,
): ContributionSnapshot | null {
  if (message.kind === "snapshot") {
    if (!current || message.gen > current.gen) return message;
    if (message.gen === current.gen && message.rev > current.rev) return message;
    return null;
  }
  if (!current || message.gen !== current.gen || message.rev <= current.rev) return null;
  const itemValues = { ...current.values[message.itemId] };
  if (message.value) itemValues[message.scopeKey] = message.value;
  else delete itemValues[message.scopeKey];
  const values = { ...current.values };
  if (Object.keys(itemValues).length > 0) values[message.itemId] = itemValues;
  else delete values[message.itemId];
  return { ...current, rev: message.rev, values };
}
