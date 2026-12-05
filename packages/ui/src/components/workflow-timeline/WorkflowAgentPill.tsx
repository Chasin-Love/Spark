import type { CSSProperties, ReactNode } from "react";
import {
  ArrowUpRightIcon,
  CircleCheckIcon,
  CircleHelpIcon,
  CircleXIcon,
  LoaderCircle,
  TerminalIcon,
} from "lucide-react";
import { cn } from "@/components/lib/utils.js";
import { useSparkIntl } from "@/i18n/IntlProvider.js";
import type { LaneClass, StepRunStatus } from "@/components/workflow-graph/types.js";
import { WorkflowAgentFace, agentColor } from "@/components/workflow-timeline/WorkflowAgentFace.js";

export { agentColor, avatarColor } from "@/components/workflow-timeline/WorkflowAgentFace.js";

/**
 * Sub-agent pill: colored avatar + name + status marker on the right. Both the station area on cards and the sidebar rows use it - one pill per
 * feature.
 *
 * The avatar is the tile face (`WorkflowAgentFace`): body color from the agent index on the nine-color ring, expression read from status. The
 * workspace has no identity, so no color, only a terminal glyph. `pending` is pixel-identical to no status (invariant 3): no marker, name in a
 * fainter tone, face asleep.
 *
 * When openable (`open` present) the whole pill is a button: on hover four things land together (background lifts one level, an inner outline in
 * the avatar's hue, the avatar scales up and darkens, and ↗ replaces the status marker in the tail slot), and one click opens that sub-agent's
 * transcript directly. A non-openable pill has no hover state; `inertTitle` explains why.
 *
 * The tail slot (`wf-pill-tail`) is one 14px cell shared by the status marker and ↗: the two stack in the same cell, and on hover the marker
 * shrinks out while the arrow shrinks in. So sub-agent pill and script pill status markers land on the same right edge - ↗ never takes a position
 * of its own (when ↗ is hidden it must not still occupy space: otherwise the sub-agent's marker would sit one cell left of the workspace's).
 */

/** Lane glyph: an agent lane is the tile face (index sets color, status sets expression); workspace / unresolved lanes are icons. */
export function LaneGlyph({
  laneClass,
  className,
  avatarIndex,
  name,
  status,
}: {
  laneClass: LaneClass;
  className?: string;
  name: string;
  avatarIndex?: number | undefined;
  status?: StepRunStatus | undefined;
}) {
  if (laneClass === "agent") {
    return (
      <WorkflowAgentFace
        avatarIndex={avatarIndex}
        className={className}
        name={name}
        status={status}
        showCompletionMark={status === "done"}
      />
    );
  }
  const Glyph = laneClass === "workspace" ? TerminalIcon : CircleHelpIcon;
  return <Glyph aria-hidden className={className} />;
}

/** Status marker: spinner / check / cross; `pending` and undefined have no marker. On status change the new marker pops in; on an openable pill it yields to ↗ on hover. */
export function PillStatusMark({ status }: { status: StepRunStatus | undefined }) {
  const { intl } = useSparkIntl();
  if (status === undefined || status === "pending") return null;
  const label = intl.formatMessage({ id: `chat.toolCall.workflow.graph.status.${status}` });
  return (
    <span
      aria-label={label}
      className={cn(
        "wf-mark flex size-3.5 shrink-0 items-center justify-center",
        // The running ring uses a neutral color, so normal loading is not read as a warning.
        status === "running" && "text-foreground-subtle",
        status === "done" && "text-foreground-subtle",
        status === "failed" && "text-destructive",
      )}
      data-testid="workflow-pill-status"
      key={status}
      role="img"
      title={label}
    >
      {status === "running" ? (
        <LoaderCircle aria-hidden className="size-3.5 animate-spin motion-reduce:animate-none" />
      ) : status === "done" ? (
        <CircleCheckIcon aria-hidden className="size-3.5" />
      ) : (
        <CircleXIcon aria-hidden className="size-3.5" />
      )}
    </span>
  );
}

/** Wiring for an openable pill: click callback, accessibility label, ↗ testid and data attributes (sidebar rows use them to pin instances). */
export interface WorkflowAgentPillOpen {
  onOpen: () => void;
  label: string;
  testId?: string;
  data?: Record<`data-${string}`, string>;
}

