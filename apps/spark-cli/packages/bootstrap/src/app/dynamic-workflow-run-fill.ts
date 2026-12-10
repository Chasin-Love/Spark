// ============================================================
// Dynamic Workflow Run Service: fill the function body of a waiting hole
// ============================================================
// docs/dynamic-workflow/launch.md "The `FillWorkflowHole` tool"; engine docs "Holes" -> "The fill
// service checks". This is the implementation body of `DynamicWorkflowRunPort.fillHole`, in the same posture as `retuneConcurrency`
// and housed apart from the three start entries: it mints not one run, only says one sentence to the one already in flight.
//
// The order is the whole semantics, and **refusal is zero-side-effect** (the hole keeps waiting):
//   1. Find the run (journal row + registry) -> `run_not_found`; not in flight in this process -> `hole_not_waiting`;
//   2. Read the run current script, collect the site table, find that open hole by site id -> absent / already filled -> `hole_not_waiting`;
//   3. Splice the function body into the call last argument (`spliceHoleBody`), run the submit-same
//      analysis over the **whole** effective script, then check the named models are all in this run binding table (diagnostics land inside the function body / draft) -> `compile_failed`;
//   4. Site-stability recheck (`checkSiteStability`): every old id still present, positions shifted only by inserted-line counts, every new id written by this
//      fill (carrying the filled-hole prefix, or a new hole in the body and its in-body sites) -> failing means a host fault ->
//      `fill_ids_unstable`；
//   5. Hand `holeBodies[siteId]`, the effective script and its spec table / phase table to the engine through the control face (`fillHole` writes the run row back,
//      records `hole-filled`, and releases the parked branch in one synchronous step) -> `not_waiting` / `settled` ->
//      `hole_not_waiting`；
//   6. Only after the engine accepts does the host side move: the registry entry is replaced with the effective-script facts, the draft is rewritten **in place**, `scriptPath`
//      unchanged. A draft write failure does not undo the fill - the journal is already the truth; the draft is only the handle.
//
// The only thing persisted before the engine is **the new draft of a run that had none**: its path must enter the journal with `hole-filled`
// (the cold read face finds the draft after a restart by it), and the event is recorded by the engine in the same synchronous step, so it has to be minted first. When the engine
// then refuses (race: just settled / not waiting), this just-minted file is deleted - "never delete drafts" speaks of drafts the model
// edited; a file this very call created exclusively a few milliseconds ago, seen by nobody yet, is not among them.

import { rm, writeFile } from "node:fs/promises";
import type { DynamicWorkflowRunFillHoleRequest, FillWorkflowHoleResult } from "@spark/contracts";
import {
  analyzeWorkflowScript,
  checkSiteStability,
  collectPhaseNames,
  collectSites,
  createWorkflowProgram,
  interpret,
  projectControlFlow,
  spliceHoleBody,
  type SiteTable,
  type WorkflowProgram,
} from "@spark/dynamic-workflow";
import { compileProgram } from "./dynamic-workflow-run-compile.js";
import { mapFillDiagnostics, unboundFillModelDiagnostics } from "./dynamic-workflow-run-holes.js";
import {
  isRunLiveInThisProcess,
  type RunRegistryEntry,
} from "./dynamic-workflow-run-observation.js";
import type { DynamicWorkflowRunServiceDeps } from "./dynamic-workflow-run-service.js";

/** The service internal state this module borrows; all references, this file holds no state of its own. */
export interface DynamicWorkflowRunFillContext {
  deps: DynamicWorkflowRunServiceDeps;
  runs: Map<string, RunRegistryEntry>;
  /**
   * The per-run serial fill chain (see {@link fillDynamicWorkflowHole}): runId -> the fill last queued for that run.
   * The key is deleted when the chain drains; it does not stay for the run lifetime. The service holds one map.
   */
  fillQueues: Map<string, Promise<unknown>>;
}

