import { thoughtLevelLabelId } from "@/chat-input-toolbar/thoughtLevelLabels.js";
import { parseModelPickerValue } from "@/lib/sparkSessionProjection.js";
import { formatProviderModelLabel } from "@/v4/composer/modelTriggerDisplay.js";

/**
 * The **wording** of a sub-agent model: what is stored on the run is the canonical string
 * `providerId/modelId[$reasoningLevel]` - that is for machine backfill, not for people to read. On team plans
 * providerId is a UUID, and pasted onto the screen as-is, the first thing the user sees is a string of hex.
 *
 * So the three surfaces (confirmation window, run card, details side panel) share this one pure function: the name composition rule directly reuses the model menu's
 * (`formatProviderModelLabel`: built-in families show only the model name, custom providers show "name/model"),
 * and thinking strength reuses the thinking control's vocabulary. The canonical string itself lives only in the tooltip.
 *
 * Pure function + injected formatMessage / providerName: the same discipline as timeline-summary, this file does not touch the store.
 */
type FormatMessage = (
  descriptor: { id: string },
  values?: Record<string, string | number>,
) => string;

export interface WorkflowSubagentModelLabel {
  /** The model name on screen; **never contains providerId**. */
  name: string;
  /** The localized thinking-strength word; absent when the canonical string has no `$level`. */
  level?: string;
  /** The canonical string verbatim (trimmed), going only into the tooltip. */
  canonical: string;
}

export interface WorkflowSubagentModelDeps {
  formatMessage: FormatMessage;
  /**
   * providerId → the provider name in the session model list. When absent (or not found) it falls back to the bare modelId -
   * this is a **deliberate** fallback: even when no name can be resolved, the providerId is never put on display.
   */
  providerName?: (providerId: string) => string | undefined;
}

/** The fallback naming when the structure cannot be parsed: cut the `providerId/` prefix and the `$level` suffix, and what remains is the part a person can read. */
function fallbackName(canonical: string): string {
  const separatorIndex = canonical.indexOf("/");
  const rest = separatorIndex > 0 ? canonical.slice(separatorIndex + 1) : canonical;
  const levelIndex = rest.indexOf("$");
  const name = levelIndex > 0 ? rest.slice(0, levelIndex) : rest;
  return name.length > 0 ? name : canonical;
}

/**
 * Canonical string → the wording on screen. A parse failure (the string lacks a provider segment, or its shape does not fit the schema) does not throw: the UI is not a second
 * parser, and when unsure it falls back to the bare modelId.
 */
export function describeWorkflowSubagentModel(
  canonical: string,
  deps: WorkflowSubagentModelDeps,
): WorkflowSubagentModelLabel {
  const trimmed = canonical.trim();
  let parsed: ReturnType<typeof parseModelPickerValue> | undefined;
  try {
    parsed = parseModelPickerValue(trimmed);
  } catch {
    parsed = undefined;
  }
  if (parsed === undefined) {
    return { canonical: trimmed, name: fallbackName(trimmed) };
  }

  // When providerName is not found in the session list it falls back to the providerId itself (see sparkSessionSettingsToConfigOptions);
  // that kind of "name" is exactly what we want to block, so treat it as not found.
  const resolvedName = deps.providerName?.(parsed.providerId)?.trim();
  const providerName =
    resolvedName === undefined || resolvedName === parsed.providerId ? undefined : resolvedName;
  const name = formatProviderModelLabel(parsed.providerId, providerName, parsed.modelId);

  const rawLevel = parsed.options?.reasoningLevel;
  if (rawLevel === undefined) {
    return { canonical: trimmed, name };
  }
  // The level words share one table with the thinking control; values not in the table display as-is (a provider's custom level names).
  const labelId = thoughtLevelLabelId(rawLevel);
  return {
    canonical: trimmed,
    level: labelId === undefined ? rawLevel : deps.formatMessage({ id: labelId }),
    name,
  };
}

/** Say the model and strength in one sentence: with no level it is just the model name itself (shared by the confirmation window and the tooltip). */
export function workflowSubagentModelText(
  formatMessage: FormatMessage,
  label: WorkflowSubagentModelLabel,
): string {
  return label.level === undefined
    ? label.name
    : formatMessage(
        { id: "chat.toolCall.workflow.subagentModel.withLevel" },
        { level: label.level, model: label.name },
      );
}

/**
 * The tooltip shared by the three surfaces: one explanatory sentence (where the sub-agents run, the main agent unchanged) + a newline + the canonical string.
 * The canonical string is for machine backfill, and should appear only here.
 */
export function workflowSubagentModelTooltip(
  formatMessage: FormatMessage,
  label: WorkflowSubagentModelLabel,
): string {
  const explained = formatMessage(
    { id: "chat.toolCall.workflow.subagentModel.tooltip" },
    { model: workflowSubagentModelText(formatMessage, label) },
  );
  return `${explained}\n${label.canonical}`;
}

/**
 * The two things the card and side panel need: the name on screen (name only, the level is left to the tooltip) and the tooltip.
 * Absent when the run never specified a model - following the session model is the norm, with nothing to say.
 */
export function workflowSubagentModelCardLabel(
  canonical: string | undefined,
  deps: WorkflowSubagentModelDeps,
): { name: string; title: string } | undefined {
  if (canonical === undefined) {
    return undefined;
  }
  const label = describeWorkflowSubagentModel(canonical, deps);
  return { name: label.name, title: workflowSubagentModelTooltip(deps.formatMessage, label) };
}

/**
 * The model wording that sub-agent rows on the spine need (docs/dynamic-workflow/presentation.md "The spine"): for sub-agents whose persona named a
 * model, the model name follows the count at the row end, and the row's tooltip gets one more line with the canonical string. Indexed once by instance key `siteId@ordinal`,
 * rows only look up and never compute. Sub-agents running on the run's model do not enter the table - the summary row has already said that model.
 */
export function workflowActorModelLabels(
  actors: readonly { siteId: string; ordinal: number; model?: string }[] | undefined,
  deps: WorkflowSubagentModelDeps,
): ReadonlyMap<string, { name: string; canonical: string }> {
  const labels = new Map<string, { name: string; canonical: string }>();
  for (const actor of actors ?? []) {
    if (actor.model === undefined) continue;
    const label = describeWorkflowSubagentModel(actor.model, deps);
    labels.set(`${actor.siteId}@${actor.ordinal}`, {
      name: label.name,
      canonical: label.canonical,
    });
  }
  return labels;
}
