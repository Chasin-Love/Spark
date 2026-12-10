// ============================================================
// Dynamic Workflow Snippet Port - the synchronous compile-and-run boundary for snippets
// ============================================================
// Parallel to {@link import("./dynamic-workflow-run.port.js").DynamicWorkflowRunPort}, not merged:
// the run port presupposes a durable journal (no persistence, no run), while a snippet is fully transient
// and depends on only two execution ports - hanging it on the run port would drag the experiment channel under the durability presupposition.

import type { TraceContext } from "../tracing/tracer.js";

/** The JSON shape of one compile diagnostic (same shape as CreateWorkflow diagnostics; the port imports no zod schema). */
export interface DynamicWorkflowSnippetDiagnostic {
  code: number;
  column: number;
  line: number;
  message: string;
}

export interface DynamicWorkflowSnippetEvalRequest {
  /** The snippet source (scratch facade vocabulary: files.*, git.*, log, plain TS). */
  code: string;
  /** The execution working directory (the sandbox child-process cwd, the world-read root). */
  cwd: string;
  /** The whole-snippet wall clock (ms). Clamping belongs to the tool layer; the port executes by value. */
  timeoutMs: number;
  trace: TraceContext;
}

export interface DynamicWorkflowSnippetEvalOptions {
  signal?: AbortSignal;
}

/**
 * The structured result of eval. Three mutually exclusive shapes:
 *   - compile failed: `diagnostics` non-empty, nothing executed;
 *   - execution finished: `artifact` is the script top-level return value (an `undefined` product means the field is absent);
 *   - execution failed: `error` carries a stable error code (timeout / script throw / cap rejection all take this shape).
 * logs are present in the latter two shapes (the narrative before a failure is just as valuable).
 */
export type DynamicWorkflowSnippetEvalResult =
  | { kind: "diagnostics"; diagnostics: DynamicWorkflowSnippetDiagnostic[] }
  | { kind: "completed"; artifact?: unknown; logs: string[]; logsTruncated: boolean }
  | {
      kind: "failed";
      error: { code: string; message: string };
      logs: string[];
      logsTruncated: boolean;
    };

export interface DynamicWorkflowSnippetPort {
  /** Compiles once and synchronously runs to settlement (fully transient: no dwf_* rows, no background tasks). */
  evalSnippet(
    request: DynamicWorkflowSnippetEvalRequest,
    options?: DynamicWorkflowSnippetEvalOptions,
  ): Promise<DynamicWorkflowSnippetEvalResult>;
}
