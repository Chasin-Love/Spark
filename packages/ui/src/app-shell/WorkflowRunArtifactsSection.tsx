import { memo, useMemo, useState } from "react";
import { ChevronRightIcon } from "lucide-react";
import {
  TID_WORKFLOW_ARTIFACTS_SECTION,
  TID_WORKFLOW_ARTIFACTS_TOGGLE,
  TID_WORKFLOW_ARTIFACT_CARD,
} from "@spark/shared";
import { cn } from "@/components/lib/utils.js";
import { WorkflowArtifactIndex } from "@/components/workflow-timeline/WorkflowArtifactIndex.js";
import { WorkflowArtifactRow } from "@/components/workflow-timeline/WorkflowArtifactRow.js";
import { WorkflowArtifactTile } from "@/components/workflow-timeline/WorkflowArtifactTile.js";
import { PILL_STAGGER_MS } from "@/components/workflow-timeline/WorkflowTimeline.js";
import {
  ArtifactDetail,
  artifactDisplayTitle,
  artifactKindMessageId,
  buildPresetLabels,
  resolvePrimaryArtifact,
} from "@/app-shell/workflow-artifacts/artifactPresentation.js";
import { WorkflowArtifactTilePreview } from "@/app-shell/workflow-artifacts/WorkflowArtifactTilePreview.js";
import { useSparkIntl } from "@/i18n/IntlProvider.js";
import type { WorkflowRunArtifactView } from "@/hooks/useWorkflowRunArtifacts.js";
import { useSparkStoreWithDefault } from "@/store/StoreProvider.js";

/**
 * The artifacts section of a workflow run details page.
 *
 * Warning on terminology: artifact in this section is the output a script delivers to the **user** via `artifact.*`. It and the "result"
 * panel above (the script's top-level return value, for the model) **are two different things**, and the convention requires both to be visible on screen at once with distinguishable
 * wording.
 *
 * The section header follows the phase list's rhythm (same height, same indent, same chevron). The section body has two layouts:
 * - **With a deliverable** (the one flagged primary, or a list of one): the deliverable row (same `WorkflowArtifactRow` as the completion card; the frame shrinks to 136 x 85 when the panel is narrower than 380px, decided by the section body's container query), and below a thin line
 *   the remaining artifacts as an **index**: one per row, single column, all listed (same `WorkflowArtifactIndex` as the completion card, which caps at six rows; here uncapped). Twelve artifacts are twelve rows, within one screen.
 * - **Without a deliverable**: a **gallery**: one tile per artifact (preview frame + caption line, `WorkflowArtifactTile`), columns
 *   adapting to panel width - one column from 130px, at most 180px per column; thumbnails at this size read clearly, so it stays.
 * The preview frame holds the artifact itself: dashboards center at natural size and grow live with report entries; documents scale to show the beginning; CSVs show the first rows;
 * PDFs and binaries draw the paper-page glyph. The list already puts deliverables first, the rest in first-publish order (the hook sorts).
 *
 * **Expanded by default** (opposite of phase sections): artifacts are what this run **delivers to the user**; collapsing would hide the deliverables,
 * which are exactly why users most often open this panel. Still manually collapsible, with the count in the header when collapsed.
 * **Failed and cancelled runs render the same**: a run that died at step 12 may still have published a pdf.
 */
