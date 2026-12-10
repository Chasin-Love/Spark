// ============================================================
// ListModels Tool Handler
// ============================================================
// Lists the models configured on this host.
//
// Two consumers: dynamic workflows' `subagent_model`, and session control `CreateSession`'s `model`
// (spec 0.14 - none of those 12 tools returns a model list, and without it the model could only invent ids). It is **not a model-choosing
// switch** - this tool cannot change the session's own model, and the description must say so outright, or the model would treat it as
// a 'switch myself' entry and then report to the user a switch that never happened.
//
// It and the resolver (model-reference.ts) are two complementary roads: that one is passive (the user said a name, and when it does not resolve,
// it comes back with candidates); this one is active ('which models do we have?'). Both read the same **live** catalog
// - the port reads the registry view fresh per call, never returning a frozen construction-time copy.

import {
  LIST_MODELS_TOOL_NAME,
  ListModelsInputJsonSchema,
  ListModelsInputSchema,
  ListModelsOutputJsonSchema,
  ListModelsOutputSchema,
  type ListModelsOutput,
  type ModelMessageContent,
} from "@spark/contracts";
import type { ToolEntry, ToolHandler, ToolHandlerFailure } from "../types.js";
import { formatModelCatalogId } from "./model-reference.js";

const LIST_MODELS_TIMEOUT_MS = 10_000;
/** Like ListSavedWorkflows: the catalog is deliberately light (answerable in one memory read); 24k covers dozens of lines with headroom.*/
const LIST_MODELS_MODEL_BYTES = 24_000;

/**
 * The business-failure code. The numbers are only log positions (the executor projects them as `code: "N"`); the discriminating key is the message prefix.
 * Numbering from 31 only avoids visual collision with the workflow introspection table (1/2), ResumeWorkflowRun (11-15) and AmendWorkflow (21-23)
 * - keeping their number ranges apart at a glance.
 */
const LIST_MODELS_ERROR_CODE = { CATALOG_UNAVAILABLE: 31 } as const;

const LIST_MODELS_DESCRIPTION = [
  "Lists the models this host has configured, so another tool can be pointed at one.",
  "",
  "- Each row's `id` (`providerId/modelId`) pastes verbatim into the `model` field of CreateSession, or the `subagent_model` field of CreateWorkflow or AmendWorkflow. Append `$<level>` to pick a reasoning level from that row's `reasoningLevels`.",
  "- This tool does NOT change the model you are running on, and no tool changes an existing session's model. It only picks the model for a session or a workflow subagent you are about to create.",
  "- The model the session is on right now is marked `[current]`. Omitting the field uses the configured default, which is not necessarily that one.",
  "- A row marked `disabled` cannot be used (no API key, disabled by policy). Resolve that with the user rather than picking around it silently.",
].join("\n");

/**
 * 'This session has no model catalog'. **Never** silently return an empty list: that would merge 'this machine has no models configured' and
 * 'this session cannot read the catalog' into one conclusion (the same reason as `workflow_introspection_unavailable`),
 * and the model would then tell the user he has no models at all - while he is using one.
 */
function modelCatalogUnavailableFailure(): ToolHandlerFailure {
  return {
    result: false,
    errorCode: LIST_MODELS_ERROR_CODE.CATALOG_UNAVAILABLE,
    message:
      "model_catalog_unavailable: this session cannot list models — the host did not provide a model catalog. This is a capability gap, not an empty configuration. Omit `subagent_model` on CreateWorkflow and AmendWorkflow; the workflow's subagents will run on the session model.",
  };
}

const listModelsHandler: ToolHandler = async (input, context) => {
  ListModelsInputSchema.parse(input);

  const port = context.modelCatalogPort;
  if (port === undefined) return modelCatalogUnavailableFailure();

  const entries = port.listModels();
  const current = entries.find((entry) => entry.current);

  return {
    // Absent when not one catalog entry is marked current (the port contract allows it: the session's selection may point at a deleted
    // provider). Minting an empty string would make the model read 'no current model' as 'the current model is named empty'.
    ...(current === undefined ? {} : { current: formatModelCatalogId(current) }),
    models: entries.map((entry) => ({
      id: formatModelCatalogId(entry),
      providerId: entry.providerId,
      modelId: entry.modelId,
      ...(entry.providerLabel === undefined ? {} : { providerLabel: entry.providerLabel }),
      // A model with no tiers gets an empty array rather than absence: the reading side learns 'appending `$` is wrong', while absence reads like
      // 'this row did not say'.
      reasoningLevels: [...entry.reasoningLevels],
      ...(entry.defaultReasoningLevel === undefined
        ? {}
        : { defaultReasoningLevel: entry.defaultReasoningLevel }),
      ...(entry.contextWindow === undefined ? {} : { contextWindow: entry.contextWindow }),
      ...(entry.disabledReason === undefined ? {} : { disabledReason: entry.disabledReason }),
    })),
  } satisfies ListModelsOutput;
};

