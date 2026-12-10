// ============================================================
// Dynamic Workflow Run cold replay: journal -> the same progress payload shape as live
// ============================================================
// The `workflowRuns` projection has only memory as a source,
// empty after a restart, while dwf_event holds every event the engine emitted - the same bounded serialization fed to the projection live.
// This module re-mints them, in journal order, into DynamicWorkflowRunProgressPayload; cold materialization feeds that batch of payloads to
// the same reducer as in-memory events, so the projection before and after a restart is byte-identical.
//
// A module of its own instead of living inside observation.ts: the minting chain (toProgressPayload) is in launch.ts, and launch.ts
// already imports observation.ts (the predicates) - a reverse import would be a cycle.

import type { DwfRunSessionListItem } from "@spark/adapters/storage";
import type { DynamicWorkflowRunProgressPayload } from "@spark/contracts";
import type {
  JournalStorePort,
  ListEventsOptions,
  RunEvent,
  StoredEvent,
} from "@spark/dynamic-workflow";
import { WORKFLOW_RUNS_LIMITS } from "@spark/shared/forge-protocol-v4";
import { coldCompiledHoles } from "./dynamic-workflow-run-holes.js";
import { toProgressPayload } from "./dynamic-workflow-run-launch.js";
import { TERMINAL_RUN_STATUSES } from "./dynamic-workflow-run-observation.js";

/**
 * All progress payloads of one run, in ascending journal sequence.
 *
 * **The settlement is row-authoritative**: when the row is terminal (completed / errored / stopped), the replay final `run-settled`
 * is always minted from the row - a stored trailing `run-settled` (if any) is replaced by it, and when the tail has none (a process death, an orphan convergence rewriting only the
 * row, deliberately synthesizing no event - the journal contract is "what the engine emitted") one is appended. The same minting chain, the same resumable
 * predicate (inside toProgressPayload); the reducer `run-settled` branch already does all normalization, so no second
 * normalizer is needed here. The minted payload **exists only in this replay return value**, never written into dwf_event.
 *
 * The terminal-vocabulary rework (completed / errored / stopped) mapped only in
 * the row codec; dwf_event payloads are raw JSON - a previously written `run-settled` carries the old words
 * `cancelled` / `failed`. The original implementation stopped synthesizing when the tail already had a `run-settled`, feeding the old words raw to the reducer;
 * the reducer did not recognize the word, and the run stayed running: the card lit, Cancel clickable with nothing to cancel. The row is the
 * sole authority on status (the codec already translates old rows into new words), so the settlement is always row-derived; whatever the event vocabulary does, cold replay never
 * lies against an old event again. Under the new vocabulary both roads give byte-identical payloads (the engine `run-settled` happens to carry exactly
 * the four fields on the row), so the live-vs-cold-replay equality contract stands.
 *
 * `defaultConcurrency` is **required**, not optional: it is the host-derived field on the `run-started` payload (the wire key name is still
 * `concurrencyCeiling`), always present on the live side (computed at launch), and dropping it here would give the cold replay first payload one key fewer than
 * live - while "byte-equality of the two sides" is this module only contract. The caller passes the same
 * `resolveWorkflowDefaultConcurrency`。
 */
export function replayRunProgress(
  row: DwfRunSessionListItem,
  journal: Pick<JournalStorePort, "listEvents">,
  defaultConcurrency: number,
): DynamicWorkflowRunProgressPayload[] {
  return replayRunProgressFromEvents(
    row,
    journal.listEvents(row.runId, COLD_REPLAY_EVENT_READ),
    defaultConcurrency,
  );
}

/**
 * The shape in which cold replay (and GetWorkflowRun) reads events: all of them, except report events beyond this-run 64th come without
 * `item`（docs/dynamic-workflow/presentation.md「Cold replay」、docs/execution-engine.md
 * 「Reading the journal」）。
 *
 * Why the reduced result is byte-identical to reading everything: the reducer upserts report entries by instance and refuses new instances past 64;
 * `run-started` does not clear the table, and each report instance emits its event only once (replays are silently skipped) - so the first 64
 * report events are exactly the ones the reducer would build previews for; every later one is read only for its instance (setting `truncated`)
 * and label (counting the dashboard entry). The reason for the fix: this used to read everything, and a run that reported 65,536 entries would decode
 * about 2 GiB of items into memory when the session opened - none of which would ever be displayed.
 */
export const COLD_REPLAY_EVENT_READ: ListEventsOptions = {
  types: "all",
  reportItems: { limit: WORKFLOW_RUNS_LIMITS.maxReports },
};

/**
 * The same minting chain, but the caller has **already read** the events and passes them in.
 *
 * It exists for exactly one reason: `getRunDetail` must, within a single call, both reduce the run state and compute the situation
 * sections by event moment. Having the two sides each `listEvents` once
 * would pay twice for the same data - and this read face is the most expensive segment on long runs.
 *
 * What is passed in must be **all events of that run, in ascending sequence** (i.e. the return of `listEvents(runId, COLD_REPLAY_EVENT_READ)`);
 * the tail-settlement replacement logic depends on "the last one really is the last one".
 */
