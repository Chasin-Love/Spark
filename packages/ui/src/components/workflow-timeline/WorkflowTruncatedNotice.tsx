import { workflowRunStepCounts, type WorkflowRunState } from "@spark/shared/forge-protocol-v4";
import { cn } from "@/components/lib/utils.js";
import { useSparkIntl } from "@/i18n/IntlProvider.js";

/**
 * "Details for only {shown}/{total} steps shown" (docs/dynamic-workflow/presentation.md "The run card"
 * and "The run pane"): after a run hits `WORKFLOW_RUNS_LIMITS.maxNodes`, the instance table stops at the cap, while the
 * numbers above it (step count, settled count) already count those outside the table. This line says exactly that difference - **it is not the run that stopped,
 * it is each step's details**.
 *
 * The card and the details page share one implementation: the same run must say the same sentence on both surfaces.
 *
 * Appears only when instances were really rejected from the table. `truncated` itself is also set when small tables like reports / artifacts / phases
 * hit their cap (workflow-runs.ts); then not a single step is missing, and reading out "Only 40/40 steps shown" would be a pointless sentence.
 */
export function WorkflowTruncatedNotice({
  className,
  run,
  testId,
}: {
  className?: string;
  /** This run in the live projection; absent (the run has been evicted from the projection) means there is nothing to say. */
  run: WorkflowRunState | undefined;
  testId: string;
}) {
  const { intl } = useSparkIntl();
  if (run?.truncated !== true) return null;
  const shown = run.nodes.length;
  const { total } = workflowRunStepCounts(run);
  if (shown >= total) return null;
  return (
    <p
      className={cn("min-w-0 text-ui-xs text-foreground-subtlest", className)}
      data-testid={testId}
    >
      {/* The two numbers get no thousands separator: the adjacent summary row (`{done}/{total} steps`) is a bare number,
          and having "2,001" in one place and "2001" in another within the same block is more jarring than one extra separator. */}
      {intl.formatMessage({ id: "chat.toolCall.workflow.run.truncated" }, { shown, total })}
    </p>
  );
}
