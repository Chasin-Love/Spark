/**
 * Compile-time collection and diagnostics of artifacts.
 *
 * Note on terminology: the artifact of this module is the **user-facing product** - files /
 * markdown / preset boards the script publishes for the user to see via `artifact.*`. The `artifact-types.ts` in the same directory speaks of **another** artifact: the
 * typed output value of a site (for the model to see). The two are unrelated.
 *
 * Two artifact things:
 *
 * 1. `declaredArtifacts` (a compile product, after the `commands` of `collectWorldRunCommands`): the artifact list
 *    `[{id, kind}]` the script declares, deduped, sorted by id. The hub and the inspector can say **before running** what this
 *    workflow will produce from it.
 * 2. Locatable diagnostics (same family as facade-misuse): ids must be compile-time literals, labels must point to a declared preset,
 *    one id must not span two member kinds, a preset declaration should not grow inside a loop body / callback / conditional branch.
 *
 * Why ids must be compile-time literals (the same posture as `world.run` cmd and `phase` name): an id that only takes shape at runtime
 * has no displayable object - it can enter neither the "will produce" list, nor leave the "one id, two kinds" kind of rule
 * anything but the runtime path. Teach the rewrite on the cheaper side.
 *
 * The division with runtime: this pass does only **the half literals can see through**. The real gate is the engine - `ArtifactKindMismatch`
 * /`ArtifactRedeclared`/`ArtifactUndeclared`/`ArtifactCapExceeded` all backstop at runtime, because
 * the **execution order** of declarations (which runs first) is statically invisible. So this module **can only miss, never false-positive**,
 * the single exception being the hoisting diagnostic (see {@link ARTIFACT_HOISTING_CODE}).
 */

import ts from "typescript";
import type { CompileDiagnostic, ScriptLoc, WorkflowProgram } from "../compiler/compile.js";
import { ARTIFACT_CAPS, ARTIFACT_ID_PATTERN } from "../facade/artifact-caps.js";
import { isArtifactPresetOp, type ArtifactOp } from "../facade/registry.js";
import { findWorkflowBody, type ArtifactSite, type SiteTable } from "./sites.js";

/**
 * The compile-time diagnostic codes of artifacts (9001 = facade-siting, 9002 = schema, 9003 = world-run, 9004 = phase,
 * 9005/9006 = actor names, and so on). Coverage: non-literal / empty / overlong / illegal-character ids, cross-kind reuse of one id,
 * the three wrong ways of a `report` label. All are **statically certain** errors - none can injure a legal script.
 */
export const ARTIFACT_DECLARATION_CODE = 9007;

/**
 * A preset declaration growing inside a loop body / callback / conditional branch ("declare hoisted to top level, once is enough"), its own code rather than
 * reusing 9007, for exactly the reason 9005/9006 split: **different determinism**.
 *
 * Re-declaring with the **same spec** inside a loop is actually an idempotent no-op at runtime, so this clause can in theory false-positive. Accepting it
 * is an asymmetry of cost - the fix is free (move the declaration to the script top), while the cost of not reporting is a board declaration hidden
 * three callbacks deep, the reader having to run it once to know whether it was declared at all. Readers (the fixture corpus, a future lenient mode)
 * therefore need to tell it from 9007, and routing by error text is what this repo forbids everywhere.
 */
export const ARTIFACT_HOISTING_CODE = 9008;

/**
 * Two **different** ids both writing the literal `primary: true`.
 * The same determinism as 9008: marking one in each of two mutually exclusive branches runs fine at runtime, but cards and side panels only take the first deliverable,
 * and a script that cannot say which one is unfinished. Only the literal `true` counts; a computed flag is left to the engine `ArtifactPrimaryConflict`.
 */
export const ARTIFACT_PRIMARY_CONFLICT_CODE = 9009;

/** One artifact the script declares: the id and its member kind. */
export interface DeclaredArtifact {
  id: string;
  /** Member kinds (`file` / `markdown` / `chart` / `table` / `metrics` / `board`). */
  kind: ArtifactOp;
}

export interface ArtifactDeclarations {
  /** The artifact list the script declares: deduped, lexicographic by id (the same-shaped product as `declaredCommands`). */
  declaredArtifacts: DeclaredArtifact[];
  /** Locatable diagnostics; non-empty means the script cannot be submitted. */
  diagnostics: CompileDiagnostic[];
}

