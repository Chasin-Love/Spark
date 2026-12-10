/**
 * The compile-time rule of subagent models (docs/dynamic-workflow/authoring.md "Choosing a model per subagent";
 * the 9010 row of docs/analysis.md "Diagnostics").
 *
 * The rule is one sentence: **the model names a script may hand to subagents are a closed set before running**. The launch tool resolves each name
 * against the host model catalog before the confirmation window (docs/dynamic-workflow/launch.md "Models the script
 * names"); the window shows the models that will take effect, and an unresolvable name is returned as 9011 with nothing run.
 *
 * The two sources of the set:
 *
 * 1. The argument of a `model("…")` call - must be a non-empty hole-less string literal (9010). A `ModelRef` can only be minted by it
 *    (in the facade it is a class with a private constructor and private members, mintable by neither `new` nor an object literal), so any value typed
 *    `ModelRef` comes from some `model()`, its name already in the set.
 * 2. The **type** of the `model` property of the persona on each `agent(name, persona)` site: must be `ModelRef`,
 *    a string literal type, or a union of them (9010). Every literal member of the union enters the set.
 *
 * Why judge by **type** rather than by syntactic literal: with `const FLASH = "…"`, `hard ? "a" : "b"`, `MODELS[k]`
 * the runtime value is undetermined, but the value set is already computed by the checker - judged by type, one rule covers
 * inline literals, const bindings and ternaries at once, while a value widened to `string` (`let`, a parameter, a holed template, a persona object first
 * loaded into a variable) is exactly the class whose set is not closed.
 *
 * Why an inline persona object literal **takes the initial-value expression of `model` syntactically** and asks its type, rather than asking the type of the whole
 * object: object-literal property types widen when the contextual type contains no literal type (`{ model: "x" }` in
 * the `AgentPersona` context has property type `string`), so judging by the object type would false-positive the most common shape. The type of the initial-value
 * expression itself is unaffected by this widening.
 *
 * Unlike actor-names.ts (9005/9006), this diagnostic has **no runtime backstop**: no second place downstream checks "what a subagent
 * model may be". The host failing to find a binding at session build only makes that one ask fail loudly (reachable only through a type assertion),
 * and that is already after the confirmation window. So here rather over-report than miss.
 *
 * Incidentally: `ModelRef` does not exist at runtime (lowering erases `model("x")` into `"x"`, and the sandbox has no such class),
 * so a script referencing `ModelRef` in **value position** (`x instanceof ModelRef`) is also reported here as 9010,
 * rather than left as a runtime ReferenceError.
 */

import ts from "typescript";
import type { CompileDiagnostic, ScriptLoc, WorkflowProgram } from "../compiler/compile.js";
import { facadeMemberOf, valueFunctionOfSymbol } from "../facade/registry.js";
import { findWorkflowBody, resolveSymbol, type SiteTable } from "./sites.js";

/** The model name is not closed (the persona `model` type, the `model()` argument, a `ModelRef` in value position). */
export const MODEL_REFERENCE_CODE = 9010;

/**
 * A model name in the script fails to resolve against the host model catalog (absent, ambiguous, disabled, wrong tier). **Not** a diagnostic this package produces
 * - the compiler does not know which models the host configured - but one the launch tool (packages/core) reports after `resolveInput`,
 * located by {@link ModelReference}; the code lives here so the two places share one number and the diagnostic table stays single.
 */
export const MODEL_UNRESOLVED_CODE = 9011;

/** One model name the script may hand to subagents, and one position where it appears in the script. */
export interface ModelReference {
  /** The name, **verbatim** as the script wrote it: the runtime persona carries exactly this string, and the launch binding table keys on it. */
  name: string;
  line: number;
  column: number;
}

export interface ActorModels {
  /** One entry per occurrence, in discovery order (`model()` calls first, then the `agent()` sites). */
  references: ModelReference[];
  /** 9010; non-empty means the script cannot be submitted. */
  diagnostics: CompileDiagnostic[];
}

