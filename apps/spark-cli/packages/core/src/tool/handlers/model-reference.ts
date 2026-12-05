// ============================================================
// Resolving a model reference (`subagent_model`'s string -> one selection)
// ============================================================
//
// A pure function, zero I/O: host facts are handed in through `ModelCatalogPort` (contracts'
// `interfaces/model-catalog.port.ts`), and the resolution itself stays in core. The reason for splitting is **testability** -
// the three matching tiers, case handling, tier validation and 'what to say when unresolvable' are the only places here that will change repeatedly,
// and once tangled with the port implementation they could only be pinned by integration tests.
//
// There is exactly one call site: `CreateWorkflow` / `AmendWorkflow`'s `resolveInput`. Resolution must happen **before**
// the confirmation window - the window shows the model about to take effect, and an unresolvable call should never open a window.

import type { ModelCatalogEntry, ModelSelection } from "@spark/contracts";
import {
  SPARK_MODEL_REASONING_SEPARATOR,
  formatModelPickerValue,
  parseModelPickerValue,
} from "@spark/shared/model-selection";

/**
 * The resolution result. Failures always carry `candidates`: the most useful next-step information after the model guesses a wrong name is 'so what is
 * available here', or it will only guess again with a different spelling.
 */
type ModelReferenceResolution =
  | { ok: true; selection: ModelSelection; entry: ModelCatalogEntry; canonical: string }
  | {
      ok: false;
      reason: "not_found" | "ambiguous" | "other_provider" | "disabled" | "reasoning_level_unknown";
      message: string;
      candidates: ModelCatalogEntry[];
    };

/**
 * The `not_found` list's row cap. A catalog with dozens of providers configured can list hundreds of rows, and this copy goes
 * straight into the model context - the excess swaps in a 'call ListModels for the rest' sentence, which is the road that **can reach the full set**;
 * truncation is not.
 */
const MODEL_REFERENCE_CANDIDATE_LINES = 40;

/**
 * Resolves the model name the user said into one selection. Three tiers, by specificity high to low (the order is part of the spec:
 * docs/dynamic-workflow/launch.md「`subagent_model` resolves by specificity」）：
 *
 *   1. an exact full-name hit `providerId/modelId`;
 *   2. a bare `modelId` existing under the **current session's provider** -> take it; same names under other providers do not matter;
 *   3. a bare `modelId` existing only under other providers -> `other_provider`, listing their full names.
 *
 * Tiers 2 and 3 are the provider boundary: a bare name never silently lands on another provider. The rule used to be 'a bare name hanging under
 * exactly one provider hits directly' - then the main agent, copying the skill's example, wrote a `GLM-5.3-Flash`; the session ran on the
 * team plan while that id happened to be configured only under the personal key, and the subagents all ran onto another bill - the user never asked for that.
 * From then on, cross-provider has exactly one spelling: the full name, and the skill allows writing it only when the user named that model.
 *
 * With no `current` entry in the catalog (the session model is not in the registry), there is no boundary to guard: a bare name falls back to 'unique means take it,
 * multiple means `ambiguous`'.
 *
 * All comparisons are case-insensitive: the registry gives no display name differing from `modelId`, so there is no 'search once more by label'
 * tier - the name the user says differs from the id only by case and the provider prefix.
 *
 * A disabled entry **never silently hits**: when only disabled entries match, return `disabled` with each one's reason. Silently skipping
 * it to pick another model would hand the user a model he never asked for; silently picking it would blow up only when the subagent first speaks.
 *
 * A present `$level` must be a legal tier of that model (otherwise `reasoning_level_unknown`); absent, the registry default tier is taken
 * (a model with no tiers carries no options). `canonical` is the picker form, in the registry's own spelling - from here all the way to
 * the journal's `run-launched` event, both read surfaces and the confirmation window, it is the one.
 */
export function resolveModelReference(
  text: string,
  entries: ModelCatalogEntry[],
): ModelReferenceResolution {
  const { reference, level } = splitReasoningLevel(text.trim());
  const qualified = isQualifiedReference(reference);
  const matches = matchEntries(reference, qualified, entries);
  if (matches.length === 0) return notFoundResolution(text, entries);

  const enabled = matches.filter((entry) => entry.disabledReason === undefined);
  if (enabled.length === 0) return disabledResolution(text, matches);

  // The provider boundary (tiers 2 and 3). Only **usable** matches count: if the same-named entry under the current provider is disabled, the bare name
  // likewise must not slip onto another provider - that is still a bill the user never asked for.
  const sessionEntry = entries.find((entry) => entry.current);
  const guarded = !qualified && sessionEntry !== undefined;
  const home = guarded
    ? enabled.filter((entry) => sameToken(entry.providerId, sessionEntry.providerId))
    : enabled;
  if (guarded && home.length === 0) return otherProviderResolution(text, sessionEntry, enabled);

  // The same provider/model appearing twice in the catalog is the host's problem; silently taking the first would leave 'which one did I actually pick'
  // unanswerable; with no `current` entry, a bare name hitting several providers also lands here.
  const entry = home.length === 1 ? home[0]! : home.find((candidate) => candidate.current);
  if (entry === undefined) return ambiguousResolution(text, home);

  const options = resolveReasoningOptions(entry, level);
  if (options === undefined) {
    // `resolveReasoningOptions` returns undefined only when a given tier does not match, so the level here is necessarily present.
    return reasoningLevelUnknownResolution(text, entry, level ?? "");
  }

  const selection: ModelSelection = {
    // The registry's spelling, not the user's: `canonical` must backfill verbatim into the next call.
    providerId: entry.providerId,
    modelId: entry.modelId,
    ...options,
  };
  return { ok: true, selection, entry, canonical: formatModelPickerValue(selection) };
}

