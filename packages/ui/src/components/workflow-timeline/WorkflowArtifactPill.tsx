import type { CSSProperties, ReactNode } from "react";
import { ArrowUpRightIcon } from "lucide-react";
import type { WorkflowRunArtifactKind } from "@spark/shared/forge-protocol-v4";
import {
  ArtifactKindIcon,
  artifactDisplayTitle,
  artifactKindMessageId,
  truncateArtifactChipTitle,
} from "@/app-shell/workflow-artifacts/artifactPresentation.js";
import { cn } from "@/components/lib/utils.js";
import { useSparkIntl } from "@/i18n/IntlProvider.js";

/**
 * Artifact pill: the same grammar as the sub-agent pill - same height, corner radius, background, hover lift, ↗ in the tail slot replacing the previous content
 * - with only two swaps: a **square** ink-gray tile instead of a **round** colored avatar (color says "who", shape says "what"), and a version number in the
 * tail slot instead of a status marker.
 *
 * ⚠ Terminology: artifact here is output a script publishes for the user via `artifact.*`, not the engine-internal homonym "a script's top-level return value".
 *
 * Two sizes: `md` (32px) where pills already live - the artifact strip under the timeline, the hub's "recent artifacts"; `sm` (24px) inside single lines - a
 * completion notification's collapsed header, the hub's run-history row. Where an artifact **has a place** (completion card, run side panel gallery) the tile
 * (`WorkflowArtifactTile`) is used, and the caption row is this pill's grammar.
 *
 * Always a `<button>`: an artifact is "something that can open"; with no host callback it is a **disabled** button, looking as quiet as a session-less
 * sub-agent pill - "what was delivered" is a fact, "whether it can open" is a capability. The version number only appears from v2 (v1 is the norm; writing it
 * is noise); when the same id publishes again, the tail slot re-mounts by version and plays the marker pop-in animation.
 */
export interface ArtifactPillData {
  id: string;
  kind: WorkflowRunArtifactKind;
  title?: string;
  version?: number;
}

export type ArtifactPillSize = "md" | "sm";