/**
 * Fills of the same run execute **serially**. Bug root cause (2026-09-28 review): a run can be parked at two holes at once
 * (one per future, or one per branch), and the model also puts two FillWorkflowHole calls in the same parallel batch;
 * between reading `entry.scriptText` and handing the effective script to the engine, this function awaits (minting a draft first when none exists), so a second
 * call would splice from the text **before the first fill**, and the engine `updateRunScript` would then overwrite the first function body wholesale.
 * So each fill starts only after the previous fill of that run has **fully returned**, and reads the script only on its own turn; a previous
 * refusal (even a throw) does not block the next. Different runs never queue against each other.
 */
export function fillDynamicWorkflowHole(
  ctx: DynamicWorkflowRunFillContext,
  request: DynamicWorkflowRunFillHoleRequest,
): Promise<FillWorkflowHoleResult> {
  const { runId } = request;
  const previous = ctx.fillQueues.get(runId) ?? Promise.resolve();
  const turn = previous.then(
    () => fillOnce(ctx, request),
    () => fillOnce(ctx, request),
  );
  // What hangs on the chain is the fact "finished", success or failure alike; the key is deleted when the chain drains (only the entry that is still its own).
  const settled: Promise<unknown> = turn.then(
    () => undefined,
    () => undefined,
  );
  ctx.fillQueues.set(runId, settled);
  void settled.then(() => {
    if (ctx.fillQueues.get(runId) === settled) ctx.fillQueues.delete(runId);
  });
  return turn;
}

/** The fallback name for minting a draft when the run has no name and the phase table is empty (the same fallback word as the tool side). */
const DRAFT_FALLBACK_NAME = "workflow";

type Refusal = Extract<FillWorkflowHoleResult, { ok: false }>;

