import { z } from "zod";
import { modelSelectionSchema } from "./model-selection.js";

/**
 * The reason an execution Selection falls back to the Session Selection. Declared by the initiator in the selectionFallback rules,
 * and the CLI only passes through the reason of the matched rule, and does not interpret provider error codes itself.
 */
export const modelExecutionSelectionFallbackReasonSchema = z.enum([
  "highspeed_card_expired",
  "highspeed_request_failed",
  "highspeed_selection_unavailable",
]);

/** Text and attachment sending share execution constraints; credentials belong only to a single execution, and do not enter the Session config. */
export const modelExecutionSchema = z
  .object({
    memoryExtraction: z.literal("skip").optional(),
    selectionScope: z.literal("execution"),
    offPeak: z
      .object({
        executionId: z.string().min(1),
        ticketId: z.string().min(1),
        providerErrorCode: z.string().min(1),
      })
      .strict()
      .optional(),
    requestAuth: z
      .object({
        apiKey: z.string().min(1).optional(),
        apiKeyId: z.string().trim().min(1).optional(),
        accountScope: z
          .string()
          .regex(/^[a-f0-9]{64}$/)
          .optional(),
        headers: z.record(z.string().min(1), z.string().min(1)).optional(),
      })
      .strict()
      .optional(),
    subagents: z
      .object({
        foregroundModel: z.literal("submission"),
        background: z.enum(["deny", "allow"]),
      })
      .strict()
      .optional(),
    /**
     * When this execution's Selection fails, fall back to the original model within the same Turn to finish running, rather than failing the whole turn.
     * The trigger condition is declared by the initiator: `providerId` limits matching to the provider this turn's execution Selection points to;
     * `rules` match in declared order, the first rule that hits decides the fallback reason, and an absent `providerErrorCode` means any failure of that provider
     * (except user cancellation and context window overflow). The CLI does not hardcode by provider id prefix, model name or error text.
     * The fallback target takes `target` first (the initiator's submitted selection at draw time, that is, the session's original model), and then the runtime session resident Selection copied before this turn's admission:
     * when a user message is admitted the ordinary submitted selection is bound, but the resident selection is only in runtime memory and may be unbound under a cold-recovery race,
     * so the initiator must declare `target` (docs/highspeed/highspeed-card-spec.md section 2.2).
     */
    selectionFallback: z
      .object({
        providerId: z.string().min(1),
        rules: z
          .array(
            z
              .object({
                reason: modelExecutionSelectionFallbackReasonSchema,
                providerErrorCode: z.string().min(1).optional(),
              })
              .strict(),
          )
          .min(1),
        target: modelSelectionSchema.optional(),
      })
      .strict()
      .optional(),
  })
  .strict();

export type ModelExecution = z.infer<typeof modelExecutionSchema>;
export type ModelExecutionSelectionFallback = NonNullable<ModelExecution["selectionFallback"]>;
export type ModelExecutionSelectionFallbackRule = ModelExecutionSelectionFallback["rules"][number];
export type ModelExecutionSelectionFallbackReason = z.infer<
  typeof modelExecutionSelectionFallbackReasonSchema
>;
