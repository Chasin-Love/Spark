// ============================================================
// EvalWorkflowSnippet Tool Handler
// ============================================================
// The experimental channel for dynamic workflow authoring: synchronously compiles and runs a
// scratch-facade snippet, handed to bootstrap's execution surface through `DynamicWorkflowSnippetPort`.
// Fully transient: no background task, no persistence. The confirmation gate lands only on snippets carrying a world.run command.
// （prepareApproval）。
//
// Two paths, decided by whether the port is injected:
//   1. Port present (production wiring): compile + execute, returning {ok, diagnostics, logs, response}.
//   2. Port absent (unwired host, unit tests): an honest business failure - never pretending it executed.

import {
  EVAL_WORKFLOW_SNIPPET_DEFAULT_TIMEOUT_MS,
  EVAL_WORKFLOW_SNIPPET_SOURCE_CONFLICT_ERROR,
  EVAL_WORKFLOW_SNIPPET_SOURCE_MISSING_ERROR,
  EVAL_WORKFLOW_SNIPPET_TOOL_NAME,
  EvalWorkflowSnippetInputJsonSchema,
  EvalWorkflowSnippetInputSchema,
  EvalWorkflowSnippetOutputJsonSchema,
  EvalWorkflowSnippetOutputSchema,
  serializeWorkflowArtifact,
  type EvalWorkflowSnippetInput,
  type EvalWorkflowSnippetOutput,
  type ModelMessageContent,
  type TraceContext,
} from "@spark/contracts";
import {
  collectDiagnostics,
  collectSites,
  collectWorldRunCommands,
  createWorkflowProgram,
  SNIPPET_FACADE_DTS,
} from "@spark/dynamic-workflow";
import type {
  ToolApprovalGate,
  ToolEntry,
  ToolExecutionContext,
  ToolHandler,
  ToolInputResolutionResult,
  ToolInputValidationResult,
} from "../types.js";
import { EVAL_WORKFLOW_SNIPPET_TOOL_DESCRIPTION } from "./eval-workflow-snippet-description.js";
import { readWorkflowScriptFile } from "./workflow-path-source.js";
import { formatWorkflowDiagnosticLines } from "./workflow-script-notes.js";
import { describeWorkflowScriptPath } from "./workflow-script-path.js";
import { requireDynamicWorkflowSkill } from "./workflow-skill-gate.js";

// The tool-level timeout is the **outer backstop**, not the snippet's wall clock: the input timeoutMs (<=600s) drives the harness
// to kill the child process at the point and return a failure normally; this leaves margin for compile and wrap-up. Dual-clock semantics deliberately do not exist -
// on the normal path the inner one always fires first.
const EVAL_WORKFLOW_SNIPPET_TOOL_TIMEOUT_MS = 660_000;
const EVAL_WORKFLOW_SNIPPET_MODEL_BYTES = 24_000;

const NOT_EXECUTED_NOTE = "NOTE: The snippet was NOT executed — fix the errors above and call the tool again.";
const UNAVAILABLE_NOTE =
  "NOTE: The snippet was NOT executed — snippet evaluation is not available in this session.";

const EVAL_WORKFLOW_SNIPPET_FAILURE_CODE = 400;

/**
 * The source XOR binds only on **model-sent** input: after normalization, `code` and `path` coexisting is a legal execution state
 * (the same reason as `CreateWorkflow`'s; see create-workflow-source.ts).
 */
function validateEvalWorkflowSnippetInput(input: unknown): ToolInputValidationResult {
  const parsed = EvalWorkflowSnippetInputSchema.safeParse(input);
  if (!parsed.success) return { result: true };
  const hasCode = parsed.data.code !== undefined;
  const hasPath = parsed.data.path !== undefined;
  if (hasCode === hasPath) {
    // 'Both given' and 'neither given' report separately: the latter is mostly parameter JSON that failed to parse and was recovered by the adapter into `{}`
    // (see WORKFLOW_SOURCE_MISSING_HINT); merged into one sentence, a model that wrote `code` could not read the cause.
    return {
      result: false,
      errorCode: EVAL_WORKFLOW_SNIPPET_FAILURE_CODE,
      message: hasCode
        ? EVAL_WORKFLOW_SNIPPET_SOURCE_CONFLICT_ERROR
        : EVAL_WORKFLOW_SNIPPET_SOURCE_MISSING_ERROR,
    };
  }
  return { result: true };
}

