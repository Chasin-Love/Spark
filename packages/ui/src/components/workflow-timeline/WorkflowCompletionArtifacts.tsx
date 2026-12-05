import type { ReactNode } from "react";
import { resolvePrimaryArtifact } from "@/app-shell/workflow-artifacts/artifactPresentation.js";
import type { PresetLabels } from "@/app-shell/workflow-artifacts/presets/index.js";
import { WorkflowArtifactIndex } from "./WorkflowArtifactIndex.js";
import { WorkflowArtifactRow } from "./WorkflowArtifactRow.js";
import { ArtifactSheetGlyph, type WorkflowCompletionArtifact } from "./WorkflowArtifactTile.js";
import { PILL_STAGGER_MS } from "./WorkflowTimeline.js";

/**
 * The completion card's artifact section. Split out of `WorkflowCompletionCard`: the card itself must respect the 400-line gate.
 *
 * - **With a deliverable** (the one flagged primary, or the list has only one item): the deliverable row, then the remaining
 * artifacts as an **index** - one per row, two columns when the card is wide; at most six rows, from the seventh item on five
 * rows + one "N more" row (click to open the run side panel for all). - **Without a deliverable**: no item earns a preview, so
 * none is drawn - the index owns the artifact section, same cap.
 *
 * Only the deliverable's frame reads bytes (a preview is either legible or not drawn); index rows and "N more" never read.
 *
 * ⚠ Terminology: artifact = output a script publishes for the user via `artifact.*`.
 */

/** The row cap for the index on the card, also the cap when not folded. */
export const COMPLETION_INDEX_MAX = 6;
/** The row count when "N more" is needed, alongside it. */
const COMPLETION_INDEX_WITH_MORE = COMPLETION_INDEX_MAX - 1;

export interface CompletionArtifactLayout {
  /** The deliverable; when absent, the index owns the section. */
  primary?: WorkflowCompletionArtifact;
  /** The items drawn as rows (beyond the deliverable). */
  lines: readonly WorkflowCompletionArtifact[];
  /** The count of items not drawn (the N in "N more"). */
  folded: number;
  /** Draws "N more": there are folded items, or the list was trimmed on the emitting side (then N is unknowable, written as `…`). */
  more: boolean;
}

/** The layout's **sole** decision; the card (rhythm), the read gate (which items read bytes), and rendering all read from here. */
export function completionArtifactLayout(
  artifacts: readonly WorkflowCompletionArtifact[],
  truncated: boolean,
): CompletionArtifactLayout {
  if (artifacts.length === 0) return { lines: [], folded: 0, more: false };
  const primary = resolvePrimaryArtifact(artifacts);
  const rest = primary === undefined ? artifacts : artifacts.filter((a) => a !== primary);
  // A trimmed list (over 8) does not know the true count: still give a door, with N written as `…` - the same honesty as the artifact strip's ellipsis.
  const more = rest.length > COMPLETION_INDEX_MAX || truncated;
  const lines = rest.slice(0, more ? COMPLETION_INDEX_WITH_MORE : COMPLETION_INDEX_MAX);
  return {
    ...(primary === undefined ? {} : { primary }),
    lines,
    folded: rest.length - lines.length,
    more,
  };
}

/** The number of cells drawn on the card (a row counts as one cell, each index row one cell, "N more" one cell): the four-figure number's landing beat follows them. */
export function completionArtifactCellCount(layout: CompletionArtifactLayout): number {
  return (layout.primary === undefined ? 0 : 1) + layout.lines.length + (layout.more ? 1 : 0);
}

/** The items that read bytes: only the deliverable's frame reads; index rows and the door never do. */
export function completionPreviewIds(layout: CompletionArtifactLayout): ReadonlySet<string> {
  return new Set(layout.primary === undefined ? [] : [layout.primary.id]);
}

export function WorkflowCompletionArtifacts({
  artifactsTruncated,
  labels,
  layout,
  onOpenArtifact,
  onOpenRun,
  renderPreview,
}: {
  layout: CompletionArtifactLayout;
  artifactsTruncated: boolean;
  labels: PresetLabels;
  renderPreview?: (artifact: WorkflowCompletionArtifact) => ReactNode;
  onOpenArtifact?: (artifactId: string) => void;
  onOpenRun?: () => void;
}) {
  const { primary, lines, folded, more } = layout;
  if (primary === undefined && lines.length === 0 && !more) return null;
  const hasPrimary = primary !== undefined;
  return (
    <>
      {hasPrimary ? (
        <WorkflowArtifactRow
          artifact={primary}
          enterDelayMs={PILL_STAGGER_MS}
          labels={labels}
          preview={renderPreview?.(primary) ?? <ArtifactSheetGlyph />}
          testId="workflow-completion-row"
          {...(onOpenArtifact === undefined ? {} : { onOpen: onOpenArtifact })}
        />
      ) : null}
      {lines.length > 0 || more ? (
        // When the index follows the deliverable row, a hairline separates them; not when the index owns the artifact section (nothing above to separate from).
        <WorkflowArtifactIndex
          artifacts={lines}
          columns="auto"
          firstDelayMs={PILL_STAGGER_MS * (hasPrimary ? 2 : 1)}
          folded={folded}
          labels={labels}
          lineTestId="workflow-completion-line"
          more={more}
          moreTestId="workflow-completion-more"
          rule={hasPrimary}
          testId="workflow-completion-index"
          truncated={artifactsTruncated}
          {...(onOpenArtifact === undefined ? {} : { onOpenArtifact })}
          {...(onOpenRun === undefined ? {} : { onOpenRun })}
        />
      ) : null}
    </>
  );
}
