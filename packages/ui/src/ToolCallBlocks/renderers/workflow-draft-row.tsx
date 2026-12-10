import { useMemo, type ReactNode } from "react";
import type { ToolCallCreateWorkflowDisplay } from "@spark/shared/forge-protocol-v4";
import { CodeBlock, CodeBlockHeader } from "@/components/ai-elements/code-block.js";
import { cn } from "@/components/lib/utils.js";
import { DRAFT_FEEDBACK_DOT } from "@/components/workflow-graph/run-status-presentation.js";
import { useSparkIntl } from "@/i18n/IntlProvider.js";
import type { WorkflowDraftPosition } from "@/ToolCallBlocks/shared.js";
import {
  formatWorkflowFeedbackTooltip,
  workflowDiagnosticLines,
} from "@/ToolCallBlocks/renderers/createWorkflowDisplay.js";
import {
  WorkflowDiagnosticsSection,
  workflowFeedbackLedeMessageId,
} from "@/ToolCallBlocks/renderers/workflow-diagnostics.js";

/**
 * What the compile feedback row says in ToolLayout's slots.
 * Split out of `create-workflow.tsx` (the oxlint max-lines 400 gate, same precedent as `createWorkflowInput.ts`).
 *
 * Uses only the slots the row already has - kind word, name, detail, status - adding no new elements to the conversation: the previous notification redesign
 * was judged "noisy" on real devices precisely because it introduced new visual grammar.
 */
interface WorkflowDraftRowSlots {
  /** The detail slot: "nth draft". */
  secondaryText: ReactNode | undefined;
  /** The status words "n issues to fix - not run", present only on a failed compile. */
  statusLabel: ReactNode | undefined;
  /** The empty-ring lamp before the status words, present only on a failed compile. */
  statusIndicator: ReactNode | undefined;
  /** The hover tooltip: that sentence + per-line diagnostics; present only on a failed compile. */
  statusTooltip: string | undefined;
  /** The draft-number text an in-flight row (a validating card header) writes in the detail slot from the 2nd draft on. */
  inFlightOrdinalText: string | undefined;
}

interface WorkflowDraftRowInput {
  draft: WorkflowDraftPosition | undefined;
  compileErrors: boolean;
  /** In-flight rows (writing, pending confirmation): numbered from the 2nd draft on; the 1st draft does not announce a 2nd. */
  inFlight: boolean;
  errorCount: number;
  diagnostics: readonly { line: number; column: number; message: string }[];
  saved: boolean;
}

export function useWorkflowDraftRowSlots({
  draft,
  compileErrors,
  inFlight,
  errorCount,
  diagnostics,
  saved,
}: WorkflowDraftRowInput): WorkflowDraftRowSlots {
  const { intl } = useSparkIntl();
  const ordinal = workflowDraftOrdinalShown(draft, { compileErrors, inFlight });
  const inFlightOrdinal = workflowDraftOrdinalShown(draft, { compileErrors: false, inFlight });
  const inFlightOrdinalText =
    inFlightOrdinal === undefined
      ? undefined
      : intl.formatMessage(
          { id: "chat.toolCall.workflow.draftOrdinal" },
          { ordinal: String(inFlightOrdinal) },
        );
  const superseded = draft?.superseded === true;
  const lede = intl.formatMessage({ id: workflowFeedbackLedeMessageId(saved) });
  const words = compileErrors
    ? intl.formatMessage({ id: "chat.toolCall.workflow.toFix" }, { count: errorCount })
    : undefined;
  const notRun = intl.formatMessage({ id: "chat.toolCall.workflow.notRun" });

  // ToolLayout is a memo component: nodes handed to it must be memoized by value, or every parent render re-renders the whole row.
  const secondaryText = useMemo(
    () => (ordinal === undefined ? undefined : <WorkflowDraftOrdinal ordinal={ordinal} />),
    [ordinal],
  );
  const statusLabel = useMemo(
    () =>
      words === undefined ? undefined : (
        <span data-testid="workflow-draft-status" className="inline-flex items-center gap-2">
          <span>{words}</span>
          <span>{notRun}</span>
        </span>
      ),
    [words, notRun],
  );
  const statusIndicator = useMemo(
    () => (compileErrors ? <WorkflowDraftLamp superseded={superseded} /> : undefined),
    [compileErrors, superseded],
  );
  const statusTooltip = useMemo(
    () => (compileErrors ? formatWorkflowFeedbackTooltip(lede, diagnostics) : undefined),
    [compileErrors, diagnostics, lede],
  );
  return { secondaryText, statusLabel, statusIndicator, statusTooltip, inFlightOrdinalText };
}