/**
 * The model surface: one line per model.
 *
 * Deliberately unlike ListSavedWorkflows' **multi-line block** style (there, each entry carries a description, when-to-use and an argument table): catalog rows
 * are low-information-density high-cardinality entities - dozens of lines all look alike, and the model does only one thing here: copy one row's `id`
 * into `subagent_model`. One packed line is exactly right, and it lets the 24k budget hold a whole catalog.
 */
function formatListModelsModelContent(output: unknown): ModelMessageContent {
  const parsed = ListModelsOutputSchema.safeParse(output);
  if (!parsed.success) return "ListModels returned an invalid result.";
  const { current, models } = parsed.data;

  if (models.length === 0) {
    // 'None configured at all' must be said as a sentence: an empty container easily reads as 'the tool could not answer'.
    return [
      '<models count="0">',
      "No models are configured on this host. Omit `subagent_model`: the workflow's subagents run on the session model.",
      "</models>",
    ].join("\n");
  }

  const lines = models.map((model) => {
    const parts = [model.id];
    if (model.providerLabel !== undefined) parts.push(` — ${model.providerLabel}`);
    if (model.reasoningLevels.length > 0) {
      const levels = model.reasoningLevels.join(",");
      const fallback =
        model.defaultReasoningLevel === undefined
          ? ""
          : ` (default ${model.defaultReasoningLevel})`;
      parts.push(`; levels: ${levels}${fallback}`);
    }
    // current and disabled sit at the row tail, each in square brackets: they are the two marks by which the model **excludes** a row,
    // and mid-row they would be pushed out of sight by a longer tier list.
    if (model.id === current) parts.push(" [current]");
    if (model.disabledReason !== undefined) parts.push(` [disabled: ${model.disabledReason}]`);
    return parts.join("");
  });

  return [`<models count="${models.length}">`, ...lines, "</models>"].join("\n");
}

export const listModelsToolEntry: ToolEntry = {
  capability:
    "List the models this host has configured, for choosing a new session or subagent model",
  metadata: {
    shouldDefer: true,
    name: LIST_MODELS_TOOL_NAME,
    description: LIST_MODELS_DESCRIPTION,
    readOnly: true,
    destructive: false,
    concurrentSafe: true,
    timeoutMs: LIST_MODELS_TIMEOUT_MS,
    maxOutputBytes: LIST_MODELS_MODEL_BYTES,
    sideEffectScope: "none",
    riskLevel: "low",
    needsApproval: false,
  },
  handler: listModelsHandler,
  inputSchema: ListModelsInputJsonSchema,
  outputSchema: ListModelsOutputJsonSchema,
  runtimeInputSchema: ListModelsInputSchema,
  runtimeOutputSchema: ListModelsOutputSchema,
  formatModelContent: formatListModelsModelContent,
  permission: {
    permission: "listModels",
    reason: "ListModels reads the host's configured model catalog",
    riskLevel: "low",
    sideEffectScope: "none",
    needsApproval: false,
    // The input is an empty object, so patterns match by tool name only (same as ListSavedWorkflows).
    patternSources: ["toolName"],
    alwaysAllowPatternSources: ["toolName"],
    denyPriority: "beforeAsk",
    // Deliberately does **not** inherit CreateWorkflow's alwaysAsk: that gate's reason is 'executing a whole block of code',
    // and reading a table of configured models does not belong to it.
  },
  resultBudget: {
    maxInlineBytes: LIST_MODELS_MODEL_BYTES,
    maxModelBytes: LIST_MODELS_MODEL_BYTES,
    strategy: "truncate",
    preview: {
      maxBytes: LIST_MODELS_MODEL_BYTES,
      direction: "head",
    },
  },
  timeout: {
    kind: "timed",
    defaultMs: LIST_MODELS_TIMEOUT_MS,
    maxMs: LIST_MODELS_TIMEOUT_MS,
    allowCallOverride: false,
  },
  cancellation: {
    supported: false,
    cleanup: "none",
    userVisibleMessage: "ListModels reads the in-memory model catalog and cannot be cancelled",
  },
  trace: {
    required: true,
    propagateToAdapters: false,
    recordInput: "summary",
    recordOutput: "summary",
  },
};
