import { useMemo, useState } from "react";
import {
  MessageCircleQuestionIcon,
  RotateCcwIcon,
  SlidersHorizontalIcon,
  SquareIcon,
} from "lucide-react";
import { TID_CHAT_WORKFLOW_RUN_DIGEST } from "@spark/shared";
import { testId } from "@spark/shared/test-ids";
import type { WorkflowRunState } from "@spark/shared/forge-protocol-v4";
import { cn } from "@/components/lib/utils.js";
import { Button } from "@/components/ui/button.js";
import { ControlHintTooltip } from "@/ControlHintTooltip.js";
import type { WorkflowCausalityGraphData } from "@/components/workflow-graph/types.js";
import { useSparkIntl } from "@/i18n/IntlProvider.js";
import type { WorkflowRunCardSummary } from "@/ToolCallBlocks/fileSummaryTypes.js";
import type { HoleLabels } from "./timeline-holes.js";
import { buildWorkflowTimeline, type TimelinePill } from "./timeline-model.js";
import { workflowCardDetail } from "./timeline-summary.js";
import { HolesWaitingChip } from "./WorkflowHoleParts.js";
import {
  WORKFLOW_RUN_ENDED_KIND_ID,
  WorkflowCardHeader,
  workflowRunKindMessageId,
} from "./WorkflowCardChrome.js";
import { WorkflowArtifactStrip } from "./WorkflowArtifactStrip.js";
import {
  useWorkflowRunSettingsPopoverState,
  WorkflowRunSettingsPopover,
  type WorkflowRunSettingsHost,
} from "./WorkflowRunSettingsPopover.js";
import { timelineHeight, WorkflowTimeline } from "./WorkflowTimeline.js";
import { WorkflowTruncatedNotice } from "./WorkflowTruncatedNotice.js";

/** The run card below is expanded by default, with no arrow but still collapsible; status is expressed by the title. */
export interface WorkflowRunDigestProps {
  name: string;
  runId: string;
  /** The launch graph of this run (looked up by the launching toolCallId); absent means the phase line cannot be drawn (the row window did not carry the launch row). */
  graph: WorkflowCausalityGraphData | undefined;
  /** The name and type of completed holes (the fill row's input); the head text is taken from it (when the projection did not record the type). */
  holeLabels?: HoleLabels;
  /**
   * The live projection's connection summary. Absent = the run is not in the projection (evicted past the eight-entry cap / cold restore with no journal hit): the card falls back to a neutral single line
   * - kind word "workflow ended", no lights, no rail, no Cancel / Resume, only ⤢ left (the side panel will say "no longer tracked live").
   */
  summary: WorkflowRunCardSummary | undefined;
  /** The count of pending questions this run is parked on; when > 0 a warning-color chip appears in the header. */
  pendingQuestions?: number;
  /**
   * Open run details; absent means no ⤢, the chip is not clickable, and the "n more" row is static. With `landing`, the details page lands on
   * that station: only that row carries it, while ⤢ and the question chip open the whole run.
   */
  onOpenRun?: (landing?: { phaseId: string }) => void;
  /** Resume the run; Resume is rendered only when `summary.resumable` is set and the callback is present. */
  onResume?: () => void;
  /**
   * Stop the run; Stop is rendered only when running and the callback
   * is present, occupying the same position as Resume - two mutually exclusive states, so the user sees both of the run's exits from the card.
   */
  onCancel?: () => void;
  /** Click a pill to open that sub-agent's transcript; absent means the pill is not clickable. */
  onOpenPill?: (pill: TimelinePill) => void;
  /** Click the script pill to open the script transcript, landing on that station; absent means the script pill is not clickable. */
  onOpenWorkspace?: (pill: TimelinePill) => void;
  /** Click an artifact pill to open the artifacts tab; absent means artifact pills are disabled. */
  onOpenArtifact?: (artifactId: string) => void;
  /**
   * providerId → provider name (the host supplies it from the session's model list, see useWorkflowSubagentModelProviderName).
   * Absent means the composed name falls back to the bare modelId - **never show the providerId** (on team plans it is a UUID).
   */
  subagentModelProviderName?: (providerId: string) => string | undefined;
  /**
   * Host of the "Configure" popover. When present the header has a
   * Configure button - the host only gives it when the callback is present and the run is configurable.
   */
  settingsHost?: WorkflowRunSettingsHost;
  /** testid suffix (unit.key + toolCallId). */
  testIdKey: string;
}

