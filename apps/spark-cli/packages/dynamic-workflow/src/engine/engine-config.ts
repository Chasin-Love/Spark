/**
 * The engine construction config ({@link EngineConfig}). The definition moved from engine.ts into this file: that file hit the oxlint
 * max-lines limit (400 lines), and this config is pure types, read once by the constructor. The public surface is unchanged - engine.ts
 * re-exports it in place, and the reference paths of src/index.ts and the harness stay verbatim.
 */

import type { RunLaunchConfig } from "./engine-launch.js";
import type { AskSpec, Caps, ImportedRunCache, ValidateFn, WorkflowDriver } from "./types.js";

/** The engine construction config. */
export interface EngineConfig {
  runId: string;
  driver: WorkflowDriver;
  caps: Caps;
  /**
   * The static spec of each ask site (typed + schema). **Must cover every ask site in the script** -
   * the site table and the schema synthesis come from the same compilation, so an absence can only be a wiring mistake, and the engine treats it as a hard error
   * (MissingAskSpec). An untyped site is explicitly recorded as `{ typed: false }`.
   */
  askSpecs: ReadonlyMap<string, AskSpec>;
  /** The injected schema validator (the core does not import the schema implementation). */
  validate: ValidateFn;
  /**
   * The compile-time table of site -> birth-phase name (`collectSitePhases`, docs/execution-engine.md "Identity: sites,
   * ordinals, phases"). **Lexical first** when minting an instance: a site in the table gets the table phase stamped; only one not in the table (a helper called from two places,
   * a call before the first marker, an old compilation artifact) falls back to the most recent marker the script passed. Absent means an empty table.
   */
  sitePhases?: ReadonlyMap<string, string>;
  /** run metadata (persisted into dwf_run, written only at this createRun; resume does not overwrite the record). */
  scriptText?: string;
  /**
   * The display name of the run (the optional `input.name` of `CreateWorkflow`). The engine never reads it, only persisting it
   * together with `scriptText` at run creation - the host enumeration surface labels the run by it. See {@link RunRecord.name}.
   */
  name?: string;
  /**
   * The hash of the script text. Compared against the journal-recorded value at resume: both present and different rejects this resume
   * (a V1 resume is only valid for a byte-identical script).
   */
  scriptHash?: string;
  /**
   * The arguments of this run (validated and backfilled). The engine never reads them, only persisting them with `scriptText` at run creation;
   * sandbox-side injection goes through the harness spawn payload, not the engine. See {@link RunRecord.args}.
   */
  args?: Record<string, unknown>;
  parentSessionId?: string;
  cwd?: string;
  /**
   * The CreateWorkflow tool-call id that initiated the run (see {@link RunRecord.toolCallId}).
   * The engine never reads it, only persisting it with the rest of the metadata at createRun.
   */
  toolCallId?: string;
  /**
   * Which predecessor run this run revises (see {@link RunRecord.resumedFrom}). The engine never reads it,
   * only persisting it with the rest of the metadata at createRun - the import-cache build lives in the run service, not the core.
   */
  resumedFrom?: string;
  /**
   * The anchor of the round that initiated the run. The engine never reads it, only recording one `run-launched`
   * right after the first `run-started` of the run lifetime; a resume hitting an existing row does not record again (the anchor is unique across lifetimes).
   * `phaseNames` rides along with the anchor: the script-declared phase table, likewise never read by the engine, only persisted into the journal. `phaseAlongside`
   * aligns with it positionally (indexes into the same table), riding along under the same rules.
   * `subagentModel` rides along too: the subagent selection of this run (the canonical picker string), likewise never read by the engine - the model surface is entirely
   * host-side (bootstrap workflow-actor-model.ts), and the host reads it back from this event with zero SQL.
   * `scriptPath` rides along under the same rules: which file this run script comes from (absolute path); the engine never reads it, and the host reads it back
   * from this event for the model surface.
   */
  launch?: RunLaunchConfig;
  /**
   * The usage starting point at run creation: the predecessor run `spentTokens`. Given on the amend path, absent on a fresh submit (= start the ledger from zero);
   * useless on the resume path even if given - usage restores from the row when it hits.
   *
   * The semantics is "this run reports the cost of the whole lineage": each predecessor number is itself cumulative, so chained revisions
   * sum by construction and nobody walks the `resumed_from` chain. A cache hit adds no money (that spend is inside this inherited value);
   * only the live turns run this time add on top.
   */
  inheritedTokens?: number;
  /**
   * The amend-resume import cache ({@link ImportedRunCache}). **Pure data injection** - the core stays a
   * zero-I/O deterministic state machine: reading the predecessor journal, walking the `resumed_from` chain, resolving transcript sources all happen in the
   * run service; the engine only gets a built table and matches by runtime identity (actor name + persona,
   * `{op,args}` content + occurrence order). Absent means this is not a revision continuation.
   */
  importedCache?: ImportedRunCache;
  /**
   * Clock injection. The core itself never reads the clock; the only reader is holes (docs/execution-engine.md "Holes") - the parked moment
   * `since` and the filled moment `filledAt` are observations for readers computing "how long it waited", entering no decision, no
   * inputHash, and no replay comparison. Default `Date.now`; tests inject a fixed value.
   */
  now?: () => number;
}