/**
 * The `path` source normalizes into `code`. The whole file is the snippet (no metadata block parsed), and the path is written in absolute form - from then on the confirmation gate
 * (`prepareApproval` reads `code` for `world.run` sites) and the handler see the same bytes.
 *
 * Both sources backfill `script` (= `code`), so a PreToolUse hook reads the snippet under the other three tools' field name
 * (see `EvalWorkflowSnippetInputSchema`'s comment).
 */
async function resolveEvalWorkflowSnippetInput(
  input: unknown,
  cwd: string,
): Promise<ToolInputResolutionResult> {
  const parsed = EvalWorkflowSnippetInputSchema.safeParse(input);
  if (!parsed.success) return { result: true, input };
  if (parsed.data.path === undefined) {
    const { code } = parsed.data;
    // `code` absent cannot reach here: validateInput already blocked 'neither given'.
    if (code === undefined) return { result: true, input };
    return {
      result: true,
      input: { ...parsed.data, code, script: code } satisfies EvalWorkflowSnippetInput,
    };
  }
  const read = await readWorkflowScriptFile({
    cwd,
    inputPath: parsed.data.path,
    parseFrontmatter: false,
  });
  if (!read.ok) {
    return { result: false, errorCode: EVAL_WORKFLOW_SNIPPET_FAILURE_CODE, message: read.message };
  }
  return {
    result: true,
    input: {
      ...parsed.data,
      code: read.file.source,
      script: read.file.source,
      path: read.file.path,
    } satisfies EvalWorkflowSnippetInput,
  };
}

const evalWorkflowSnippetHandler: ToolHandler = async (input, context) => {
  const parsed = EvalWorkflowSnippetInputSchema.parse(input) as EvalWorkflowSnippetInput;
  const code = parsed.code;
  if (code === undefined) {
    // Unreachable: validateInput blocks 'neither given', and resolveInput reads `path` into `code`.
    throw new Error("EvalWorkflowSnippet handler received input without resolved code");
  }
  // With a file, diagnostics report by **file lines** (a snippet has no metadata block, so the offset is always 0).
  const location =
    parsed.path === undefined
      ? undefined
      : {
          kind: "path" as const,
          described: describeWorkflowScriptPath(parsed.path, context.workingDirectory),
          lineOffset: 0,
        };
  const startedAt = Date.now();

  const port = context.dynamicWorkflowSnippetPort;
  if (port === undefined) {
    // An unwired host: honest degradation (the same semantics as CreateWorkflow's EXECUTION_UNAVAILABLE).
    return {
      ok: false,
      diagnostics: [],
      logs: [],
      response: UNAVAILABLE_NOTE,
      durationMs: 0,
    } satisfies EvalWorkflowSnippetOutput;
  }

  const result = await port.evalSnippet(
    {
      code,
      cwd: context.workingDirectory,
      timeoutMs: parsed.timeoutMs ?? EVAL_WORKFLOW_SNIPPET_DEFAULT_TIMEOUT_MS,
      trace: resolveTraceContext(context),
    },
    { signal: context.abortSignal },
  );
  const durationMs = Math.max(0, Date.now() - startedAt);

  if (result.kind === "diagnostics") {
    return {
      ok: false,
      diagnostics: result.diagnostics,
      logs: [],
      response: [
        "The snippet has errors:",
        ...formatWorkflowDiagnosticLines(result.diagnostics, location),
        "",
        NOT_EXECUTED_NOTE,
      ].join("\n"),
      durationMs,
    } satisfies EvalWorkflowSnippetOutput;
  }

  const logsSection = renderLogs(result.logs, result.logsTruncated);

  if (result.kind === "failed") {
    return {
      ok: false,
      diagnostics: [],
      logs: result.logs,
      response: [
        `The snippet failed (${result.error.code}): ${result.error.message}`,
        ...logsSection,
      ].join("\n"),
      durationMs,
    } satisfies EvalWorkflowSnippetOutput;
  }

  // completed. An `undefined` artifact means 'no return value' - said as it is, without inventing an empty object.
  const serialized = serializeWorkflowArtifact(result.artifact);
  return {
    ok: true,
    diagnostics: [],
    logs: result.logs,
    response: [
      `The snippet completed in ${durationMs}ms.`,
      serialized === undefined ? "It returned no value." : `Return value:\n${serialized}`,
      ...logsSection,
    ].join("\n"),
    durationMs,
  } satisfies EvalWorkflowSnippetOutput;
};

