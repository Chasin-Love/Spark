// ============================================================
// Parts for the sidebar spine
// ============================================================
// Split out of WorkflowRunPhaseList.tsx (max-lines 400): the list file carries expand state, question attribution and pill wiring;
// this file carries pure display parts - rail segments, connector rows, lamps, the avatar row on collapsed headers, round counts, and the tail of sub-agent rows (counts and model names).

import { useId, useMemo, type CSSProperties } from "react";
import { Repeat2Icon } from "lucide-react";
import { cn } from "@/components/lib/utils.js";
import { STATUS_DOT } from "@/components/workflow-graph/run-status-presentation.js";
import type { StepRunStatus } from "@/components/workflow-graph/types.js";
import type {
  TimelineInk,
  TimelinePill,
  TimelineStation,
} from "@/components/workflow-timeline/timeline-model.js";
import { workflowActorModelLabels } from "@/components/workflow-timeline/subagent-model-label.js";
import { LaneGlyph, agentColor } from "@/components/workflow-timeline/WorkflowAgentPill.js";
import { MarchLight } from "@/components/workflow-timeline/WorkflowMarchLight.js";
import { StreamChevronsBox } from "@/components/workflow-timeline/WorkflowStreamChevrons.js";
import {
  SPINE_JOINT_PX,
  SPINE_TRACK_X,
  type SpineJoint,
  type SpineSection,
} from "@/app-shell/workflowRunSpine.js";
import { useSparkIntl } from "@/i18n/IntlProvider.js";

/** How far the main rail of an open connector row extends beyond the row (the card's TAIL). */
const SPINE_STUB_PX = 4;

/** Each half of the stream rail yields this much before and after the section boundary; two downward chevrons stand in the gap. */
const SPINE_STREAM_GAP_PX = 7;

/** Maximum avatars on a collapsed section header; the rest go into `+n`. */
const CLUSTER_MAX = 3;

/**
 * Half of a rail segment. The rail between two adjacent stops is drawn in two pieces: the previous stop from lamp bottom to section bottom, the next stop from section top to lamp top -
 * both pieces in the same ink, joining at the section boundary. This way the rail lengthens and shortens by itself as sections expand / collapse, no measuring needed.
 *
 * A band has a third kind: `full` passes through the whole section (the main rail passing a branch stop, a branch rail passing someone else's stop); the main rail in a connector row is it too.
 * The x of a rail with t > 0 is given as an inline style (`21 + pitch * t`) - it is computed, and Tailwind cannot generate that class.
 *
 * The marching segment (`march`) is a 1.5px **lit** rail, static: it says the edge control flow has already walked; motion is left to
 * the running lamp. Brightness grows along the direction of control flow - `data-rail-position` exists so the stylesheet can pick the gradient, and both pieces must carry
 * it: `below` (the previous section's lower half) fades from transparent to 70% warning color, `above` (the running section's upper half) grows from 70% to full,
 * shining all the way into the lamp, and `full` is a flat 70%.
 */
export function SpineRail({
  ink,
  overhang,
  pitch,
  position,
  stream,
  track = 0,
}: {
  ink: TimelineInk;
  position: "above" | "below" | "full";
  /** Half of the stream rail: yields `SPINE_STREAM_GAP_PX` at the section boundary, no marching light overlaid. */
  stream?: true;
  track?: number;
  /** The rail pitch (`workflowRunSpine.ts`); read only when track > 0. */
  pitch: number;
  /** The main rail of an open connector row: extends `SPINE_STUB_PX` beyond the row - root above, sink below. */
  overhang?: "top" | "bottom";
}) {
  const x = SPINE_TRACK_X + pitch * track;
  const style: CSSProperties = {};
  // The stream rail's ink lives on the chevrons; its two halves are always flat 1px ink.
  const lit = ink === "march" && stream !== true;
  if (track > 0) style.left = lit ? x - 0.75 : x - 0.5;
  if (stream === true && position === "below") style.bottom = SPINE_STREAM_GAP_PX;
  if (stream === true && position === "above") {
    style.top = SPINE_STREAM_GAP_PX;
    style.height = 12 - SPINE_STREAM_GAP_PX;
  }
  if (overhang !== undefined) {
    style.top = overhang === "top" ? -SPINE_STUB_PX : 0;
    style.bottom = overhang === "bottom" ? -SPINE_STUB_PX : 0;
  }
  return (
    <span
      aria-hidden
      className={cn(
        "wf-ink absolute rounded-full",
        lit ? "left-[20.25px] w-[1.5px]" : "left-[20.5px] w-px",
        position === "above" ? "top-0 h-3" : position === "below" ? "bottom-0 top-6" : "inset-y-0",
        !lit && "bg-foreground-subtlest",
        lit && "wf-spine-march",
      )}
      data-rail-ink={ink}
      data-rail-kind={stream === true ? "stream" : undefined}
      data-rail-position={position}
      data-rail-track={track}
      data-testid="workflow-run-spine-rail"
      style={Object.keys(style).length === 0 ? undefined : style}
    />
  );
}