/** The uniform explanation for a rejected `model` value: gives three ways to fix, so the author gets it right in one pass. */
const WIDENED_MODEL_MESSAGE =
  "A subagent's `model` must be known before the run starts: a string literal, a union of " +
  'string literals, or a ModelRef from model("…"). This value\'s type is {type}, which could ' +
  "be any model name. Write the name inline, add `as const` where it is declared, or declare " +
  "the candidates with model() and choose among those ModelRefs at run time.";

const MODEL_CALL_MESSAGE =
  "model() takes the model name as a non-empty string literal (a model id or " +
  '"providerId/modelId", optionally with "$level"): every model a script can use is checked ' +
  "against the configured models before the run starts. Put runtime choices in which ModelRef " +
  "you pass, not in the name.";

const MODEL_REF_VALUE_MESSAGE =
  "ModelRef exists only as a type: at run time a ModelRef is its model name. Use it in type " +
  "positions only; compare ModelRefs directly or keep a table keyed by your own choice.";

/** Collects the model-name set and 9010 diagnostics. Called only on cleanly compiled programs. */
export function collectActorModels(workflow: WorkflowProgram, table: SiteTable): ActorModels {
  const { program, scriptFile, toScriptLoc } = workflow;
  const checker = program.getTypeChecker();
  const references: ModelReference[] = [];
  const diagnostics: CompileDiagnostic[] = [];
  const locOf = (node: ts.Node): ScriptLoc => toScriptLoc(node.getStart(scriptFile));
  const report = (at: ts.Node, message: string): void => {
    const loc = locOf(at);
    diagnostics.push({ code: MODEL_REFERENCE_CODE, column: loc.column, line: loc.line, message });
  };
  const collect = (name: string, at: ts.Node): void => {
    const loc = locOf(at);
    references.push({ column: loc.column, line: loc.line, name });
  };

  // 1. model() calls and value-position ModelRefs: one pass through the whole script body (nested functions included - the model table is often at top level,
  //    but a model() written inside a helper is equally in the set).
  const walk = (node: ts.Node): void => {
    if (ts.isCallExpression(node)) {
      if (valueFunctionOfSymbol(resolveSymbol(node.expression, checker)) === "model") {
        const arg = node.arguments[0];
        if (arg !== undefined && ts.isStringLiteralLike(arg) && arg.text.trim().length > 0) {
          collect(arg.text, arg);
        } else {
          report(arg ?? node, MODEL_CALL_MESSAGE);
        }
      }
    } else if (ts.isIdentifier(node) && isModelRefClass(resolveSymbol(node, checker))) {
      if (!isTypePosition(node)) report(node, MODEL_REF_VALUE_MESSAGE);
    }
    ts.forEachChild(node, walk);
  };
  walk(findWorkflowBody(scriptFile));

  // 2. The persona model on each agent() site.
  const checkModelValue = (expr: ts.Expression, type: ts.Type): void => {
    const members = type.isUnion() ? type.types : [type];
    for (const member of members) {
      // The undefined brought in by an optional property means "no model chosen", not a name.
      if ((member.flags & (ts.TypeFlags.Undefined | ts.TypeFlags.Void)) !== 0) continue;
      if (isModelRefType(member)) continue;
      if (member.isStringLiteral()) {
        if (member.value.trim().length > 0) {
          collect(member.value, expr);
          continue;
        }
      }
      report(expr, WIDENED_MODEL_MESSAGE.replace("{type}", `'${checker.typeToString(type)}'`));
      return;
    }
  };

  const checkPersona = (persona: ts.Expression): void => {
    if (ts.isParenthesizedExpression(persona)) {
      checkPersona(persona.expression);
      return;
    }
    if (ts.isConditionalExpression(persona)) {
      checkPersona(persona.whenTrue);
      checkPersona(persona.whenFalse);
      return;
    }
    if (ts.isObjectLiteralExpression(persona)) {
      const modelExpr = lastPropertyInitializer(persona, "model");
      if (modelExpr === "spread") {
        checkPersonaType(persona);
      } else if (modelExpr !== undefined) {
        checkModelValue(modelExpr, initializerValueType(modelExpr, checker));
      }
      return;
    }
    checkPersonaType(persona);
  };

  // Not an inline object literal: the model property is taken by the type of the argument. A string persona (= system prompt) has no model.
  const checkPersonaType = (persona: ts.Expression): void => {
    const type = checker.getTypeAtLocation(persona);
    const members = type.isUnion() ? type.types : [type];
    for (const member of members) {
      if ((member.flags & ts.TypeFlags.StringLike) !== 0) continue;
      const property = checker.getPropertyOfType(member, "model");
      if (property === undefined) continue;
      checkModelValue(persona, checker.getTypeOfSymbolAtLocation(property, persona));
    }
  };

  for (const site of table.actors) {
    const persona = site.call.arguments[1];
    if (persona !== undefined) checkPersona(persona);
  }

  return { diagnostics, references };
}