/** logs render into the response (formatModelContent hands over only the response; outside the logs field the model cannot see them).*/
function renderLogs(logs: string[], truncated: boolean): string[] {
  if (logs.length === 0) return [];
  return [
    "",
    "Logs:",
    ...logs.map((message) => `- ${message}`),
    ...(truncated ? ["- … (logs truncated)"] : []),
  ];
}

/** The port contract requires trace non-optional; synthesized from discrete fields, same handling as the CreateWorkflow handler.*/
function resolveTraceContext(context: ToolExecutionContext): TraceContext {
  return (
    context.traceContext ??
    ({
      traceId: context.traceId,
      spanId: context.spanId,
      parentSpanId: context.parentSpanId,
      sessionId: context.sessionId,
      turnId: context.turnId,
    } as TraceContext)
  );
}

/**
 * The snippet's confirmation gate: only a snippet carrying
 * a world.run site is worth interrupting the user for - pure-read snippets (files/git + pure computation) pass silently,
 * and uncompilable ones pass too (the handler returns diagnostics via the port; interrupting to confirm uncompilable code is meaningless,
 * the same posture as CreateWorkflow's gate).
 *
 * v1 is an **ordinary permission ask** (no rich preview): the display permission schema on deployed desktops is .strict(),
 * and a new payload kind would make an old desktop drop the whole permission.requested event - the confirmation gate itself disappears (a same-kind
 * regression was reproduced live). The command set is readable by the user straight from the
 * input code (cmd is a compile-time literal - exactly the readability the literal rule buys).
 *
 * The compile here and the port-side compile are two separate ones (the gate lives in core, execution in bootstrap, and a ts.Program is not shared across packages);
 * snippets are small, and the double compile buys the gate independence from the port's presence.
 */
function prepareEvalWorkflowSnippetApproval(input: unknown): ToolApprovalGate {
  const parsed = EvalWorkflowSnippetInputSchema.safeParse(input);
  // After normalization `code` is necessarily present (`path` was read into it); absent means someone bypassed the lifecycle - pass through to the handler.
  if (!parsed.success || parsed.data.code === undefined) return { gate: "proceed" };
  const workflow = createWorkflowProgram(parsed.data.code, { facadeDts: SNIPPET_FACADE_DTS });
  if (collectDiagnostics(workflow.program).length > 0) return { gate: "proceed" };
  const { commands, diagnostics } = collectWorldRunCommands(workflow, collectSites(workflow));
  if (diagnostics.length > 0) return { gate: "proceed" };
  return commands.length > 0 ? { gate: "ask" } : { gate: "proceed" };
}

