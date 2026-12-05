/**
 * The marching edge's light: the edge the control flow walked to enter the running station,
 * an SVG overlay of a 1.5px round-capped path stroked with a `userSpaceOnUse` gradient - from fully transparent at the path start to
 * full warning color at 80%, so it is brightest at the lamp end and fades toward where the control flow came from, as if the lamp lit the road it came by. It does not move: the marching edge speaks of the
 * past (the control flow walked this edge), and motion belongs to the running lamp (the `wf-lamp-running` pulse). Before, it was a warning-color dashed line rolling along the path,
 * which read as "still hurrying over from the previous station".
 *
 * The gradient lays along x (the x of the path's two endpoints); the timeline's arc, fork, and merge curves are horizontal except for two short vertical stubs, which is enough.
 * A path with equal start and end x (none in the spine, but guarded) lays along y instead. `id` is given by the caller and must be unique within one SVG.
 */
export interface MarchLightProps {
  /** The path to light; for arcs, the one shortened by 6px that stops at the arrow root. */
  d: string;
  /** Path start (the end the control flow came from). */
  from: { x: number; y: number };
  /** Path end (the running lamp's end). */
  to: { x: number; y: number };
  id: string;
}

export function MarchLight({ d, from, id, to }: MarchLightProps) {
  const alongY = from.x === to.x;
  return (
    <>
      <defs>
        <linearGradient
          gradientUnits="userSpaceOnUse"
          id={id}
          x1={alongY ? 0 : from.x}
          x2={alongY ? 0 : to.x}
          y1={alongY ? from.y : 0}
          y2={alongY ? to.y : 0}
        >
          <stop offset={0} stopColor="var(--color-warning)" stopOpacity={0} />
          <stop offset={0.8} stopColor="var(--color-warning)" />
        </linearGradient>
      </defs>
      <path
        className="wf-lit"
        d={d}
        data-testid="workflow-march-light"
        fill="none"
        stroke={`url(#${id})`}
      />
    </>
  );
}
