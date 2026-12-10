// ============================================================
// escalate Tool - an actor escalates a blocking question to the main agent
// ============================================================
// Injected into the actor session exactly like `submit_result`
// (registered whenever the port is present, backfilled by core even under `tools:"none"`), but the two settle different things:
// submit settles **the result of this ask**; escalate settles **one question-answer exchange**.
//
// The output shape is deliberately a "flat object with a discriminator" rather than a union: both branches are ordinary tool results (not errors);
// the model reads only a piece of text, and the discriminator `status` serves only logging and result projection.

import { z } from "zod";
import { toToolJsonSchema } from "./json-schema.js";

export const ESCALATE_TOOL_NAME = "escalate";

export const EscalateInputSchema = z
  .object({
    question: z
      .string()
      .min(1)
      .describe(
        "The single focused question that unblocks you. One question per call, answerable in a sentence.",
      ),
    context: z
      .string()
      .optional()
      .describe(
        "What you already tried and where exactly you are stuck — the evidence the answerer needs.",
      ),
  })
  .strict();

export type EscalateInput = z.infer<typeof EscalateInputSchema>;

export const EscalateInputJsonSchema = toToolJsonSchema(EscalateInputSchema);

/**
 * The outcome of one escalation.
 *
 * - `answered`: `message` is the verbatim answer from the main agent, `qid` the globally unique id of this exchange.
 * - `refused`: `message` is copy stating the situation and the next step (budget exhausted / no ask in flight), `reason` is the
 *   discriminating key. **This is not an error** - rendering "budget exhausted" as an error tool_result would make the model treat it as a retryable
 *   fault and hit the same wall again and again, which is exactly the behavior this feature exists to kill.
 */
export const EscalateOutputSchema = z
  .object({
    status: z.enum(["answered", "refused"]),
    message: z.string(),
    /** Present only on `answered`. */
    qid: z.string().optional(),
    /** Present only on `refused`. */
    reason: z.enum(["budget_exhausted", "no_active_ask"]).optional(),
  })
  .strict();

export type EscalateOutput = z.infer<typeof EscalateOutputSchema>;

export const EscalateOutputJsonSchema = toToolJsonSchema(EscalateOutputSchema);
