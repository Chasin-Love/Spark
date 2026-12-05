import type { ReactNode } from "react";
import { ChevronRightIcon, ListIcon, Maximize2Icon, Workflow } from "lucide-react";
import type { WorkflowRunState } from "@spark/shared/zcode-protocol-v4";
import { Button } from "@/components/ui/button.js";
import { cn } from "@/components/lib/utils.js";
import { ControlHintTooltip } from "@/ControlHintTooltip.js";
import {
  RUN_STATUS_DOT,
  RUN_STATUS_TEXT,
  STATUS_DOT,
  readWorkflowRunStopReason,
  workflowRunStopReasonMessageId,
  isWorkflowRunSuperseded,
} from "@/components/workflow-graph/run-status-presentation.js";
import { useSparkIntl } from "@/i18n/IntlProvider.js";

/**
 * The workflow card's header and footer.
 *
 * Not via `ToolLayout`: its summary row is `inline-flex self-start`, so the right-aligned status cluster cannot fit.
 * Header row: icon + kind word + name, with lights + status word + monospace details + [⤢] + chevron on the right.
 * When stations exceed one column there is no rank band: invisible stations live on the timeline's own ledge.
 */
export const WORKFLOW_CARD_ICON = <Workflow className="size-4 shrink-0 text-foreground-subtle" />;

/** The kind word after connecting to a run: the same run must be called by the same name on the card, in the turn-tail summary, in notifications, and on the details page. */
export const WORKFLOW_RUN_KIND_ID: Record<WorkflowRunState["status"], string> = {
  pending: "chat.toolCall.workflow.card.started",
  running: "chat.toolCall.workflow.card.running",
  completed: "chat.toolCall.workflow.card.completed",
  errored: "chat.toolCall.workflow.card.errored",
  stopped: "chat.toolCall.workflow.card.stopped",
};
/**
 * The neutral kind word when the run is not in the live projection (evicted past the eight-entry cap / cold
 * restore with no journal hit): the card only says "a run once existed here", without impersonating a terminal state.
 */
export const WORKFLOW_RUN_ENDED_KIND_ID = "chat.toolCall.workflow.card.ended";

/** The kind word of a run replaced by a revision. */
export const WORKFLOW_RUN_SUPERSEDED_KIND_ID = "chat.toolCall.workflow.card.superseded";

/**
 * The sole entry point for the kind word: stopped ∧ superseded says "superseded", everything else looks up the table by status. All three consumers (card,
 * turn-tail summary, legacy host run card) go through here, otherwise the same superseded run would be called "stopped" in one place and "superseded" in another.
 */
export function workflowRunKindMessageId(run: {
  status: WorkflowRunState["status"];
  stopReason?: unknown;
}): string {
  return isWorkflowRunSuperseded(run)
    ? WORKFLOW_RUN_SUPERSEDED_KIND_ID
    : WORKFLOW_RUN_KIND_ID[run.status];
}