/** The lexical positions a preset declaration sits in where it should not. */
type HoistingContext = "loop" | "callback" | "conditional";

const HOISTING_MESSAGE: Record<HoistingContext, string> = {
  callback:
    "a preset artifact declared inside a callback: hoist it to the top level and declare it once. " +
    "A preset is a declaration, not a step — it says how the items tagged with its id are drawn, " +
    "and the tagged report() calls are what fill it in. Declaring it where the callback runs " +
    'buries it: move artifact.<kind>("<id>", spec) to the head of the script and keep only ' +
    'report(item, "<id>") in the callback.',
  conditional:
    "a preset artifact declared inside a conditional branch: hoist it to the top level and declare " +
    "it once. The card should exist from the moment the run starts (it is legitimately empty until " +
    "the first tagged report arrives), and a declaration that may or may not have run is a card " +
    "that may or may not exist. Declare it unconditionally and let the branch decide what to report.",
  loop:
    "a preset artifact declared inside a loop: hoist it to the top level and declare it once. " +
    "A preset is declared once and fed many times — the loop body is where report(item, \"<id>\") " +
    "belongs, not the declaration. Re-declaring the same spec is a no-op, but re-declaring it with " +
    "a different spec fails the whole run, so the loop is the wrong place for it either way.",
};

const NON_LITERAL_ID_MESSAGE =
  "an artifact id must be a compile-time string literal (\"report\" or a no-substitution template): " +
  "the set of artifacts a run can publish is fixed when the script is submitted, so it can be listed " +
  "before anything runs. Write the id inline; put the runtime value in the title instead " +
  '(artifact.file("report", path, { title: `Report for ${name}` })).';

const EMPTY_ID_MESSAGE =
  "an artifact id must not be empty: it is the identity the card, the version history and the " +
  'report tag all key off. Give it a short stable name ("book", "perf", "coverage").';

/**
 * Collects the artifact list and diagnostics. Non-empty diagnostics mean the script cannot be submitted (sitting with `analyzeWorkflowScript` and the world.run / phase /
 * actor-name compile-time rules).
 */
