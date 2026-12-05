// ============================================================
// "Compile once": one ts.Program feeds the site table, schema synthesis and lowering at the same time
// ============================================================
// Split out of dynamic-workflow-run-submit.ts (the max-lines gate): submit / amend use compileOnce; resume first takes diagnostics
// from the same Program (boundedResumeDiagnostics) and then hands it to compileProgram. Pure compilation, never touches the registry or the journal.

import { createHash } from "node:crypto";
import {
  buildAskSpecs,
  collectSites,
  collectWorldRunCommands,
  createWorkflowProgram,
  collectPhaseNames,
  collectSitePhases,
  deriveActorSubmitProfiles,
  interpret,
  lowerWorkflow,
  projectControlFlow,
  synthesizeAskSchemas,
  type CompileDiagnostic,
  type SiteTable,
  type WorkflowProgram,
} from "@spark/dynamic-workflow";
import { projectSiteGraph } from "@spark/dynamic-workflow/projections";
import { compiledHolesOf } from "./dynamic-workflow-run-holes.js";
import type { CompiledDynamicWorkflowScript } from "./dynamic-workflow-run-launch.js";

/**
 * Compile once: one ts.Program feeds the site table, schema synthesis and lowering at the same time.
 *
 * A dirty script hard-fails here and **no run is created**: the handler only calls submit on `ok`, so a dirty script reaching here
 * can only be a wiring error. The defensive check reads the program diagnostics of this same compilation, never starting a second Program
 * (that would break "compile once"). resume recompiles the journal original text with the same function - a byte-identical
 * script necessarily passes the same checks again.
 */
export function compileOnce(scriptText: string): CompiledDynamicWorkflowScript {
  return compileProgram(scriptText, createWorkflowProgram(scriptText));
}

/** The diagnostics cap in resume refusal copy (same order as the hub direct-start compile_failed). */
const RESUME_DIAGNOSTICS_MAX_CHARS = 2000;

/** The human-readable diagnostics of compile_failed: one `L:C message` per line, bounded overall. */
export function boundedResumeDiagnostics(runId: string, diagnostics: CompileDiagnostic[]): string {
  const body = [
    `The stored script of run ${runId} no longer compiles against the current workflow facade:`,
    ...diagnostics.map(
      (diagnostic) => `L${diagnostic.line}:C${diagnostic.column} ${diagnostic.message}`,
    ),
  ].join("\n");
  return body.length > RESUME_DIAGNOSTICS_MAX_CHARS
    ? `${body.slice(0, RESUME_DIAGNOSTICS_MAX_CHARS - 1)}…`
    : body;
}

/**
 * The second half of compileOnce: site table / schema synthesis / lowering over an **already-built** Program. resume first takes diagnostics
 * from the same Program and then hands it here, still "compile once" (a Program caches its own diagnostics; re-reading does not recompute).
 */
export function compileProgram(
  scriptText: string,
  workflow: WorkflowProgram,
  /**
   * An already-collected site table (the completion service collected it once before the stability recheck; no need to walk the same Program again).
   * When absent, it is collected here.
   */
  collected?: SiteTable,
): CompiledDynamicWorkflowScript {
  const diagnostics = [
    ...workflow.program.getSyntacticDiagnostics(),
    ...workflow.program.getSemanticDiagnostics(),
  ];
  if (diagnostics.length > 0) {
    throw new Error(
      `dynamic workflow submit received a script that does not typecheck (${diagnostics.length} diagnostics); no run was created`,
    );
  }

  const table = collected ?? collectSites(workflow);
  const { diagnostics: schemaDiagnostics, schemas } = synthesizeAskSchemas(workflow, table);
  if (schemaDiagnostics.length > 0) {
    throw new Error(
      `dynamic workflow submit received a script with unsupported ask result types: ${schemaDiagnostics
        .map((diagnostic) => `L${diagnostic.line}:C${diagnostic.column} ${diagnostic.message}`)
        .join("; ")}`,
    );
  }
  // The authorization face of world.run is the compile-time literal (9003) + the confirmation-window display; the driver does not hold a second command set to re-verify
  // (workflow-world-read.ts file-header item 2). A non-literal cmd was already turned back at the handler analyze stage;
  // one appearing here is a wiring error: hard-fail without creating a run.
  const worldRun = collectWorldRunCommands(workflow, table);
  if (worldRun.diagnostics.length > 0) {
    throw new Error(
      `dynamic workflow submit received a script with non-literal world.run commands (${worldRun.diagnostics.length} diagnostics); no run was created`,
    );
  }

  // buildAskSpecs is the only correct construction of askSpecs: an untyped site is explicitly recorded as {typed:false}.
  // Building from the schemas keys would make untyped sites absent wholesale, and the engine hard-fails absence as a wiring error.
  const askSpecs = buildAskSpecs(table, schemas);

  // One interpretation over **the same** Program (analyzeWorkflowScript already ran on the same text at the handler analyze stage),
  // still "compile once"; both products are read from the same core: the submit profile walks the site-graph projection,
  // and the lexical birth-phase table reads the trace directly (docs/execution-engine.md "Identity: sites, ordinals, phases").
  // resume recomputes byte-identical text with the same function; determinism holds.
  const core = interpret(workflow, table);
  const lowered = lowerWorkflow(workflow, table);

  return {
    askSpecs,
    // The submit profile of each actor site (docs/execution-engine.md "Submit profiles").
    actorSubmitProfiles: deriveActorSubmitProfiles(projectSiteGraph(core), askSpecs),
    sitePhases: collectSitePhases(core),
    lowered: lowered.code,
    // Holes (docs/execution-engine.md "Holes"): the function-body text of a filled hole is the `code` the fill hands to the engine
    // - produced by the same lowering as the rest of the script, so fill-now and replay-later execute byte-identical text; the hole
    // compile-time fact table (name / type / line) feeds the snapshot and progress payloads; the phase table is taken from the control-flow projection (holes hold
    // positions by name, same source as contracts createWorkflowPhaseNames), so the recomputed table after a fill aligns with the launch-time
    // table by the same rule.
    holeBodies: lowered.holeBodies,
    holes: compiledHolesOf(table),
    phases: collectPhaseNames(projectControlFlow(core)),
    // scriptHash ownership is **here**, not in the harness. The harness receives both scriptText and lowered,
    // and deliberately does not check they agree - checking means running the compilation once more, exactly the pass "compile once" saves
    // (harness.ts writes this down as a caller invariant). So the hash must be computed over the author original text:
    // if the harness hashed "the text it saw", the lowered path would persist the hash of the lowered function bodies,
    // while resume compares against the author original - the comparison targets would silently misalign. This function produces
    // lowered and hash from the same compilation, self-consistent by construction.
    scriptHash: createHash("sha256").update(scriptText, "utf8").digest("hex"),
  };
}
