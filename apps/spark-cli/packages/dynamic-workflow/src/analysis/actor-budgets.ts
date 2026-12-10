/**
 * The compile-time rule of subagent tool budgets (docs/dynamic-workflow/authoring.md "A subagent search budget";
 * the 9013 row of docs/analysis.md "Diagnostics").
 *
 * The rule: a persona `budget.webSearch` must be a known number before running - the type must be a numeric literal type or a
 * union of them, each member an integer in 0-{@link MAX_WEB_SEARCH_BUDGET_PER_ASK}. The script the user sees on the confirmation window
 * therefore states plainly how many searches each subagent may run.
 *
 * The judgment is isomorphic to 9010 (actor-models.ts): judged by **type**, one rule covering inline literals, const bindings, and ternaries between literals;
 * values widened to `number` (`let`, parameters, persona objects first loaded into a variable) are exactly the class whose number is undetermined.
 * An inline object literal takes the initial-value expression syntactically and then asks its type, avoiding property widening of object literals in a `number` context -
 * `budget` nests one level, so two levels are taken.
 *
 * The runtime backstop: the engine normalizePersona drops illegal values (reachable only through type assertions), and that subagent uses the default budget.
 */

import ts from "typescript";
import type { CompileDiagnostic, WorkflowProgram } from "../compiler/compile.js";
import { MAX_WEB_SEARCH_BUDGET_PER_ASK } from "../engine/types.js";
import { initializerValueType, lastPropertyInitializer } from "./actor-models.js";
import type { SiteTable } from "./sites.js";

/** The persona `budget.webSearch` is not a pre-run-known, in-range integer. */
export const BUDGET_VALUE_CODE = 9013;

const WIDENED_BUDGET_MESSAGE =
  "A subagent's `budget.webSearch` must be known before the run starts: an integer literal " +
  `from 0 to ${MAX_WEB_SEARCH_BUDGET_PER_ASK}, a const bound to one, or a union of such ` +
  "literals. This value's type is {type}. Write the number inline in the agent() call, or add " +
  "`as const` where it is declared.";

/** Collects 9013 diagnostics. Called only on cleanly compiled programs. */
export function collectActorBudgetDiagnostics(
  workflow: WorkflowProgram,
  table: SiteTable,
): CompileDiagnostic[] {
  const { program, scriptFile, toScriptLoc } = workflow;
  const checker = program.getTypeChecker();
  const diagnostics: CompileDiagnostic[] = [];

  const checkValue = (expr: ts.Expression, type: ts.Type): void => {
    const members = type.isUnion() ? type.types : [type];
    const ok = members.every(
      (member) =>
        // The undefined brought in by an optional property means "not written", going with the default budget.
        (member.flags & (ts.TypeFlags.Undefined | ts.TypeFlags.Void)) !== 0 ||
        (member.isNumberLiteral() && isBudgetValue(member.value)),
    );
    if (ok) return;
    const loc = toScriptLoc(expr.getStart(scriptFile));
    diagnostics.push({
      code: BUDGET_VALUE_CODE,
      line: loc.line,
      column: loc.column,
      message: WIDENED_BUDGET_MESSAGE.replace("{type}", `'${checker.typeToString(type)}'`),
    });
  };

  // A non-inline literal: takes `budget` then `webSearch` level by level by type. A string persona (= system prompt) has no budget.
  const checkByType = (at: ts.Expression, type: ts.Type, path: readonly string[]): void => {
    const members = type.isUnion() ? type.types : [type];
    for (const member of members) {
      if ((member.flags & ts.TypeFlags.StringLike) !== 0) continue;
      const [key, ...rest] = path;
      if (key === undefined) continue;
      const property = checker.getPropertyOfType(member, key);
      if (property === undefined) continue;
      const propertyType = checker.getTypeOfSymbolAtLocation(property, at);
      if (rest.length === 0) {
        checkValue(at, propertyType);
      } else {
        checkByType(at, checker.getNonNullableType(propertyType), rest);
      }
    }
  };

  const checkObject = (expr: ts.Expression, path: readonly string[]): void => {
    if (ts.isParenthesizedExpression(expr)) {
      checkObject(expr.expression, path);
      return;
    }
    if (ts.isConditionalExpression(expr)) {
      checkObject(expr.whenTrue, path);
      checkObject(expr.whenFalse, path);
      return;
    }
    const [key, ...rest] = path;
    if (key === undefined) return;
    if (!ts.isObjectLiteralExpression(expr)) {
      // The name node of a shorthand `{ budget }` takes the type of the referenced binding; initializerValueType handles it too.
      checkByType(expr, initializerValueType(expr, checker), path);
      return;
    }
    const initializer = lastPropertyInitializer(expr, key);
    if (initializer === "spread") {
      checkByType(expr, checker.getTypeAtLocation(expr), path);
    } else if (initializer !== undefined) {
      if (rest.length === 0) {
        checkValue(initializer, initializerValueType(initializer, checker));
      } else {
        checkObject(initializer, rest);
      }
    }
  };

  for (const site of table.actors) {
    const persona = site.call.arguments[1];
    if (persona !== undefined) checkObject(persona, ["budget", "webSearch"]);
  }
  return diagnostics;
}

function isBudgetValue(value: number): boolean {
  return Number.isInteger(value) && value >= 0 && value <= MAX_WEB_SEARCH_BUDGET_PER_ASK;
}