export function WorkflowAgentPill({
  children,
  avatarIndex,
  className,
  enterDelayMs,
  inertTitle,
  laneClass,
  name,
  open,
  size = "md",
  status,
  title,
  trailing,
}: {
  avatarIndex?: number | undefined;
  /** Entrance delay (a column of pills lands in sequence, each staggered 30 ms); absent means immediate. */
  enterDelayMs?: number;
  /** The localized display name (runtime name > lane display name). */
  name: string;
  laneClass: LaneClass;
  status: StepRunStatus | undefined;
  title?: string;
  className?: string;
  /** When present, the whole pill is a button (the callback's presence is the gate). */
  open?: WorkflowAgentPillOpen;
  /** Hint when not openable ("a sub-agent only has a transcript once it starts"); absent falls back to title / name. */
  inertTitle?: string;
  /** Accessory info between the name and the status marker (the sidebar row's activity and counts). */
  children?: ReactNode;
  /** Controls after the status marker. */
  trailing?: ReactNode;
  /** `row` (24 px, no background at rest, becomes a pill only on hover) is for the two columns of the side-panel roster; default is 32 px. */
  size?: "md" | "row";
}) {
  const { intl } = useSparkIntl();
  const tinted = laneClass === "agent";
  const completedAgent = tinted && status === "done";
  // A delayed entrance needs backwards fill: hold the first frame during the wait, otherwise the pill shows fully then flashes and re-enters.
  // Not both: forwards would leave the transform on the element.
  const style = {
    ...(tinted ? { "--wf-avatar": agentColor(avatarIndex, name) } : {}),
    ...(enterDelayMs === undefined || enterDelayMs <= 0
      ? {}
      : { animationDelay: `${enterDelayMs}ms`, animationFillMode: "backwards" as const }),
  } as CSSProperties;
  const settled = status !== undefined && status !== "pending";
  const hasMark = settled && !completedAgent;
  const hasTail = hasMark || open !== undefined;
  const Root = open === undefined ? "span" : "button";
  const body = (
    <>
      <LaneGlyph
        laneClass={laneClass}
        name={name}
        avatarIndex={avatarIndex}
        status={status}
        className={cn(
          "shrink-0",
          size === "row" ? "size-3.5" : "size-4",
          tinted ? "text-[var(--wf-avatar)]" : "text-foreground-subtle",
        )}
      />
      <span
        className={cn(
          "wf-pill-name min-w-0 flex-1 truncate",
          settled ? "text-foreground" : "text-foreground-subtle",
        )}
      >
        {name}
      </span>
      {children}
      {completedAgent ? (
        <span className="sr-only">
          {intl.formatMessage({ id: "chat.toolCall.workflow.graph.status.done" })}
        </span>
      ) : null}
      {hasTail ? (
        <span
          className="wf-pill-tail grid size-3.5 shrink-0 place-items-center [&>*]:col-start-1 [&>*]:row-start-1"
          data-testid="workflow-pill-tail"
        >
          {/* The agent-complete check mark has moved to the avatar badge, and only the details entry is kept at the end. */}
          {hasMark ? <PillStatusMark status={status} /> : null}
          {open === undefined ? null : (
            <span
              aria-hidden
              className="wf-pill-go flex size-3.5 items-center justify-center text-foreground-subtlest"
              data-testid={open.testId ?? "workflow-pill-open"}
              {...open.data}
            >
              <ArrowUpRightIcon className="size-3.5" />
            </span>
          )}
        </span>
      ) : null}
      {trailing}
    </>
  );
  return (
    <Root
      aria-label={open?.label}
      className={cn(
        "wf-pill wf-agent-pill wf-arrive flex rounded-full min-w-0 items-center",
        size === "row"
          ? "h-6 gap-1.5 pl-1 pr-1.5 text-ui-sm"
          : "h-8 gap-2 bg-surface pl-2 pr-2.5 text-ui-sm",
        open !== undefined &&
          "wf-pill-open cursor-pointer text-left outline-none focus-visible:ring-2 focus-visible:ring-ring/40",
        className,
      )}
      data-agent-open={open === undefined ? undefined : "true"}
      data-agent-status={status ?? "pending"}
      data-pill-size={size}
      data-testid="workflow-agent-pill"
      onClick={open?.onOpen}
      style={style}
      title={open === undefined ? (inertTitle ?? title ?? name) : (title ?? name)}
      {...(open === undefined ? {} : { type: "button" as const })}
    >
      {body}
    </Root>
  );
}