/**
 * The normalized `subagent_model` -> a structured selection. **Used only in the handler**: the string reaching there already passed
 * `resolveInput`'s resolution, so an unresolvable one can only mean someone bypassed normalization - a wiring fault, called out as a wiring fault,
 * not silently dropping the user's chosen model (the subagent would quietly run on the session model, and nobody could tell).
 */
export function parseWorkflowSubagentModel(canonical: string | undefined): ModelSelection | undefined {
  if (canonical === undefined) return undefined;
  try {
    return parseModelPickerValue(canonical);
  } catch (cause) {
    throw new Error(
      `workflow subagent_model reached the handler un-canonicalised: ${canonical}`,
      { cause },
    );
  }
}

/**
 * One sentence in the result copy about the effective subagent model (shared by `CreateWorkflow` and `AmendWorkflow`, shaped after
 * `describeWorkflowConcurrencyLimit`). **Appears only when a model was set**: a run on the session model has nothing
 * to say, and an extra sentence would only make the model think it chose something.
 *
 * The half sentence in parentheses is for the model itself: it most easily reads 'the subagent changed models' as 'I changed too', then
 * restates a fake current model to the user next turn.
 */
export function describeWorkflowSubagentModel(canonical: string | undefined): string {
  if (canonical === undefined) return "";
  return ` Subagents run on ${canonical} (the main agent stays on the session model).`;
}

/** A catalog entry's canonical id (tier excluded): the same shape as `ListModels`' `id` and the failure list's rows.*/
export function formatModelCatalogId(entry: ModelCatalogEntry): string {
  return `${entry.providerId}/${entry.modelId}`;
}

/**
 * Splits out `$level`. The search start follows the provider separator (same as `parseModelPickerValue`): a provider id
 * never contains `$`, but scanning the whole string as a model name would split a malformed `a$b/c` at the wrong place.
 */
function splitReasoningLevel(text: string): { reference: string; level?: string } {
  const providerSeparatorIndex = text.indexOf("/");
  const searchFrom = providerSeparatorIndex + 1;
  const index = text.indexOf(SPARK_MODEL_REASONING_SEPARATOR, searchFrom);
  // An empty side (`$high`, `glm$`) does not count as a tier: that is a typo, let it land in not_found for the list.
  if (index <= searchFrom || index >= text.length - 1) return { reference: text };
  return { reference: text.slice(0, index), level: text.slice(index + 1) };
}

/** A `/` (with a non-empty provider segment) means a full name; everything else is treated as a bare `modelId`.*/
function isQualifiedReference(reference: string): boolean {
  return reference.indexOf("/") > 0;
}

/** The candidate set: full names compare by both segments, bare names by `modelId` (the provider boundary is the caller's to guard).*/
function matchEntries(
  reference: string,
  qualified: boolean,
  entries: ModelCatalogEntry[],
): ModelCatalogEntry[] {
  if (qualified) {
    const providerSeparatorIndex = reference.indexOf("/");
    const providerId = reference.slice(0, providerSeparatorIndex);
    const modelId = reference.slice(providerSeparatorIndex + 1);
    return entries.filter(
      (entry) => sameToken(entry.providerId, providerId) && sameToken(entry.modelId, modelId),
    );
  }
  return entries.filter((entry) => sameToken(entry.modelId, reference));
}

/**
 * Tier selection. Returning `undefined` means the given tier is illegal (the call site returns `reasoning_level_unknown` from it);
 * returning `{}` means this model carries no tiers - note this is not the same as 'the tier is an empty string', so nullish coalescing cannot be used.
 */
