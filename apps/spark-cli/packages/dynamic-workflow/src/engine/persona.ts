// ============================================================
// The two pure functions of an actor persona: normalization (createActor) and cache identity (matchImportedActor)
// ============================================================
// Split out of engine.ts / imported-cache.ts: both answer "what in a persona counts", and living in one place is the only way
// one side does not gain a field while the other forgets to exclude it (docs/execution-engine.md "Engine-side persona").

import { MAX_WEB_SEARCH_BUDGET_PER_ASK, type PersonaBudget, type PersonaSpec } from "./types.js";

/**
 * persona normalization: a string is taken as the system prompt; a display name lands on persona.name.
 *
 * An object persona keeps only recognized keys (`budget` takes a legal integer, the rest only string values): it comes from on-the-wire JSON in the sandbox, and a persona lands verbatim into
 * the journal, into cache comparison and into the host session-creation path - an odd value a script slips in through a type assertion (`model: 42`, extra
 * keys) should not be carried all the way down. `model` absent means "the subagent model of the running run".
 */
export function normalizePersona(
  name: string | undefined,
  persona: string | PersonaSpec | undefined,
): PersonaSpec {
  const base: PersonaSpec = {};
  if (typeof persona === "string") {
    base.system = persona;
  } else if (persona !== null && typeof persona === "object") {
    if (typeof persona.name === "string") base.name = persona.name;
    if (typeof persona.system === "string") base.system = persona.system;
    if (typeof persona.model === "string") base.model = persona.model;
    const budget = normalizeBudget(persona.budget);
    if (budget !== undefined) base.budget = budget;
  }
  if (base.name === undefined && name !== undefined) base.name = name;
  return base;
}

/**
 * The part of a persona participating in cache-identity comparison: the name and the system prompt, **excluding `model`**
 * （docs/dynamic-workflow/authoring.md「Choosing a model per subagent」）。
 *
 * - swapping the model and changing the persona are not the same thing: feeding a transcript produced under an old system prompt to a new persona is identity confusion, while "this
 * subagent now runs another model" is the user explicit choice for the work **ahead** - the same rule as `AmendWorkflow` carrying
 * `subagent_model` (execution-engine.md "Subagent sessions"): finished work still imports as before,
 * the next live ask runs on the new model. Counting model into identity would rerun a whole segment when a judge model changes.
 */
export function personaIdentity(persona: PersonaSpec): PersonaSpec {
  // `budget` likewise: raising a budget is the user choice for the work ahead (amend adds budget after truncation), and should not rerun finished work.
  const { model: _model, budget: _budget, ...identity } = persona;
  void _model;
  void _budget;
  return identity;
}

/**
 * Keep only legal budget values: an integer in 0-{@link MAX_WEB_SEARCH_BUDGET_PER_ASK}. Compile-time 9013 already blocks other spellings,
 * so an odd value reaching here can only come from a type assertion; drop it and the subagent uses the default budget. Nothing left means `budget` absent entirely.
 */
function normalizeBudget(budget: unknown): PersonaBudget | undefined {
  if (budget === null || typeof budget !== "object") return undefined;
  const webSearch = (budget as PersonaBudget).webSearch;
  if (
    typeof webSearch !== "number" ||
    !Number.isInteger(webSearch) ||
    webSearch < 0 ||
    webSearch > MAX_WEB_SEARCH_BUDGET_PER_ASK
  ) {
    return undefined;
  }
  return { webSearch };
}
