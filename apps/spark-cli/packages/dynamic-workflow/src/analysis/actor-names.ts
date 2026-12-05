/**
 * A compile-time courtesy diagnostic for duplicate named actors.
 *
 * The rule itself is **runtime**: the engine checks duplicates of non-empty effective names in createActor, a hit being a run-level failure
 * (`DuplicateActorName`). The reason: a named actor is the identity key for cache import on amend-resume,
 * and any run is a potential predecessor of a future revision - duplicate names in the predecessor make import matching ambiguous.
 *
 * Here is **the half literals can see through**, in two clauses:
 *
 * 1. **Same name in two places**: when the effective names of two `agent(...)` sites are the same string literal, report a
 *    locatable diagnostic at the later one, letting the author rename on the cheaper side instead of failing mid-run. Any dynamic ingredient
 *    (`` `worker-${i}` ``, an identifier, a spread, a shorthand property) is skipped outright - only the runtime can check those.
 * 2. **Static names in fan-out**: an `agent("x")` site running inside a fan-out body builds a new
 *    actor per element, all sharing one name - one site, N duplicate names, the runtime loudly fails for sure.
 *
 * Clause 1 **can only miss, never false-positive**: skipping a possibly-duplicate site costs nothing (the engine backstops), while injuring a
 * legal script blocks the submission.
 *
 * The collection of `.map` may have only <=1
 * element, making such a script actually legal at runtime, so this clause can in theory false-positive. Accepting it is an asymmetry of cost -
 * the fix is free (a per-element name `` `x-${item}` `` or going anonymous), while the cost of not reporting is the model burning a whole run
 * before learning the rule. `paths.map((p) => agent("reviewer").ask(…))` is exactly the textbook fan-out shape,
 * and silently leaving it to the runtime is the worst grade.
 *
 * Fan-out judgment **reuses the site-table classification** (`IterationCandidate` of `analysis/sites.ts`: array methods with inline
 * callbacks + `for...of`), never minting its own loop recognition. The cost: plain `for` / `while` /
 * `do` loops are not in that classification and so not covered by this clause - they fall back to the old posture of clause 1 (unseen, left to the runtime).
 * That is exactly the miss direction, consistent with the conservative stance of this module.
 *
 * Both the `CreateWorkflow` and
 * `SaveWorkflow` handlers run `analyzeScript` first (this diagnostic is in the `analyzeWorkflowScript`
 * authoring batch), early-returning with diagnostics on `!ok`, **never submitting / never persisting**, so a 9005/9006 truly
 * blocks submission and saving. But the run service `compileOnce` (the recompile of submit and resume) rechecks only
 * three things - typecheck / schema / world.run literals - **not** this diagnostic - so it is not an
 * enforced gate on the submit path; do not treat it as load-bearing: the authority on name uniqueness is always the engine createActor runtime recheck.
 */

import ts from "typescript";
import type { CompileDiagnostic, WorkflowProgram } from "../compiler/compile.js";
import type { SiteTable } from "./sites.js";

/** Same literal name in two places (clause 1). 9001 = facade-siting, 9002 = schema, 9003 = world-run, 9004 = phase. */
export const DUPLICATE_ACTOR_NAME_CODE = 9005;

/**
 * A static name inside a fan-out body (clause 2), its own code rather than reusing 9005.
 *
 * The two clauses are one rule, but their **determinism differs**: 9005 appears only on a statically certain duplicate; 9006 is the clause above that deliberately
 * accepts false positives. Readers therefore need to tell them apart - especially the analysis-side fixture corpus:
 * those scripts never execute, existing only to pin graph shapes, and the combination of static name + fan-out is precisely the shape **the analyzer must handle correctly**
 * (`ActorNode.family`, actor labels), so the corpus exempts 9006 while staying strict on 9005.
 * Sharing one code would force telling them apart by matching the message text, and routing by error text is what this repo forbids everywhere.
 */
export const FANOUT_ACTOR_NAME_CODE = 9006;

/**
 * Collects literal duplicate-name diagnostics. Non-empty means the script cannot be submitted (sitting with the compile-time
 * rules of `analyzeWorkflowScript` and world.run / phase).
 */
