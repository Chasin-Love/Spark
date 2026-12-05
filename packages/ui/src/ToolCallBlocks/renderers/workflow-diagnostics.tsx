import { useSparkIntl } from "@/i18n/IntlProvider.js";

/** One TS diagnostic (CreateWorkflow and EvalWorkflowSnippet displays share the same shape). */
interface WorkflowDiagnosticEntry {
  line: number;
  column: number;
  code: number;
  message: string;
}

/**
 * The analyzer's own rule code range (from 9001).
 * Cannot be written as ">= 9000": TypeScript's own 18xxx codes (e.g. TS18048) are still TypeScript codes; TypeScript has only
 * declaration-emit diagnostics in 9xxx, and the workflow compiler emits no declarations, so this range belongs to the analyzer alone on the card.
 */
const ANALYZER_RULE_CODE_MIN = 9001;
const ANALYZER_RULE_CODE_MAX = 9099;

export function isWorkflowAnalyzerRuleCode(code: number): boolean {
  return code >= ANALYZER_RULE_CODE_MIN && code <= ANALYZER_RULE_CODE_MAX;
}

/**
 * The wording for that one sentence on the feedback card: say clearly what did not happen and who moves next. A failed compile from a saved source is a **file** problem, so the sentence names the file,
 * taking the same stance as the sentence given to the model in the tool result.
 * The card and the row's hover tooltip read the same id, so the two never disagree.
 */
export function workflowFeedbackLedeMessageId(saved: boolean): string {
  return saved
    ? "chat.toolCall.workflow.feedback.lede.saved"
    : "chat.toolCall.workflow.feedback.lede";
}

/**
 * The compile feedback card: shared by the CreateWorkflow card and the
 * EvalWorkflowSnippet card (same compile pipeline, same diagnostic shape, same length cap - two separate implementations are a drift breeding ground).
 *
 * A failed compile is not a failure: nothing ran and the feedback went back to the model. So this card has a neutral border and body foreground, no destructive -
 * in this feature red belongs only to errored runs; a whole red paragraph would paint the least fatal event as the loudest thing on the page.
 * With empty diagnostics the section does not render at all.
 */
export function WorkflowDiagnosticsSection({
  diagnostics,
  truncated,
  count,
  saved = false,
}: {
  diagnostics: readonly WorkflowDiagnosticEntry[];
  truncated?: boolean;
  /** Count; pass display's `errorCount` (the pre-truncation total) when present, otherwise count the rows. */
  count?: number;
  /** The script comes from a saved workflow file: that sentence names the file, not this call. */
  saved?: boolean;
}) {
  const { intl } = useSparkIntl();
  if (diagnostics.length === 0) {
    return null;
  }

  const total = count ?? diagnostics.length;
  const countLabel = intl.formatMessage(
    {
      id:
        total === 1
          ? "chat.toolCall.workflow.feedback.countOne"
          : "chat.toolCall.workflow.feedback.count",
    },
    { count: total },
  );
  // Codes are handed to ICU as strings: a numeric parameter would get locale grouping ("9,003").
  const codeLabel = (code: number) =>
    isWorkflowAnalyzerRuleCode(code)
      ? intl.formatMessage({ id: "chat.toolCall.workflow.feedback.rule" }, { code: String(code) })
      : `TS${code}`;

  return (
    <div
      className="flex flex-col gap-1.5 rounded-xl border border-border bg-panel px-3 py-2"
      data-testid="workflow-compiler-feedback"
    >
      <div className="flex min-w-0 items-baseline justify-between gap-2 text-ui-xs font-medium text-foreground-subtle">
        <span className="min-w-0 truncate" data-testid="workflow-compiler-feedback-title">
          {intl.formatMessage({ id: "chat.toolCall.workflow.feedback" })}
        </span>
        <span
          className="shrink-0 font-normal tabular-nums"
          data-testid="workflow-compiler-feedback-count"
        >
          {countLabel}
        </span>
      </div>
      <p
        className="text-ui-sm text-foreground-subtle"
        data-testid="workflow-compiler-feedback-lede"
      >
        {intl.formatMessage({ id: workflowFeedbackLedeMessageId(saved) })}
      </p>
      {diagnostics.map((diagnostic, index) => (
        <div
          key={`${diagnostic.line}:${diagnostic.column}:${index}`}
          className="flex items-start gap-2 text-ui-base"
          data-testid="workflow-compiler-feedback-line"
        >
          <code className="shrink-0 rounded-sm bg-surface px-1.5 py-0.5 font-mono text-ui-xs text-foreground-subtle">
            L{diagnostic.line}:C{diagnostic.column}
          </code>
          <span className="min-w-0 flex-1 whitespace-pre-wrap break-words text-foreground">
            {diagnostic.message}
          </span>
          <code className="shrink-0 font-mono text-ui-xs text-foreground-subtlest">
            {codeLabel(diagnostic.code)}
          </code>
        </div>
      ))}
      {truncated ? (
        <p className="text-ui-xs text-foreground-subtle">
          {intl.formatMessage({ id: "chat.toolCall.workflow.truncated" })}
        </p>
      ) : null}
    </div>
  );
}
