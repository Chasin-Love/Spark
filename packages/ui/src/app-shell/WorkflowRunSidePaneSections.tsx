// ============================================================
// WorkflowRunSidePane's section subcomponents (status header / terminal result area)
// ============================================================
// Split out of WorkflowRunSidePane.tsx (the eslint max-lines 400 gate): the panel file carries
// data assembly and interaction wiring; this file carries pure display sections. Props are all cooked view values - no contact with
// projections, leases or command channels.

import { workflowRunStopReasonMessageId } from "@/components/workflow-graph/run-status-presentation.js";
import { memo, type ReactNode } from "react";
import type { WorkflowRunSaveSlots } from "@/project-workflow/WorkflowRunSaveControls.js";
import {
  ArrowUpRightIcon,
  ListIcon,
  RotateCcwIcon,
  SlidersHorizontalIcon,
  SquareIcon,
} from "lucide-react";
import type { WorkflowRunState, WorkflowRunUsage } from "@spark/shared/forge-protocol-v4";
import { Button } from "@/components/ui/button.js";
import { ControlHintTooltip } from "@/ControlHintTooltip.js";
import { useSparkIntl } from "@/i18n/IntlProvider.js";
import type { workflowRunResultView } from "@/app-shell/workflowRunPanel.js";
import { workflowRunConcurrencyChip } from "@/app-shell/workflowRunThrottle.js";
import { WorkflowRunStatus } from "@/components/workflow-timeline/WorkflowCardChrome.js";
import { RunHolesWaitingChip } from "@/components/workflow-timeline/WorkflowHoleParts.js";
import { WorkflowTruncatedNotice } from "@/components/workflow-timeline/WorkflowTruncatedNotice.js";
import { useNowTicker } from "@/components/workflow-graph/use-now-ticker.js";

const formatCount = (value: number): string => value.toLocaleString();

/**
 * The summary row's model segment: when the run is configurable it is also a button (underline on hover), opening the same "configure" popover anchored on itself;
 * otherwise it is just a span of text with a tooltip.
 */
function SubagentModelSegment({
  children,
  className,
  configureOpen,
  onConfigureFrom,
  title,
}: {
  children: ReactNode;
  className?: string;
  configureOpen: boolean;
  onConfigureFrom?: (element: HTMLElement) => void;
  title: string;
}) {
  if (onConfigureFrom === undefined) {
    return (
      <span className={className} data-testid="workflow-run-subagent-model" title={title}>
        {children}
      </span>
    );
  }
  return (
    <button
      aria-expanded={configureOpen}
      aria-haspopup="dialog"
      className={`${className ?? ""} cursor-pointer rounded-sm text-left underline-offset-2 outline-none hover:underline focus-visible:ring-2 focus-visible:ring-ring/40`}
      data-testid="workflow-run-subagent-model"
      onClick={(event) => onConfigureFrom(event.currentTarget)}
      title={title}
      type="button"
    >
      {children}
    </button>
  );
}

/**
 * The status header: the first row is the name and controls (Configure,
 * Resume, Stop), the second row is the lamp and status word plus the concurrency chip - three buttons crowded next to the status are too much, so the status gets its own row.
 * Below are the lineage row and the summary row with **the same copy** as the chat card footer - the same run must say the same sentence on both surfaces.
 * When summary row material is absent (no graph, no timeline to build), fall back to the existing usage row.
 */