async function fillOnce(
  ctx: DynamicWorkflowRunFillContext,
  request: DynamicWorkflowRunFillHoleRequest,
): Promise<FillWorkflowHoleResult> {
  const { deps, runs } = ctx;
  const { runId, holeId } = request;
  const entry = runs.get(runId);
  const record = deps.journal.getRun(runId);
  if (entry === undefined && record === undefined) {
    return refuse("run_not_found", `No run with id ${runId}.`);
  }
  // The in-flight judgment reads the **this-process registry**: the journal says running but it is absent here - that is a run of another process (or a dead one),
  // and this service cannot reach its engine. A stopped run points to ResumeWorkflowRun - resume reaches the hole again and asks once more.
  if (!isRunLiveInThisProcess(entry)) {
    const status = entry?.terminal?.status ?? record?.status;
    const hint =
      status === "stopped"
        ? `Run ${runId} is stopped; ResumeWorkflowRun it first, after which the hole asks again.`
        : status === "completed" || status === "errored"
          ? `Run ${runId} has ended (${status}); nothing is waiting.`
          : `Run ${runId} is not in flight in this session.`;
    return refuse("hole_not_waiting", hint);
  }

  // 2. The run current script (the one on the entry is exactly the one the engine holds: one fill replaces it synchronously). Read it only on its own turn -
  //    an earlier-queued fill already replaced it with the effective script carrying that function body.
  const scriptText = entry.scriptText;
  const workflow = createWorkflowProgram(scriptText);
  const before = collectSites(workflow);
  const site = before.holes.find((hole) => hole.id === holeId);
  if (site === undefined) {
    const known = before.holes.map((hole) => `${hole.id} (${hole.name ?? "?"})`).join(", ");
    return refuse(
      "hole_not_waiting",
      `${holeId} is not a hole of run ${runId}${known === "" ? "" : `; its holes are ${known}`}.`,
    );
  }
  if (site.body !== undefined) {
    return refuse("hole_not_waiting", `${holeId} of run ${runId} is already filled.`);
  }

  // 3. Splicing + the submit-same analysis (9012 and the rest of the authoring rules are inside).
  const spliced = spliceHoleBody(scriptText, before, holeId, request.body);
  if (spliced === undefined) {
    return refuse("hole_not_waiting", `${holeId} of run ${runId} cannot take a body.`);
  }
  // Model names can only come from this run binding table (see unboundFillModelDiagnostics): the table lives on the entry and fills serialize per run,
  // so what is read here is exactly the one a sub-agent consults when creating its session.
  const analysis = analyzeWorkflowScript(spliced.text);
  const diagnostics = analysis.ok
    ? unboundFillModelDiagnostics(analysis.modelReferences, entry.modelBindings)
    : analysis.diagnostics;
  if (diagnostics.length > 0) {
    return {
      ok: false,
      reason: "compile_failed",
      message: `The effective script does not compile (${diagnostics.length} diagnostic${
        diagnostics.length === 1 ? "" : "s"
      }); nothing was spliced and the hole is still waiting.`,
      diagnostics: mapFillDiagnostics({
        diagnostics,
        effectiveText: spliced.text,
        body: request.body,
        insertedAtLine: spliced.insertedAtLine,
        insertedLines: spliced.insertedLines,
      }),
    };
  }

  // 4. The stability recheck comes before the compiled products: compiling (schema synthesis, lowering) a script whose ids will misalign is wasted spend.
  const effective = createWorkflowProgram(spliced.text);
  const after = collectSites(effective);
  const stability = checkSiteStability(
    before,
    after,
    holeId,
    spliced.insertedAtLine,
    spliced.insertedLines,
  );
  if (!stability.ok) {
    deps.logger?.error?.("Dynamic workflow hole fill renumbered an existing site", undefined, {
      detail: stability.detail,
      event: "dynamic_workflow.fill.ids_unstable",
      holeId,
      module: "bootstrap.app",
      runId,
    });
    return refuse(
      "fill_ids_unstable",
      `The compiled effective script renumbered an existing site (${stability.detail}). This is a host fault, not a problem with the body; the hole is still waiting.`,
    );
  }
  const compiled = compileProgram(spliced.text, effective, after);
  const code = compiled.holeBodies[holeId];
  if (code === undefined) {
    // Splicing succeeded and stability passed, yet lowering gave no function body for this hole: only a contract drift between the analyzer and
    // lowering can do that. Report it as a host fault instead of handing undefined to the engine.
    return refuse(
      "fill_ids_unstable",
      `Lowering produced no body for ${holeId}; this is a host fault and the hole is still waiting.`,
    );
  }

  // 5. Hand to the engine (one synchronous step: swap tables, write back the effective script, record hole-filled, release the parked branch). A run without
  //    a draft gets one minted first (see the file header); its path lands in the journal with the event.
  const minted =
    entry.scriptPath === undefined ? await mintDraft(ctx, entry, spliced.text) : undefined;
  const filledBy =
    request.parentSessionId === undefined ? {} : { filledBy: String(request.parentSessionId) };
  const result = entry.control.fillHole({
    siteId: holeId,
    code,
    script: { text: spliced.text, hash: compiled.scriptHash },
    askSpecs: compiled.askSpecs,
    sitePhases: compiled.sitePhases,
    phaseNames: compiled.phases.phaseNames,
    ...(compiled.phases.holes.length === 0 ? {} : { holes: compiled.phases.holes }),
    ...filledBy,
    ...(minted === undefined ? {} : { scriptPath: minted }),
  });
  if (result === undefined || !result.ok) {
    if (minted !== undefined) await discardMintedDraft(ctx, runId, minted);
    const reason = result?.reason;
    deps.logger?.info?.("Dynamic workflow hole fill refused by the engine", {
      event: "dynamic_workflow.fill.refused",
      holeId,
      module: "bootstrap.app",
      reason: reason ?? "engine_unbound",
      runId,
    });
    return refuse(
      "hole_not_waiting",
      reason === "settled"
        ? `Run ${runId} has already settled; nothing is waiting.`
        : `Run ${runId} is not waiting at ${holeId}: it has not reached it yet, or it is already filled.`,
    );
  }

  // 6. The engine accepted: the host-side facts follow (script, hole table, phase table must describe the same script), then the draft is written.
  const previousPhases = phaseNamesOf(workflow, before);
  entry.scriptText = spliced.text;
  entry.holes = compiled.holes;
  entry.phaseNames = compiled.phases.phaseNames;
  if (minted !== undefined) entry.scriptPath = minted;
  else await rewriteDraft(ctx, entry, runId, spliced.text);
  const scriptPath = entry.scriptPath;
  deps.logger?.info?.("Dynamic workflow hole filled", {
    event: "dynamic_workflow.fill.applied",
    holeId,
    module: "bootstrap.app",
    runId,
    ...(scriptPath === undefined ? {} : { scriptPath }),
  });
  return {
    ok: true,
    phasesAdded: compiled.phases.phaseNames.filter((name) => !previousPhases.has(name)),
    ...(scriptPath === undefined ? {} : { scriptPath }),
    scriptText: spliced.text,
  };
}

