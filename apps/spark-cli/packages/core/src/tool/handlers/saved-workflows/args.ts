// ============================================================
// Saved workflows - argument validation.
// ============================================================
//
// Validation happens **before the confirmation window**: with arguments passed wrong there is nothing worth the user's adjudication, and popping a doomed window only
// interrupts the model's own fix-it loop with a void decision. This is the same principle as CreateWorkflow's treatment of uncompilable scripts
// (the `prepareApproval` comment in create-workflow.ts).

import type { SavedWorkflowArgDeclaration, SavedWorkflowArgsDeclaration } from "@spark/contracts";

export type WorkflowArgsValidation =
  | { ok: true; args: Record<string, unknown> }
  | { ok: false; errors: string[] };

/**
 * Validates the caller's arguments against the declarations and fills defaults.
 *
 * Collects **all** violations and returns them at once, instead of bailing on the first: handed "missing pr, and an extra
 * prNumber was passed", the model fixes both in one go; handed "missing pr" it fixes once and trips again.
 *
 * A workflow declaring no args errs on any argument - it cannot read them, and silently dropping them would make the caller believe the arguments
 * took effect.
 */
export function validateWorkflowArgs(
  declaration: SavedWorkflowArgsDeclaration | undefined,
  provided: Record<string, unknown> | undefined,
): WorkflowArgsValidation {
  const declared = declaration ?? {};
  const given = provided ?? {};
  const errors: string[] = [];
  const args: Record<string, unknown> = {};

  const declaredNames = Object.keys(declared);
  for (const key of Object.keys(given)) {
    if (declared[key] !== undefined) continue;
    errors.push(
      declaredNames.length === 0
        ? `unknown argument '${key}': this workflow declares no arguments`
        : `unknown argument '${key}' (declared: ${declaredNames.join(", ")})`,
    );
  }

  for (const [key, spec] of Object.entries(declared)) {
    const supplied = given[key];
    // Absent and explicit undefined are treated alike: JSON cannot transmit undefined, so the two can only be the same thing.
    if (supplied === undefined) {
      if (spec.default !== undefined) {
        // Defaults and passed values take **the same** type check: an argument declared number but defaulted to "3"
        // is wrong the moment it is saved; it should not wait to blow up when the script reads it.
        const failure = typeMismatch(key, spec, spec.default, "default value");
        if (failure === undefined) args[key] = spec.default;
        else errors.push(failure);
        continue;
      }
      if (spec.required === true) errors.push(`missing required argument '${key}'`);
      continue;
    }

    const failure = typeMismatch(key, spec, supplied, "value");
    if (failure === undefined) args[key] = supplied;
    else errors.push(failure);
  }

  return errors.length > 0 ? { ok: false, errors } : { ok: true, args };
}

/**
 * The explanation on a type mismatch, `undefined` on a match.
 *
 * `json` accepts anything - its very meaning is "no checking here", so even null is a legal json value. The three primitives judge by
 * typeof; `number` additionally rejects NaN and Infinity, since they cannot cross into the sandbox through JSON, and passing them would only move
 * a readable error into the script as a `null`.
 */
function typeMismatch(
  key: string,
  spec: SavedWorkflowArgDeclaration,
  value: unknown,
  what: string,
): string | undefined {
  const describe = (expected: string): string =>
    `argument '${key}': expected ${expected}, got ${describeValue(value)} (${what})`;

  switch (spec.type) {
    case "string":
      return typeof value === "string" ? undefined : describe("a string");
    case "number":
      return typeof value === "number" && Number.isFinite(value)
        ? undefined
        : describe("a finite number");
    case "boolean":
      return typeof value === "boolean" ? undefined : describe("a boolean");
    case "json":
      return undefined;
  }
}

function describeValue(value: unknown): string {
  if (value === null) return "null";
  if (Array.isArray(value)) return "an array";
  return `a ${typeof value}`;
}