export const WorkflowRunStatusHeader = memo(function WorkflowRunStatusHeader({
  cancellable,
  configureOpen = false,
  onCancel,
  onConfigureFrom,
  onOpenSuccessor,
  onResume,
  rejection,
  resumable,
  run,
  saveSlots,
  subagentModel,
  summaryParts,
  title,
  usage,
}: {
  cancellable: boolean;
  /** The "configure" popover is open right now (aria-expanded of the Configure button and the model segment). */
  configureOpen?: boolean;
  onCancel: () => void;
  /**
   * Opens the "configure" popover, anchored on the clicked element. Absent means this run is not configurable: no Configure button, the model segment is just text.
   */
  onConfigureFrom?: (element: HTMLElement) => void;
  /** The explanation of the most recently denied Stop / Resume; `detail` is the diagnostic carried by the ACK. */
  rejection?: { text: string; detail?: string };
  /** Opens the successor that superseded this run (`run.supersededBy`); absent when the host cannot resolve the successor, leaving that line as static text. */
  onOpenSuccessor?: () => void;
  onResume: () => void;
  resumable: boolean;
  run: WorkflowRunState | undefined;
  /**
   * The "saved" chip and "save" / "run again" (docs/dynamic-workflow/transcript-and-notifications.md
   * "Saving the run, and running it again"). The same run must say the same sentence on the completion card and here, so both places
   * use these two nodes built by the same controller; this component only places them: the verbs go before Stop, the chip on the second row.
   * `null` / absent means no service context (then no control is drawn at all).
   */
  saveSlots?: WorkflowRunSaveSlots | null;
  /**
   * This run's sub-agent model: `name` is the word on screen, `title` carries the effort and canonical string
   * (docs/dynamic-workflow/presentation.md "The run pane"). The status header's first row no longer carries a model chip -
   * the model is the second row's first word, and both the summary row and the degraded usage row start with it. Absent means nothing to say.
   */
  subagentModel?: { name: string; title: string };
  /** The summary row's segments (`workflowSummaryParts`); absent falls back to the usage row. */
  summaryParts: readonly string[] | undefined;
  title: string;
  usage: WorkflowRunUsage | undefined;
}) {
  const { intl, locale } = useSparkIntl();
  const saveChip = saveSlots?.leading ?? null;
  const saveVerb = saveSlots?.trailing ?? null;
  const cancelLabel = intl.formatMessage({ id: "chat.toolCall.workflow.run.cancel" });
  const resumeLabel = intl.formatMessage({ id: "chat.toolCall.workflow.run.resume" });
  // The concurrency chip (docs/dynamic-workflow/concurrency.md "What the user sees"): present when the effective bound (the smaller of the shared cap and
  // this run's own bound) sits below the bound, or the run has its own bound, and the run is configurable; a cooldown is a deadline,
  // so with a cooldown it runs on a seconds hand and expires on its own.
  const cooldownActive = run?.concurrency?.cooldownMs !== undefined;
  const now = useNowTicker(cooldownActive);
  const concurrency = workflowRunConcurrencyChip(run, now);
  // The lineage row (docs/dynamic-workflow/presentation.md "The run pane" status header): an amended run says who it changed from,
  // a superseded run points to its successor. Mutual exclusion does not hold (an amended run can also be superseded), so each gets its own row.
  const resumedFrom = run?.resumedFrom;
  const supersededBy = run?.supersededBy;

  return (
    <div className="shrink-0 border-b border-border px-4 py-3">
      <div className="flex items-center gap-2">
        {/* The run name is an identifier: monospace typography (DESIGN.md reserves font-mono for technical values). */}
        <span className="min-w-0 flex-1 truncate font-mono text-ui-base font-medium text-foreground">
          {title}
        </span>
        {/* Configure comes before Resume / Stop: it opens the "Configure" popover, anchored under this button. */}
        {onConfigureFrom === undefined ? null : (
          <Button
            aria-expanded={configureOpen}
            aria-haspopup="dialog"
            data-testid="workflow-run-configure"
            onClick={(event) => onConfigureFrom(event.currentTarget)}
            size="sm"
            type="button"
            variant="outline"
          >
            <SlidersHorizontalIcon className="size-3.5" />
            {intl.formatMessage({ id: "chat.toolCall.workflow.run.configure" })}
          </Button>
        )}
        {/* Resume renders only when resumable (predicate: isWorkflowRunResumable): the existence of the button is itself the capability gate. */}
        {resumable ? (
          <ControlHintTooltip
            title={intl.formatMessage({ id: "chat.toolCall.workflow.run.resumeHint" })}
            side="bottom"
          >
            <Button
              aria-label={resumeLabel}
              data-testid="workflow-run-resume"
              onClick={onResume}
              size="sm"
              type="button"
              variant="outline"
            >
              <RotateCcwIcon className="size-3.5" />
              {resumeLabel}
            </Button>
          </ControlHintTooltip>
        ) : null}
        {/* "Save" / "Run again" come before Stop: the same order as the completion card header - first "keep it",
            and "stop it" last. */}
        {saveVerb}
        {/* Stop uses the same icon as the button on the card (a solid square): the same action must not look different on two surfaces. When available the hint
            carries a second line "A stopped run can be resumed" - after the verb was changed from "Cancel", it must be clear before pressing
            that this is not a discard; when unavailable only the sentence on why it is unavailable remains, with no second line to say. */}
        <ControlHintTooltip
          title={
            cancellable
              ? cancelLabel
              : intl.formatMessage({ id: "chat.toolCall.workflow.run.cancelDisabled" })
          }
          side="bottom"
          {...(cancellable
            ? { description: intl.formatMessage({ id: "chat.toolCall.workflow.run.stopHint" }) }
            : {})}
        >
          <Button
            aria-label={cancelLabel}
            data-testid="workflow-run-cancel"
            disabled={!cancellable}
            onClick={onCancel}
            size="sm"
            type="button"
            variant="outline"
          >
            <SquareIcon className="size-3.5 fill-current" />
            {cancelLabel}
          </Button>
        </ControlHintTooltip>
      </div>
      {/* Second row: light and status word + concurrency chip. When the run is not in the projection neither exists and the whole row is absent. */}
      {run === undefined && concurrency === undefined && saveChip === null ? null : (
        <div
          className="mt-1.5 flex min-w-0 flex-wrap items-center gap-2"
          data-testid="workflow-run-status-row"
        >
          {run ? <WorkflowRunStatus run={run} testId="workflow-run-status" /> : null}
          {/* "{n} holes to fill" (docs/dynamic-workflow/presentation.md "Holes on the timeline"): the same chip as on the card. */}
          <RunHolesWaitingChip run={run} testId="workflow-run-holes" />
          {/* The chip follows the status word: the three buttons in the first row are already full, and it is not an action anyway. */}
          {saveChip}
          {/* "Max concurrency 4": how many subagents this run can have in flight at most - the governor pressed the shared bucket below this run's limit,
            or the user set their own cap for this run (above or below the default). The reason for the run's speed is right here, visible at a glance.
            When running at the default, or when the run can no longer be configured (completed / superseded), the whole block is absent.
            Same shape as the status badge (border+text), activity color: this is the runtime adjusting, not a fault. */}
          {concurrency === undefined ? null : (
            <span
              className="shrink-0 rounded-xs border border-warning/60 px-1.5 py-0.5 font-mono text-ui-xs leading-none text-warning"
              data-testid="workflow-run-concurrency"
            >
              {intl.formatMessage(
                { id: "chat.toolCall.workflow.run.concurrency.label" },
                { cap: String(concurrency.cap) },
              )}
              {concurrency.cooldownUntil === undefined
                ? null
                : ` · ${intl.formatMessage(
                    { id: "chat.toolCall.workflow.run.concurrency.cooldown" },
                    { time: new Date(concurrency.cooldownUntil).toLocaleTimeString(locale) },
                  )}`}
            </span>
          )}
        </div>
      )}

      {/* A rejected Stop / Resume: one sentence + optional diagnostics. warning rather than destructive - nothing happened, nothing broke. */}
      {rejection === undefined ? null : (
        <div
          className="mt-1.5 text-ui-xs text-warning"
          data-testid="workflow-run-rejection"
          role="status"
        >
          <span>{rejection.text}</span>
          {rejection.detail === undefined ? null : (
            <pre className="mt-1 max-h-24 overflow-auto whitespace-pre-wrap font-mono text-ui-xs text-foreground-subtle">
              {rejection.detail}
            </pre>
          )}
        </div>
      )}

      {resumedFrom === undefined ? null : (
        <div
          className="mt-1.5 flex min-w-0 items-baseline gap-2 text-ui-xs text-foreground-subtlest"
          data-testid="workflow-run-amends"
        >
          <span className="shrink-0">
            {intl.formatMessage({ id: "chat.toolCall.workflow.run.amends" })}
          </span>
          <span className="min-w-0 truncate font-mono" title={resumedFrom}>
            {resumedFrom}
          </span>
        </div>
      )}
      {supersededBy === undefined ? null : onOpenSuccessor === undefined ? (
        <div
          className="mt-1.5 flex min-w-0 items-baseline gap-2 text-ui-xs text-foreground-subtlest"
          data-testid="workflow-run-superseded-by"
        >
          <span className="shrink-0">
            {intl.formatMessage({ id: "chat.toolCall.workflow.run.supersededBy" })}
          </span>
          <span className="min-w-0 truncate font-mono" title={supersededBy}>
            {supersededBy}
          </span>
        </div>
      ) : (
        <button
          className="mt-1.5 flex min-w-0 cursor-pointer items-baseline gap-2 rounded-md text-left text-ui-xs text-foreground-subtle outline-none transition-colors hover:text-foreground focus-visible:ring-2 focus-visible:ring-ring/40"
          data-testid="workflow-run-superseded-by"
          onClick={onOpenSuccessor}
          type="button"
        >
          <span className="shrink-0">
            {intl.formatMessage({ id: "chat.toolCall.workflow.run.supersededBy" })}
          </span>
          <span className="min-w-0 truncate font-mono" title={supersededBy}>
            {supersededBy}
          </span>
          <ArrowUpRightIcon aria-hidden className="size-3 shrink-0 self-center" />
        </button>
      )}

      {summaryParts !== undefined ? (
        <div
          className="mt-2 flex min-w-0 flex-wrap items-center gap-x-2 gap-y-1 text-ui-sm text-foreground-subtle"
          data-testid="workflow-run-usage"
        >
          <ListIcon aria-hidden className="size-3.5 shrink-0 text-foreground-subtlest" />
          {summaryParts.map((part, i) => (
            <span className="flex items-center gap-x-2 tabular-nums" key={i}>
              {i > 0 ? (
                <span aria-hidden className="text-foreground-subtlest">
                  ·
                </span>
              ) : null}
              {i === 0 && subagentModel !== undefined ? (
                <SubagentModelSegment
                  configureOpen={configureOpen}
                  title={subagentModel.title}
                  {...(onConfigureFrom === undefined ? {} : { onConfigureFrom })}
                >
                  {part}
                </SubagentModelSegment>
              ) : (
                <span>{part}</span>
              )}
            </span>
          ))}
        </div>
      ) : usage ? (
        // Usage is an observational surface with no ceiling to divide by: one line "usage: N tokens - M steps", no progress track
        <div
          className="mt-2 flex items-baseline justify-between gap-2"
          data-testid="workflow-run-usage"
        >
          {/* When the graph is not available the summary row is wholly absent, and the model must not disappear with it - it is the condition the user set for this run,
              and has nothing to do with whether there is a graph. So it also leads here, with the same word and the same tooltip as the summary row. */}
          <span className="flex min-w-0 items-baseline gap-2">
            {subagentModel === undefined ? null : (
              <SubagentModelSegment
                className="min-w-0 truncate text-ui-xs text-foreground-subtle"
                configureOpen={configureOpen}
                title={subagentModel.title}
                {...(onConfigureFrom === undefined ? {} : { onConfigureFrom })}
              >
                {intl.formatMessage(
                  { id: "chat.toolCall.workflow.run.subagentModel.label" },
                  { model: subagentModel.name },
                )}
              </SubagentModelSegment>
            )}
            <span className="shrink-0 text-ui-xs text-foreground-subtle">
              {intl.formatMessage({ id: "chat.toolCall.workflow.run.usage.label" })}
            </span>
          </span>
          <span className="font-mono text-ui-xs tabular-nums text-foreground">
            {intl.formatMessage(
              { id: "chat.toolCall.workflow.run.usage.value" },
              { tokens: formatCount(usage.spentTokens), steps: usage.nodesUsed },
            )}
          </span>
        </div>
      ) : null}
      {/* The sentence under the summary row, "Details shown for only n/m steps", is the same implementation as on the card: the spine lists those the instance table retained,
          while the number in the row already counts those outside the table - this line says exactly that difference. */}
      <WorkflowTruncatedNotice className="mt-1.5" run={run} testId="workflow-run-truncated" />
    </div>
  );
});