export const evalWorkflowSnippetToolEntry: ToolEntry = {
  capability:
    "Compile and synchronously run a small dynamic-workflow TypeScript snippet (world reads + pure logic) against the real workflow execution path, fully ephemerally",
  metadata: {
    shouldDefer: true,
    name: EVAL_WORKFLOW_SNIPPET_TOOL_NAME,
    description: EVAL_WORKFLOW_SNIPPET_TOOL_DESCRIPTION,
    // Once world.run lands, a snippet can express effects: readOnly flips, and the confirmation gate sits in prepareApproval
    // (asking only for a world.run-carrying site).
    readOnly: false,
    destructive: false,
    concurrentSafe: true,
    timeoutMs: EVAL_WORKFLOW_SNIPPET_TOOL_TIMEOUT_MS,
    maxOutputBytes: EVAL_WORKFLOW_SNIPPET_MODEL_BYTES,
    sideEffectScope: "workspace",
    riskLevel: "low",
    needsApproval: true,
  },
  prepareApproval: prepareEvalWorkflowSnippetApproval,
  handler: evalWorkflowSnippetHandler,
  // The source XOR binds only on model input; `path` is read into `code` during normalization, so the confirmation gate and the handler are congruent.
  validateInput: (input) => validateEvalWorkflowSnippetInput(input),
  resolveInput: (input, context) =>
    // The skill gate precedes path normalization (handlers/workflow-skill-gate.ts): the snippet's language rules live in the skill too.
    requireDynamicWorkflowSkill(context, EVAL_WORKFLOW_SNIPPET_TOOL_NAME) ??
    resolveEvalWorkflowSnippetInput(input, context.workingDirectory ?? "."),
  inputSchema: EvalWorkflowSnippetInputJsonSchema,
  outputSchema: EvalWorkflowSnippetOutputJsonSchema,
  runtimeInputSchema: EvalWorkflowSnippetInputSchema,
  runtimeOutputSchema: EvalWorkflowSnippetOutputSchema,
  formatModelContent: formatEvalWorkflowSnippetModelContent,
  permission: {
    permission: "evalWorkflowSnippet",
    reason:
      "evalWorkflowSnippet.runConfirmation: snippets carrying world.run commands must be confirmed",
    riskLevel: "low",
    sideEffectScope: "workspace",
    needsApproval: true,
    // The input is code text with no path subject: patterns match by tool name only.
    patternSources: ["toolName"],
    alwaysAllowPatternSources: ["toolName"],
    denyPriority: "beforeAsk",
    // The ordinary permission posture
    // alwaysAsk belongs only to CreateWorkflow - a whole workflow block is load-bearing and expensive, worth outranking every
    // pass-through branch. A snippet is cheap and transient, adjudicated like Bash by the standard mode / rule flow (always-allow,
    // yolo in effect as usual); prepareApproval still trims 'pure-read snippet' and 'uncompilable
    // snippet' back to proceed in the default ask flow, the popup landing only on a snippet truly carrying commands.
  },
  resultBudget: {
    maxInlineBytes: EVAL_WORKFLOW_SNIPPET_MODEL_BYTES,
    maxModelBytes: EVAL_WORKFLOW_SNIPPET_MODEL_BYTES,
    strategy: "truncate",
    preview: {
      maxBytes: EVAL_WORKFLOW_SNIPPET_MODEL_BYTES,
      direction: "head",
    },
  },
  timeout: {
    defaultMs: EVAL_WORKFLOW_SNIPPET_TOOL_TIMEOUT_MS,
    maxMs: EVAL_WORKFLOW_SNIPPET_TOOL_TIMEOUT_MS,
    allowCallOverride: false,
  },
  cancellation: {
    supported: true,
    // The abort signal travels all the way to the harness, killing the sandbox child process (bestEffort: in the wrap-up race the child may already have exited).
    cleanup: "bestEffort",
    userVisibleMessage: "Snippet evaluation cancelled",
  },
  trace: {
    required: true,
    propagateToAdapters: true,
    recordInput: "summary",
    recordOutput: "summary",
  },
};

function formatEvalWorkflowSnippetModelContent(output: unknown): ModelMessageContent {
  const parsed = EvalWorkflowSnippetOutputSchema.safeParse(output);
  if (!parsed.success) return "EvalWorkflowSnippet returned an invalid result.";
  return parsed.data.response;
}
