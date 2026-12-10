import type { ReactNode } from "react";
import { ChartLineIcon, FileIcon, GaugeIcon, SquareKanbanIcon, TableIcon } from "lucide-react";
import type { WorkflowRunArtifactKind } from "@spark/shared/forge-protocol-v4";
import { FileDisplayIcon, resolveFileDisplayDescriptor } from "@/lib/fileDisplay.js";
import type {
  ArtifactPresetKind,
  PresetLabels,
} from "@/app-shell/workflow-artifacts/presets/index.js";

/**
 * The presentation rules a user-facing artifact shares across **several surfaces** (the run side pane tile, the completion card tile, the `workflow-artifact` tab, the notification row pill, the hub).
 *
 * ⚠ Terminology: artifact here is the output a script publishes to the user via `artifact.*`, not the same-named
 * "script top-level return value" inside the engine.
 *
 * There is exactly one reason for extracting this: **the same artifact must look the same in all four places**. If the icon or kind word were each written once,
 * the notification row's chip and the tab it opens would sooner or later use two different icons for the same thing.
 */

/** The four preset-dashboard members. The content members (file / markdown) have bytes and versions; these do not. */
const PRESET_KINDS = new Set<WorkflowRunArtifactKind>(["chart", "table", "metrics", "board"]);

export function isArtifactPresetKind(kind: WorkflowRunArtifactKind): kind is ArtifactPresetKind {
  return PRESET_KINDS.has(kind);
}

/** The message id of the kind word. Each of the six members has one word (file / document / chart / table / metrics / board). */
export function artifactKindMessageId(kind: WorkflowRunArtifactKind): string {
  return `chat.toolCall.workflow.run.artifacts.kind.${kind}`;
}

const MARKDOWN_ICON = resolveFileDisplayDescriptor("artifact.md").fileIconSrc;
const KIND_ICON: Record<Exclude<WorkflowRunArtifactKind, "markdown">, typeof FileIcon> = {
  file: FileIcon,
  chart: ChartLineIcon,
  table: TableIcon,
  metrics: GaugeIcon,
  board: SquareKanbanIcon,
};

/**
 * The kind icon. `className` is supplied by the caller for sizing (card size-4, chip size-3.5, tab header size-4) -
 * the size is decided by each surface's density, not by the graphic itself.
 */
export function ArtifactKindIcon({
  kind,
  className,
}: {
  kind: WorkflowRunArtifactKind;
  className?: string;
}): ReactNode {
  if (kind === "markdown") {
    return <FileDisplayIcon src={MARKDOWN_ICON} className={className} />;
  }
  const Icon = KIND_ICON[kind];
  return <Icon aria-hidden="true" className={className} />;
}

/**
 * The display format for byte counts.
 *
 * Deliberately written again in this module rather than importing the same-named function in `feedback/feedbackSubmissionJob.ts`:
 * that is the feedback-upload job module, and dragging the whole upload chain into app-shell's dependency graph for five lines of arithmetic is not worth it,
 * and if the two drift apart nobody gets hurt (one says how big the file is, the other how much was uploaded).
 */