export function collectArtifactDeclarations(
  workflow: WorkflowProgram,
  table: SiteTable,
): ArtifactDeclarations {
  const diagnostics: CompileDiagnostic[] = [];
  const push = (code: number, loc: ScriptLoc, message: string): void => {
    diagnostics.push({ code, column: loc.column, line: loc.line, message });
  };
  const locOf = (node: ts.Node): ScriptLoc =>
    workflow.toScriptLoc(node.getStart(workflow.scriptFile));

  const body = findWorkflowBody(workflow.scriptFile);
  /** Function bodies of completed holes: not callbacks, and the hoisting diagnostic sees through them (see {@link hoistingContextOf}). */
  const holeBodies = new Set<ts.Node>(table.holes.flatMap((hole) => hole.body ?? []));
  /** id -> the first site using it (used to point out the earlier occurrence on a kind conflict). */
  const claimed = new Map<string, ArtifactSite>();
  /** The first site writing the literal `primary: true`; a second different id writing it again is 9009. */
  let primaryClaim: { id: string; site: ArtifactSite } | undefined;
  const declared: DeclaredArtifact[] = [];

  for (const site of table.artifacts) {
    // The id diagnostic lands on **the expression at fault** (falling back to the site position when absent, same handling as world-run:
    // arity errors are blocked by typecheck first, but diagnostic collection must not rely on that inference).
    const idLoc = site.artifactIdExpr === undefined ? site.loc : locOf(site.artifactIdExpr);
    if (site.artifactId === undefined) {
      push(ARTIFACT_DECLARATION_CODE, idLoc, NON_LITERAL_ID_MESSAGE);
      continue;
    }
    const id = site.artifactId;
    if (id === "") {
      push(ARTIFACT_DECLARATION_CODE, idLoc, EMPTY_ID_MESSAGE);
      continue;
    }
    if (id.length > ARTIFACT_CAPS.maxIdLength) {
      push(
        ARTIFACT_DECLARATION_CODE,
        idLoc,
        `artifact id "${id}" is ${id.length} characters; the limit is ${ARTIFACT_CAPS.maxIdLength}. ` +
          "The id is a key, not a description — put the prose in the title.",
      );
      continue;
    }
    if (!ARTIFACT_ID_PATTERN.test(id)) {
      push(
        ARTIFACT_DECLARATION_CODE,
        idLoc,
        `artifact id "${id}" contains characters outside [A-Za-z0-9_.-]. The id is carried verbatim ` +
          "through the journal, the artifact store and the side pane, so it is restricted to " +
          'characters that need no escaping anywhere ("build-log", "perf.p95").',
      );
      continue;
    }

    // Cross-member-kind reuse (diagnostic 4): the diagnostic lands on the **later occurrence** - the earlier kind is established fact.
    const first = claimed.get(id);
    if (first === undefined) {
      claimed.set(id, site);
      declared.push({ id, kind: site.op });
    } else if (first.op !== site.op) {
      push(
        ARTIFACT_DECLARATION_CODE,
        site.loc,
        `artifact id "${id}" is used with two different kinds: artifact.${first.op} on line ` +
          `${first.loc.line} and artifact.${site.op} here. Within one run an id belongs to exactly ` +
          "one kind — publishing it again is what mints the next VERSION, and a version cannot " +
          "change what the thing is. Give this one its own id.",
      );
    }

    // Deliverable uniqueness (9009): the diagnostic lands on the `primary` property of the **later occurrence** - the earlier mark is established fact.
    const primaryNode = primaryLiteralOf(site);
    if (primaryNode !== undefined) {
      if (primaryClaim === undefined) primaryClaim = { id, site };
      else if (primaryClaim.id !== id) {
        push(
          ARTIFACT_PRIMARY_CONFLICT_CODE,
          locOf(primaryNode),
          `artifact "${id}" is marked primary, but "${primaryClaim.id}" already is (artifact.` +
            `${primaryClaim.site.op} on line ${primaryClaim.site.loc.line}). A run has one ` +
            "deliverable — the card and the run pane lead with it. Drop primary from one of them, " +
            "or publish this content as a new version of the other id.",
        );
      }
    }

    // The hoisting diagnostic (preset family only): content members, by contrast, **often** belong in loops / conditionals (publishing a version per round,
    // adding one on failure), so this clause must never extend to that family.
    if (isArtifactPresetOp(site.op)) {
      const context = hoistingContextOf(site.call, body, holeBodies);
      if (context !== undefined) {
        push(ARTIFACT_HOISTING_CODE, site.loc, HOISTING_MESSAGE[context]);
      }
    }
  }

  // Declared **preset** ids (the legal target set of labels) and content ids are kept in two separate tables: a label pointing at a content id has its own
  // dedicated wording (it is not "this thing does not exist", but "this thing has no data face").
  const presetIds = declared.filter((entry) => isArtifactPresetOp(entry.kind)).map((e) => e.id);
  const contentIds = new Set(
    declared.filter((entry) => !isArtifactPresetOp(entry.kind)).map((e) => e.id),
  );

  for (const site of table.reports) {
    if (site.artifactIdExpr === undefined) continue; // A label-less report as usual
    const tagLoc = locOf(site.artifactIdExpr);
    if (site.artifactId === undefined) {
      push(
        ARTIFACT_DECLARATION_CODE,
        tagLoc,
        "report()'s artifact tag must be a compile-time string literal naming a preset artifact " +
          "declared in this script: the tag is how an item finds its dashboard, and a tag that only " +
          "exists at run time cannot be checked against the declarations. Write the id inline.",
      );
      continue;
    }
    const tag = site.artifactId;
    if (presetIds.includes(tag)) continue;
    if (contentIds.has(tag)) {
      push(
        ARTIFACT_DECLARATION_CODE,
        tagLoc,
        `report()'s tag "${tag}" names a file/markdown artifact, which holds content rather than a ` +
          "stream of items — there is nothing for this item to become. Tag the item with a preset " +
          "artifact (chart / table / metrics / board), or drop the tag and let the item go to the " +
          "run's Results.",
      );
      continue;
    }
    push(
      ARTIFACT_DECLARATION_CODE,
      tagLoc,
      `report()'s tag "${tag}" names no preset artifact declared in this script${describePresets(presetIds)}. ` +
        'Declare it first — artifact.chart("' +
        tag +
        '", { x, y }) at the top of the script — or drop the tag.',
    );
  }

  return { declaredArtifacts: sortDeclared(declared), diagnostics };
}