export function WorkflowRunDigest({
  graph,
  holeLabels,
  name,
  onOpenArtifact,
  onOpenPill,
  onOpenRun,
  onOpenWorkspace,
  onResume,
  onCancel,
  pendingQuestions = 0,
  runId,
  settingsHost,
  subagentModelProviderName,
  summary,
  testIdKey,
}: WorkflowRunDigestProps) {
  const { intl } = useSparkIntl();
  const run = summary?.run;
  const [expanded, setExpanded] = useState(true);

  // The phase line is drawn only when there is a live projection and a graph: a graph with no projection is all pending lights, which would draw a finished run as never having run.
  const model = useMemo(
    () =>
      graph !== undefined && graph.steps.length > 0 && run !== undefined
        ? buildWorkflowTimeline(graph, run, holeLabels)
        : undefined,
    [graph, holeLabels, run],
  );
  const hasRail = model !== undefined && model.stations.length > 0;
  const shown = useMemo(
    () =>
      expanded || !model
        ? model
        : {
            ...model,
            stations: model.stations.map((station) => ({ ...station, pills: [] })),
          },
    [expanded, model],
  );
  // Removing the arrow does not mean removing collapsing. Only blank areas toggle; child controls keep performing their own actions.
  const hitsControl = (target: EventTarget | null, root: HTMLElement) => {
    const control =
      target instanceof Element
        ? target.closest("button, a, input, textarea, select, [role='button']")
        : null;
    return control !== null && control !== root;
  };

  const format = intl.formatMessage.bind(intl);
  // The card deliberately does **not** draw lineage:
  // the two sentences "adjusted from / superseded" are said only on the details page and the confirmation window; the card only swaps the kind word - the card is too noisy.
  // The last segment of the details string is the sub-agent model name (absent if no model was specified); strength and spec string go into the tooltip.
  const cardDetail = workflowCardDetail(format, model, graph, run, subagentModelProviderName);
  const live = summary?.status === "running";
  const kind = format({
    id: summary === undefined ? WORKFLOW_RUN_ENDED_KIND_ID : workflowRunKindMessageId(summary),
  });
  const questionsLabel =
    pendingQuestions > 0
      ? format(
          {
            id:
              pendingQuestions === 1
                ? "chat.toolCall.workflow.digest.question"
                : "chat.toolCall.workflow.digest.questions",
          },
          { count: pendingQuestions },
        )
      : undefined;
  const questions =
    questionsLabel === undefined ? undefined : onOpenRun === undefined ? (
      <span
        className="wf-arrive flex shrink-0 items-center gap-1 rounded-full bg-[color-mix(in_oklab,var(--color-warning)_12%,transparent)] py-0.5 pl-1.5 pr-2 text-ui-xs font-medium text-warning"
        data-testid="workflow-digest-questions"
      >
        <MessageCircleQuestionIcon aria-hidden className="size-3" />
        {questionsLabel}
      </span>
    ) : (
      <button
        className="wf-arrive flex shrink-0 cursor-pointer items-center gap-1 rounded-full bg-[color-mix(in_oklab,var(--color-warning)_12%,transparent)] py-0.5 pl-1.5 pr-2 text-ui-xs font-medium text-warning outline-none transition-colors hover:bg-[color-mix(in_oklab,var(--color-warning)_20%,transparent)] focus-visible:ring-2 focus-visible:ring-ring/40"
        data-testid="workflow-digest-questions"
        onClick={() => onOpenRun()}
        type="button"
      >
        <MessageCircleQuestionIcon aria-hidden className="size-3" />
        {questionsLabel}
      </button>
    );
  // "{n} holes awaiting completion" (docs/dynamic-workflow/presentation.md "Holes on the timeline"): a pen chip, landing in the question
  // chip's slot, both can be present at once; click it to open the whole run.
  const holesWaiting = (run?.holes ?? []).filter((hole) => hole.state === "waiting").length;
  const leading =
    questions === undefined && holesWaiting === 0 ? undefined : (
      <>
        {questions}
        <HolesWaitingChip
          count={holesWaiting}
          {...(onOpenRun === undefined ? {} : { onOpen: () => onOpenRun() })}
        />
      </>
    );
  const resume =
    summary?.resumable === true && onResume !== undefined ? (
      <Button
        data-testid="workflow-digest-resume"
        onClick={onResume}
        size="default"
        type="button"
        variant="outline"
      >
        <RotateCcwIcon className="size-3.5" />
        {format({ id: "chat.toolCall.workflow.run.resume" })}
      </Button>
    ) : undefined;
  // Stop and Resume are mutually exclusive (running vs stopped) and share the same spot on the header's right. They go through the same command as the details page.
  // After Stop is clicked the button enters a disabled "Stopping…" state until the projection changes the status: re-mounted keyed by status, so once the status changes
  // the button is a new one (also for cancelled → running again after resume). Reset used to be an
  // effect setState run on status, adding one more update after the projection frame's synchronous commit on every status change - the same shape as the throw point of the workflow card React #185 crash;
  // keyed re-mount has no second commit.
  const cancel =
    live && onCancel !== undefined ? (
      <CancelRunButton key={summary?.status} onCancel={onCancel} />
    ) : undefined;
  // Configure sits before Resume / Stop, in the same position in every state, so whether it appears never moves ⤢.
  const configure =
    settingsHost !== undefined && run !== undefined ? (
      <ConfigureRunButton host={settingsHost} run={run} />
    ) : undefined;

  return (
    <section
      aria-label={kind}
      className={cn(
        "wf-motion wf-arrive flex w-full min-w-0 flex-col gap-1 rounded-xl border border-border/70 bg-card/70 px-3.5 pb-2 pt-1.5 outline-none",
        hasRail && "cursor-pointer focus-visible:ring-2 focus-visible:ring-ring/40",
      )}
      data-expanded={hasRail ? String(expanded) : undefined}
      data-testid={testId(TID_CHAT_WORKFLOW_RUN_DIGEST, testIdKey)}
      data-workflow-run-digest="true"
      data-workflow-run-id={runId}
      data-workflow-run-status={summary?.status ?? "absent"}
      role={hasRail ? "button" : undefined}
      tabIndex={hasRail ? 0 : undefined}
      aria-expanded={hasRail ? expanded : undefined}
      onClick={(event) => {
        if (hasRail && !hitsControl(event.target, event.currentTarget))
          setExpanded((value) => !value);
      }}
      onKeyDown={(event) => {
        if (
          !hasRail ||
          hitsControl(event.target, event.currentTarget) ||
          (event.key !== "Enter" && event.key !== " ")
        )
          return;
        event.preventDefault();
        setExpanded((value) => !value);
      }}
    >
      <WorkflowCardHeader
        detail={cardDetail?.detail}
        {...(cardDetail?.title === undefined ? {} : { detailTitle: cardDetail.title })}
        expanded={expanded}
        kind={kind}
        leading={leading}
        live={live}
        name={name}
        trailing={
          configure === undefined ? (
            (resume ?? cancel)
          ) : (
            <>
              {configure}
              {resume ?? cancel}
            </>
          )
        }
        {...(onOpenRun === undefined ? {} : { onOpenDetails: () => onOpenRun() })}
      />
      {shown === undefined || !hasRail ? null : (
        // When collapsed, only the agents are hidden, keeping the phase line as a run-progress overview.
        <div
          className={cn("wf-digest-plot overflow-hidden")}
          data-testid="workflow-digest-plot"
          style={{ height: timelineHeight(shown) + 8 }}
        >
          <WorkflowTimeline
            className="py-1"
            model={shown}
            {...(onOpenPill === undefined ? {} : { onOpenPill })}
            {...(onOpenWorkspace === undefined ? {} : { onOpenWorkspace })}
            {...(onOpenRun === undefined
              ? {}
              : {
                  onOpenMore: (station) => onOpenRun({ phaseId: station.id }),
                  // The fill's head: opens the side panel, landing on the first station it wrote (that station's section header is the fill's title).
                  onOpenFill: (fill) => {
                    const first = shown.stations[fill.from];
                    if (first !== undefined) onOpenRun({ phaseId: first.id });
                  },
                })}
          />
        </div>
      )}
      {/* The sentence under the timeline, "Details shown for only n/m steps": the count in the header is already the real step count, and this line says only
          that what stops at the limit is the **details**. It is present in the collapsed state too - it explains the numbers above, not the pill.
          A card without a track (the launch row cannot be found in the row window) is by spec a **single row**, and there is no count to qualify,
          so this sentence is absent along with it. */}
      {hasRail ? <WorkflowTruncatedNotice run={run} testId="workflow-digest-truncated" /> : null}
      {/* Artifact bar (appended to "Artifact pill"): the deliverables of the run, present in both collapsed and expanded states - it is the most useful line on the receipt. */}
      {run?.artifacts !== undefined && run.artifacts.length > 0 ? (
        <WorkflowArtifactStrip
          artifacts={run.artifacts}
          className="pb-0.5 pt-0.5"
          moreTestId="workflow-digest-artifacts-more"
          pillTestId="workflow-digest-artifact"
          testId="workflow-digest-artifacts"
          {...(onOpenArtifact === undefined ? {} : { onOpenArtifact })}
        />
      ) : null}
    </section>
  );
}