/** The terminal area: untrackable notice / completed artifact preview / failure and cancellation error panels. Each absent outside its own terminal state. */
export const WorkflowRunResultSections = memo(function WorkflowRunResultSections({
  result,
}: {
  result: ReturnType<typeof workflowRunResultView>;
}) {
  const { intl } = useSparkIntl();

  return (
    <>
      {/* The run is not in the projection: an evicted run, or a CLI from before a cold start. The wording says only "live status is gone", and does not imply the run vanished. */}
      {result.kind === "absent" ? (
        <div
          className="shrink-0 border-b border-border px-4 py-3"
          data-testid="workflow-run-untracked"
        >
          <div className="text-ui-base text-foreground">
            {intl.formatMessage({ id: "chat.toolCall.workflow.run.untracked.title" })}
          </div>
          <p className="mt-1 text-ui-xs text-foreground-subtle">
            {intl.formatMessage({ id: "chat.toolCall.workflow.run.untracked.body" })}
          </p>
        </div>
      ) : null}

      {/* Result / failure panel */}
      {result.kind === "completed" ? (
        <div
          className="shrink-0 border-b border-border px-4 py-3"
          data-testid="workflow-run-result"
        >
          <div className="text-ui-xs font-medium text-foreground-subtle">
            {intl.formatMessage({ id: "chat.toolCall.workflow.run.result.title" })}
          </div>
          {result.preview === undefined ? (
            <p className="mt-1 text-ui-base text-foreground-subtle">
              {intl.formatMessage({ id: "chat.toolCall.workflow.run.result.completedHint" })}
            </p>
          ) : (
            <pre className="mt-1 max-h-40 overflow-auto whitespace-pre-wrap break-words font-mono text-ui-xs text-foreground">
              {result.preview}
            </pre>
          )}
        </div>
      ) : null}

      {result.kind === "error" ? (
        <div
          className="shrink-0 border-b border-destructive/40 px-4 py-3"
          data-testid="workflow-run-error"
        >
          <div className="text-ui-xs font-medium text-destructive">
            {intl.formatMessage({
              id:
                result.status === "stopped"
                  ? "chat.toolCall.workflow.run.result.stoppedTitle"
                  : "chat.toolCall.workflow.run.result.erroredTitle",
            })}
            {result.status === "stopped" && result.stopReason ? (
              <span
                className="font-normal text-foreground-subtle"
                data-testid="workflow-run-stop-reason"
              >
                {" · "}
                {intl.formatMessage({ id: workflowRunStopReasonMessageId(result.stopReason) })}
              </span>
            ) : null}
          </div>
          {/*
            What the projection writes into `error` is `WorkflowErrorJson.message` - the
            run-settled branch of product-projection.ts takes only `.message` (`code` is dropped), and those engine messages are short human sentences:
            "run was canceled", "typed ask ended without submitting a result", "node count exceeds the limit of 100". So here it is laid out as
            body text and not a monospace code block (DESIGN.md reserves font-mono for paths/commands/code/identifiers/
            terminal data). pre-wrap is kept in case the message carries line breaks that must not be collapsed.
            No `code` can be given here, and the panel no longer has a second landing spot: the event log section has been removed (2026-09-04
            user instruction, see docs/dynamic-workflow/presentation.md), and the structured payload stays only in the journal
            - its readers are the model and the CLI, not the person sitting in front of this panel.
          */}
          <p
            className="mt-1 max-h-40 overflow-auto whitespace-pre-wrap break-words text-ui-base text-foreground"
            data-testid="workflow-run-error-message"
          >
            {result.message ??
              intl.formatMessage({ id: "chat.toolCall.workflow.run.result.noError" })}
          </p>
        </div>
      ) : null}
    </>
  );
});