/**
 * All vertical rails in one section (computed by `workflowRunSpine.ts`), drawn in one go. The stream rail's lower half places two downward chevrons
 * at the center of the section's bottom edge (presentation.md "The spine"); z-index 1, so the next section header's hover background cannot cover it.
 */
export function SpinePieces({ pitch, section }: { pitch: number; section: SpineSection }) {
  return (
    <>
      {section.rails.map((rail) => (
        <SpineRail key={`${rail.track}:${rail.position}`} pitch={pitch} {...rail} />
      ))}
      {section.rails.map((rail) =>
        rail.stream === true && rail.position === "below" ? (
          <StreamChevronsBox
            count={2}
            direction="down"
            ink={rail.ink}
            key={`stream:${rail.track}`}
            style={{ left: SPINE_TRACK_X + pitch * rail.track, top: "100%", zIndex: 1 }}
          />
        ) : null,
      )}
    </>
  );
}

/**
 * The connector row (presentation.md "The spine"): a fork or join occupies one 16px row **between** two sections. The main rail passes straight through; each
 * branch leaves (or returns to) the main rail along the same y = 8 bus - down, a turn of radius min(6, pitch/2), across to its own
 * column, another turn, and down to the row bottom; with a single branch the two turns join into an S. A join is a fork mirrored.
 *
 * Curves always draw the base ink first, then the marching one overlays a lit light along the same path (`MarchLight`): fading in from the end control flow comes from,
 * brightest at the lamp end, static. The gradient's two ends are exactly the `path`'s first and last points; `id` uses `useId()`, unique within one SVG.
 * An open row (a fork with no predecessor, a join with no join stop) does not connect the main rail to the previous / next section but extends 4px beyond the row with a round cap:
 * a root, a sink (the card's TAIL / STUB). The whole row is decorative (`aria-hidden`): what it says, the lamps and section headers already said. `joint` absent means no connector here, nothing drawn.
 */
export function SpineJointRow({
  joint,
  kind,
  pitch,
}: {
  joint: SpineJoint | undefined;
  kind: "fork" | "merge";
  pitch: number;
}) {
  const lightBase = useId();
  if (joint === undefined) return null;
  const main = SPINE_TRACK_X - 0.5;
  const r = Math.min(6, pitch / 2);
  const bus = SPINE_JOINT_PX / 2;
  const curves = joint.branches.map((branch) => {
    const x = main + pitch * branch.track;
    const d =
      kind === "fork"
        ? `M${main},0 V${bus - r} Q${main},${bus} ${main + r},${bus} H${x - r} Q${x},${bus} ${x},${bus + r} V${SPINE_JOINT_PX}`
        : `M${x},0 V${bus - r} Q${x},${bus} ${x - r},${bus} H${main + r} Q${main},${bus} ${main},${bus + r} V${SPINE_JOINT_PX}`;
    const from = kind === "fork" ? { x: main, y: 0 } : { x, y: 0 };
    const to = kind === "fork" ? { x, y: SPINE_JOINT_PX } : { x: main, y: SPINE_JOINT_PX };
    return { ...branch, d, from, to };
  });
  const width = main + pitch * Math.max(1, ...joint.branches.map((branch) => branch.track)) + 8;
  return (
    <div
      aria-hidden
      className="relative shrink-0"
      data-joint-kind={kind}
      data-joint-open={joint.open === true ? "true" : undefined}
      data-testid="workflow-run-spine-joint"
      style={{ height: SPINE_JOINT_PX }}
    >
      <SpineRail
        ink={joint.main}
        pitch={pitch}
        position="full"
        {...(joint.open === true ? { overhang: kind === "fork" ? "top" : "bottom" } : {})}
      />
      <svg
        className="absolute left-0 top-0 overflow-visible"
        height={SPINE_JOINT_PX}
        viewBox={`0 0 ${width} ${SPINE_JOINT_PX}`}
        width={width}
      >
        {curves.map((curve) => (
          <g
            data-curve-ink={curve.ink}
            data-curve-track={curve.track}
            data-testid={`workflow-run-spine-${kind}`}
            key={curve.track}
          >
            <path
              className="wf-ink"
              d={curve.d}
              fill="none"
              stroke="var(--color-foreground-subtlest)"
              strokeLinecap="round"
              strokeWidth={1}
            />
          </g>
        ))}
        {/* The glow is laid over all the base ink: several branches share the trunk line, and later-drawn base ink must not cover the glow of the previous one. */}
        {curves.map((curve) =>
          curve.ink === "march" ? (
            <g data-testid={`workflow-run-spine-${kind}-lit`} key={`lit:${curve.track}`}>
              <MarchLight
                d={curve.d}
                from={curve.from}
                id={`${lightBase}lit-${curve.track}`}
                to={curve.to}
              />
            </g>
          ) : null,
        )}
      </svg>
    </div>
  );
}