export function formatArtifactBytes(bytes: number): string {
  if (!Number.isFinite(bytes) || bytes < 0) return "";
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${(bytes / 1024 / 1024).toFixed(2)} MB`;
}

/**
 * Whether this contentType's body is **human-readable text** - the gate for the "copy" action.
 *
 * The reason `application/json` is listed separately: by IANA it sits under application/, but what a script hands over via
 * `artifact.file("summary", "out/report.json")` is exactly what the user wants to copy away.
 * It is a different question from `textLanguageFor`, used by body dispatch: that one decides which code viewer to use, this one only decides
 * "whether the whole thing can be copied".
 */
export function isTextArtifactContentType(contentType: string | undefined): boolean {
  if (contentType === undefined) return false;
  return contentType.startsWith("text/") || contentType === "application/json";
}

/** The file's type badge letters: prefer the workspace original path's extension (`out/book.pdf` -> `PDF`); without a path, fall back to the MIME subtype. */
export function artifactFileBadge(artifact: {
  sourcePath?: string;
  contentType?: string;
}): string | undefined {
  const extension = artifact.sourcePath?.match(/\.([a-z0-9]{1,5})$/iu)?.[1];
  if (extension !== undefined) return extension.toUpperCase();
  const subtype = artifact.contentType?.split("/")[1]?.split(";")[0]?.trim();
  if (subtype === undefined || subtype.length === 0) return undefined;
  const KNOWN: Record<string, string> = {
    "x-markdown": "MD",
    markdown: "MD",
    plain: "TXT",
    json: "JSON",
    csv: "CSV",
    html: "HTML",
    pdf: "PDF",
  };
  return KNOWN[subtype] ?? (subtype.length <= 5 ? subtype.toUpperCase() : undefined);
}

/**
 * The monospace detail in the pill / tile caption line: for a file `PDF - 4.0 KB`, a document only has a size, a preset dashboard gets the entry count fed in
 * (its "size" is the data volume; absent when the count is unknown). Shared by the side pane tile and the completion card - if each wrote its own, sooner or later one
 * would state the badge and the other would not. Returning null means the caller does not draw the detail slot.
 */
export function ArtifactDetail({
  artifact,
  labels,
}: {
  artifact: {
    kind: WorkflowRunArtifactKind;
    bytes?: number;
    itemCount?: number;
    sourcePath?: string;
    contentType?: string;
  };
  labels: PresetLabels;
}): ReactNode {
  if (isArtifactPresetKind(artifact.kind)) {
    return artifact.itemCount === undefined ? null : (
      <span data-testid="workflow-run-artifact-items">{labels.itemsCount(artifact.itemCount)}</span>
    );
  }
  if (artifact.bytes === undefined) return null;
  const badge = artifact.kind === "file" ? artifactFileBadge(artifact) : undefined;
  return (
    <>
      {badge === undefined ? null : (
        <>
          <span data-testid="workflow-run-artifact-badge">{badge}</span>
          <span aria-hidden>·</span>
        </>
      )}
      <span data-testid="workflow-run-artifact-bytes">{formatArtifactBytes(artifact.bytes)}</span>
    </>
  );
}

/**
 * The **plain-text** form of the caption detail (`PDF - 4.0 KB` / `4 items`): the mini tile moves the detail into a tooltip,
 * and the deliverable row writes it into the `kind - size` line. The same rules as `ArtifactDetail`, just without a testid.
 */
export function artifactDetailText(
  artifact: {
    kind: WorkflowRunArtifactKind;
    bytes?: number;
    itemCount?: number;
    sourcePath?: string;
    contentType?: string;
  },
  labels: PresetLabels,
): string | undefined {
  if (isArtifactPresetKind(artifact.kind)) {
    return artifact.itemCount === undefined ? undefined : labels.itemsCount(artifact.itemCount);
  }
  if (artifact.bytes === undefined) return undefined;
  const badge = artifact.kind === "file" ? artifactFileBadge(artifact) : undefined;
  const size = formatArtifactBytes(artifact.bytes);
  return badge === undefined ? size : `${badge} · ${size}`;
}

/**
 * The deliverable: the one flagged `primary`; when there is no flag and the list
 * has exactly one item, that item is the deliverable - **the single-item rule holds only in the UI**; protocol and engine never infer a flag. In all other cases
 * there is no deliverable: a primary that failed to publish is not replaced by another artifact, and two or more flagless items are simply how today is drawn.
 */
export function resolvePrimaryArtifact<T extends { primary?: true }>(
  artifacts: readonly T[],
): T | undefined {
  const flagged = artifacts.find((artifact) => artifact.primary === true);
  if (flagged !== undefined) return flagged;
  return artifacts.length === 1 ? artifacts[0] : undefined;
}

/**
 * The deliverable leads; the rest keep their original order. The CLI's three projections (journal -> port, notification list, GetWorkflowRun) already
 * sort this way; this is the only sorting point on the **live projection path** (`workflowRuns[].artifacts` upserted in publish order).
 */
export function orderArtifactsPrimaryFirst<T extends { primary?: true }>(
  artifacts: readonly T[],
): T[] {
  const index = artifacts.findIndex((artifact) => artifact.primary === true);
  if (index <= 0) return [...artifacts];
  return [artifacts[index]!, ...artifacts.slice(0, index), ...artifacts.slice(index + 1)];
}

/** The card title: the author-written title wins, falling back to the id when absent (the facade's default title is the id anyway). */
export function artifactDisplayTitle(artifact: { id: string; title?: string }): string {
  return artifact.title?.trim() || artifact.id;
}

/** The title truncation length on a chip. */
const ARTIFACT_CHIP_TITLE_MAX_LENGTH = 24;

/** The maximum number of chips laid out at once on a notification row / hub row; the rest fold into "+N". */
export const ARTIFACT_CHIP_MAX_VISIBLE = 3;

export function truncateArtifactChipTitle(title: string): string {
  return title.length > ARTIFACT_CHIP_TITLE_MAX_LENGTH
    ? `${title.slice(0, ARTIFACT_CHIP_TITLE_MAX_LENGTH)}…`
    : title;
}

/**
 * The three translated strings fed to the four preset renderers. A renderer does not query i18n itself (it must be reusable by the side pane / tab / hub),
 * so each surface builds one copy in its own intl context.
 */
export function buildPresetLabels(
  formatMessage: (descriptor: { id: string }, values?: Record<string, string>) => string,
): PresetLabels {
  return {
    otherColumn: formatMessage({
      id: "chat.toolCall.workflow.run.artifacts.preset.otherColumn",
    }),
    empty: formatMessage({ id: "chat.toolCall.workflow.run.artifacts.preset.empty" }),
    itemsCount: (count: number) =>
      formatMessage(
        { id: "chat.toolCall.workflow.run.artifacts.preset.items" },
        { count: String(count) },
      ),
  };
}

/**
 * Whether this artifact can be located on the **local filesystem** (the gate for "show in workspace" and html's "open in browser").
 *
 * The criterion shares its source with `shouldOpenAssistantHtmlInBrowser`: a remote workspace's (SSH / WSL / Docker)
 * paths do not exist on this machine, and phone remote control has no file tree to jump to. With `sourcePath` absent there is no path at all -
 * markdown artifacts and preset dashboards are born without an origin.
 */
export function canRevealArtifactInWorkspace(params: {
  sourcePath?: string;
  workspaceIdentity?: string;
  remoteSessionId?: string;
}): boolean {
  return (
    Boolean(params.sourcePath?.trim()) &&
    !params.workspaceIdentity?.trim() &&
    !params.remoteSessionId
  );
}

/**
 * The filename of the "open as file" copy. `markdown` is always `<id>.md` (the id is already limited to `[A-Za-z0-9_.-]`);
 * `file` takes **this version's** `sourcePath` basename - the extension decides which App the system opens it with, and different versions of the same id
 * can come from different paths. When no origin is available, fall back to the id.
 */
export function artifactOpenAsFileName(
  artifact: {
    id: string;
    kind: WorkflowRunArtifactKind;
    version: number;
    sourcePath?: string;
    versions?: readonly { version: number; sourcePath?: string }[];
  },
  version: number,
): string {
  if (artifact.kind === "markdown") return `${artifact.id}.md`;
  const sourcePath =
    artifact.versions?.find((entry) => entry.version === version)?.sourcePath ??
    (version === artifact.version ? artifact.sourcePath : undefined);
  const leaf = sourcePath?.split(/[\\/]/u).at(-1)?.trim();
  return leaf ? leaf : artifact.id;
}