export const WorkflowRunArtifactsSection = memo(function WorkflowRunArtifactsSection({
  artifacts,
  sessionId,
  runId,
  onOpenArtifact,
}: {
  /** Confirmed non-empty; with zero artifacts the caller does not render the whole section (the "absent when none" convention, no empty shell). */
  artifacts: readonly WorkflowRunArtifactView[];
  sessionId: string;
  runId: string;
  /** Absent means the tile is disabled (the host did not inject the ability to open tabs). */
  onOpenArtifact?: (artifactId: string) => void;
}) {
  const { intl } = useSparkIntl();
  const [expanded, setExpanded] = useState(true);
  // Markdown thumbnails pick code-block colors by theme; a host without Provider (unit tests) gets system.
  const theme = useSparkStoreWithDefault((state) => state.theme, "system");
  const title = intl.formatMessage({ id: "chat.toolCall.workflow.run.artifacts.title" });
  // Stable reference: all four renderers are memoized, and a fresh labels object every frame would keep that layer's comparison from ever hitting.
  const labels = useMemo(
    () => buildPresetLabels((descriptor, values) => intl.formatMessage(descriptor, values)),
    [intl],
  );
  const primary = resolvePrimaryArtifact(artifacts);
  const rest = primary === undefined ? artifacts : artifacts.filter((a) => a !== primary);
  const preview = (artifact: WorkflowRunArtifactView) => (
    <WorkflowArtifactTilePreview
      artifact={artifact}
      key={`${artifact.id}:${artifact.version}`}
      runId={runId}
      sessionId={sessionId}
      theme={theme}
    />
  );
  // The workspace provenance goes into the tooltip: it is a path, the caption line cannot hold it, and it should not take the title's place.
  const tooltipOf = (
    artifact: Pick<WorkflowRunArtifactView, "id" | "kind" | "title" | "sourcePath">,
  ) => {
    const kindLabel = intl.formatMessage({ id: artifactKindMessageId(artifact.kind) });
    return (
      `${kindLabel} · ${artifactDisplayTitle(artifact)}` +
      (artifact.sourcePath === undefined ? "" : `\n${artifact.sourcePath}`)
    );
  };

  return (
    <section
      className="wf-motion shrink-0 border-t border-border/60"
      data-artifacts-open={expanded ? "true" : "false"}
      data-testid={TID_WORKFLOW_ARTIFACTS_SECTION}
    >
      <button
        aria-expanded={expanded}
        aria-label={intl.formatMessage({
          id: expanded
            ? "chat.toolCall.workflow.run.artifacts.collapse"
            : "chat.toolCall.workflow.run.artifacts.expand",
        })}
        className="flex h-9 w-full items-center gap-2 px-3 text-left outline-none transition-colors hover:bg-surface focus-visible:ring-2 focus-visible:ring-ring/40"
        data-testid={TID_WORKFLOW_ARTIFACTS_TOGGLE}
        onClick={() => setExpanded((previous) => !previous)}
        type="button"
      >
        <span className="min-w-0 shrink-0 truncate text-ui-base font-medium text-foreground">
          {title}
        </span>
        {/* The count is present **even when collapsed** - collapsing must not make "what this run actually delivered" invisible. */}
        <span
          className="shrink-0 font-mono text-ui-xs tabular-nums text-foreground-subtlest"
          data-testid="workflow-run-artifacts-count"
        >
          {artifacts.length.toLocaleString()}
        </span>
        {/* When collapsed the names of the deliverables are still on the section header: it is the one thing users most often look for when they open the panel. */}
        {!expanded && primary !== undefined ? (
          <span
            className="min-w-0 truncate text-ui-sm text-foreground-subtle"
            data-testid="workflow-run-artifacts-primary-title"
          >
            · {artifactDisplayTitle(primary)}
          </span>
        ) : null}
        <ChevronRightIcon
          aria-hidden
          className={cn(
            "ml-auto size-3.5 shrink-0 text-foreground-subtlest transition-transform",
            expanded && "rotate-90",
          )}
        />
      </button>
      {expanded && primary !== undefined ? (
        // `@container/wf-artifacts`: the deliverable row's frame picks 160 x 100 or 136 x 85 by this container's width.
        <div
          className="wf-unfold @container/wf-artifacts flex max-h-[50vh] flex-col gap-2.5 overflow-auto px-3 pb-3 pt-0.5"
          data-testid="workflow-run-artifact-primary-body"
        >
          <WorkflowArtifactRow
            artifact={primary}
            enterDelayMs={PILL_STAGGER_MS}
            labels={labels}
            preview={preview(primary)}
            // Same testid as the tile (`data-variant="row"` distinguishes the form): it is still "one artifact's card".
            testId={TID_WORKFLOW_ARTIFACT_CARD}
            title={tooltipOf(primary)}
            {...(onOpenArtifact === undefined ? {} : { onOpen: onOpenArtifact })}
          />
          {rest.length > 0 ? (
            // Single column, uncapped: the side panel is the place that promises to list all artifacts. The row is also "one artifact's card" (`data-variant="line"`).
            <WorkflowArtifactIndex
              artifacts={rest}
              columns="one"
              firstDelayMs={PILL_STAGGER_MS * 2}
              labels={labels}
              lineTestId={TID_WORKFLOW_ARTIFACT_CARD}
              rule
              testId="workflow-run-artifact-index"
              tooltipOf={tooltipOf}
              {...(onOpenArtifact === undefined ? {} : { onOpenArtifact })}
            />
          ) : null}
        </div>
      ) : expanded ? (
        <div
          className="wf-unfold grid max-h-[50vh] grid-cols-[repeat(auto-fill,minmax(130px,180px))] gap-3 overflow-auto px-3 pb-3 pt-0.5"
          data-testid="workflow-run-artifact-gallery"
        >
          {artifacts.map((artifact, index) => (
            <WorkflowArtifactTile
              artifact={artifact}
              detail={<ArtifactDetail artifact={artifact} labels={labels} />}
              enterDelayMs={PILL_STAGGER_MS * (index + 1)}
              key={artifact.id}
              preview={preview(artifact)}
              testId={TID_WORKFLOW_ARTIFACT_CARD}
              title={tooltipOf(artifact)}
              {...(onOpenArtifact === undefined ? {} : { onOpen: onOpenArtifact })}
            />
          ))}
        </div>
      ) : null}
    </section>
  );
});
