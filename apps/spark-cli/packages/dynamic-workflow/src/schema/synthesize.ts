import ts from "typescript";
import type { CompileDiagnostic, WorkflowProgram } from "../compiler/compile.js";
import { collectSites, type SiteTable } from "../analysis/sites.js";
import { createWorkflowProgram, collectDiagnostics } from "../compiler/compile.js";
// AskSpec is the engine input vocabulary, imported here as type-only (erased at compile time, no runtime edge). The engine side
// likewise references schema Violation type-only - both directions are pure types, no import cycle exists.
import type { AskSpec } from "../engine/types.js";
import { SchemaEmitter, SchemaRejection } from "./emit.js";
import { harvestConstraints, mergeConstraints } from "./jsdoc.js";
import type { JsonSchema } from "./types.js";
import { SCHEMA_DIAGNOSTIC_CODE } from "./types.js";

/**
 * Schema synthesis (compile side): for every "typed" ask site, emit the result
 * type T as pure JSON Schema through the checker structured view, filed by site id (like `ask#1`).
 *
 * The "typed" judgment: the ask carries an explicit type argument `x.ask<T>(...)` and T does not resolve to primitive `string`.
 * Both `ask()` and `ask<string>()` are "untyped" asks (the result is the final text; no schema emitted).
 * An unserializable T is rejected with a diagnostic located at the ask site (reusing the CompileDiagnostic shape of the analysis pipeline).
 *
 * The same pass also checks the argument serializability of `report(item)` - the same emitter, the same diagnostic channel,
 * reasons in {@link reportItemDiagnostics}. A report site **produces no schema**, only contributes diagnostics.
 */

export interface SchemaSynthesisResult {
  /** The JSON Schema of each typed ask site, filed by site id. */
  schemas: Record<string, JsonSchema>;
  /** The rejection diagnostics, located at the corresponding ask sites. */
  diagnostics: CompileDiagnostic[];
}

/**
 * The result type T of an ask site, or undefined for an "untyped" ask. This is the
 * single source of truth of the typed-ask judgment: the site table (analysis/sites.ts) keeps only `call: ts.CallExpression`, carrying no typed flag,
 * so it resolves here from the checker. Untyped = T resolving to primitive `string` (both the default argument of `ask()` and an explicit
 * `ask<string>()` are in this class; `type A = string; ask<A>()` also resolves to primitive string in the checker).
 *
 * Kept module-private: downstream (lowering/engine/driver) needs no independent predicate - a successfully launched run necessarily has zero
 * diagnostics, so `siteId in schemas` is the typed-ask test. But **do not** build the engine askSpecs from the keys of schemas on that basis:
 * untyped sites would then be absent wholesale, and the engine treats an absence as a wiring-mistake hard failure.
 * Building askSpecs always goes through {@link buildAskSpecs} (walking the site table).
 */
function askResultType(checker: ts.TypeChecker, call: ts.CallExpression): ts.Type | undefined {
  const typeNode = call.typeArguments?.[0];
  if (typeNode === undefined) return undefined;
  const type = checker.getTypeFromTypeNode(typeNode);
  return (type.flags & ts.TypeFlags.String) !== 0 ? undefined : type;
}

/**
 * The core entry: on the same checker that built the site table, emit a schema for every typed ask. Corresponding to
 * `synthesizeAskSchemas(program, siteTable)` in the docs; {@link WorkflowProgram} is taken here
 * for its `toScriptLoc` used in located diagnostics.
 */
export function synthesizeAskSchemas(
  workflow: WorkflowProgram,
  table: SiteTable,
): SchemaSynthesisResult {
  const checker = workflow.program.getTypeChecker();
  const schemas: Record<string, JsonSchema> = {};
  const diagnostics: CompileDiagnostic[] = [];

  for (const site of table.asks) {
    const type = askResultType(checker, site.call);
    if (type === undefined) continue; // Untyped ask: the result is the final text, no schema emitted

    try {
      const typeNode = site.call.typeArguments![0]!;
      const emitter = new SchemaEmitter(checker, typeNode);
      schemas[site.id] = attachTopDoc(emitter.emitTop(type), type, checker);
    } catch (error) {
      if (!(error instanceof SchemaRejection)) throw error;
      diagnostics.push({
        code: SCHEMA_DIAGNOSTIC_CODE,
        column: site.loc.column,
        line: site.loc.line,
        message: rejectionMessage(error, "ask result type"),
      });
    }
  }

  for (const site of table.reports) diagnostics.push(...reportItemDiagnostics(checker, site));

  return { diagnostics, schemas };
}

