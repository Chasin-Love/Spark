// ============================================================
// The holes of a Dynamic Workflow Run (docs/execution-engine.md "Holes"): compiled products, snapshot projection and diagnostic mapping
// ============================================================
// A hole has three read faces on the host side: `run-launched.holes` (which sites in the phase table are open holes), the
// `holes[]` on snapshot and detail (who is waiting, who was filled), and the diagnostics on a refused fill (landing in the function body or the draft). All three depend only on
// the compiled products (site table) and journal events, never touching the engine - the engine park table is read by the caller through the control face and handed in.
// This file is therefore pure synthesis rules (no I/O, no state), the same discipline as dynamic-workflow-run-observation.ts.

import type {
  DynamicWorkflowRunFillHoleDiagnostic,
  DynamicWorkflowRunHole,
} from "@spark/contracts";
import {
  collectSites,
  createWorkflowProgram,
  MODEL_UNRESOLVED_CODE,
  type CompileDiagnostic,
  type JournalStorePort,
  type ModelReference,
  type OpenHole,
  type RunEvent,
  type SiteTable,
  type StoredEvent,
} from "@spark/dynamic-workflow";
import type { RunRegistryEntry } from "./dynamic-workflow-run-observation.js";

/**
 * The cap on hole entries in a snapshot (the contracts `DynamicWorkflowRunHole` comment: <=32). One site can be reached
 * multiple times in a loop, one entry each; what exceeds the cap is repeated arrivals of the same site, and the reader already knows from the first 32 that it waits.
 */
const SNAPSHOT_MAX_HOLES = 32;

/** The placeholder when the type argument is absent (9012 requires an explicit type argument; only a script bypassing the analyzer reaches here). */
const UNKNOWN_HOLE_TYPE = "unknown";

/**
 * The compile-time facts of one hole: site id, literal name, type-argument source text, the script line of the call, and whether it is open right now.
 * Copied out of the site table instead of holding the table itself: a `SiteTable` holds the whole AST, and registry entries live until the run settles.
 */
export interface CompiledHole {
  siteId: string;
  name: string;
  type: string;
  /** The line number (1-based) of the `hole(...)` call in the script. */
  line: number;
  /** No function body = an open hole; turns false after a fill, and new holes nested in the body appear in the table with it. */
  open: boolean;
}

/** Site table -> the hole compile-time fact table (source order, open and filled alike). */
export function compiledHolesOf(table: SiteTable): CompiledHole[] {
  return table.holes.map((site) => ({
    siteId: site.id,
    name: site.name ?? site.id,
    type: site.typeText ?? UNKNOWN_HOLE_TYPE,
    line: site.loc.line,
    open: site.body === undefined,
  }));
}

/**
 * `run-launched.holes`: which indices of the declared phase table are **open holes** (docs/execution-engine.md "Holes").
 * A hole stands in the phase table by name (9012 guarantees hole names and phase-marker names never collide), so a name match is it.
 * `undefined` when the phase table is absent or has no open hole - the field is absent wholesale, the same rule as `phaseAlongside`.
 */
export function openHoleIndexes(
  phaseNames: readonly string[] | undefined,
  holes: readonly CompiledHole[],
): number[] | undefined {
  if (phaseNames === undefined) return undefined;
  const open = new Set(holes.filter((hole) => hole.open).map((hole) => hole.name));
  const indexes: number[] = [];
  phaseNames.forEach((name, index) => {
    if (open.has(name)) indexes.push(index);
  });
  return indexes.length === 0 ? undefined : indexes;
}

/** The two event kinds the snapshot projection reads; `reportItems: {limit: 0}` is the fixed shape of this read face (never touches report rows). */
const HOLE_EVENT_TYPES: RunEvent["type"][] = ["hole-reached", "hole-filled", "run-launched"];

type HoleReachedEvent = Extract<RunEvent, { type: "hole-reached" }>;
type HoleFilledEvent = Extract<RunEvent, { type: "hole-filled" }>;

/** The event read of the snapshot projection: hole events and the first `run-launched` (the cold source of the phase table), one narrow read with type filters. */
export function readRunHoleEvents(journal: JournalStorePort, runId: string): StoredEvent[] {
  return journal.listEvents(runId, { types: HOLE_EVENT_TYPES, reportItems: { limit: 0 } });
}

/**
 * Reads the **currently effective** phase table out of this batch of events: the last `hole-filled` carries the effective-script table; with no fill ever,
 * it is the `run-launched` declared table. The before / after of snapshot and cold replay both take neighbors by it.
 */
export function phaseNamesFromEvents(events: readonly StoredEvent[]): string[] | undefined {
  let names: string[] | undefined;
  for (const { event } of events) {
    if (event.type === "run-launched" && names === undefined) names = event.phaseNames;
    if (event.type === "hole-filled") names = event.phaseNames;
  }
  return names;
}

