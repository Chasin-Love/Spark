// ============================================================
// The hole branch of the workflowRuns reduction: `hole-reached` / `hole-filled`, and the hole indexes on the phase table
// ============================================================
// split out of workflow-runs-reducer.ts (the max-lines gate, the same precedent as phases / started).
// For the contract see the paragraph "The model" of "Holes on the timeline" in docs/dynamic-workflow/presentation.md, and
// apps/spark-cli/packages/dynamic-workflow/docs/execution-engine.md「Holes」。

import {
  WORKFLOW_RUNS_LIMITS,
  type WorkflowRunHole,
  type WorkflowRunState,
} from "./workflow-runs.js";
import { boundedPhaseName, nonEmptyString } from "./workflow-runs-entries.js";

/**
 * The site id of a hole: `hole#` plus 8 hex digits, the key being the hole's **name**, independent of nesting depth (minted by
 * analysis/hole-id.ts of the CLI; apps/spark-cli/packages/dynamic-workflow/docs/analysis.md "Sites").
 * The id no longer records nesting: which hole a hole is inside is read from its own phase / the `fill` on its site.
 */
export const WORKFLOW_HOLE_SITE_ID_PATTERN = /^hole#[0-9a-f]{8}$/u;

function readEpoch(value: unknown): number | undefined {
  return typeof value === "number" && Number.isFinite(value) && value >= 0
    ? Math.floor(value)
    : undefined;
}

/**
 * The carrying of `run-launched.holes` / `hole-filled.holes`: indexes point into the **accepted** `phaseNames`, so
 * out-of-range, non-integer and duplicate ones are all dropped: an out-of-range index would make the sidebar draw a dashed light on a site that does not exist. When none is left
 * it returns `undefined`: the key is not built.
 */
export function readPhaseHoles(raw: unknown, count: number): number[] | undefined {
  if (!Array.isArray(raw)) return undefined;
  const out: number[] = [];
  for (const value of raw) {
    if (typeof value !== "number" || !Number.isInteger(value)) continue;
    if (value < 0 || value >= count || out.includes(value)) continue;
    out.push(value);
    if (out.length >= WORKFLOW_RUNS_LIMITS.maxPhases) break;
  }
  return out.length === 0 ? undefined : out;
}

/**
 * The declared phase table on the payload (`run-launched` and `hole-filled` have the same shape): in declaration order, cut to the same pair of bounds as `phases`.
 * An empty table returns `undefined`, and the caller accordingly leaves the existing table alone.
 */
export function readPhaseNames(raw: unknown): string[] | undefined {
  if (!Array.isArray(raw)) return undefined;
  const names: string[] = [];
  for (const value of raw) {
    if (typeof value !== "string") continue;
    const name = value.slice(0, WORKFLOW_RUNS_LIMITS.maxPhaseNameLength);
    if (name.length === 0) continue;
    names.push(name);
    if (names.length >= WORKFLOW_RUNS_LIMITS.maxPhases) break;
  }
  return names.length === 0 ? undefined : names;
}

/**
 * `hole-reached`: the run reached an open hole, and that branch parks. Upsert by **site id**: in a loop the same site parks
 * a second ordinal, and only the latest is kept in the table; replaying the same event produces no byte change (the top-level structural comparison then returns null).
 * `name` is the whole reason this record exists (every surface labels it by name), and its absence only raises the watermark. Hitting the bound is of the same family as nodes / actors:
 * reject new entries, update existing entries as usual, and set truncated.
 */
/** Cuts the prompt to the limit: when too long, it keeps 499 characters plus `…`, and the total length is still 500. */
function boundedHolePrompt(raw: string | undefined): string | undefined {
  if (raw === undefined) return undefined;
  const max = WORKFLOW_RUNS_LIMITS.maxHolePromptLength;
  return raw.length <= max ? raw : `${raw.slice(0, max - 1)}…`;
}

export function reduceHoleReached(
  run: WorkflowRunState,
  payload: Record<string, unknown>,
): WorkflowRunState {
  const instance = payload.instance;
  if (typeof instance !== "object" || instance === null) return run;
  const siteId = nonEmptyString((instance as Record<string, unknown>).siteId);
  const ordinalRaw = (instance as Record<string, unknown>).ordinal;
  const ordinal = typeof ordinalRaw === "number" && Number.isInteger(ordinalRaw) ? ordinalRaw : 0;
  const name = boundedPhaseName(nonEmptyString(payload.name));
  if (siteId === undefined || name === undefined) return run;
  const type = nonEmptyString(payload.type)?.slice(0, WORKFLOW_RUNS_LIMITS.maxHoleTypeLength);
  const prompt = boundedHolePrompt(nonEmptyString(payload.prompt));
  // The arrival time can only be carried by the event (this module has no clock); both key names are recognized: `reachedAt` is the notification payload's word, and `since` is the projection's word.
  const since = readEpoch(payload.reachedAt) ?? readEpoch(payload.since);
  const entry: WorkflowRunHole = {
    siteId,
    ordinal,
    name,
    ...(type === undefined ? {} : { type }),
    ...(prompt === undefined ? {} : { prompt }),
    state: "waiting",
    ...(since === undefined ? {} : { since }),
  };
  const existing = run.holes ?? [];
  const index = existing.findIndex((hole) => hole.siteId === siteId);
  if (index >= 0) {
    // An existing record (including one that was filled and then reached again, which is a resume replaying to a site not yet filled): switch to waiting,
    // and when the type is absent keep the one recorded.
    const previous = existing[index]!;
    const merged: WorkflowRunHole = {
      ...entry,
      ...(entry.type === undefined && previous.type !== undefined ? { type: previous.type } : {}),
      ...(entry.prompt === undefined && previous.prompt !== undefined
        ? { prompt: previous.prompt }
        : {}),
    };
    return { ...run, holes: existing.map((hole, i) => (i === index ? merged : hole)) };
  }
  if (existing.length >= WORKFLOW_RUNS_LIMITS.maxHoles) return { ...run, truncated: true };
  return { ...run, holes: [...existing, entry] };
}