/**
 * The feedback row's expanded content: the script (with line numbers, diagnostic-named numbers tinted warning) and the compile feedback card; without display, fall back to
 * plain-text output. The pending-confirmation row reuses the same block (no diagnostics then, only the script).
 */
export function WorkflowFeedbackContent({
  display,
  fallbackOutputText,
  saved,
  scriptText,
}: {
  display: ToolCallCreateWorkflowDisplay | null;
  fallbackOutputText: string | null;
  saved: boolean;
  scriptText: string | undefined;
}) {
  // Memoized by content: an unchanged display is the same array, so the code block's injected styles do not rebuild with it.
  const flaggedLines = useMemo(
    () => (display?.ok === false ? workflowDiagnosticLines(display.diagnostics) : undefined),
    [display],
  );
  return (
    <div className="mb-2 space-y-3">
      {scriptText ? (
        <div data-testid="workflow-script-codeblock">
          <CodeBlock
            className="border border-border bg-card"
            contentClassName="max-h-80 overflow-auto"
            code={scriptText}
            language="typescript"
            showLineNumbers
            {...(flaggedLines === undefined ? {} : { markedLines: flaggedLines })}
          >
            <CodeBlockHeader className="pl-3 pr-2 pt-2" language="typescript" />
          </CodeBlock>
        </div>
      ) : null}
      {display && display.diagnostics.length > 0 ? (
        <WorkflowDiagnosticsSection
          count={display.errorCount}
          diagnostics={display.diagnostics}
          saved={saved}
          truncated={display.truncated}
        />
      ) : null}
      {!display && fallbackOutputText ? (
        <pre className="max-h-60 overflow-auto whitespace-pre-wrap break-words rounded-xl border border-border bg-panel px-3 py-2 font-mono text-ui-base text-foreground-subtle">
          {fallbackOutputText}
        </pre>
      ) : null}
    </div>
  );
}

/**
 * Whether the detail slot carries a draft number: failed-compile rows always do (when the host gave a position); in-flight rows do from the 2nd draft on.
 * Running cards, launch summaries and confirmation windows do not go through here and never carry a draft number.
 */
export function workflowDraftOrdinalShown(
  draft: WorkflowDraftPosition | undefined,
  phase: { compileErrors: boolean; inFlight: boolean },
): number | undefined {
  if (draft === undefined) return undefined;
  if (phase.compileErrors) return draft.ordinal;
  return phase.inFlight && draft.ordinal >= 2 ? draft.ordinal : undefined;
}

export function WorkflowDraftOrdinal({ ordinal }: { ordinal: number }) {
  const { intl } = useSparkIntl();
  return (
    <span className="shrink-0 whitespace-nowrap tabular-nums" data-testid="workflow-draft-ordinal">
      {intl.formatMessage(
        { id: "chat.toolCall.workflow.draftOrdinal" },
        { ordinal: String(ordinal) },
      )}
    </span>
  );
}

/**
 * The empty-ring lamp: the shape says "nothing ran", the color says whether attention is still pending (the newest draft is warning-colored, fading to neutral once a newer draft exists).
 * `wf-lamp` lets the color change run through a transition instead of a jump.
 */
export function WorkflowDraftLamp({ superseded }: { superseded: boolean }) {
  return (
    <span
      aria-hidden
      className={cn(
        "wf-lamp size-2 shrink-0 rounded-full",
        superseded ? DRAFT_FEEDBACK_DOT.settled : DRAFT_FEEDBACK_DOT.open,
      )}
      data-draft-lamp={superseded ? "settled" : "open"}
      data-testid="workflow-draft-lamp"
    />
  );
}