function resolveReasoningOptions(
  entry: ModelCatalogEntry,
  level: string | undefined,
): { options?: { reasoningLevel: string } } | undefined {
  if (level !== undefined) {
    // The registry's own spelling wins: a user-typed `HIGH` must become the catalog's `high`, or one canonical backfill deforms it.
    const matched = entry.reasoningLevels.find((candidate) => sameToken(candidate, level));
    return matched === undefined ? undefined : { options: { reasoningLevel: matched } };
  }
  if (entry.reasoningLevels.length === 0 || entry.defaultReasoningLevel === undefined) return {};
  return { options: { reasoningLevel: entry.defaultReasoningLevel } };
}

/**
 * Not found: lists the **selectable** ids. Disabled ones stay off the list - making the model pick from a roster it cannot use
 * would only buy a second failure. The current session's entry is marked `[current]`: it is the equivalent of 'set nothing', and only marked
 * does the model know picking it equals not picking.
 */
function notFoundResolution(text: string, entries: ModelCatalogEntry[]): ModelReferenceResolution {
  const candidates = entries.filter((entry) => entry.disabledReason === undefined);
  const shown = candidates.slice(0, MODEL_REFERENCE_CANDIDATE_LINES);
  const overflow = candidates.length - shown.length;
  const lines = shown.map(
    (entry) => `${formatModelCatalogId(entry)}${entry.current ? " [current]" : ""}`,
  );
  if (overflow > 0) lines.push(`… and ${overflow} more.`);
  const body =
    candidates.length === 0
      ? "No models are configured on this host."
      : ["Available models:", ...lines].join("\n");
  return {
    ok: false,
    reason: "not_found",
    message: `No configured model matches \`${text}\`. ${body}\n\nPass one of these ids, or call ListModels.`,
    candidates,
  };
}

/**
 * A bare name existing only under other providers: never cross bills for the user. The copy tells the model the rule - it most likely took the liberty of picking
 * a 'lightweight' model, and the right move is to ask the user; if the user truly named it, the full name is in the list, ready to copy.
 */
function otherProviderResolution(
  text: string,
  sessionEntry: ModelCatalogEntry,
  candidates: ModelCatalogEntry[],
): ModelReferenceResolution {
  const lines = candidates.map((entry) => formatModelCatalogId(entry));
  // The session provider uses its human-readable name: a team plan's providerId is a UUID string nobody would recognize printed.
  const sessionProvider = sessionEntry.providerLabel ?? sessionEntry.providerId;
  return {
    ok: false,
    reason: "other_provider",
    message: `\`${text}\` is not configured under the session's provider (${sessionProvider}), only under:\n${lines.join("\n")}\n\nA bare model name never moves the subagents to another provider. Do not pick one on your own: if you think it would help, ask the user first; once they asked for that model, pass its full \`providerId/modelId\`.`,
    candidates,
  };
}

/** The same name hanging under several providers, none being the current session's: the caller can only write the full name.*/
function ambiguousResolution(
  text: string,
  candidates: ModelCatalogEntry[],
): ModelReferenceResolution {
  const lines = candidates.map((entry) => formatModelCatalogId(entry));
  return {
    ok: false,
    reason: "ambiguous",
    message: `\`${text}\` is configured under more than one provider:\n${lines.join("\n")}\n\nPass the full \`providerId/modelId\` of the one you want.`,
    candidates,
  };
}

/** Only disabled entries matched: say the reasons too, or the user sees 'this model does not exist' while it plainly sits in the list.*/
function disabledResolution(
  text: string,
  candidates: ModelCatalogEntry[],
): ModelReferenceResolution {
  const lines = candidates.map(
    (entry) => `${formatModelCatalogId(entry)} — ${entry.disabledReason}`,
  );
  return {
    ok: false,
    reason: "disabled",
    message: `\`${text}\` matches a model that cannot be used on this host:\n${lines.join("\n")}\n\nResolve that with the user, or call ListModels and pick another id.`,
    candidates,
  };
}

/** An illegal tier: the model was recognized, only the tier was mistyped - so the list gives **this model's** tiers, not the whole catalog.*/
function reasoningLevelUnknownResolution(
  text: string,
  entry: ModelCatalogEntry,
  level: string,
): ModelReferenceResolution {
  const id = formatModelCatalogId(entry);
  const levels =
    entry.reasoningLevels.length === 0
      ? `${id} has no reasoning levels — drop the \`$\` suffix.`
      : `Its levels are: ${entry.reasoningLevels.join(", ")}.${
          entry.defaultReasoningLevel === undefined
            ? ""
            : ` Omit the suffix to use ${entry.defaultReasoningLevel}.`
        }`;
  return {
    ok: false,
    reason: "reasoning_level_unknown",
    message: `\`${level}\` is not a reasoning level of ${id}. ${levels}`,
    candidates: [entry],
  };
}

/** The id comparison criterion: both ends whitespace-trimmed, case-insensitive. In the registry an id is an identifier, not free text.*/
function sameToken(left: string, right: string): boolean {
  return left.trim().toLowerCase() === right.trim().toLowerCase();
}
