import {
  toolCallCreateWorkflowDisplaySchema,
  type ToolCallCreateWorkflowDisplay,
} from "@spark/shared/forge-protocol-v4";
import { isPlainRecord } from "@/ToolCallBlocks/renderers/createWorkflowInput.js";

/**
 * Read rules for the CreateWorkflow tool's output side (the display payload and the plain-text fallback). Split out of `create-workflow.tsx`
 * (the oxlint max-lines 400 gate, same precedent as `createWorkflowInput.ts`): pure functions, no JSX.
 */
// Structured diagnostics travel only over the display channel; safely parse raw.display with the packages/shared schema,
// falling back to plain text when missing or malformed - never a JSON dump, never a crash.
export function readWorkflowDisplay(raw: unknown): ToolCallCreateWorkflowDisplay | null {
  if (!isPlainRecord(raw)) {
    return null;
  }

  const parsed = toolCallCreateWorkflowDisplaySchema.safeParse(raw.display);
  return parsed.success ? parsed.data : null;
}

export function readFallbackOutputText(output: unknown): string | null {
  if (typeof output === "string") {
    const trimmed = output.trim();
    return trimmed.length > 0 ? trimmed : null;
  }

  if (isPlainRecord(output)) {
    for (const key of ["response", "output", "text", "content"] as const) {
      const candidate = output[key];
      if (typeof candidate === "string") {
        const trimmed = candidate.trim();
        if (trimmed.length > 0) {
          return trimmed;
        }
      }
    }
  }

  return null;
}

interface WorkflowDiagnosticPosition {
  line: number;
  column: number;
  message: string;
}

/**
 * The compile feedback row's hover tooltip: first that one sentence
 * (what did not happen, who moves next), then one `L{line}:C{col} message` per line - the same shape as the lines the model received, so a copy can be compared directly.
 */
export function formatWorkflowFeedbackTooltip(
  lede: string,
  diagnostics: readonly WorkflowDiagnosticPosition[],
): string {
  return [
    lede,
    ...diagnostics.map(
      (diagnostic) => `L${diagnostic.line}:C${diagnostic.column} ${diagnostic.message}`,
    ),
  ].join("\n");
}

/** Script lines named by diagnostics (first-occurrence order, deduplicated, positive line numbers only): the expanded script tints these line numbers in warning color. */
export function workflowDiagnosticLines(
  diagnostics: readonly WorkflowDiagnosticPosition[],
): number[] {
  const lines = diagnostics.map((diagnostic) => diagnostic.line).filter((line) => line > 0);
  return [...new Set(lines)];
}