/** Run-level status: light + word, always appearing as a pair (invariant 3). */
export function WorkflowRunStatus({
  className,
  status,
  run,
  testId,
}: {
  /** Falls back to `run.status` when absent (at least one of the two must be given). */
  status?: WorkflowRunState["status"];
  /**
   * A source object carrying `stopReason` (projection run / connection summary): when `stopped`, the reason
   * word follows the status word. Read structurally, not bound to a specific protocol type.
   *
   * `resumable` is a **status bit** that travels with the run from the CLI; when present and true, one more
   * word is added after the reason word. The UI never derives it from status - "stopped" does not imply resumable.
   */
  run?:
    | { status: WorkflowRunState["status"]; stopReason?: unknown; resumable?: unknown }
    | undefined;
  className?: string;
  testId?: string;
}) {
  const { intl } = useSparkIntl();
  const effectiveStatus = status ?? run?.status ?? "pending";
  const reason =
    run === undefined ? undefined : readWorkflowRunStopReason({ ...run, status: effectiveStatus });
  return (
    <span className={cn("flex shrink-0 items-center gap-1.5", className)}>
      <span
        aria-hidden
        className={cn("wf-lamp size-2 shrink-0 rounded-full", RUN_STATUS_DOT[effectiveStatus])}
      />
      {/* The status word swaps by value: the old word exits and the new one enters (appended to the Kind section of "Hover and motion"). */}
      <span
        className={cn("wf-swap text-ui-sm", RUN_STATUS_TEXT[effectiveStatus])}
        data-testid={testId}
        key={effectiveStatus}
      >
        {intl.formatMessage({ id: `chat.toolCall.workflow.run.status.${effectiveStatus}` })}
      </span>
      {reason ? (
        <span
          className="text-ui-sm text-foreground-subtlest"
          data-testid={testId ? `${testId}-reason` : undefined}
        >
          · {intl.formatMessage({ id: workflowRunStopReasonMessageId(reason) })}
        </span>
      ) : null}
      {/* Third word: this run can still continue. The verb "Stop" only names the action, not its consequence - putting the consequence back into
          the status row means the user does not have to open the details page to know they have not lost anything. */}
      {run?.resumable === true ? (
        <span
          className="text-ui-sm text-foreground-subtlest"
          data-testid={testId ? `${testId}-resumable` : undefined}
        >
          · {intl.formatMessage({ id: "chat.toolCall.workflow.run.resumable" })}
        </span>
      ) : null}
    </span>
  );
}

/** Static (not yet connected to a run) status: empty-ring light + one word ("compiled"). */
export function WorkflowStaticStatus({ word }: { word: string }) {
  return (
    <span className="flex shrink-0 items-center gap-1.5">
      <span aria-hidden className={cn("size-2 shrink-0 rounded-full", STATUS_DOT.pending)} />
      <span className="text-ui-sm text-foreground-subtle" data-testid="workflow-card-static-status">
        {word}
      </span>
    </span>
  );
}

