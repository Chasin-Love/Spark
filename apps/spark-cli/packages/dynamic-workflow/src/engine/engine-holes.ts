/**
 * Holes (docs/execution-engine.md "Holes"): the script asks the main agent for a stretch of code, and the run stops at that spot waiting for it.
 *
 * Unlike escalation - which lives inside the driver executing one ask, invisible to the engine core - a hole is a Boundary A
 * call: the script itself is waiting for it, so the engine owns it the way it owns an ask, minus one driver. One further
 * fundamental difference from an ask: **no journal row**. A hole is not a node that settles a result by itself; what a completion produces is already
 * written on the run row as the effective script (`updateRunScript`), and when resume replays the effective script the body executes inline, the shim never crosses
 * the wire, and `hole-reached` never appears again.
 *
 * This module holds the engine hole state (the parking table + the code table of this-lifetime completions); the method bodies are free functions, reading
 * and writing the engine other private state through the {@link EngineState} seam; only thin delegates remain on WorkflowEngine (split reason:
 * engine.ts hit the oxlint max-lines limit of 400 lines).
 */

import type { EngineState } from "./engine-state.js";
import type { AskSpec, InstanceRef, WorkflowError } from "./types.js";

/**
 * The cap (characters) of the prompt on `hole-reached` and on notifications: the same
 * ruler as the escalation-notification question / context (docs/dynamic-workflow/transcript-and-notifications.md). The excess is truncated, ending with `…`.
 */
export const HOLE_PROMPT_MAX_CHARS = 4000;

/** The truncation marker: takes the place of the last character, the truncated total length landing exactly on the cap. */
const ELLIPSIS = "…";

/**
 * One completion (docs/execution-engine.md "The engine's part"). `code` is written by neither the main agent nor
 * the harness: it is the `holeBodies[siteId]` the **effective script** itself lowered, walking the same
 * two passes as the rest of the script (sites rewritten by node identity, then transpile), so filling now and replaying later execute byte-identical text.
 * The spec table and phase table are the effective script's: supersets of the original tables, the new sites all written by this completion (validated by the run service).
 * The engine never parses a site id: a hole id is a name key, just a string to the engine.
 */
export interface HoleFill {
  siteId: string;
  /** The effective-script `holeBodies[siteId]`: the text of `(async () => { … })`. */
  code: string;
  /** The effective script (two columns written back onto the run row in one stroke). */
  script: { text: string; hash: string };
  /** The ask spec table of the effective script (a superset of the original table). */
  askSpecs: ReadonlyMap<string, AskSpec>;
  /** The site -> lexical birth-phase table of the effective script. */
  sitePhases: ReadonlyMap<string, string>;
  /** The phase table of the effective script, holes taking positions by name (`hole-filled` carried verbatim). */
  phaseNames: string[];
  /** The indexes of still-uncompleted holes in `phaseNames`. */
  holes?: number[];
  /** The session that completed it. */
  filledBy?: string;
  /** The draft path this completion minted for a run without one (verbatim into `hole-filled`; see the event field comment). */
  scriptPath?: string;
}

/**
 * The result of `fillHole`. Both no-ops **write nothing, emit nothing**: `not_waiting` - no branch parked under this site, and no code
 * remembered for it this lifetime; `settled` - the run has settled.
 */
export type FillHoleResult = { ok: true } | { ok: false; reason: "not_waiting" | "settled" };

/** A hole still waiting (for the snapshot projection, docs/execution-engine.md "The run snapshot"). */
export interface OpenHole {
  siteId: string;
  ordinal: number;
  name: string;
  /** The parking moment (epoch millis); readers compute "how long it has waited" from it. */
  since: number;
}

/** A hole completed this lifetime. */
export interface FilledHole {
  siteId: string;
  filledAt: number;
  filledBy?: string;
}

interface ParkedHole {
  instance: InstanceRef;
  name: string;
  since: number;
  resolve: (value: { code: string }) => void;
  reject: (reason: WorkflowError) => void;
}

interface RememberedFill {
  code: string;
  filledAt: number;
  filledBy?: string;
}

/** The engine hole state: the per-site parking table and the completion memory of this lifetime. Pure in-memory, born with the engine instance; resume starts from empty tables. */
export class HoleRegistry {
  /** Site -> the branches parked under it (one site can hold several ordinals at once). */
  private readonly parked = new Map<string, ParkedHole[]>();
  /** Site -> the completion remembered this lifetime (a later `hole` is answered directly, never parked). */
  private readonly filled = new Map<string, RememberedFill>();

  constructor(private readonly now: () => number) {}

  /** Returns the remembered code when the site is completed, otherwise undefined. */
  remembered(siteId: string): string | undefined {
    return this.filled.get(siteId)?.code;
  }

  /** Parks a branch under the site, returning its promise. */
  park(instance: InstanceRef, name: string): Promise<{ code: string }> {
    return new Promise<{ code: string }>((resolve, reject) => {
      const list = this.parked.get(instance.siteId) ?? [];
      list.push({ instance, name, since: this.now(), resolve, reject });
      this.parked.set(instance.siteId, list);
    });
  }