function refuse(reason: Refusal["reason"], message: string): Refusal {
  return { ok: false, reason, message };
}

/** The pre-splice script phase table (the same projection rule), the comparison base of `phasesAdded`. */
function phaseNamesOf(workflow: WorkflowProgram, table: SiteTable): Set<string> {
  return new Set(collectPhaseNames(projectControlFlow(interpret(workflow, table))).phaseNames);
}

/**
 * The in-place rewrite of the draft (docs/dynamic-workflow/launch.md "The draft after a fill"): when the run has a draft, rewrite
 * that file with its path unchanged - the single exception to "a draft is never overwritten behind the model back", and this write is exactly what the model asked for.
 * Best effort: an unwritable file only gets one warn and the path stays (the file is still there, just with stale content; the log says why).
 */
async function rewriteDraft(
  ctx: DynamicWorkflowRunFillContext,
  entry: RunRegistryEntry,
  runId: string,
  text: string,
): Promise<void> {
  if (entry.scriptPath === undefined) return;
  try {
    await writeFile(entry.scriptPath, text, "utf8");
  } catch (error) {
    ctx.deps.logger?.warn?.("Dynamic workflow draft could not be rewritten after a fill", {
      errorMessage: error instanceof Error ? error.message : String(error),
      event: "dynamic_workflow.fill.draft_rewrite_failed",
      module: "bootstrap.app",
      runId,
      scriptPath: entry.scriptPath,
    });
  }
}

/**
 * A run without a draft gets one minted by the inline rules (the rules live at the tool layer, injected via deps); when minting fails (not injected, unwritable), returns
 * `undefined` - the fill still succeeds, the reply just carries no path.
 */
async function mintDraft(
  ctx: DynamicWorkflowRunFillContext,
  entry: RunRegistryEntry,
  text: string,
): Promise<string | undefined> {
  const minted = await ctx.deps.writeWorkflowDraft?.({
    cwd: entry.cwd,
    name: entry.name ?? entry.phaseNames?.[0] ?? DRAFT_FALLBACK_NAME,
    source: text,
  });
  return minted?.path;
}

/** The engine refused this fill: the draft just minted for it has been seen by nobody; delete it (see the file header). If deletion fails, only log. */
async function discardMintedDraft(
  ctx: DynamicWorkflowRunFillContext,
  runId: string,
  path: string,
): Promise<void> {
  try {
    await rm(path, { force: true });
  } catch (error) {
    ctx.deps.logger?.warn?.(
      "Dynamic workflow draft minted for a refused fill could not be removed",
      {
        errorMessage: error instanceof Error ? error.message : String(error),
        event: "dynamic_workflow.fill.minted_draft_orphaned",
        module: "bootstrap.app",
        runId,
        scriptPath: path,
      },
    );
  }
}
