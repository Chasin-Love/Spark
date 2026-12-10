// ============================================================
// Workflow script analysis - the shared entry with single-slot memoization.
// ============================================================
//
// The approval gate analyzes the script before execution, the handler analyzes again after executing, so one approved call runs the
// TypeScript program twice. Single-slot memoization on the script text folds the pair into one compile; deliberately not a general cache -
// the only repetition worth converging is this adjacent before-and-after pair.
//
// Extracted into this module because **two** tools now share it: CreateWorkflow compiles before running a script, SaveWorkflow
// compiles before saving one, and it must be the same checker - "saves fine but won't run" is this feature's hardest-to-explain
// way of breaking.

import { analyzeWorkflowScript, type AnalyzeResult } from "@spark/dynamic-workflow";

let lastAnalysis: { script: string; result: AnalyzeResult } | null = null;

/** Compiles and analyzes a workflow script; immediately adjacent repeat calls hit the memo slot. */
export function analyzeScript(script: string): AnalyzeResult {
  if (lastAnalysis?.script === script) return lastAnalysis.result;
  const result = analyzeWorkflowScript(script);
  lastAnalysis = { script, result };
  return result;
}