export function WorkflowArtifactPill({
  artifact,
  className,
  detail,
  enterDelayMs,
  fill = false,
  onOpen,
  size = "md",
  testId = "workflow-artifact-pill",
  title,
  truncateTitle = false,
  variant = "pill",
}: {
  variant?: "pill" | "link";
  artifact: ArtifactPillData;
  size?: ArtifactPillSize;
  /** Monospace accessory info between the name and the tail slot (the sidebar row's `PDF · 1.2 MB` / `12 items`). */
  detail?: ReactNode;
  /** When present it can open; when absent it is disabled (the callback's presence is the gate). */
  onOpen?: (artifactId: string) => void;
  /** The name fills the remaining width (sidebar row); when absent the pill hugs its content (artifact strip under the timeline). */
  fill?: boolean;
  /** The title in the strip truncates at 24 characters (full title in the tooltip); the sidebar row relies on CSS truncate, no character cut. */
  truncateTitle?: boolean;
  /** Tooltip override; when absent it is "kind word · title". */
  title?: string;
  /** Entrance delay (the artifact strip lands in sequence, each staggered 30 ms). */
  enterDelayMs?: number;
  testId?: string;
  className?: string;
}) {
  const { intl } = useSparkIntl();
  const fullTitle = artifactDisplayTitle(artifact);
  const label = truncateTitle ? truncateArtifactChipTitle(fullTitle) : fullTitle;
  const kindLabel = intl.formatMessage({ id: artifactKindMessageId(artifact.kind) });
  const openable = onOpen !== undefined;
  const version = artifact.version ?? 1;
  const showVersion = version >= 2;
  const versionLabel = intl.formatMessage(
    { id: "chat.toolCall.workflow.run.artifacts.version" },
    { version: String(version) },
  );
  const md = size === "md";
  // A delayed entrance needs backwards fill: hold the first frame during the wait (same reason as the sub-agent pill).
  const style: CSSProperties | undefined =
    enterDelayMs === undefined || enterDelayMs <= 0
      ? undefined
      : { animationDelay: `${enterDelayMs}ms`, animationFillMode: "backwards" };

  // The notification summary reuses the Read link grammar, avoiding a heavy artifact pill inside a tool row.
  if (variant === "link")
    return (
      <button
        type="button"
        disabled={!openable}
        onClick={openable ? () => onOpen(artifact.id) : undefined}
        data-testid={testId}
        data-artifact-id={artifact.id}
        data-artifact-kind={artifact.kind}
        data-artifact-version={String(version)}
        title={title ?? `${kindLabel} · ${fullTitle}`}
        className="inline-flex min-w-0 max-w-full items-center gap-1.5 text-ui-base font-normal text-foreground-subtle enabled:cursor-pointer enabled:hover:underline"
      >
        <ArtifactKindIcon className="size-4 shrink-0" kind={artifact.kind} />
        <span className="min-w-0 truncate">{label}</span>
        {showVersion ? (
          <span data-testid="workflow-run-artifact-version">{versionLabel}</span>
        ) : null}
      </button>
    );
  return (
    <button
      aria-label={
        openable
          ? `${intl.formatMessage({ id: "chat.toolCall.workflow.run.artifacts.open" })}: ${fullTitle}`
          : undefined
      }
      className={cn(
        "wf-pill wf-arrive flex min-w-0 max-w-full items-center bg-surface text-left",
        md
          ? "h-8 gap-2 rounded-[9px] pl-2 pr-2.5 text-ui-sm"
          : "h-6 gap-1.5 rounded-md pl-1.5 pr-2 text-ui-xs",
        openable
          ? "wf-pill-open cursor-pointer outline-none focus-visible:ring-2 focus-visible:ring-ring/40"
          : "cursor-default",
        fill && "w-full",
        className,
      )}
      data-artifact-id={artifact.id}
      data-artifact-kind={artifact.kind}
      data-artifact-open={openable ? "true" : undefined}
      data-artifact-version={String(version)}
      data-pill-size={size}
      data-testid={testId}
      disabled={!openable}
      onClick={openable ? () => onOpen(artifact.id) : undefined}
      style={style}
      title={title ?? `${kindLabel} · ${fullTitle}`}
      type="button"
    >
      <ArtifactKindIcon className="size-4 shrink-0 text-foreground-subtle" kind={artifact.kind} />
      <span className={cn("wf-pill-name min-w-0 truncate text-foreground", fill && "flex-1")}>
        {label}
      </span>
      {detail === undefined || detail === null ? null : (
        <span className="flex shrink-0 items-center gap-1 font-mono text-ui-xs tabular-nums text-foreground-subtlest">
          {detail}
        </span>
      )}
      {showVersion || openable ? (
        <span
          className={cn(
            "wf-pill-tail grid shrink-0 place-items-center [&>*]:col-start-1 [&>*]:row-start-1",
            md ? "size-3.5" : "size-3",
          )}
          data-testid="workflow-pill-tail"
        >
          {showVersion ? (
            // Re-mount by version: when the same id publishes again, the tail slot pops in once (the wf-mark entrance), yielding to ↗ on hover.
            <span
              className="wf-mark font-mono text-ui-xs leading-none tabular-nums text-foreground-subtlest"
              data-testid="workflow-run-artifact-version"
              key={version}
              title={versionLabel}
            >
              {intl.formatMessage(
                { id: "chat.toolCall.workflow.run.artifacts.versionTail" },
                { version: String(version) },
              )}
            </span>
          ) : null}
          {openable ? (
            <span
              aria-hidden
              className="wf-pill-go flex items-center justify-center text-foreground-subtlest"
              data-testid="workflow-artifact-pill-open"
            >
              <ArrowUpRightIcon className={md ? "size-3.5" : "size-3"} />
            </span>
          ) : null}
        </span>
      ) : null}
    </button>
  );
}
