/**
 * The compile-time command collection of world.run.
 *
 * The authorization surface of `world.run` is **approve + pin down**: cmd must be a compile-time string literal, so the command set of a script
 * is a closed set before submission - the confirmation window shows it and the driver rechecks it at execution. A cmd that only takes shape at runtime
 * has no authorization object to display, so it is a locatable diagnostic rather than a runtime refusal (teach the rewrite on the cheaper side,
 * the same posture as the facade-siting rule).
 *
 * Only the first argument is examined: the args array and opts may carry runtime values (interpolating an ask product into args is exactly
 * where a data edge comes from); what is pinned is "which command to run", not "what to run it with".
 */

import ts from "typescript";
import type { CompileDiagnostic, WorkflowProgram } from "../compiler/compile.js";
import type { SiteTable } from "./sites.js";

/** The diagnostic code for a non-literal world.run cmd (9001 = facade-siting, 9002 = schema, and so on). */
export const WORLD_RUN_LITERAL_CODE = 9003;

export interface WorldRunCommands {
  /** The command set declared by the script: deduped, lexicographic (the shape shared by the confirmation window and the driver recheck). */
  commands: string[];
  /** Locatable diagnostics for non-literal cmds; non-empty means the script cannot be submitted. */
  diagnostics: CompileDiagnostic[];
}

/**
 * Collects the world.run command set from the site table. cmd must be a hole-less string literal (`"lean"` or
 * `` `lean` `` - `ts.isStringLiteralLike` covers both; holed templates and arbitrary expressions are rejected).
 */
export function collectWorldRunCommands(
  workflow: WorkflowProgram,
  table: SiteTable,
): WorldRunCommands {
  const commands = new Set<string>();
  const diagnostics: CompileDiagnostic[] = [];
  for (const site of table.worldReads) {
    if (site.op !== "run") continue;
    const cmd = site.args[0];
    if (cmd !== undefined && ts.isStringLiteralLike(cmd)) {
      commands.add(cmd.text);
      continue;
    }
    // An arity error (absent cmd) is blocked by typecheck first: an absence reaching here means the call site should never have compiled,
    // but diagnostic collection must not rely on that inference - report by site position, rather one more locatable error.
    const loc = cmd === undefined ? site.loc : workflow.toScriptLoc(cmd.getStart());
    diagnostics.push({
      code: WORLD_RUN_LITERAL_CODE,
      column: loc.column,
      line: loc.line,
      message:
        "world.run's first argument must be a compile-time string literal (\"lean\" or a " +
        "no-substitution template): the script's command set is shown to the user at " +
        "confirmation and only those commands are executable. Move the command name out of " +
        "the variable/template, and put runtime values in the args array instead.",
    });
  }
  return { commands: [...commands].sort(), diagnostics };
}