  /** Whether this site has a parked branch or a remembered completion (the inverse of the `fillHole` not_waiting criterion). */
  isWaitingOrFilled(siteId: string): boolean {
    return (this.parked.get(siteId)?.length ?? 0) > 0 || this.filled.has(siteId);
  }

  /** The current moment (epoch millis): the `filledAt` of `hole-filled` and the memory share one instant. */
  clock(): number {
    return this.now();
  }

  /** Remembers the completion and releases every branch parked under the site. */
  release(siteId: string, code: string, filledAt: number, filledBy: string | undefined): void {
    this.filled.set(siteId, { code, filledAt, ...(filledBy === undefined ? {} : { filledBy }) });
    const list = this.parked.get(siteId) ?? [];
    this.parked.delete(siteId);
    for (const entry of list) entry.resolve({ code });
  }

  /** Run settlement: parked branches are all rejected with the settlement error (same posture as ask cancellation); the completion memory is kept. */
  rejectAll(error: WorkflowError): void {
    const lists = [...this.parked.values()];
    this.parked.clear();
    for (const list of lists) for (const entry of list) entry.reject(error);
  }

  open(): OpenHole[] {
    const out: OpenHole[] = [];
    for (const list of this.parked.values()) {
      for (const entry of list) {
        out.push({
          siteId: entry.instance.siteId,
          ordinal: entry.instance.ordinal,
          name: entry.name,
          since: entry.since,
        });
      }
    }
    return out;
  }

  filledList(): FilledHole[] {
    return [...this.filled.entries()].map(([siteId, fill]) => ({
      siteId,
      filledAt: fill.filledAt,
      ...(fill.filledBy === undefined ? {} : { filledBy: fill.filledBy }),
    }));
  }
}

/** Truncates the prompt to the cap before recording (the excess ends with `…`, the truncated total length landing exactly on the cap). */
export function boundHolePrompt(prompt: string): string {
  if (prompt.length <= HOLE_PROMPT_MAX_CHARS) return prompt;
  return prompt.slice(0, HOLE_PROMPT_MAX_CHARS - ELLIPSIS.length) + ELLIPSIS;
}

/**
 * The Boundary A `hole`: mints the ordinal (`nextOrdinal` also stamps the birth phase), parks, records `hole-reached`.
 * **Park first, then record the event**: the event fans out synchronously via driver.emit, and a listener completing synchronously inside emit must be able to hit
 * the parking table, otherwise it gets `not_waiting`. A completed site is answered immediately with the remembered code, never parked, never recorded
 * - the shim never crosses the wire when resume replays the effective script anyway; this is only the same rule on the engine side.
 */
export function reachHole(
  state: EngineState,
  holes: HoleRegistry,
  siteId: string,
  name: string,
  prompt: string | undefined,
): Promise<{ code: string }> {
  if (state.isRunSettled()) return Promise.reject(state.runError());
  const ordinal = state.nextOrdinal(siteId);
  const remembered = holes.remembered(siteId);
  if (remembered !== undefined) return Promise.resolve({ code: remembered });
  const instance: InstanceRef = { siteId, ordinal };
  const promise = holes.park(instance, name);
  state.record({
    type: "hole-reached",
    instance,
    name,
    ...(prompt === undefined ? {} : { prompt: boundHolePrompt(prompt) }),
  });
  return promise;
}

/**
 * The method body of `fillHole` (docs/execution-engine.md "The engine's part"): in one synchronous step - swapping the spec table
 * and phase table (the caller's job, see `swapTables`), writing the effective script, recording `hole-filled`, remembering the code, releasing every parked
 * branch. Both no-ops write nothing, emit nothing.
 */
export function fillHole(
  state: EngineState,
  holes: HoleRegistry,
  fill: HoleFill,
  swapTables: (
    askSpecs: ReadonlyMap<string, AskSpec>,
    sitePhases: ReadonlyMap<string, string>,
  ) => void,
): FillHoleResult {
  if (state.isRunSettled()) return { ok: false, reason: "settled" };
  if (!holes.isWaitingOrFilled(fill.siteId)) return { ok: false, reason: "not_waiting" };
  swapTables(fill.askSpecs, fill.sitePhases);
  state.journal.updateRunScript(state.runId, fill.script.text, fill.script.hash);
  const filledAt = holes.clock();
  state.record({
    type: "hole-filled",
    siteId: fill.siteId,
    filledAt,
    ...(fill.filledBy === undefined ? {} : { filledBy: fill.filledBy }),
    phaseNames: fill.phaseNames,
    ...(fill.holes === undefined ? {} : { holes: fill.holes }),
    ...(fill.scriptPath === undefined ? {} : { scriptPath: fill.scriptPath }),
  });
  holes.release(fill.siteId, fill.code, filledAt, fill.filledBy);
  return { ok: true };
}