export interface ProjectRunHolesInput {
  /** The return of `readRunHoleEvents` (ascending sequence). */
  events: readonly StoredEvent[];
  /**
   * The engine current park table; `undefined` = no live engine in this process (cold row, settled, not yet attached).
   * **`waiting` holds only when it is in this table**: after the process died no promise waits, and events alone would report a hole
   * nobody asks about as waiting (docs/execution-engine.md "The run snapshot").
   */
  openHoles: readonly OpenHole[] | undefined;
  /** The hole fact table of the effective script (the source of type / line); when absent, those two entries do not appear. */
  holes: readonly CompiledHole[] | undefined;
  /** The currently effective phase table (the source of before / after); when absent, those two entries do not appear. */
  phaseNames: readonly string[] | undefined;
}

/**
 * The `holes[]` on snapshot and detail (docs/execution-engine.md "The run snapshot"): one entry per arrival,
 * in arrival order; `waiting` comes from the engine park table, `filled` from `hole-filled` events. An arrival neither waiting nor filled
 * (a previous incarnation parked at the hole and the process died) **does not appear** - resume reaches it again and records a new `hole-reached`,
 * and only then is it a waiting hole again. Zero entries returns an empty array, and the caller lets the field be absent wholesale.
 */
export function projectRunHoles(input: ProjectRunHolesInput): DynamicWorkflowRunHole[] {
  const waiting = new Set((input.openHoles ?? []).map((hole) => instanceKey(hole)));
  const filledBySite = new Map<string, HoleFilledEvent>();
  const reached: { event: HoleReachedEvent; at: number | undefined }[] = [];
  for (const stored of input.events) {
    if (stored.event.type === "hole-reached") {
      reached.push({ event: stored.event, at: stored.timeCreated });
    } else if (stored.event.type === "hole-filled") {
      filledBySite.set(stored.event.siteId, stored.event);
    }
  }
  const byId = new Map((input.holes ?? []).map((hole) => [hole.siteId, hole]));
  const out: DynamicWorkflowRunHole[] = [];
  for (const { event, at } of reached) {
    if (out.length >= SNAPSHOT_MAX_HOLES) break;
    const { siteId, ordinal } = event.instance;
    const compiled = byId.get(siteId);
    const filled = filledBySite.get(siteId);
    const isWaiting = waiting.has(instanceKey(event.instance));
    if (!isWaiting && filled === undefined) continue;
    out.push({
      siteId,
      ordinal,
      name: event.name,
      type: compiled?.type ?? UNKNOWN_HOLE_TYPE,
      ...(isWaiting
        ? { state: "waiting" as const, ...(at === undefined ? {} : { since: at }) }
        : {
            state: "filled" as const,
            filledAt: filled!.filledAt,
            ...(filled!.filledBy === undefined ? {} : { filledBy: filled!.filledBy }),
          }),
      ...(compiled === undefined ? {} : { line: compiled.line }),
      ...neighbourPhases(event.name, input.phaseNames),
    });
  }
  return out;
}

/**
 * The hole fact table of a cold row (no entry in this process): when events truly show a hole arrival and the row carries a script, build one site table
 * over the row (effective) script; otherwise `undefined`. Most runs have no holes, so this compilation is paid only when needed. A script that does not compile
 * (a row written under the old facade) also returns `undefined` - this is a read face and must not throw over one derived field.
 */
export function coldCompiledHoles(
  scriptText: string | undefined,
  events: readonly StoredEvent[],
): CompiledHole[] | undefined {
  if (scriptText === undefined) return undefined;
  if (!events.some((entry) => entry.event.type === "hole-reached")) return undefined;
  try {
    return compiledHolesOf(collectSites(createWorkflowProgram(scriptText)));
  } catch {
    return undefined;
  }
}

/**
 * The hole projection entry shared by the snapshot / detail read faces: a hot entry reads its own fact table, phase table and the engine park table on the control face;
 * a cold row rebuilds from events and the row script. When the entry is present but has no hole at all (per the compiled products), **zero reads** - that is most
 * runs, and `getTask` is polled by the tracker every second; it must not pay an event read for an empty field.
 */
export function runHolesOf(
  runId: string,
  entry: RunRegistryEntry | undefined,
  journal: JournalStorePort,
  scriptText?: string,
): DynamicWorkflowRunHole[] {
  if (entry !== undefined && (entry.holes?.length ?? 0) === 0) return [];
  const events = readRunHoleEvents(journal, runId);
  if (events.length === 0) return [];
  const live = entry !== undefined && entry.terminal === undefined;
  return projectRunHoles({
    events,
    openHoles: live ? entry.control?.openHoles() : undefined,
    holes:
      entry?.holes ?? coldCompiledHoles(scriptText ?? journal.getRun(runId)?.scriptText, events),
    phaseNames: entry?.phaseNames ?? phaseNamesFromEvents(events),
  });
}

