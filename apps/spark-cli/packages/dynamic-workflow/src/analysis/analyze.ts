import { collectDiagnostics, createWorkflowProgram } from "../compiler/compile.js";
import type { CompileDiagnostic } from "../compiler/compile.js";
import { collectSites } from "./sites.js";
import { collectFacadeMisuse } from "./facade-misuse.js";
import { collectWorldRunCommands } from "./world-run.js";
import { collectArtifactDeclarations, type DeclaredArtifact } from "./artifacts.js";
import { collectPhaseMarkerDiagnostics } from "./phases.js";
import { collectHoleDiagnostics } from "./hole-sites.js";
import { collectDuplicateActorNames, FANOUT_ACTOR_NAME_CODE } from "./actor-names.js";
import { collectActorBudgetDiagnostics } from "./actor-budgets.js";
import { collectActorModels, type ModelReference } from "./actor-models.js";
import { interpret } from "./interpret.js";
import { projectSiteGraph } from "./graph.js";
import { projectCausalityGraph, type CausalityGraph } from "./causality-graph.js";
import { projectControlFlow, type ControlFlowGraph } from "./flow-graph.js";
import { projectHandoffGraph, type HandoffGraph } from "./handoff-graph.js";
import type { AnalysisCore } from "./core.js";
import type { SiteGraph } from "./types.js";

/**
 * Result of analyzing a workflow script: the same diagnostics `compileWorkflowScript`
 * produces, plus the analysis core and its two projected views.
 *
 * `ok` means "submittable": any diagnostic clears it. The core and the graphs are present
 * whenever the script was analyzable at all, which is *almost* the same thing — the one
 * diagnostic that leaves them in place is {@link FANOUT_ACTOR_NAME_CODE} (a static actor
 * name inside a fan-out). That clause describes a **run-time** failure, not something that
 * stops the analysis: the shape is perfectly analyzable, and withholding the graph would
 * hide the picture exactly when the author needs it to see which fan-out to fix. So:
 * graphs present ⟸ ok, but not the converse.
 */
export interface AnalyzeResult {
  diagnostics: CompileDiagnostic[];
  ok: boolean;
  /**
   * The all-in-one analysis artifact: taint
   * facts + temporal trace, position-free. `graph` and `causality` are pure projections
   * of it — deriving them again later needs the core only, never the script.
   */
  core?: AnalysisCore;
  graph?: SiteGraph;
  /** The presentation-level happens-before view. */
  causality?: CausalityGraph;
  /** Where execution can go next, per occurrence and per phase. */
  flow?: ControlFlowGraph;
  /** Who takes part in each phase and who hands off to whom. */
  handoff?: HandoffGraph;
  /**
   * The script-declared **user-facing artifacts**: `[{id, kind}]`, deduped, sorted by id.
   * A compile product of the same family as the world.run command set - what this workflow will produce is sayable before running.
   * Unlike the graph, it is **given as usual** when diagnostics are non-empty (it is a fact read directly from the site table, depending on no interpretation).
   */
  declaredArtifacts: DeclaredArtifact[];
  /**
   * Every model name the script may hand to subagents, one entry per occurrence (docs/dynamic-workflow/authoring.md "Choosing a
   * model per subagent"). The launch tool resolves them against the host model catalog before the confirmation window
   * (docs/dynamic-workflow/launch.md "Models the script names"). The same rule as `declaredArtifacts`:
   * an empty array when compilation fails, given as usual while authoring diagnostics are present.
   */
  modelReferences: ModelReference[];
}

/**
 * Typecheck a workflow script and, when clean, interpret it. The pipeline is
 * createWorkflowProgram -> collectSites (the site-table substrate) -> interpret (the
 * fused taint-fixpoint + temporal walk, minting the {@link AnalysisCore}) ->
 * projectSiteGraph / projectCausalityGraph (pure projections of the core).
 *
 * Between the site table and the interpretation runs the facade-siting check
 * ({@link collectFacadeMisuse}): a facade callable that escapes into value space has
 * no site, so the graph cannot represent it. Its diagnostics are surfaced exactly like
 * typechecker diagnostics — `ok: false`, graphs withheld.
 */
