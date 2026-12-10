import { genUiModelContextSchema } from "../gen-ui/contract.js";
import { conversationQuotesSchema } from "../conversationSelection.js";
import { botGroupInputSourceSchema } from "../bots.js";
// Self-contained input facts after CLI admission.
// queue / guide / runtime / transcript can only carry the same intent, and no layer may rebuild fields.
import { z } from "zod";
import { timestampSchema } from "./core.js";
import { attachmentRefSchema } from "./attachment-ref.js";
import { highspeedMessageMetaSchema } from "../highspeed.js";
import { modelSelectionSchema } from "../model-selection.js";
import { submissionModeSchema } from "./submission.js";
import { sharedContextRefSchema } from "./shared-context-ref.js";

/**
 * The structured source of the input: carried when a plugin, an interactive view, a session or an extension sends on behalf, and after persistence the card shows the source.
 * Absent means the user typed it personally; session and extension sources are injected by the Host, not inferred from the body, and the model and tools cannot set it.
 * Contract: apps/spark-cli/docs/design/v2/conversation-input-source.md.
 */
const pluginUiInputSourceSchema = z
  .object({
    kind: z.literal("pluginUi"),
    pluginId: z.string().min(1),
    toolCallId: z.string().min(1),
  })
  .strict();
/**
 * An extension sends on behalf through ctx.sessions.* (docs/plugins/extension-host.md Sec. 17.8). Injected only by the Window Host's extension gateway;
 * an old CLI does not recognize it (sendText rejects the whole entry, createSession.firstInput silently strips it), so before sending the Host must confirm
 * runtime/capabilities.extensionInputSource. pluginId is self-reported by the extension process, used only for display and attribution.
 */
const extensionInputSourceSchema = z
  .object({
    kind: z.literal("extension"),
    pluginId: z.string().min(1),
  })
  .strict();
export const conversationInputSourceSchema = z.discriminatedUnion("kind", [
  pluginUiInputSourceSchema,
  z
    .object({
      kind: z.literal("session"),
      sessionId: z.string().min(1),
      /**
       * A read-only field, serving only data persisted before the change (spec 0.13). New data no longer writes it.
       *
       * It was once a snapshot of the initiator's title at the moment of sending, while session titles have three tiers (default / generated / custom):
       * cross-session sends mostly happen during the initiator's first turn, when it is still the default tier: the "title" is the first prompt
       * text. The generated title later settles, but the snapshot is not written back, so the bubble forever shows a whole paragraph of prompt. The identity is sessionId,
       * and the title is a changing derived display field that should not go into the persisted payload.
       */
      title: z.string().optional(),
    })
    .strict(),
  z
    .object({
      kind: z.literal("genUi"),
      path: z.string().min(1).max(4096),
      title: z.string().max(250).optional(),
    })
    .strict(),
  extensionInputSourceSchema,
  // Idea 2: a message picked up from a watched editor comment (AI! / AI?). The userInput row keeps the file and line,
  // so it is visible in the chat that this turn came from a comment, not from typing.
  z
    .object({
      kind: z.literal("aiComment"),
      path: z.string().min(1).max(4096),
      line: z.number().int().positive(),
    })
    .strict(),
]);
export type ConversationInputSource = z.infer<typeof conversationInputSourceSchema>;

export const conversationInputDeliverySchema = z
  .object({
    requested: z.enum(["auto", "startNow", "queue", "guide"]),
    admitted: z.enum(["startNow", "queue", "guide"]),
    fallbackReasonCode: z.string().optional(),
  })
  .strict();

export const conversationInputOrderSchema = z
  .object({
    admissionSeq: z.number().int().nonnegative(),
    queuePosition: z.number().int().nonnegative().optional(),
  })
  .strict();

export const conversationInputSteerSchema = z
  .object({
    state: z.enum(["notRequested", "submitting", "steering", "guided", "fellBack"]),
    reasonCode: z.string().optional(),
  })
  .strict();

export const conversationInputDispatchSchema = z
  .object({
    state: z.enum(["admitted", "queued", "reserved", "promoting", "drained"]),
    reservationId: z.string().optional(),
  })
  .strict();

export const conversationInputIntentSchema = z
  .object({
    inputOrigin: z.enum(["desktop", "mobile"]).optional(),
    botGroupSource: botGroupInputSourceSchema.optional(),
    conversationQuotes: conversationQuotesSchema.optional(),
    sourceCommandId: z.string().min(1),
    queueItemId: z.string().min(1),
    clientId: z.string().min(1),
    // compact is a queueable maintenance intent; on consumption it goes through the compact lifecycle, and is not projected as a user row.
    kind: z.enum(["sendText", "sendGoalCommand", "compact"]),
    text: z.string(),
    attachments: z.array(attachmentRefSchema).default([]),
    // optional serves only old snapshot hydration; a new admission must fill in the complete Submission.
    modelSelection: modelSelectionSchema.optional(),
    mode: submissionModeSchema.optional(),
    planEnabled: z.boolean().optional(),
    genUiContext: genUiModelContextSchema.optional(),
    sharedContextRefs: z.array(sharedContextRefSchema).max(1).optional(),
    delivery: conversationInputDeliverySchema,
    order: conversationInputOrderSchema,
    steer: conversationInputSteerSchema,
    dispatch: conversationInputDispatchSchema,
    admittedAt: timestampSchema,
    highspeed: highspeedMessageMetaSchema.optional(),
    provenance: z
      .object({
        sourceCommandId: z.string().min(1),
        queueItemId: z.string().min(1).optional(),
        clientId: z.string().min(1).optional(),
      })
      .strict()
      .optional(),
    source: conversationInputSourceSchema.optional(),
  })
  .strict();

export type ConversationInputIntent = z.infer<typeof conversationInputIntentSchema>;