/**
 * The argument-serializability check of `report(item)`.
 *
 * Why it walks the **same checker walk, same emitter, same diagnostic channel** as ask schema synthesis:
 * a reported item and an artifact cross the journal and protocol boundaries for exactly the same reasons, so the judgment of
 * "what counts as serializable" must be one answer. Building a parallel checker means starting to maintain a second source of truth -
 * and the day the two truths diverge, it only shows up as a `{}` on some run Results panel.
 *
 * Two differences from ask:
 *   1. **No schema produced**. report has nothing to validate against - no model submits by it, and the item is a value the script itself
 *      computed. Only the yes/no of "can it serialize" is needed here; the emitted schema is thrown away.
 *   2. The type is taken from the **argument expression**, not a type argument. The facade declares the parameter `unknown` (`unknown` is
 *      legal any-JSON to the emitter), so the question is "what type is the value you actually passed".
 *      In `report(x)`, an x of `unknown` or an ordinary JSON shape passes; a `Date` / function / class instance
 *      /Promise is rejected located at the call site.
 */
function reportItemDiagnostics(
  checker: ts.TypeChecker,
  site: SiteTable["reports"][number],
): CompileDiagnostic[] {
  // A missing argument is reported by typecheck (the facade `item` is a required parameter); nothing to do here.
  if (site.item === undefined) return [];
  try {
    new SchemaEmitter(checker, site.item).emitTop(checker.getTypeAtLocation(site.item));
    return [];
  } catch (error) {
    if (!(error instanceof SchemaRejection)) throw error;
    return [
      {
        code: SCHEMA_DIAGNOSTIC_CODE,
        column: site.loc.column,
        line: site.loc.line,
        message: rejectionMessage(error, "report item type"),
      },
    ];
  }
}

/**
 * The convenience entry: one-stop synthesis from script text (typecheck -> site table -> synthesis). Gives in-package/engine-side a call site that need not
 * assemble program+table itself; analyzeWorkflowScript belongs to the analysis domain, untouched here.
 * If the script itself fails typecheck, returns its compile diagnostics without synthesizing.
 */
export function synthesizeWorkflowSchemas(scriptText: string): SchemaSynthesisResult {
  const workflow = createWorkflowProgram(scriptText);
  const compileDiagnostics = collectDiagnostics(workflow.program);
  if (compileDiagnostics.length > 0) return { diagnostics: compileDiagnostics, schemas: {} };
  return synthesizeAskSchemas(workflow, collectSites(workflow));
}

/**
 * Assembles the site table and the synthesized schemas into the engine `askSpecs`.
 *
 * **Why walk `table.asks` rather than the keys of `schemas`**: schemas are emitted only for typed sites
 * (an untyped ask result is the last-turn text, no schema emitted), while the engine requires askSpecs to cover **every**
 * ask site - an absent site is treated as a wiring-mistake hard failure (`MissingAskSpec`), because the site table and the schema synthesis
 * come from the same compilation, and an absence can only mean two artifacts stitched together. So an untyped site must be explicitly recorded as
 * `{ typed: false }`, never via a "not found means untyped" fallback: that fallback would silently degrade a typed ask -
 * no submit_result registered, the last-turn text taken as the result, schema validation gone entirely.
 *
 * This construction is correctness-critical and has exactly one spelling, so it is collected here in one place: the callers (run service, test assemblies)
 * always use it, never re-implement. The site table is the sole source of truth of identity - keys in schemas matching no site are ignored.
 */
export function buildAskSpecs(table: SiteTable, schemas: Record<string, JsonSchema>): Map<string, AskSpec> {
  const specs = new Map<string, AskSpec>();
  for (const site of table.asks) {
    const schema = schemas[site.id];
    specs.set(site.id, schema === undefined ? { typed: false } : { typed: true, schema });
  }
  return specs;
}

/** The description/constraints of a top-level type: sourced from its alias or symbol (a named interface/type alias). */
function attachTopDoc(schema: JsonSchema, type: ts.Type, checker: ts.TypeChecker): JsonSchema {
  const symbol = type.aliasSymbol ?? type.getSymbol();
  if (symbol === undefined) return schema;
  return mergeConstraints(schema, harvestConstraints(symbol, checker));
}

function rejectionMessage(error: SchemaRejection, subject: string): string {
  const where = error.path !== "$" && error.path.length > 0 ? ` (at ${error.path})` : "";
  return `unsupported ${subject}: ${error.reason}${where}`;
}