export function WorkflowCardHeader({
  detail,
  detailTitle,
  expanded,
  kind,
  leading,
  live = false,
  name,
  onOpenDetails,
  onToggle,
  status,
  toggleLabel: toggleLabelOverride,
  trailing,
}: {
  /** The kind word; when a string, the word changes per copy (a change re-mounts it, playing wf-swap). */
  kind: ReactNode;
  name: string;
  /** The running kind word's sheen sweep (same expression as ToolLayout's isRunning). */
  live?: boolean;
  status?: ReactNode;
  detail?: string;
  /** Tooltip for the details string; only given when a sub-agent model is present (strength and spec string live here). */
  detailTitle?: string;
  /** Slot before the status (the turn-tail summary's pending-questions chip). */
  leading?: ReactNode;
  /** Slot after the details, before ⤢ (the turn-tail summary puts Resume into the header). */
  trailing?: ReactNode;
  onOpenDetails?: () => void;
  expanded: boolean;
  /** Absent means not collapsible (forceOpen / canToggle=false). */
  onToggle?: () => void;
  /** The chevron's accessible name; when absent, the tool card's "expand / collapse tool details". */
  toggleLabel?: string;
}) {
  const { intl } = useSparkIntl();
  const openLabel = intl.formatMessage({ id: "chat.toolCall.workflow.openRunDetails" });
  const toggleLabel =
    toggleLabelOverride ??
    intl.formatMessage({
      id: expanded ? "chat.toolCall.collapseDetails" : "chat.toolCall.expandDetails",
    });
  return (
    <div
      className="flex min-w-0 flex-wrap items-center gap-2 text-ui-base"
      data-testid="workflow-card-header"
    >
      {WORKFLOW_CARD_ICON}
      {/* The kind word swaps by text (key=text, the old word exits and the new one enters). The swapping wf-swap must be wrapped **outside** the shimmering
          animated-gradient-text: background-clip:text clips only the text of its own layer,
          and once a child element is lifted into a separate layer by a transform/opacity animation, the text becomes transparent - leaving only a blank on the header. */}
      <span className="shrink-0 whitespace-nowrap font-medium" data-testid="workflow-card-kind">
        <span className="wf-swap" key={typeof kind === "string" ? kind : undefined}>
          <span className={live ? "animated-gradient-text" : "text-foreground"}>{kind}</span>
        </span>
      </span>
      <span
        // The name is UI text; card headers shared by tool summaries, cancel, and other states all go through the same correction.
        // The mobile share page's status cluster once squeezed the name to zero width; the name keeps a minimum width, and the status group wraps when space runs out.
        className="min-w-20 flex-1 truncate text-foreground-subtle"
        data-testid="workflow-card-name"
        title={name}
      >
        {name}
      </span>
      {/* The right cluster is compressible, and only the detail string in the cluster yields: the chip, status and buttons are all shrink-0 (built into the Button base class),
          the detail string is min-w-0 + truncate, so all the negative space falls on it, and Configure / Stop / ⤢ stay inside the card.
          The min-w-0 on the cluster is required, do not delete it as redundant: the automatic minimum size of a flex item equals
          min-content, and the `white-space:nowrap` of truncate makes the min-content of the detail string the full string width
          - neither `overflow:hidden` nor the child's min-w-0 will count it smaller. Without the cluster's min-w-0, the cluster's floor
          is "the whole detail string + buttons", it will not shrink by a single pixel, and the buttons still get pushed out of the card (the cause of this fix).
          Measured in a browser (narrowing the card width step by step): before the fix the buttons went out of bounds from 520px; after the fix there is zero overflow above 290px,
          and 380px with a pending-question chip - the chip is also shrink-0 and raises the whole floor.
          ml-auto takes effect only when the right cluster wraps onto its own row (narrow screens on the share page): the name is flex-1, so it has no effect on the same row. */}
      <span className="ml-auto flex min-w-0 items-center gap-2">
        {leading}
        {status}
        {detail === undefined || detail.length === 0 ? null : (
          <span
            className="min-w-0 truncate text-ui-base tabular-nums text-foreground-subtlest"
            data-testid="workflow-card-detail"
            {...(detailTitle === undefined ? {} : { title: detailTitle })}
          >
            {detail}
          </span>
        )}
        {trailing}
        {onOpenDetails === undefined ? null : (
          <ControlHintTooltip title={openLabel} side="top">
            <Button
              aria-label={openLabel}
              data-testid="workflow-card-open-details"
              onClick={onOpenDetails}
              size="icon-md"
              type="button"
              variant="ghost"
            >
              <Maximize2Icon className="size-3.5" />
            </Button>
          </ControlHintTooltip>
        )}
        {onToggle === undefined ? null : (
          <Button
            aria-expanded={expanded}
            aria-label={toggleLabel}
            data-testid="workflow-card-toggle"
            onClick={onToggle}
            size="icon-md"
            type="button"
            variant="ghost"
          >
            <ChevronRightIcon
              className={cn("size-4 transition-transform", expanded && "rotate-90")}
            />
          </Button>
        )}
      </span>
    </div>
  );
}

/** Footer summary row: light + status word + list icon + segments separated by `·` + trailing controls (Resume on failure). */
export function WorkflowCardFooter({
  parts = [],
  status,
  trailing,
}: {
  status: WorkflowRunState["status"];
  /** The summary segments; when absent or empty, only the light, status word, and trailing are drawn. */
  parts?: readonly string[];
  trailing?: ReactNode;
}) {
  return (
    <div
      className="flex min-w-0 flex-wrap items-center gap-x-2 gap-y-1 text-ui-sm text-foreground-subtle"
      data-testid="workflow-card-footer"
    >
      <WorkflowRunStatus status={status} />
      {parts.length > 0 ? (
        <>
          <ListIcon aria-hidden className="size-3.5 shrink-0 text-foreground-subtlest" />
          <span className="flex min-w-0 flex-wrap items-center gap-x-2 tabular-nums">
            {parts.map((part, i) => (
              <span className="flex items-center gap-x-2" key={i}>
                {i > 0 ? (
                  <span aria-hidden className="text-foreground-subtlest">
                    ·
                  </span>
                ) : null}
                <span>{part}</span>
              </span>
            ))}
          </span>
        </>
      ) : null}
      {trailing}
    </div>
  );
}
