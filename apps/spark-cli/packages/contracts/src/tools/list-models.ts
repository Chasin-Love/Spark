// ============================================================
// ListModels Tool - list the models configured on this host
// ============================================================
//
// A read-only, side-effect-free discovery surface serving one thing: the main agent picking subagent models for a workflow run
// (`CreateWorkflow` / `AmendWorkflow` `subagent_model`). It is not a model switch - this tool cannot change
// the session own model; the main agent always stays on the one the user picked.
//
// It and the resolver are **two complementary paths**: pass the name the user gave directly first, and when it does not resolve the tool returns it with candidates;
// this tool is the proactive path ("which models do we have?"). Both paths read the same live catalog
// （{@link import("../interfaces/model-catalog.port.js").ModelCatalogPort}）。

import { z } from "zod";
import { toToolJsonSchema } from "./json-schema.js";

export const LIST_MODELS_TOOL_NAME = "ListModels";

export const ListModelsInputSchema = z
  .object({})
  // The same constraint as ListSavedWorkflows: no input at all. No filtering, pagination or fuzzy query - the catalog is
  // a table of a few dozen rows, and every extra knob is one more place for the model to think "not everything was listed".
  .strict();

export type ListModelsInput = z.infer<typeof ListModelsInputSchema>;

export const ListModelsInputJsonSchema = toToolJsonSchema(ListModelsInputSchema);

/** One row in the catalog. `id` is the canonical form that can be filled **verbatim** into `subagent_model`. */
export const ListModelsEntrySchema = z
  .object({
    /** The canonical `providerId/modelId` (without the reasoning tier; append `$level` yourself when you want one). */
    id: z.string(),
    providerId: z.string(),
    modelId: z.string(),
    /** The provider human-readable name; absent when the registry gave none. */
    providerLabel: z.string().optional(),
    /** The legal `$level` values. A model without tiers is an empty array - the read side learns from it that "appending `$` is wrong". */
    reasoningLevels: z.array(z.string()),
    /** The tier used when `$level` is not appended; absent when `reasoningLevels` is empty. */
    defaultReasoningLevel: z.string().optional(),
    contextWindow: z.number().optional(),
    /** Why it is not selectable; absent when selectable (not an empty string). */
    disabledReason: z.string().optional(),
  })
  .strict();

export type ListModelsEntry = z.infer<typeof ListModelsEntrySchema>;

export const ListModelsOutputSchema = z
  .object({
    /**
     * The model the session is using right now (canonical form). **A coordinate, not a recommendation**: a subagent omitting `subagent_model` runs
     * on exactly it, so "set the subagent to this one" equals doing nothing. Absent when no catalog entry matches.
     */
    current: z.string().optional(),
    models: z.array(ListModelsEntrySchema),
  })
  .strict();

export type ListModelsOutput = z.infer<typeof ListModelsOutputSchema>;

export const ListModelsOutputJsonSchema = toToolJsonSchema(ListModelsOutputSchema);
