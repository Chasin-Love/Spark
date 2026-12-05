import { PenIcon } from "lucide-react";
import { cn } from "@/components/lib/utils.js";
import type { TimelineFill, TimelineHole } from "@/components/workflow-timeline/timeline-holes.js";
import { workflowRunQuestionWaitedLabel } from "@/app-shell/workflowRunQuestions.js";
import { useSparkIntl } from "@/i18n/IntlProvider.js";

/**
 * Hole parts on the side-panel spine ("The pane" in docs/dynamic-workflow/presentation.md "Holes on the timeline").
 * Split out of WorkflowRunPhaseList.tsx (the max-lines gate).
 *
 * - A hole's section header: the dashed lamp (warning-colored outline + 3px steady glow while waiting) sits on the main rail; after filling, a pen marker follows the name.
 * - A waiting section body: how long it has waited, "waiting for the main agent to fill". The full notice text is not in the projection (it travels with the notification) and is not retold here.
 * - A fill with phases: a 24px heading row stands before the first section it wrote, the pen (14px, its background covering the main rail) sits at the lamp's position,
 *   then the name. The fill's sections are **not indented** (user revision 2026-09-29: nesting is told by frames within frames); the heading is this fill's head,
 *   and the frame is drawn when pointer or focus rests on it (WorkflowRunFillFrames.tsx).
 */

export function SpineHoleLamp({
  hole,
  pitch,
  track = 0,
}: {
  hole: TimelineHole;
  pitch: number;
  track?: number;
}) {
  return (
    <span
      aria-hidden
      className={cn(
        "wf-lamp absolute left-4 top-[13px] size-2.5 rounded-full border-[1.5px] border-dashed bg-background",
        hole.state === "waiting"
          ? "wf-lamp-hole-waiting border-warning"
          : "border-foreground-subtlest",
      )}
      data-lamp={`hole-${hole.state}`}
      data-testid="workflow-run-phase-lamp"
      style={track === 0 ? undefined : { left: 16 + pitch * track }}
    />
  );
}

/** The section body of a waiting hole (docs/dynamic-workflow/presentation.md "The pane"): how long it has waited + "waiting for the main agent to fill" + the prompt the main agent received. */
export function HoleWaitingBody({ hole, now }: { hole: TimelineHole; now: number }) {
  const { intl } = useSparkIntl();
  const waited = workflowRunQuestionWaitedLabel(hole.since, now, (descriptor, values) =>
    intl.formatMessage(descriptor, values),
  );
  return (
    <div
      className="flex flex-col gap-1 pb-3 pr-3 text-ui-sm text-foreground-subtle"
      data-testid="workflow-run-hole-waiting"
    >
      <span className="text-warning">
        {intl.formatMessage({ id: "chat.toolCall.workflow.run.hole.waitingFor" })}
        {waited === undefined ? null : ` · ${waited}`}
      </span>
      {hole.prompt === undefined ? null : (
        <p
          className="whitespace-pre-wrap break-words text-foreground"
          data-testid="workflow-run-hole-prompt"
        >
          {hole.prompt}
        </p>
      )}
    </div>
  );
}

/**
 * A fill's heading row: stands before the first section it wrote. The main rail passes through this row top to bottom, with the pen covering the rail (its background hides that segment).
 * It is the frame's legend: pen and name both carry the background color, and the frame's top edge passes behind them. Hover changes only the text color, no fill (with a fill, the name's
 * background would become a patch). Clicking it goes the same path as clicking a section header (expand / landing managed by the list); the tooltip is the same sentence as the card's head.
 */
export function FillHeadingRow({
  fill,
  fresh = false,
  on = false,
  onSelect,
  textColumn,
}: {
  fill: TimelineFill;
  textColumn: { paddingLeft: number } | undefined;
  /** Its frame is drawn right now. */
  on?: boolean;
  /** The two seconds right after a fill joined the run: pen and name tint warning color. */
  fresh?: boolean;
  onSelect?: () => void;
}) {
  const { intl, locale } = useSparkIntl();
  // Times are formatted in the UI language (omitting locale falls back to the system language, e.g. a Chinese system + Japanese UI showing a Chinese-format afternoon time)
  const time =
    fill.filledAt === undefined ? undefined : new Date(fill.filledAt).toLocaleTimeString(locale);
  const title = intl.formatMessage(
    {
      id:
        time === undefined
          ? "chat.toolCall.workflow.hole.head.title.untimed"
          : "chat.toolCall.workflow.hole.head.title",
    },
    { name: fill.name, time: time ?? "" },
  );
  const body = (
    <>
      <span
        aria-hidden
        className="absolute left-[14px] top-[5px] grid size-3.5 place-items-center bg-background"
      >
        <PenIcon className="size-3.5" />
      </span>
      <span className="min-w-0 truncate bg-background pr-1.5 text-ui-sm font-medium">
        {fill.name}
      </span>
    </>
  );
  const className = cn(
    "wf-fill-head relative flex h-6 w-full items-center gap-1.5 pl-[39px] pr-3 text-left outline-none",
    fresh ? "text-warning" : on ? "text-foreground" : "text-foreground-subtle",
  );
  const shared = {
    className,
    "data-fill-head": fill.holeId,
    "data-fill-heading": fill.holeId,
    "data-fill-on": on ? "true" : undefined,
    "data-testid": "workflow-run-fill-heading",
    style: textColumn,
    title,
  };
  return onSelect === undefined ? (
    <div {...shared}>{body}</div>
  ) : (
    <button
      {...shared}
      aria-label={intl.formatMessage(
        { id: "chat.toolCall.workflow.hole.open" },
        { name: fill.name },
      )}
      className={cn(
        className,
        "cursor-pointer hover:text-foreground focus-visible:ring-2 focus-visible:ring-ring/40",
      )}
      onClick={onSelect}
      type="button"
    >
      {body}
    </button>
  );
}