export function analyzeWorkflowScript(scriptText: string): AnalyzeResult {
  const workflow = createWorkflowProgram(scriptText);
  const diagnostics = collectDiagnostics(workflow.program);
  // On compile failure / facade escape even the site table is untrustworthy, so the artifact list can only be empty (default, not absence: the reader
  // always gets an array and never has to distinguish "no artifacts" from "analysis failed" at every consumption point).
  if (diagnostics.length > 0) {
    return { declaredArtifacts: [], diagnostics, modelReferences: [], ok: false };
  }

  const table = collectSites(workflow);
  const misuse = collectFacadeMisuse(workflow, table);
  if (misuse.length > 0) {
    return { declaredArtifacts: [], diagnostics: misuse, modelReferences: [], ok: false };
  }

  // The literal cmd check of world.run sits with misuse: a command that only takes shape at runtime has no displayable authorization
  // object (the command set the confirmation window shows closes at compile time), so it is the same kind of
  // compile-time teach-the-rewrite error as "a facade call must have a site". Phase markers likewise: a non-literal
  // name and a marker in a non-statement position both have nothing to point to.
  // Literal actor duplicate names sit likewise: the main gate of the rule is at runtime (the engine createActor DuplicateActorName);
  // this pass only pulls the half literals can see through forward to the cheaper side.
  // The three passes report together - the author sees everything to change at once.
  const worldRun = collectWorldRunCommands(workflow, table);
  // The compile-time rules of artifacts sit likewise: ids are compile-time literals, labels point to a
  // declared preset, one id never spans two member kinds - all three are of the class "better teach the rewrite now than blow up at runtime".
  const artifacts = collectArtifactDeclarations(workflow, table);
  // The closedness of the subagent model-name set (9010) sits likewise: a model name that only takes shape at runtime has nothing resolvable,
  // displayable before the confirmation window (docs/dynamic-workflow/authoring.md "Choosing a model per subagent").
  const models = collectActorModels(workflow, table);
  const authoring = [
    ...worldRun.diagnostics,
    ...artifacts.diagnostics,
    ...models.diagnostics,
    // Subagent tool budgets (9013) sit likewise: the script on the confirmation window states how many searches each subagent may run
    // （docs/dynamic-workflow/authoring.md「A subagent's search budget」）。
    ...collectActorBudgetDiagnostics(workflow, table),
    ...collectPhaseMarkerDiagnostics(workflow, table),
    // The compile-time hole rules (9012) sit likewise (docs/dynamic-workflow/authoring.md "Holes").
    ...collectHoleDiagnostics(workflow, table),
    ...collectDuplicateActorNames(workflow, table),
  ];
  // Static actor names in fan-out (9006) is the only one in this batch that does **not** withhold the graph: it says the script would
  // hit DuplicateActorName when run, not "this code cannot be analyzed" - the shape itself is perfectly analyzable, and withholding the graph would only
  // take the picture away exactly when the author needs it to locate which fan-out is at fault. It still clears `ok` (submission stays blocked).
  // A side benefit: the analysis corpus can therefore still pin the graph product of the "static name in fan-out" shape, otherwise a blocking
  // compile-time diagnostic would make its own shape inexpressible in the corpus.
  const withholding = authoring.filter((d) => d.code !== FANOUT_ACTOR_NAME_CODE);
  if (withholding.length > 0) {
    return {
      declaredArtifacts: artifacts.declaredArtifacts,
      diagnostics: authoring,
      modelReferences: models.references,
      ok: false,
    };
  }

  // One interpretation feeds everything: the core carries the taint facts AND the
  // temporal trace, and both graphs project off it without touching the AST again.
  const core = interpret(workflow, table);
  const graph = projectSiteGraph(core);
  const causality = projectCausalityGraph(core, graph);
  return {
    causality,
    core,
    declaredArtifacts: artifacts.declaredArtifacts,
    diagnostics: authoring,
    flow: projectControlFlow(core),
    graph,
    handoff: projectHandoffGraph(core, causality, graph),
    modelReferences: models.references,
    ok: authoring.length === 0,
  };
}