/**
 * The initial-value expression of the **last-written** `key` property in an inline object literal. If a spread follows it, the spread may override it,
 * returning `"spread"` to hand over to by-type judgment; `key` never written but a spread present also returns `"spread"`; neither means undefined.
 * Shared by the persona `model` (9010) and `budget.webSearch` (9013, actor-budgets.ts).
 */
export function lastPropertyInitializer(
  literal: ts.ObjectLiteralExpression,
  key: string,
): ts.Expression | "spread" | undefined {
  let found: ts.Expression | "spread" | undefined;
  for (const property of literal.properties) {
    if (ts.isSpreadAssignment(property)) {
      found = "spread";
    } else if (ts.isPropertyAssignment(property) && propertyNameText(property.name) === key) {
      found = property.initializer;
    } else if (ts.isShorthandPropertyAssignment(property) && property.name.text === key) {
      found = property.name;
    }
  }
  return found;
}

/** The type of the initial-value expression itself (without object-literal property widening); a shorthand `{ model }` takes the type of the referenced binding. */
export function initializerValueType(expr: ts.Expression, checker: ts.TypeChecker): ts.Type {
  const parent = expr.parent;
  if (ts.isShorthandPropertyAssignment(parent) && parent.name === expr) {
    const value = checker.getShorthandAssignmentValueSymbol(parent);
    if (value !== undefined) return checker.getTypeOfSymbolAtLocation(value, expr);
  }
  return checker.getTypeAtLocation(expr);
}

function propertyNameText(name: ts.PropertyName): string | undefined {
  if (ts.isIdentifier(name) || ts.isStringLiteralLike(name) || ts.isNumericLiteral(name)) {
    return name.text;
  }
  return undefined;
}

/** The `ModelRef` class symbol in the facade. */
function isModelRefClass(symbol: ts.Symbol | undefined): boolean {
  const member = facadeMemberOf(symbol);
  return (
    member !== undefined &&
    member.container === undefined &&
    member.member === "ModelRef" &&
    symbol !== undefined &&
    (symbol.flags & ts.SymbolFlags.Class) !== 0
  );
}

/** Whether this type is the facade `ModelRef` (its instance type). */
function isModelRefType(type: ts.Type): boolean {
  return isModelRefClass(type.getSymbol());
}

/** Whether the identifier sits in a type position (`x: ModelRef`, `typeof ModelRef`, on the qualified-name chain of `A.ModelRef`). */
function isTypePosition(node: ts.Identifier): boolean {
  let parent: ts.Node = node.parent;
  while (ts.isQualifiedName(parent)) parent = parent.parent;
  return ts.isTypeReferenceNode(parent) || ts.isTypeQueryNode(parent);
}