export function collectDuplicateActorNames(
  workflow: WorkflowProgram,
  table: SiteTable,
): CompileDiagnostic[] {
  const diagnostics: CompileDiagnostic[] = [];
  const claimed = new Map<string, ts.CallExpression>();
  // The fan-out body collection comes from the site-table IterationCandidate (inline callback bodies of array methods + for...of
  // loop bodies), the same concept `ActorNode.fanOutId` uses to judge "whether a site lands inside a fan-out body".
  const fanOutBodies = new Set<ts.Node>(table.iterations.map((iteration) => iteration.body));
  for (const site of table.actors) {
    // The site-table `site.name` is **unusable** here: it falls back to the binding name (`const planner = agent()`
    // recorded as "planner"), a display label for the graph, not the runtime effective name. What is needed here is the value the engine
    // will see, so it reads from the argument itself.
    const name = staticEffectiveName(site.call);
    if (name === undefined || name === "") continue;
    const first = claimed.get(name);
    if (first === undefined) claimed.set(name, site.call);
    const loc = workflow.toScriptLoc(site.call.getStart(workflow.scriptFile));
    // One site gets at most one report: the fan-out clause is more specific (even its fix differs - per-element names rather than a different name),
    // so it takes priority. The name is still registered as usual, and later same-named sites report as they should.
    if (isInsideFanOut(site.call, fanOutBodies)) {
      diagnostics.push({
        code: FANOUT_ACTOR_NAME_CODE,
        column: loc.column,
        line: loc.line,
        message:
          `this agent(...) runs once per element of a fan-out but its name "${name}" is a fixed ` +
          `string, so every element creates a different actor under the same name — the run ` +
          `fails with DuplicateActorName as soon as the collection holds more than one item. ` +
          `An actor name must be unique within a run: it is the identity key an amended re-run ` +
          `matches its imported cache against. Build a per-element name (\`${name}-\${item}\`), ` +
          `or drop the name — anonymous actors are legal (they just never reuse cached work).`,
      });
      continue;
    }
    if (first === undefined) continue;
    // The diagnostic lands on the **later occurrence**: the earlier name is established fact; what needs changing is the later one.
    const firstLoc = workflow.toScriptLoc(first.getStart(workflow.scriptFile));
    diagnostics.push({
      code: DUPLICATE_ACTOR_NAME_CODE,
      column: loc.column,
      line: loc.line,
      message:
        `two actors are named "${name}" (the first is on line ${firstLoc.line}): an actor name ` +
        `must be unique within a run. The name is the identity key an amended re-run matches ` +
        `its imported cache against, and any run can become the predecessor of one, so a ` +
        `repeated name makes that match ambiguous. Give this one its own name, or drop the ` +
        `name entirely — anonymous actors are legal (they just never reuse cached work).`,
    });
  }
  return diagnostics;
}

/**
 * Whether the call **lexically** lands inside some fan-out body. Walks the parent chain from the call itself (the call may itself be the body:
 * the shorthand arrow body of `paths.map((p) => agent("x"))`); hitting any candidate body counts.
 */
function isInsideFanOut(call: ts.CallExpression, fanOutBodies: ReadonlySet<ts.Node>): boolean {
  for (let node: ts.Node | undefined = call; node !== undefined; node = node.parent) {
    if (fanOutBodies.has(node)) return true;
  }
  return false;
}

/**
 * The statically knowable **effective name** of an `agent(...)` call, otherwise undefined (= skip).
 *
 * The same rule as the engine `normalizePersona`: persona.name overrides the name argument; a string persona is a
 * system prompt and carries no name. Anything unseeable through anywhere means giving up as a whole - rather miss than misreport.
 *
 * The facade `AgentPersona` **declares no name today**, so any persona a script can write never carries a name, and the effective name
 * always falls to the name argument. This persona paragraph therefore never fires now; it is kept to stay in sync with normalizePersona,
 * not to take effect today - once the facade grows a name and this still judged by the name argument, an actor renamed through persona would be
 * **false-positived**, and a false positive blocks a legal script (a miss costs nothing: the engine backstops at runtime).
 */
function staticEffectiveName(call: ts.CallExpression): string | undefined {
  const [nameArg, personaArg] = call.arguments;
  if (personaArg !== undefined && !ts.isStringLiteralLike(personaArg)) {
    if (!ts.isObjectLiteralExpression(personaArg)) return undefined; // A dynamic persona: may carry a name
    for (const property of personaArg.properties) {
      // A spread may bring in a name; statically undecidable.
      if (ts.isSpreadAssignment(property)) return undefined;
      // A computed key (`{ ["na" + "me"]: … }`) is equally undecidable: it **may well be** name. The whole attempt must be abandoned here rather
      // than `continue` - continue would fall back to the name argument, asserting the persona did not rename, which is a
      // guess, and a wrong guess lands exactly on the false-positive side (blocking a legal script).
      if (property.name !== undefined && ts.isComputedPropertyName(property.name)) return undefined;
      if (property.name === undefined || !isNameKey(property.name)) continue;
      if (!ts.isPropertyAssignment(property)) return undefined; // shorthand / method: dynamic
      return ts.isStringLiteralLike(property.initializer)
        ? property.initializer.text
        : undefined;
    }
    // No name in the object literal, falling back to the name argument.
  }
  return nameArg !== undefined && ts.isStringLiteralLike(nameArg) ? nameArg.text : undefined;
}

/** Whether a property key is **statically certain** to be `name` (computed keys are abandoned wholesale at the call site, never reaching here). */
function isNameKey(key: ts.PropertyName): boolean {
  return (ts.isIdentifier(key) || ts.isStringLiteralLike(key)) && key.text === "name";
}