/**
 * `hole-filled`: the main agent's fill is connected into the run. Three things are done in one step: that record flips to filled, the phase table is replaced with the declared table after the fill
 * (a superset: the body of the hole expands at the hole's position), and the hole index table is renewed whole. The "running at the same time" table shifts right by insertion position:
 * the fill inserts k stations only after the hole's station, and every index > h in the old table gets +k; when the table shape does not match (it is not this kind of insertion) it is dropped,
 * better for the sidebar to draw one fewer double-line segment than to connect it to the wrong station.
 */
export function reduceHoleFilled(
  run: WorkflowRunState,
  payload: Record<string, unknown>,
): WorkflowRunState {
  const siteId = nonEmptyString(payload.siteId);
  if (siteId === undefined) return run;
  const filledAt = readEpoch(payload.filledAt);
  const filledBy = nonEmptyString(payload.filledBy)?.slice(0, 128);
  let next: WorkflowRunState = run;

  const existing = run.holes ?? [];
  const index = existing.findIndex((hole) => hole.siteId === siteId);
  if (index >= 0) {
    // The prompt exists only for the waiting body: dropped after the fill, and a settled run state does not carry it.
    const { prompt: _prompt, ...reached } = existing[index]!;
    void _prompt;
    const filled: WorkflowRunHole = {
      ...reached,
      state: "filled",
      ...(filledAt === undefined ? {} : { filledAt }),
      ...(filledBy === undefined ? {} : { filledBy }),
    };
    next = { ...next, holes: existing.map((hole, i) => (i === index ? filled : hole)) };
  }

  const phaseNames = readPhaseNames(payload.phaseNames);
  if (phaseNames === undefined) return next;
  const phaseHoles = readPhaseHoles(payload.holes, phaseNames.length);
  const phaseAlongside = shiftPhaseAlongside(run, phaseNames);
  const { phaseAlongside: _stale, phaseHoles: _staleHoles, ...rest } = next;
  void [_stale, _staleHoles];
  return {
    ...rest,
    phaseNames,
    ...(phaseAlongside === undefined ? {} : { phaseAlongside }),
    ...(phaseHoles === undefined ? {} : { phaseHoles }),
  };
}

/** The old table + "insert k stations after the hole position" -> the "running at the same time" indexes on the new table; returns undefined when the shape does not match. */
function shiftPhaseAlongside(
  run: WorkflowRunState,
  names: readonly string[],
): number[][] | undefined {
  const old = run.phaseNames;
  const alongside = run.phaseAlongside;
  if (old === undefined || alongside === undefined) return undefined;
  const inserted = names.length - old.length;
  if (inserted < 0) return undefined;
  // Find the insertion point h: the prefix old[0..h] and the suffix old[h+1..] are both identical word for word.
  let h = -1;
  for (let i = 0; i < old.length; i += 1) {
    if (old[i] !== names[i]) break;
    h = i;
  }
  if (h < 0) return undefined;
  for (let i = h + 1; i < old.length; i += 1) {
    if (old[i] !== names[i + inserted]) return undefined;
  }
  const shift = (i: number): number => (i <= h ? i : i + inserted);
  const out: number[][] = [];
  for (let i = 0; i < names.length; i += 1) {
    const source = i <= h ? i : i - inserted;
    const entry = i > h && i <= h + inserted ? [] : (alongside[source] ?? []);
    out.push(entry.map(shift));
  }
  return out.some((entry) => entry.length > 0) ? out : undefined;
}

/**
 * Strips waiting records (a new lifetime / terminal state): the truth is the in-process parked deferred, for the same reason as pendingQuestions
 * A stopped run has nobody waiting for a fill; resuming and rerunning to that site would emit another `hole-reached`. A filled record is kept across lifetimes:
 * that is code that was connected into the run, not an afterimage. When none is left the whole key is removed.
 */
export function withoutWaitingHoles(run: WorkflowRunState): WorkflowRunState {
  if (run.holes === undefined) return run;
  const kept = run.holes.filter((hole) => hole.state === "filled");
  if (kept.length === run.holes.length) return run;
  const { holes: _dropped, ...rest } = run;
  void _dropped;
  return kept.length === 0 ? rest : { ...rest, holes: kept };
}