/**
 * The property literally written `primary: true` in the site opts / spec argument; absent, not an object literal, or not a
 * literal `true` (computed, spread in) all count as absent - that half is left to the engine.
 */
function primaryLiteralOf(site: ArtifactSite): ts.Node | undefined {
  const arg = site.call.arguments[isArtifactPresetOp(site.op) ? 1 : 2];
  if (arg === undefined || !ts.isObjectLiteralExpression(arg)) return undefined;
  for (const property of arg.properties) {
    if (!ts.isPropertyAssignment(property)) continue;
    const name = property.name;
    const key = ts.isIdentifier(name) || ts.isStringLiteral(name) ? name.text : undefined;
    if (key !== "primary") continue;
    return property.initializer.kind === ts.SyntaxKind.TrueKeyword ? property : undefined;
  }
  return undefined;
}

/** The tail of "the declared presets are: …"; plainer wording when there are none. */
function describePresets(presetIds: readonly string[]): string {
  if (presetIds.length === 0) return " (this script declares no preset artifacts at all)";
  return ` (declared presets: ${[...presetIds].sort().map((id) => `"${id}"`).join(", ")})`;
}

/** Dedupe (one entry per same-id same-kind), lexicographic by id. */
function sortDeclared(declared: readonly DeclaredArtifact[]): DeclaredArtifact[] {
  const seen = new Set<string>();
  const unique: DeclaredArtifact[] = [];
  for (const entry of declared) {
    const key = `${entry.id} ${entry.kind}`;
    if (seen.has(key)) continue;
    seen.add(key);
    unique.push(entry);
  }
  return unique.sort((a, b) => (a.id === b.id ? a.kind.localeCompare(b.kind) : a.id < b.id ? -1 : 1));
}

/**
 * Which improper position the call **lexically** sits in, walking outward from the call until the script body; undefined when none.
 * Reports the innermost one: closest to the line the author must change, with the most specific wording.
 *
 * Deliberately **not** counting a plain function declaration as a callback: `function setup() { artifact.chart(...) }` followed by one
 * `setup()` is a legal top-level declaration, just written differently. Arrow functions and function expressions are almost always callbacks
 * (`.map(...)`, `.then(...)`), so they count. The cost is missing the shape "declared inside a named helper that is
 * called in a loop" - which is the miss direction, consistent with the conservative stance of this module (the engine
 * `ArtifactRedeclared` still backstops).
 *
 * A completed-hole function body (`holeBodies`) does **not** count as a callback: it is spliced at the hole position, run once per arrival,
 * level with the surrounding statements, so it is seen through here and the search continues outward - a hole itself sitting in a loop / branch is still reported.
 * Why the fix (2026-09-29 testfield live run): previously every arrow counted as a callback, and a completed body happens to be an arrow, so no
 * completion could ever declare the board for the stretch it wrote, and the main agent could only give up.
 */
function hoistingContextOf(
  call: ts.CallExpression,
  body: ts.Block,
  holeBodies: ReadonlySet<ts.Node>,
): HoistingContext | undefined {
  let child: ts.Node = call;
  for (let node: ts.Node | undefined = call.parent; node !== undefined; node = node.parent) {
    if (node === body) return undefined;
    if (holeBodies.has(node)) {
      child = node;
      continue;
    }
    if (ts.isArrowFunction(node) || ts.isFunctionExpression(node) || ts.isMethodDeclaration(node)) {
      return "callback";
    }
    if (
      ts.isForStatement(node) ||
      ts.isForOfStatement(node) ||
      ts.isForInStatement(node) ||
      ts.isWhileStatement(node) ||
      ts.isDoStatement(node)
    ) {
      return "loop";
    }
    // if / ternary: only **branches** count as conditional positions, the condition expression itself does not - `if (artifact.chart(...))`
    // evaluates unconditionally, and its problem is something else (a void used as a condition), which this wording should not borrow to say.
    if (ts.isIfStatement(node) && (node.thenStatement === child || node.elseStatement === child)) {
      return "conditional";
    }
    if (ts.isConditionalExpression(node) && (node.whenTrue === child || node.whenFalse === child)) {
      return "conditional";
    }
    if (ts.isCaseClause(node) || ts.isDefaultClause(node)) return "conditional";
    child = node;
  }
  return undefined;
}