/**
 * The header's Configure button: a ghost
 * `icon-md` with a slider icon, same shape as Stop - the header cannot fit a button with text. Click it to open the "Configure" popover below itself.
 */
function ConfigureRunButton({
  host,
  run,
}: {
  host: WorkflowRunSettingsHost;
  run: WorkflowRunState;
}) {
  const { intl } = useSparkIntl();
  const { anchorRef, open, setOpen, toggleFrom } = useWorkflowRunSettingsPopoverState();
  const label = intl.formatMessage({ id: "chat.toolCall.workflow.run.settings.title" });
  return (
    <>
      <ControlHintTooltip title={label} side="top">
        <Button
          aria-expanded={open}
          aria-haspopup="dialog"
          aria-label={label}
          data-testid="workflow-digest-configure"
          onClick={(event) => toggleFrom(event.currentTarget)}
          size="icon-md"
          type="button"
          variant="ghost"
        >
          <SlidersHorizontalIcon className="size-3.5" />
        </Button>
      </ControlHintTooltip>
      <WorkflowRunSettingsPopover
        anchorRef={anchorRef}
        host={host}
        onOpenChange={setOpen}
        open={open}
        run={run}
      />
    </>
  );
}

/**
 * The header's Stop button: same form as ⤢ opening details (ghost icon button + tooltip, no text - the header cannot fit a button
 * with text). "Stopping" is its own local state; the host keys it by run status, so a status change re-mounts it and it resets naturally.
 *
 * The tooltip carries a second line "You can resume any time after stopping; finished steps are kept.": after the verb changed from "cancel" to "stop",
 * it still has to say "this is not discarding" at the moment of pressing (a stopped run is resumable). While stopping that sentence
 * is withdrawn - the decision is already made, nothing left to persuade.
 */
function CancelRunButton({ onCancel }: { onCancel: () => void }) {
  const { intl } = useSparkIntl();
  const [cancelling, setCancelling] = useState(false);
  const label = intl.formatMessage({
    id: cancelling ? "chat.toolCall.workflow.run.cancelling" : "chat.toolCall.workflow.run.cancel",
  });
  return (
    <ControlHintTooltip
      title={label}
      side="top"
      {...(cancelling
        ? {}
        : {
            description: intl.formatMessage({ id: "chat.toolCall.workflow.run.stopHint" }),
          })}
    >
      <Button
        aria-label={label}
        data-testid="workflow-digest-cancel"
        disabled={cancelling}
        onClick={() => {
          setCancelling(true);
          onCancel();
        }}
        size="icon-md"
        type="button"
        variant="ghost"
      >
        <SquareIcon className="size-3.5 fill-current" />
      </Button>
    </ControlHintTooltip>
  );
}