function instanceKey(ref: { siteId: string; ordinal: number }): string {
  return `${ref.siteId}@${ref.ordinal}`;
}

/** The hole before / after neighbors in the phase table (a hole stands in the table by name); each absent when not in the table or without a neighbor. */
function neighbourPhases(
  name: string,
  phaseNames: readonly string[] | undefined,
): { before?: string; after?: string } {
  if (phaseNames === undefined) return {};
  const index = phaseNames.indexOf(name);
  if (index < 0) return {};
  const before = phaseNames[index - 1];
  const after = phaseNames[index + 1];
  return {
    ...(before === undefined ? {} : { before }),
    ...(after === undefined ? {} : { after }),
  };
}

/**
 * The diagnostic mapping on a refused fill (docs/dynamic-workflow/launch.md "The fill file"). Splicing inserts the function body into
 * the `insertedLines - 1` lines starting at script line `insertedAtLine` (the last line is the closing brace), each line padded with
 * the call indentation plus two. A diagnostic landing in a function-body line is marked `inFill`, its row/column converted to the body own coordinates; one landing on the closing-brace
 * line counts toward the call line; one landing after the insertion point shifts forward by `insertedLines` wholesale - on refusal nothing was written, the draft is still
 * the pre-splice script, and line numbers must point at it.
 */
export function mapFillDiagnostics(input: {
  diagnostics: readonly CompileDiagnostic[];
  effectiveText: string;
  body: string;
  insertedAtLine: number;
  insertedLines: number;
}): DynamicWorkflowRunFillHoleDiagnostic[] {
  const { diagnostics, insertedAtLine, insertedLines } = input;
  const firstBodyLine = insertedAtLine;
  const lastBodyLine = insertedAtLine + insertedLines - 2;
  const closingLine = insertedAtLine + insertedLines - 1;
  const effectiveLines = input.effectiveText.split("\n");
  const bodyLines = input.body.replace(/\r?\n$/u, "").split(/\r?\n/u);
  return diagnostics.map((diagnostic) => {
    const base = { message: diagnostic.message, code: diagnostic.code };
    if (diagnostic.line >= firstBodyLine && diagnostic.line <= lastBodyLine) {
      const bodyLine = diagnostic.line - firstBodyLine + 1;
      const indent =
        leadingWhitespace(effectiveLines[diagnostic.line - 1] ?? "") -
        leadingWhitespace(bodyLines[bodyLine - 1] ?? "");
      return {
        ...base,
        inFill: true,
        line: bodyLine,
        column: Math.max(1, diagnostic.column - Math.max(0, indent)),
      };
    }
    if (diagnostic.line === closingLine) {
      return { ...base, inFill: false, line: insertedAtLine - 1, column: diagnostic.column };
    }
    if (diagnostic.line > closingLine) {
      return {
        ...base,
        inFill: false,
        line: diagnostic.line - insertedLines,
        column: diagnostic.column,
      };
    }
    return { ...base, inFill: false, line: diagnostic.line, column: diagnostic.column };
  });
}

/**
 * The filled effective script names a model outside this run binding table -> 9011, one entry per name, at its first occurrence
 * (coordinates are of the effective script, converted by {@link mapFillDiagnostics}).
 *
 * Fix reason (MR !2837 review CR-01): the binding table is resolved against the catalog once at run creation and recorded on `run-launched`,
 * and a sub-agent consults it by name when creating its session. Fills used to run only compilation, so a newly written `model("accurate")` in the function body was accepted and the hole
 * released, until that sub-agent failed at startup with WorkflowActorModelUnboundError - while the user-approved launch window never
 * had that model. The fill confirmation window lists no models, so the function body can only use names already in the table; to switch models, walk AmendWorkflow.
 */
export function unboundFillModelDiagnostics(
  references: readonly ModelReference[],
  bindings: Readonly<Record<string, string>> | undefined,
): CompileDiagnostic[] {
  const bound = Object.entries(bindings ?? {});
  const available =
    bound.length === 0
      ? "this run was launched without naming any model"
      : `this run was launched with ${bound.map(([name, canonical]) => `"${name}" = ${canonical}`).join("; ")}`;
  const reported = new Set<string>();
  const diagnostics: CompileDiagnostic[] = [];
  for (const reference of references) {
    if (bindings?.[reference.name] !== undefined || reported.has(reference.name)) continue;
    reported.add(reference.name);
    diagnostics.push({
      code: MODEL_UNRESOLVED_CODE,
      line: reference.line,
      column: reference.column,
      message: `The model "${reference.name}" is not one the run can use: ${available}, and a fill can name only those. Use one of them, or drop \`model\` from the persona; to add a model, revise the run with AmendWorkflow.`,
    });
  }
  return diagnostics;
}

function leadingWhitespace(line: string): number {
  return /^[ \t]*/u.exec(line)?.[0].length ?? 0;
}
