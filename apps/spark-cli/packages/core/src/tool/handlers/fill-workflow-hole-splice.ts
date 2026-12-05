// ============================================================
// FillWorkflowHole: the effective script for the confirmation window preview
// ============================================================
// docs/dynamic-workflow/launch.md 'Approval': when a window opens for another session's run, it draws the **effective script**'s graph
// (the copy after splicing in the function body), while the actual splice and compile happen port-side, after approval. So here, in resolveInput,
// one splice is pre-assembled, only so prepareApproval has a graph to draw; it is not the execution path - the port-side `fillHole` is.
//
// The splice body is the analyzer package's `spliceHoleBody` (apps/spark-cli/packages/dynamic-workflow/docs/analysis.md
// 'Sites'): the function body is inserted before the hole call's closing parenthesis, and the analyzer guarantees the site id numbering rules.

import { collectSites, createWorkflowProgram, spliceHoleBody } from "@spark/dynamic-workflow";

/**
 * Splices the function body into the run's script and returns the effective script text; when the splice is impossible (unknown hole, already filled, a script that cannot even build a site table), returns
 * `undefined` - the caller opens a window without a preview, never throwing.
 */
export function spliceHoleBodyPreview(
  scriptText: string,
  holeSiteId: string,
  body: string,
): string | undefined {
  try {
    const table = collectSites(createWorkflowProgram(scriptText));
    return spliceHoleBody(scriptText, table, holeSiteId, body)?.text;
  } catch {
    return undefined;
  }
}
