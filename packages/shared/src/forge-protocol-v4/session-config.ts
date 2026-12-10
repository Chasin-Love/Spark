import { z } from "zod";
import { modelSelectionSchema } from "../model-selection.js";

// ── config──
export const sessionConfigStateSchema = z.object({
  /** The sparse selection intent a Session accepts and persists; provider/model/thought are only the UI effective projection. */
  modelSelection: modelSelectionSchema.optional(),
  provider: z.string(),
  model: z.string(),
  thought: z.string(),
  // The thinking level is a capability of the current model, not a workspace/UI preference.
  // default is only for compatibility with old snapshots; a new agent must project the actual set from the runtime.
  thoughtLevels: z.array(z.string()).default([]),
  followupMode: z.enum(["queue", "guide"]),
  // additive (frozen surface evolution, the same ruling basis as meta): the agent collaboration mode (core CollaborationMode).
  // It must carry a default so as not to break parsing of old snapshots/old senders; the projection updates through the SessionModeChanged event.
  mode: z.string().default("build"),
  planEnabled: z.boolean().optional(),
  /** An explicit approval result; a draft consumes it once by interactionId, and an ordinary mode update does not reset it. */
  permissionGrant: z.object({ interactionId: z.string().min(1) }).optional(),
  /** The association of the latest tool transition, for targeted draft sync; it adds no visible history event. */
  planTransition: z
    .object({
      toolCallId: z.string(),
      planEnabled: z.boolean(),
    })
    .optional(),
});
export type SessionConfigState = z.infer<typeof sessionConfigStateSchema>;

export const sessionModelTransitionSchema = z.object({
  eventId: z.string().min(1),
  origin: z.literal("registryFallback"),
  from: z.object({
    provider: z.string(),
    model: z.string(),
  }),
  to: z.object({
    provider: z.string(),
    model: z.string(),
  }),
});
export type SessionModelTransition = z.infer<typeof sessionModelTransitionSchema>;