/**
 * Lamps on the rail: hollow = not reached, green = passed, red with ring = failed, amber with pulse = running. The running lamp shares
 * one life with the card's lamp (`wf-lamp-running`): a steady glow plus a heartbeat; under `motion-reduce` only the glow remains.
 */
export function SpineLamp({
  pitch,
  status,
  track = 0,
}: {
  status: StepRunStatus;
  track?: number;
  pitch: number;
}) {
  return (
    <span
      aria-hidden
      className={cn(
        "wf-lamp absolute left-4 top-[13px] size-2.5 rounded-full",
        STATUS_DOT[status],
        status === "pending" && "bg-background",
        status === "running" && "wf-lamp-running motion-reduce:animate-none",
      )}
      data-lamp={status}
      data-testid="workflow-run-phase-lamp"
      style={track === 0 ? undefined : { left: 16 + pitch * track }}
    />
  );
}

/** The avatar row on a collapsed section header: who is at this stop, visible at a glance; sub-agents are tile faces colored by number, workspaces are the terminal glyph. */
export function AvatarCluster({
  pills,
  nameOf,
}: {
  pills: readonly TimelinePill[];
  nameOf: (pill: TimelinePill) => string;
}) {
  if (pills.length === 0) return null;
  const shown = pills.slice(0, CLUSTER_MAX);
  const more = pills.length - shown.length;
  return (
    <span className="flex items-center gap-1" data-testid="workflow-run-phase-cluster">
      {shown.map((pill) => {
        const tinted = pill.laneClass === "agent";
        const color = tinted ? agentColor(pill.avatarIndex, nameOf(pill)) : undefined;
        return (
          <span
            className={cn(
              "contents",
              tinted ? "text-[var(--wf-avatar)]" : "text-foreground-subtle",
            )}
            key={pill.key}
            style={color === undefined ? undefined : { ["--wf-avatar" as string]: color }}
            title={nameOf(pill)}
          >
            <LaneGlyph
              className="size-4 shrink-0"
              avatarIndex={pill.avatarIndex}
              laneClass={pill.laneClass}
              name={nameOf(pill)}
              status={pill.status}
            />
          </span>
        );
      })}
      {more > 0 ? (
        <span className="ml-1 font-mono text-ui-xs tabular-nums text-foreground-subtlest">
          +{more}
        </span>
      ) : null}
    </span>
  );
}

/** Round count: `⟳ n`, present only at both ends of a back edge after at least one round (same rule as on the card). */
export function Rounds({ station }: { station: TimelineStation }) {
  const { intl } = useSparkIntl();
  if (!station.onLoop || station.rounds === 0) return null;
  return (
    <span
      className="flex items-center gap-[3px]"
      data-testid="workflow-run-phase-rounds"
      title={intl.formatMessage(
        { id: "chat.toolCall.workflow.timeline.rounds" },
        { count: station.rounds },
      )}
    >
      <Repeat2Icon aria-hidden className="size-[11px]" />
      <span>{station.rounds}</span>
    </span>
  );
}

/**
 * The tail of a sub-agent row: counts ("{n} tasks - {n} reads"), plus the model name when the persona names one
 * (presentation.md "The spine"). Model names can be long (a custom provider's "name/model"): it yields together with the sub-agent name;
 * the counts do not.
 */
export function SpinePillTrailer({
  counts,
  modelName,
}: {
  counts: readonly string[];
  modelName: string | undefined;
}) {
  return (
    <>
      {counts.length === 0 ? null : (
        <span className="shrink-0 font-mono text-ui-xs tabular-nums text-foreground-subtlest">
          {counts.join(" · ")}
        </span>
      )}
      {modelName === undefined ? null : (
        <span
          className="min-w-0 max-w-[45%] truncate font-mono text-ui-xs text-foreground-subtlest"
          data-testid="workflow-run-agent-model"
        >
          {counts.length === 0 ? modelName : `· ${modelName}`}
        </span>
      )}
    </>
  );
}

/** {@link workflowActorModelLabels} memoized once per actors table and language (the spine looks it up on every re-render). */
export function useWorkflowActorModelLabels(
  actors: readonly { siteId: string; ordinal: number; model?: string }[] | undefined,
  providerName: ((providerId: string) => string | undefined) | undefined,
): ReadonlyMap<string, { name: string; canonical: string }> {
  const { intl } = useSparkIntl();
  return useMemo(
    () =>
      workflowActorModelLabels(actors, {
        formatMessage: intl.formatMessage.bind(intl),
        ...(providerName === undefined ? {} : { providerName }),
      }),
    [actors, intl, providerName],
  );
}