export function replayRunProgressFromEvents(
  row: DwfRunSessionListItem,
  stored: readonly StoredEvent[],
  defaultConcurrency: number,
): DynamicWorkflowRunProgressPayload[] {
  const toolCallId = row.toolCallId === undefined ? {} : { toolCallId: row.toolCallId };
  // The hole type (the derived field of `hole-reached`): the live side reads the compile product on the registry entry; there is no entry here, so we
  // rebuild the site table once from the (effective) script on the row - paying that compile **only when this batch of events really contains a hole arrival**; most
  // run has no hole at all, so cold replay stays byte-identical to before. The row script absent (an old row) means no supplement.
  const holeTypeOf = coldHoleTypeOf(row.scriptText, stored);
  // The launch anchor: the same minting chain as live, and the derived fields must match too -
  // cold-replay payloads byte-equal to live payloads is this module contract (pinned by tests). The anchor is inside this batch of events (the first
  // run-launched), so no extra journal query; a run from before the upgrade has none, and the field stays absent.
  const launched = stored.find((entry) => entry.event.type === "run-launched")?.event;
  const launchInputId =
    launched?.type === "run-launched" ? { launchInputId: launched.inputId } : {};
  // The lineage pointers share a source with live (the launch side reads them from the input or the journal row; here they are the row directly).
  const resumedFrom = row.resumedFrom === undefined ? {} : { resumedFrom: row.resumedFrom };
  // The sub-agent model and the anchor are **same-source**: the same `run-launched` event (zero SQL; dwf_run has no such column).
  // The live side reads the same canonical string back from the launch input or the same event, so the two-side payloads stay byte-identical. Present only when set.
  const subagentModel =
    launched?.type === "run-launched" && launched.subagentModel !== undefined
      ? { subagentModel: launched.subagentModel }
      : {};
  // The script-named model binding table: the same event, the same argument (the derived `model` of actor-created maps by it), so the two-side payloads
  // stay byte-identical.
  const modelBindings =
    launched?.type === "run-launched" && launched.modelBindings !== undefined
      ? { modelBindings: launched.modelBindings }
      : {};
  const terminal = TERMINAL_RUN_STATUSES.has(row.status);
  const last = stored.at(-1);
  // Replace only the **trailing** settlement: a resumed run still has its previous-life `run-settled` mid-stream, and that is real history;
  // the `run-started` right after it flips it back to running (the reducer existing semantics), so leave it alone.
  const trailingSettle = terminal && last?.event.type === "run-settled" ? last : undefined;
  const replayable = trailingSettle === undefined ? stored : stored.slice(0, -1);
  const payloads = replayable.map((entry) =>
    toProgressPayload({
      event: entry.event,
      runId: row.runId,
      sequence: entry.sequence,
      ...toolCallId,
      ...launchInputId,
      ...resumedFrom,
      ...subagentModel,
      ...modelBindings,
      concurrencyCeiling: defaultConcurrency,
      ...(holeTypeOf === undefined ? {} : { holeTypeOf }),
      ...(entry.event.type === "hole-reached" && entry.timeCreated !== undefined
        ? { reachedAt: entry.timeCreated }
        : {}),
    }),
  );
  if (!terminal) return payloads;
  const settled: RunEvent = {
    type: "run-settled",
    status: row.status,
    // A stopped row always carries a reason (when an old row decodes without it the repository already defaults to user); other statuses carry none.
    ...(row.status === "stopped" ? { stopReason: row.stopReason ?? "user" } : {}),
    ...(row.status === "stopped" && row.supersededBy !== undefined
      ? { supersededBy: row.supersededBy }
      : {}),
    ...(row.failure === undefined ? {} : { error: row.failure }),
  };
  payloads.push({
    ...toProgressPayload({
      event: settled,
      runId: row.runId,
      // The synthesized settlement must not pre-claim N+1, or the real start event after a resume would collide with it.
      sequence: trailingSettle?.sequence ?? last?.sequence ?? 0,
      ...toolCallId,
      ...launchInputId,
      ...resumedFrom,
      ...subagentModel,
      ...modelBindings,
      concurrencyCeiling: defaultConcurrency,
    }),
    ...(trailingSettle ? {} : { syntheticSettlement: true }),
  });
  return payloads;
}

/**
 * The cold-replay hole-type lookup (the derived field of `hole-reached`): the fact table is rebuilt by {@link coldCompiledHoles} only when
 * needed; without it, `type` is not supplemented and the UI falls back to showing the payload.
 */
function coldHoleTypeOf(
  scriptText: string | undefined,
  stored: readonly StoredEvent[],
): ((siteId: string) => string | undefined) | undefined {
  const holes = coldCompiledHoles(scriptText, stored);
  return holes === undefined
    ? undefined
    : (siteId) => holes.find((hole) => hole.siteId === siteId)?.type;
}
