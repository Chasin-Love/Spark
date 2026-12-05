import { CollapsedChangeSummary } from "@/ToolCallBlocks/renderers.js";
import { SummaryGroupBoundaryContext } from "@/v4/conversationRowContext.js";
import { ConsecutiveSummaryGroup } from "@/ToolCallBlocks/ToolSummaryRow.js";
/* oxlint-disable eslint(max-lines) -- the read-only Row/turn presentation shared by Share and Desktop needs to stay within the same security boundary.
 * Security boundary constraint: this file is directly referenced by the anonymous public share page (packages/web/src/share); a new dependency must consider
 * the public page bundle size and the runtime without a Desktop host (window.zcode / PlatformProvider / tab store);
 * Desktop-only capabilities (such as the open-with subtree) are always injected by the consumer via components, and must not be statically imported. */
import { ToolPresentation } from "@/ToolCallBlocks/ToolPresentation.js";
import {
  useToolPresentationCapabilities,
  ToolPresentationCapabilitiesProvider,
} from "@/ToolCallBlocks/presentationCapabilities.js";
import { toolCallRowToLegacyNode } from "@/v4/toolCallRowAdapter.js";
import type { ShareToolPresentationPayload } from "@spark/shared";
import {
  createContext,
  Fragment,
  memo,
  type ComponentType,
  type ReactNode,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useState,
} from "react";
import {
  ArchiveIcon,
  ArrowRightLeftIcon,
  ChevronRightIcon,
  FileTextIcon,
  GitBranchIcon,
  GoalIcon,
  InfoIcon,
} from "lucide-react";
import {
  conversationShareContentEnvelopeSchema,
  decodeConversationShareContentBlocks,
  type Locale,
} from "@spark/shared";
import type {
  ArtifactRow,
  AssistantTextRow,
  ConversationRow,
  ReasoningRow,
  TimelineMarkerRow,
  ToolCallRow,
  UserInputRow,
} from "@spark/shared/zcode-protocol-v4";
import { TID_V4_ROW, testId } from "@spark/shared/test-ids";
import type { ModelSelectionView } from "@spark/services";
import { resolveProviderLabel } from "@/lib/registryProviderView.js";
import { formatModelChangeLabel } from "@/v4/composer/modelTriggerDisplay.js";
import { MessageResponse, type MessageFileLinkTarget } from "@/components/ai-elements/message.js";
import {
  Reasoning,
  ReasoningContent,
  ReasoningTrigger,
} from "@/components/ai-elements/reasoning.js";
import {
  Collapsible,
  CollapsibleContent,
  CollapsibleTrigger,
} from "@/components/ui/collapsible.js";
import { TooltipProvider } from "@/components/ui/tooltip.js";
import {
  ConversationShareWorkflow,
  hasConversationShareWorkflowDisplay,
} from "@/v4/ConversationShareWorkflow.js";
import { ConversationUserInputBody } from "@/v4/ConversationUserInputBody.js";
import { ConversationUserInputContent } from "@/v4/ConversationUserInputContent.js";
import { PluginReferenceIconProvider } from "@/v4/pluginReferenceIconContext.js";
import {
  buildAssistantWorkRenderItems,
  groupConsecutiveAssistantSummaries,
  formatAssistantSummaryStatistics,
  getAssistantSummaryTailRowId,
  getActiveAssistantSummaryItem,
  getAssistantSummaryIconItem,
  getAssistantSummaryChangeFiles,
  type ConversationAssistantWorkRenderItem,
} from "@/v4/conversationAssistantWorkItems.js";
import {
  buildConversationTurnRenderUnits,
  type ConversationTurnRenderUnit,
} from "@/v4/conversationTurnRenderUnits.js";
import type { AssistantWorkRow, ConversationTurnFlowItem } from "@/v4/conversationTurnFlowItems.js";
import type { ConversationTurnWorkSegment } from "@/v4/conversationTurnWorkSegments.js";
import { formatConversationWorkDuration } from "@/v4/conversationWorkDuration.js";
import { normalizeConversationShareMarkdown } from "@/v4/conversationShareMarkdown.js";
import {
  DEFAULT_CODE_PREVIEW_SETTINGS,
  type CodePreviewSettings,
} from "@/lib/codePreviewSettings.js";
import { SparkIntlProvider, useSparkIntl } from "@/i18n/IntlProvider.js";
import type { Theme } from "@/useTheme.js";
import { FileDisplayIcon, resolveFileDisplayDescriptor } from "@/lib/fileDisplay.js";
import { formatAttachmentSize } from "@/lib/chatAttachmentMetadata.js";
import type { CodeViewerSource } from "@/lib/codeViewer.js";
import { isAbsoluteFilePath, joinFilePath } from "@/lib/path.js";
// Type-only reference, erased at build time: a static import of OpenSplitButton would pack its whole open-with subtree
// (platform hooks, tab store, workspace-file-tree/model, editorPreference) into the anonymous
// public page bundle, so the open action component is instead injected by the Desktop consumer via artifactOpenAction.
import type { OpenSplitButtonTarget } from "@/OpenSplitButton.js";

import { ConversationShareContent } from "@/v4/ConversationShareContent.js";
import { logger } from "@/logger.js";

export interface ConversationShareReadonlyTimelineProps {
  contentBlocks?: readonly unknown[];
  rows: readonly ConversationRow[];
  locale?: Locale;
  theme?: Theme;
  codePreviewSettings?: CodePreviewSettings;
  artifactUrls?: ReadonlyMap<string, string>;
  artifactNames?: ReadonlyMap<string, string>;
  artifactWorkspaceRelativePaths?: ReadonlyMap<string, string>;
  workspacePath?: string;
  workspaceIdentity?: string;
  workspaceRemoteSessionId?: string;
  onOpenFileLink?: (target: MessageFileLinkTarget) => void;
  onOpenCodeViewer?: (source: CodeViewerSource) => void;
  /**
   * The artifact open action component injected by the Desktop side (the implementation is OpenSplitButton).
   * The public share page does not pass it: first, the public page has no local open capability, and second, to keep the open-with subtree out of the public page bundle.
   */
  artifactOpenAction?: ConversationShareArtifactOpenAction;
  /**
   * The number of rows this build cannot recognize and has skipped (see decodeConversationShareRows).
   *
   * When >0, show a neutral hint at the top of the timeline. The hint is required: shared content flows across versions, and an old client / old landing page
   * image silently drops a few rows when it meets a new row kind, which users cannot discover themselves -- they would think the sharer sent only these.
   */
  unsupportedRowCount?: number;
}

/** Injection contract: the component provided by the Desktop side "with a local open action", aligned with OpenSplitButton's key props. */
export type ConversationShareArtifactOpenAction = ComponentType<{
  target: OpenSplitButtonTarget;
  onOpenFileLink?: (target: MessageFileLinkTarget) => void;
  onOpenCodeViewer?: (source: CodeViewerSource) => void;
}>;

interface ReadonlyLabels {
  artifactPreview: string;
  unsupportedRows: string;
}

/** Divider icon (aligned with the old synthetic-timeline dividers: size-3.5 subtle). */
const MARKER_ARCHIVE_ICON = (
  <ArchiveIcon
    aria-hidden="true"
    className="size-3.5 shrink-0 text-[var(--color-foreground-subtle)]"
  />
);
const MARKER_FORK_ICON = (
  <GitBranchIcon
    aria-hidden="true"
    className="size-3.5 shrink-0 text-[var(--color-foreground-subtle)]"
  />
);
const MARKER_GOAL_ICON = (
  <GoalIcon
    aria-hidden="true"
    className="size-3.5 shrink-0 text-[var(--color-foreground-subtle)]"
  />
);
const MARKER_MODEL_ICON = (
  <ArrowRightLeftIcon
    aria-hidden="true"
    className="size-3.5 shrink-0 text-[var(--color-foreground-subtle)]"
  />
);

/**
 * System marker divider shell: thin lines on both sides + a centered "icon + copy" pill, visually aligned with the old
 * ChatMessage synthetic-timeline dividers (same as fork / compaction / goal).
 * While running (compacting / verifying), hide the icon and the copy uses an animated-gradient-text shimmer (same as the old version).
 */
function MarkerDividerRow({
  rowId,
  markerType,
  markerStatus,
  markerOrigin,
  markerSourceCommandId,
  icon,
  label,
  running = false,
  onClick,
}: {
  rowId: number;
  markerType: TimelineMarkerRow["marker"]["type"];
  markerStatus: string;
  markerOrigin?: string;
  markerSourceCommandId?: string;
  icon: ReactNode;
  label: ReactNode;
  running?: boolean;
  /** When passed, the whole row is clickable (fork -> jump to the parent session); when not passed, a static divider. */
  onClick?: () => void;
}) {
  const clickable = Boolean(onClick);
  const rowClassName =
    "flex w-full items-center gap-3 px-4 py-2 text-ui-base text-[var(--color-foreground-subtle)]";
  const inner = (
    <>
      <div aria-hidden="true" className="h-px min-w-8 flex-1 bg-border/50" />
      <span className="inline-flex min-w-0 shrink items-center justify-center gap-1.5 text-center leading-5">
        {running ? null : icon}
        <span
          className={`min-w-0 break-words${running ? " animated-gradient-text font-medium" : ""}${clickable ? " underline-offset-4 group-hover/marker:underline" : ""}`}
        >
          {label}
        </span>
      </span>
      <div aria-hidden="true" className="h-px min-w-8 flex-1 bg-border/50" />
    </>
  );
  if (onClick) {
    // The whole row is a <button> (aligned with the old fork divider): hover brightens + the copy is underlined to hint it is clickable.
    return (
      <button
        type="button"
        data-row-id={rowId}
        data-row-kind="timelineMarker"
        data-marker-type={markerType}
        data-status={markerStatus}
        data-origin={markerOrigin}
        data-source-command-id={markerSourceCommandId}
        data-testid={testId(TID_V4_ROW, String(rowId))}
        onClick={onClick}
        className={`group/marker ${rowClassName} text-left transition-colors hover:text-[var(--color-foreground)]`}
      >
        {inner}
      </button>
    );
  }
  return (
    <div
      data-row-id={rowId}
      data-row-kind="timelineMarker"
      data-marker-type={markerType}
      data-status={markerStatus}
      data-origin={markerOrigin}
      data-source-command-id={markerSourceCommandId}
      data-testid={testId(TID_V4_ROW, String(rowId))}
      className={rowClassName}
    >
      {inner}
    </div>
  );
}

/**
 * timelineMarker row rendering: compact / forkNotice / goalVerify / modelChange are drawn as dividers.
 * modelChange visible = ruling (only a turn actually sent after the switch gets a divider, including
 * a model-only continuation turn); goalSet/forkCreated have stopped being produced at the projection layer (invisible rows zeroed),
 * retryNotice / checkpointRestored have no UI, and the default branch falls back to rendering nothing.
 *
 * Moved from ConversationRowView into this security-boundary file: the share read-only page used to draw its own simplified divider without icon or from->to,
 * long inconsistent with the App conversation page; both sides now share this component, and host capabilities such as Office mode, the model catalog and fork jump
 * are injected by the caller, and this component does not read the store.
 */
export const ConversationTimelineMarkerDivider = memo(function ConversationTimelineMarkerDivider({
  row,
  isOfficeMode = false,
  modelSelectionView = null,
  onNavigateToRow,
}: {
  row: TimelineMarkerRow;
  isOfficeMode?: boolean;
  /** Model catalog; the read-only page has no catalog, and the provider name falls back to the ID. */
  modelSelectionView?: ModelSelectionView | null;
  /** Fork jump to the parent session; not passed by the read-only page. */
  onNavigateToRow?: (sessionId: string, rowId: number) => void;
}) {
  const { intl } = useSparkIntl();
  const marker = row.marker;
  const view = useMemo((): {
    icon: ReactNode;
    label: ReactNode;
    running: boolean;
  } | null => {
    switch (marker.type) {
      case "compact": {
        const running = marker.status === "running";
        const automaticOptimization = isOfficeMode && marker.origin === "auto";
        const scope = automaticOptimization ? "chat.contextOptimization" : "chat.contextCompaction";
        const statusMessage =
          marker.status === "running"
            ? "started"
            : marker.status === "noop"
              ? "skipped"
              : marker.status === "cancelled"
                ? "interrupted"
                : marker.status === "failed"
                  ? "failed"
                  : marker.origin === "auto" && !automaticOptimization
                    ? "completedAuto"
                    : "completed";
        return {
          icon: MARKER_ARCHIVE_ICON,
          label: intl.formatMessage({ id: `${scope}.${statusMessage}` }),
          running,
        };
      }
      case "forkNotice":
        return {
          icon: MARKER_FORK_ICON,
          label: intl.formatMessage({ id: "chat.message.fork.derivedFrom" }),
          running: false,
        };
      case "modelChange": {
        // The marker already carries the full provider/model tuple, but the old rendering read only model,
        // and did not subscribe to the provider snapshot, so same-named models were indistinguishable and the name did not refresh after the catalog hydrated.
        // Here the provider ID fallback is kept, and the existing marker updates with the catalog.
        const fromProvider = resolveProviderLabel(marker.fromProvider, modelSelectionView);
        const toProvider = resolveProviderLabel(marker.toProvider, modelSelectionView);
        const to = formatModelChangeLabel(marker.toProvider, toProvider, marker.toModel, intl);
        if (marker.fromProvider === undefined || marker.fromModel === undefined) {
          return {
            // source-less means the fact of the first-used model, not a model switch, so no switch arrow is shown.
            icon: null,
            label: intl.formatMessage({ id: "chat.modelChange.using" }, { model: to }),
            running: false,
          };
        }
        return {
          icon: MARKER_MODEL_ICON,
          label: intl.formatMessage(
            { id: "chat.modelChange.switched" },
            {
              from: formatModelChangeLabel(
                marker.fromProvider,
                fromProvider,
                marker.fromModel,
                intl,
              ),
              to,
            },
          ),
          running: false,
        };
      }
      case "goalVerify": {
        const running = marker.outcome === "running";
        // pass -> completed; notSatisfied/failed -> incomplete (keeping the old version's handling of failed_closed as "incomplete").
        const statusId =
          marker.outcome === "running"
            ? "chat.goalVerification.checking"
            : marker.outcome === "pass"
              ? "chat.goalVerification.complete"
              : "chat.goalVerification.incomplete";
        return {
          icon: MARKER_GOAL_ICON,
          running,
          // innerText looks like "Iteration 1 · Goal verifying", aligned with the goal-timeline standby e2e assertion.
          label: (
            <>
              <span>
                {intl.formatMessage(
                  { id: "chat.summaryPanel.goalIterationValue" },
                  { count: String(marker.iteration) },
                )}
              </span>
              <span aria-hidden="true"> · </span>
              {intl.formatMessage({ id: statusId })}
            </>
          ),
        };
      }
      default:
        return null;
    }
  }, [intl, isOfficeMode, marker, modelSelectionView]);

  // fork jump to the parent session (Tier 1): clickable only for forkNotice when the host provides onNavigateToRow,
  // switching to marker.parentSessionId (rowId is reserved for Tier 2 precise scrolling, currently always a 0 placeholder).
  const handleClick = useMemo(() => {
    if (marker.type !== "forkNotice" || !onNavigateToRow) {
      return undefined;
    }
    return () => onNavigateToRow(marker.parentSessionId, marker.parentRowId);
  }, [marker, onNavigateToRow]);

  if (!view) {
    return null;
  }
  return (
    <MarkerDividerRow
      rowId={row.rowId}
      markerType={marker.type}
      markerStatus={
        marker.type === "compact"
          ? marker.status
          : marker.type === "goalVerify"
            ? marker.outcome
            : marker.type === "forkNotice"
              ? "created"
              : "applied"
      }
      markerOrigin={marker.type === "compact" ? marker.origin : undefined}
      markerSourceCommandId={row.sourceCommandId}
      icon={view.icon}
      label={view.label}
      running={view.running}
      onClick={handleClick}
    />
  );
});

const EMPTY_ARTIFACT_URLS: ReadonlyMap<string, string> = new Map();
const EMPTY_ARTIFACT_NAMES: ReadonlyMap<string, string> = new Map();
const EMPTY_ARTIFACT_WORKSPACE_RELATIVE_PATHS: ReadonlyMap<string, string> = new Map();
const EMPTY_ATTACHMENTS: readonly unknown[] = [];

interface ArtifactOpenContextValue {
  artifactWorkspaceRelativePaths: ReadonlyMap<string, string>;
  workspacePath: string;
  workspaceIdentity?: string;
  workspaceRemoteSessionId?: string;
  onOpenFileLink?: (target: MessageFileLinkTarget) => void;
  onOpenCodeViewer?: (source: CodeViewerSource) => void;
  openAction?: ConversationShareArtifactOpenAction;
}

const ArtifactOpenContext = createContext<ArtifactOpenContextValue | null>(null);

// Spark: the new folder name is read first, the old one second (old imports keep opening).
export const SHARE_DIR_NAMES = [".spark-share", ".zcode-share"] as const;

export function resolveImportedArtifactPath(
  workspacePath: string,
  workspaceRelativePath: string | undefined,
): string | null {
  // Trade-off: only the shape is validated here (the four segments .zcode-share/<dir>/shared-artifacts/<file>), and segment
  // 2 is deliberately not cross-checked against the import record's shareId. The metadata is written by this side's import service itself (conversationShareService
  // uses sanitizeFileSegment(share_id) as the directory name when writing to disk), so it is self-consistent; comparing on the UI side would mean copying the
  // service layer's sanitize rules, and drift between the two would silently drop the open button for a legitimate import, while the gain is only guarding against
  // consistency noise such as "pointing to another share directory" -- the path is still restricted inside the workspace's
  // .zcode-share/*/shared-artifacts/, with no out-of-scope read amplification.
  const normalizedPath = workspaceRelativePath?.trim();
  if (!normalizedPath || isAbsoluteFilePath(normalizedPath)) {
    return null;
  }

  const segments = normalizedPath.replace(/\\/g, "/").split("/");
  if (
    segments.length !== 4 ||
    segments.some((segment) => !segment || segment === "." || segment === "..") ||
    !(SHARE_DIR_NAMES as readonly string[]).includes(segments[0] ?? "") ||
    segments[2] !== "shared-artifacts"
  ) {
    return null;
  }

  return joinFilePath(workspacePath, segments.join("/"));
}

function UserInputAttachment({
  attachment,
  artifactUrls,
}: {
  attachment: NonNullable<UserInputRow["attachments"]>[number];
  artifactUrls: ReadonlyMap<string, string>;
}) {
  const [failedPreviewUrl, setFailedPreviewUrl] = useState<string>();
  const url = artifactUrls.get(attachment.ref.split("/").at(-1) ?? "");
  const previewUrl = attachment.previewRef
    ? artifactUrls.get(attachment.previewRef.split("/").at(-1) ?? "")
    : undefined;
  const imageSrc = attachment.mime.startsWith("image/") ? (previewUrl ?? url) : undefined;
  // Bug root cause: the read-only share drew all input attachments as file pills, losing the display of uploaded images.
  // Reuse the public manifest address to fetch the image; do not read the original host file, and on failure still keep the original attachment download entry.
  if (imageSrc && failedPreviewUrl !== imageSrc) {
    return (
      <a
        href={url}
        target={url ? "_blank" : undefined}
        rel={url ? "noopener noreferrer" : undefined}
        aria-disabled={url ? undefined : "true"}
        title={attachment.fileName}
        className="block size-24 max-w-full overflow-hidden rounded-lg border border-border bg-surface hover:border-border-hover focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-input-border-focused"
      >
        <img
          src={imageSrc}
          alt={attachment.fileName}
          loading="lazy"
          referrerPolicy="no-referrer"
          className="size-full object-contain"
          onError={() => {
            setFailedPreviewUrl(imageSrc);
            // A signed download address may contain credentials, so diagnostics record only the MIME, and output neither the URL nor the attachment name.
            logger.warn("[share-input-image] preview failed", { mime: attachment.mime });
          }}
        />
      </a>
    );
  }
  return (
    <a
      href={url}
      target={url ? "_blank" : undefined}
      rel={url ? "noopener noreferrer" : undefined}
      aria-disabled={url ? undefined : "true"}
      className="flex max-w-full min-w-0 items-center gap-2 rounded-lg border border-border bg-surface px-3 py-1.5 text-ui-sm text-foreground hover:bg-surface-hover"
      data-v4-user-input-attachment-pill="true"
    >
      <FileTextIcon aria-hidden="true" className="size-4 shrink-0" />
      <span className="min-w-0 max-w-64 truncate">{attachment.fileName}</span>
      <span className="shrink-0 text-foreground-subtlest">
        {formatAttachmentSize(attachment.bytes)}
      </span>
    </a>
  );
}

function UserInputPresentation({
  row,
  artifactUrls,
}: {
  row: UserInputRow;
  artifactUrls: ReadonlyMap<string, string>;
}) {
  const attachments = row.attachments ?? [];
  return (
    <div className="flex flex-col items-end" data-conversation-share-row-kind="userInput">
      {attachments.length > 0 ? (
        <div
          className="mb-2 flex w-full max-w-xl flex-wrap items-start justify-end gap-2"
          data-v4-user-input-attachments="true"
        >
          {attachments.map((attachment, index) => (
            <UserInputAttachment
              key={`${attachment.ref}-${index}`}
              attachment={attachment}
              artifactUrls={artifactUrls}
            />
          ))}
        </div>
      ) : null}
      <div
        data-v4-user-input-bubble="true"
        className="flex max-w-full flex-col gap-2 rounded-xl rounded-tr-xs border border-border bg-surface px-4 py-3 text-ui-base text-foreground @min-[624px]/conversation:max-w-xl"
      >
        <ConversationUserInputBody contentText={row.text} rowId={row.rowId}>
          <ConversationUserInputContent
            text={row.text}
            attachments={row.attachments ?? EMPTY_ATTACHMENTS}
          />
        </ConversationUserInputBody>
      </div>
    </div>
  );
}

const AssistantTextPresentation = memo(function AssistantTextPresentation({
  row,
  theme,
  codePreviewSettings,
  artifactNames,
  onOpenExternalUrl,
}: {
  row: AssistantTextRow;
  theme: Theme;
  codePreviewSettings: CodePreviewSettings;
  artifactNames: ReadonlyMap<string, string>;
  onOpenExternalUrl: (url: string) => void;
}) {
  const markdown = useMemo(
    () => normalizeConversationShareMarkdown(row.text, artifactNames),
    [artifactNames, row.text],
  );
  return (
    <div data-conversation-share-row-kind="assistantText" className="group/assistant-row">
      <div data-conversation-selectable="true" className="w-full text-ui-base">
        <MessageResponse
          streaming={false}
          theme={theme}
          codePreviewSettings={codePreviewSettings}
          renderSparkFileCitations={false}
          onOpenExternalUrl={onOpenExternalUrl}
        >
          {markdown}
        </MessageResponse>
      </div>
    </div>
  );
});

const ReasoningPresentation = memo(function ReasoningPresentation({ row }: { row: ReasoningRow }) {
  const durationSeconds =
    row.durationMs === undefined ? undefined : Math.max(1, Math.ceil(row.durationMs / 1000));
  return (
    <div data-conversation-share-row-kind="reasoning">
      <Reasoning
        className="w-full"
        isStreaming={false}
        autoCollapseKey={row.state}
        {...(durationSeconds === undefined ? {} : { duration: durationSeconds })}
      >
        <ReasoningTrigger streamingText={row.text} />
        <div data-conversation-selectable="true">
          <ReasoningContent>{row.text}</ReasoningContent>
        </div>
      </Reasoning>
    </div>
  );
});

const ToolSnapshotContext = createContext<ReadonlyMap<number, ShareToolPresentationPayload>>(
  new Map(),
);
function toolNodeWithSnapshot(
  row: ToolCallRow,
  snapshot: ShareToolPresentationPayload | undefined,
  resourceUrl: (ref: string) => string | undefined,
) {
  const node = toolCallRowToLegacyNode(row);
  if (!snapshot) return node;
  const images = snapshot.images?.flatMap((image) => {
    const src = resourceUrl(image.resource_id);
    return src ? [{ src, mimeType: image.mime_type }] : [];
  });
  node.toolCall.raw = {
    ...(node.toolCall.raw as Record<string, unknown>),
    ...(snapshot.display ? { display: snapshot.display } : {}),
    ...(images?.length ? { sharedImages: images, sharedImageSrc: images[0]!.src } : {}),
    ...(snapshot.app_name ? { cuaApp: { name: snapshot.app_name } } : {}),
  };
  return node;
}
const ToolCallPresentation = memo(function ToolCallPresentation({
  row,
  theme,
  codePreviewSettings,
  artifactNames: _artifactNames,
  onOpenExternalUrl,
}: {
  row: ToolCallRow;
  theme: Theme;
  codePreviewSettings: CodePreviewSettings;
  artifactNames: ReadonlyMap<string, string>;
  onOpenExternalUrl: (url: string) => void;
}) {
  const snapshots = useContext(ToolSnapshotContext);
  const { resourceUrl } = useToolPresentationCapabilities();
  const snapshot = snapshots.get(row.rowId);
  const node = useMemo(
    () => toolNodeWithSnapshot(row, snapshot, resourceUrl ?? (() => undefined)),
    [row, snapshot, resourceUrl],
  );
  if (hasConversationShareWorkflowDisplay(row))
    return (
      <div data-conversation-share-row-kind="toolCall" data-conversation-selectable="true">
        <ConversationShareWorkflow row={row} theme={theme} />
      </div>
    );
  return (
    <div data-conversation-share-row-kind="toolCall" data-conversation-selectable="true">
      <ToolPresentation
        toolCallNode={node}
        theme={theme}
        codePreviewSettings={codePreviewSettings}
        onOpenBrowserUrl={onOpenExternalUrl}
        authoritativeAgentType={snapshot?.agent_type}
        showTodoToolCalls={false}
      />
    </div>
  );
});

/** Aligned with the body's AssistantPreviewCards: the same chat.previewCards.* subtitle vocabulary. */
const ARTIFACT_SUBTITLE_MESSAGE_IDS: Readonly<Record<string, string>> = {
  pdf: "chat.previewCards.pdf",
  docx: "chat.previewCards.docx",
  xlsx: "chat.previewCards.xlsx",
  pptx: "chat.previewCards.pptx",
  md: "chat.previewCards.markdown",
  text: "chat.previewCards.text",
  html: "chat.previewCards.htmlWebsite",
};

const ArtifactPresentation = memo(function ArtifactPresentation({
  row,
  url,
  previewLabel,
}: {
  row: ArtifactRow;
  url?: string;
  previewLabel: string;
}) {
  const { intl } = useSparkIntl();
  const artifactOpenContext = useContext(ArtifactOpenContext);
  const OpenAction = artifactOpenContext?.openAction;
  // Keeps the same look as AssistantPreviewCards: 44px icon base + real file type icon + medium-bold title + type subtitle.
  const descriptor = resolveFileDisplayDescriptor(row.displayName);
  const subtitleMessageId = ARTIFACT_SUBTITLE_MESSAGE_IDS[row.artifactType];
  const typeLabel = subtitleMessageId
    ? intl.formatMessage({ id: subtitleMessageId })
    : row.artifactType.toUpperCase();
  const localPath =
    artifactOpenContext && !url
      ? resolveImportedArtifactPath(
          artifactOpenContext.workspacePath,
          artifactOpenContext.artifactWorkspaceRelativePaths.get(row.artifactVersionId),
        )
      : null;
  const previewSource: CodeViewerSource | null =
    artifactOpenContext && localPath
      ? {
          type: "file",
          title: row.displayName,
          path: localPath,
          workspacePath: artifactOpenContext.workspacePath,
          ...(artifactOpenContext.workspaceIdentity
            ? { workspaceIdentity: artifactOpenContext.workspaceIdentity }
            : {}),
          ...(artifactOpenContext.workspaceRemoteSessionId
            ? { workspaceRemoteSessionId: artifactOpenContext.workspaceRemoteSessionId }
            : {}),
        }
      : null;
  return (
    // ReadonlyTurn already provides the same horizontal inset as the body; adding px-4 here would indent the resource card an extra 16px on each side.
    <div data-conversation-share-row-kind="artifact" className="py-1">
      <div className="flex w-full items-center gap-3 rounded-xl border border-card-border bg-card p-3 pr-4 text-foreground">
        <div className="flex size-11 shrink-0 items-center justify-center rounded-md bg-background text-foreground-subtle">
          {descriptor ? (
            <FileDisplayIcon src={descriptor.fileIconSrc} size={24} />
          ) : (
            <FileTextIcon className="size-6" aria-hidden="true" />
          )}
        </div>
        <div className="flex min-w-0 flex-1 flex-col gap-1">
          <p className="truncate text-ui-base font-medium leading-5">{row.displayName}</p>
          <p className="truncate text-ui-base leading-5 text-foreground-subtlest">
            {typeLabel} · {formatAttachmentSize(row.sizeBytes)}
          </p>
        </div>
        {url ? (
          // Same look as the OpenSplitButton on the right of the body card (h-7 rounded outline + input background color);
          // The resource URL actually triggers a download, so the old "Preview file" copy would mislead users; the share page keeps only the "Download file" action.
          // data-share-preview-button is a structural marker for test assertions: the semantic lock does not depend on Tailwind class strings.
          <div
            data-share-preview-button="true"
            className="flex h-7 shrink-0 items-center overflow-hidden rounded-lg border border-border bg-input transition-all hover:border-border-hover"
          >
            <button
              type="button"
              className="flex h-7 items-center gap-1 px-2 text-ui-sm text-foreground"
              onClick={() => window.open(url, "_blank", "noopener,noreferrer")}
            >
              {previewLabel}
            </button>
          </div>
        ) : previewSource && OpenAction ? (
          <OpenAction
            target={{
              type: "file",
              path: previewSource.path,
              title: row.displayName,
              label: row.displayName,
              previewSource,
            }}
            onOpenFileLink={artifactOpenContext?.onOpenFileLink}
            onOpenCodeViewer={artifactOpenContext?.onOpenCodeViewer}
          />
        ) : null}
      </div>
    </div>
  );
});

function renderReadonlyRow(
  row: ConversationRow,
  theme: Theme,
  codePreviewSettings: CodePreviewSettings,
  artifactUrls: ReadonlyMap<string, string>,
  artifactNames: ReadonlyMap<string, string>,
  labels: ReadonlyLabels,
  onOpenExternalUrl: (url: string) => void,
): ReactNode {
  switch (row.kind) {
    case "userInput":
      return <UserInputPresentation key={row.rowId} row={row} artifactUrls={artifactUrls} />;
    case "assistantText":
      return (
        <AssistantTextPresentation
          key={row.rowId}
          row={row}
          theme={theme}
          codePreviewSettings={codePreviewSettings}
          artifactNames={artifactNames}
          onOpenExternalUrl={onOpenExternalUrl}
        />
      );
    case "reasoning":
      return <ReasoningPresentation key={row.rowId} row={row} />;
    case "toolCall":
      return (
        <ToolCallPresentation
          key={row.rowId}
          row={row}
          theme={theme}
          codePreviewSettings={codePreviewSettings}
          artifactNames={artifactNames}
          onOpenExternalUrl={onOpenExternalUrl}
        />
      );
    case "artifact":
      return (
        <ArtifactPresentation
          key={row.rowId}
          row={row}
          url={artifactUrls.get(row.artifactVersionId)}
          previewLabel={labels.artifactPreview}
        />
      );
    case "timelineMarker":
      // The share page used to draw its own simplified divider with no icon and only two copies, "Context compacted / Model switched",
      // inconsistent with the App conversation page; it now shares the App's divider component, and unrecognized types still render nothing for the whole row.
      return (
        <div key={row.rowId} data-conversation-share-row-kind="timelineMarker">
          <ConversationTimelineMarkerDivider row={row} />
        </div>
      );
    case "subagent":
    case "hookInvocation":
    case "turnHeader":
      return null;
  }
}

function ReadonlyAssistantWorkItems({
  rows,
  theme,
  codePreviewSettings,
  artifactUrls,
  artifactNames,
  labels,
  onOpenExternalUrl,
  historyOpen,
}: {
  rows: readonly AssistantWorkRow[];
  theme: Theme;
  codePreviewSettings: CodePreviewSettings;
  artifactUrls: ReadonlyMap<string, string>;
  artifactNames: ReadonlyMap<string, string>;
  labels: ReadonlyLabels;
  onOpenExternalUrl: (url: string) => void;
  /** When passed, rendered as the content of the outer process collapse; like the App, the collapse container is mounted only when there is a really visible work item. */
  historyOpen?: boolean;
}) {
  const { intl } = useSparkIntl();
  const summaryBoundary = useContext(SummaryGroupBoundaryContext);
  const items = useMemo(
    () => buildAssistantWorkRenderItems(rows, { messageStreamShowReasoning: true }),
    [rows],
  );
  // Same fix as the App conversation page (2ce7dc9c9c): when the process rows are all hidden by the projection (e.g. only a Todo), it used to still mount
  // CollapsibleContent + pt-5 + an empty list, leaving blank spacing; when the projection is empty, the whole block does not render.
  if (items.length === 0) return null;
  const renderItem = (item: ConversationAssistantWorkRenderItem) =>
    item.kind === "row" ? (
      renderReadonlyRow(
        item.row,
        theme,
        codePreviewSettings,
        artifactUrls,
        artifactNames,
        labels,
        onOpenExternalUrl,
      )
    ) : (
      <ToolCallPresentation
        key={item.key}
        row={item.row}
        theme={theme}
        codePreviewSettings={codePreviewSettings}
        artifactNames={artifactNames}
        onOpenExternalUrl={onOpenExternalUrl}
      />
    );
  const content = (
    <div
      className="flex flex-col gap-1"
      data-conversation-share-work-items
      data-conversation-work-items
    >
      {groupConsecutiveAssistantSummaries(items).map((group) => {
        if (group.items.length < 2) return renderItem(group.items[0]!);
        const last = group.items.at(-1)!;
        const active = getActiveAssistantSummaryItem(group.items);
        const current = active ?? last;
        const iconItem = getAssistantSummaryIconItem(group.items);
        const completed = !(
          summaryBoundary.taskRunning && summaryBoundary.tailRowId === last.row.rowId
        );
        const statistics = formatAssistantSummaryStatistics(
          group.items,
          intl,
          undefined,
          completed,
        );
        const changes = getAssistantSummaryChangeFiles(group.items);
        return (
          <ConsecutiveSummaryGroup
            key={group.key}
            statistics={statistics}
            collapsedStatistics={
              changes ? (
                <CollapsedChangeSummary
                  files={changes.files}
                  label={
                    changes.files.length === 1 && changes.unresolved === 0
                      ? intl.formatMessage({
                          id: completed
                            ? "chat.summaryGroup.change.completed.label"
                            : "chat.summaryGroup.change.label",
                        })
                      : statistics
                  }
                />
              ) : undefined
            }
            lastRowId={last.row.rowId}
            hasActiveItem={active !== undefined}
            contentKey={current.key}
            refreshVersion={current.row}
            statisticsIcon={iconItem ? renderItem(iconItem) : undefined}
            summary={renderItem(current)}
          >
            {group.items.map(renderItem)}
          </ConsecutiveSummaryGroup>
        );
      })}
    </div>
  );
  if (historyOpen === undefined) return content;
  return (
    <CollapsibleContent
      // Keeps the same badge drawing boundary as the main conversation, without changing the content's left alignment.
      className="-mx-1 -mb-1 px-1 pb-1"
      data-history-open={String(historyOpen)}
    >
      <div className="pt-5">{content}</div>
    </CollapsibleContent>
  );
}

function ReadonlyHistoryStatus({
  segment,
  open,
  locale,
}: {
  segment: ConversationTurnWorkSegment;
  open: boolean;
  locale: Locale;
}) {
  const { intl } = useSparkIntl();
  const duration = formatConversationWorkDuration(segment.workStatus?.durationMs, intl, locale);
  const label =
    segment.workStatus?.state === "interrupted"
      ? intl.formatMessage({ id: "chat.history.stopped" })
      : segment.workStatus?.state === "running"
        ? intl.formatMessage({ id: "chat.history.workingFor" }, { duration: duration ?? "" })
        : duration
          ? intl.formatMessage({ id: "chat.history.workedFor" }, { duration })
          : intl.formatMessage({ id: "chat.history.worked" });
  return (
    <div className="flex w-full flex-wrap items-center justify-between gap-2 border-b border-border/50 pb-2">
      <CollapsibleTrigger asChild>
        <button
          type="button"
          data-conversation-share-history-trigger="true"
          data-history-open={String(open)}
          className="group/history-message inline-flex max-w-full items-center gap-2 text-left text-ui-base text-foreground-subtle focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-input-border-focused"
        >
          <span className="truncate">{label}</span>
          {!segment.assistantHistoryDefaultOpen ? (
            <ChevronRightIcon
              aria-hidden="true"
              className={`size-4 shrink-0 text-foreground-subtlest opacity-70 transition-transform ${open ? "rotate-90" : "rotate-0"}`}
            />
          ) : null}
        </button>
      </CollapsibleTrigger>
    </div>
  );
}

function ReadonlySegment({
  segment,
  turnRunning,
  locale,
  theme,
  codePreviewSettings,
  artifactUrls,
  artifactNames,
  labels,
  onOpenExternalUrl,
}: {
  segment: ConversationTurnWorkSegment;
  turnRunning: boolean;
  locale: Locale;
  theme: Theme;
  codePreviewSettings: CodePreviewSettings;
  artifactUrls: ReadonlyMap<string, string>;
  artifactNames: ReadonlyMap<string, string>;
  labels: ReadonlyLabels;
  onOpenExternalUrl: (url: string) => void;
}) {
  // The outer process collapse is controlled independently by the work segment, and cannot have its entry hidden or be forced open by the inner tool group.
  const [historyOpen, setHistoryOpen] = useState(segment.assistantHistoryDefaultOpen);
  useEffect(() => {
    setHistoryOpen(segment.assistantHistoryDefaultOpen);
  }, [segment.assistantHistoryDefaultOpen, segment.key]);
  // Same criterion as the App conversation page: the entry follows the work segment state, not "whether there is a collapsible process". It used to be shown only when
  // assistantHistory existed, so a turn with only body text lacked "Worked N", inconsistent with the App.
  const showStatus =
    !turnRunning && segment.workStatus !== undefined && segment.workStatus.state !== "running";
  const open = turnRunning || segment.assistantHistoryDefaultOpen || historyOpen;
  const firstAssistantFlowItemIndex = segment.flowItems.findIndex(
    (flowItem) => flowItem.kind !== "userInput",
  );
  return (
    <Collapsible
      open={open}
      onOpenChange={turnRunning || segment.assistantHistoryDefaultOpen ? undefined : setHistoryOpen}
      className="history-message flex flex-col [&>*+*:not([data-slot='collapsible-content'])]:mt-5"
    >
      {segment.flowItems.map((item: ConversationTurnFlowItem, index) => {
        let content: ReactNode;
        if (item.kind === "userInput") {
          content = <UserInputPresentation row={item.row} artifactUrls={artifactUrls} />;
        } else if (item.kind === "assistantText") {
          content = (
            <AssistantTextPresentation
              row={item.row}
              theme={theme}
              codePreviewSettings={codePreviewSettings}
              artifactNames={artifactNames}
              onOpenExternalUrl={onOpenExternalUrl}
            />
          );
        } else if (item.kind === "assistantHistory") {
          content = (
            <ReadonlyAssistantWorkItems
              rows={item.rows}
              theme={theme}
              codePreviewSettings={codePreviewSettings}
              artifactUrls={artifactUrls}
              artifactNames={artifactNames}
              labels={labels}
              onOpenExternalUrl={onOpenExternalUrl}
              historyOpen={open}
            />
          );
        } else {
          content = (
            <ReadonlyAssistantWorkItems
              rows={item.rows}
              theme={theme}
              codePreviewSettings={codePreviewSettings}
              artifactUrls={artifactUrls}
              artifactNames={artifactNames}
              labels={labels}
              onOpenExternalUrl={onOpenExternalUrl}
            />
          );
        }
        const showHistoryStatus = showStatus && index === firstAssistantFlowItemIndex;
        return (
          <Fragment key={`${segment.key}:${item.kind}:${index}`}>
            {showHistoryStatus ? (
              <ReadonlyHistoryStatus segment={segment} open={open} locale={locale} />
            ) : null}
            {content}
          </Fragment>
        );
      })}
      {showStatus && firstAssistantFlowItemIndex < 0 ? (
        <ReadonlyHistoryStatus segment={segment} open={open} locale={locale} />
      ) : null}
    </Collapsible>
  );
}

function fallbackWorkSegment(unit: ConversationTurnRenderUnit): ConversationTurnWorkSegment {
  return {
    key: unit.key,
    flowItems: unit.flowItems,
    assistantWorkRows: unit.assistantWorkRows,
    assistantHistoryRows: unit.assistantHistoryRows,
    assistantFollowingRows: unit.assistantFollowingRows,
    assistantHistoryDefaultOpen: unit.assistantHistoryDefaultOpen,
    ...(unit.workStatus ? { workStatus: unit.workStatus } : {}),
  };
}

function ReadonlyTurn({
  unit,
  locale,
  theme,
  codePreviewSettings,
  artifactUrls,
  artifactNames,
  labels,
  onOpenExternalUrl,
}: {
  unit: ConversationTurnRenderUnit;
  locale: Locale;
  theme: Theme;
  codePreviewSettings: CodePreviewSettings;
  artifactUrls: ReadonlyMap<string, string>;
  artifactNames: ReadonlyMap<string, string>;
  labels: ReadonlyLabels;
  onOpenExternalUrl: (url: string) => void;
}) {
  const segments = unit.workSegments?.length ? unit.workSegments : [fallbackWorkSegment(unit)];
  return (
    <SummaryGroupBoundaryContext.Provider
      value={{
        taskRunning: unit.isRunning,
        tailRowId: getAssistantSummaryTailRowId(unit.renderRows, {
          messageStreamShowReasoning: true,
        }),
      }}
    >
      <section
        data-conversation-share-turn={unit.turnId}
        className="mx-auto flex w-full flex-col gap-5 px-4 pb-5 pt-14 @md/conversation:px-6 [content-visibility:auto] [contain-intrinsic-size:0_420px]"
      >
        {unit.leadingBoundaryRows.map((row) =>
          renderReadonlyRow(
            row,
            theme,
            codePreviewSettings,
            artifactUrls,
            artifactNames,
            labels,
            onOpenExternalUrl,
          ),
        )}
        <div className="group/assistant-turn flex w-full flex-col gap-5">
          {unit.timelineOnly ? (
            // Consistent with the App conversation page: a maintenance turn with only a divider (e.g. compaction) renders the marker directly, bypassing the work segment,
            // otherwise an extra "Worked N" would appear above the divider.
            <ReadonlyAssistantWorkItems
              rows={unit.assistantWorkRows}
              theme={theme}
              codePreviewSettings={codePreviewSettings}
              artifactUrls={artifactUrls}
              artifactNames={artifactNames}
              labels={labels}
              onOpenExternalUrl={onOpenExternalUrl}
            />
          ) : (
            segments.map((segment) => (
              <ReadonlySegment
                key={segment.key}
                segment={segment}
                turnRunning={unit.isRunning}
                locale={locale}
                theme={theme}
                codePreviewSettings={codePreviewSettings}
                artifactUrls={artifactUrls}
                artifactNames={artifactNames}
                labels={labels}
                onOpenExternalUrl={onOpenExternalUrl}
              />
            ))
          )}
          {unit.browserTurnEndRows.length > 0 ? (
            <ReadonlyAssistantWorkItems
              rows={unit.browserTurnEndRows}
              theme={theme}
              codePreviewSettings={codePreviewSettings}
              artifactUrls={artifactUrls}
              artifactNames={artifactNames}
              labels={labels}
              onOpenExternalUrl={onOpenExternalUrl}
            />
          ) : null}
          {unit.assistantTailRows.length > 0 ? (
            <ReadonlyAssistantWorkItems
              rows={unit.assistantTailRows}
              theme={theme}
              codePreviewSettings={codePreviewSettings}
              artifactUrls={artifactUrls}
              artifactNames={artifactNames}
              labels={labels}
              onOpenExternalUrl={onOpenExternalUrl}
            />
          ) : null}
        </div>
      </section>
    </SummaryGroupBoundaryContext.Provider>
  );
}

export function ConversationShareReadonlyTimeline(props: ConversationShareReadonlyTimelineProps) {
  return (
    <SparkIntlProvider initialLocale={props.locale ?? "zh-CN"}>
      <ConversationShareReadonlyTimelineContent {...props} />
    </SparkIntlProvider>
  );
}

function ConversationShareReadonlyTimelineContent({
  rows,
  contentBlocks,
  locale = "zh-CN",
  theme = "system",
  codePreviewSettings = DEFAULT_CODE_PREVIEW_SETTINGS,
  artifactUrls = EMPTY_ARTIFACT_URLS,
  artifactNames = EMPTY_ARTIFACT_NAMES,
  artifactWorkspaceRelativePaths = EMPTY_ARTIFACT_WORKSPACE_RELATIVE_PATHS,
  workspacePath,
  workspaceIdentity,
  workspaceRemoteSessionId,
  onOpenFileLink,
  onOpenCodeViewer,
  artifactOpenAction,
  unsupportedRowCount = 0,
}: ConversationShareReadonlyTimelineProps) {
  const { intl } = useSparkIntl();
  const rowsById = new Map(rows.map((row) => [row.rowId, row] as const));
  const allBlocks = decodeConversationShareContentBlocks(contentBlocks).filter((block) => {
    const row = rowsById.get(block.fallback_row_id);
    return (
      row?.productTurnId === block.product_turn_id &&
      row.kind === (block.type === "tool-presentation" ? "toolCall" : "assistantText")
    );
  });
  const toolSnapshots = new Map(
    allBlocks.flatMap((block) =>
      block.type === "tool-presentation" &&
      rows.some(
        (row) =>
          row.kind === "toolCall" &&
          row.rowId === block.fallback_row_id &&
          row.productTurnId === block.product_turn_id,
      )
        ? [[block.fallback_row_id, block.payload] as const]
        : [],
    ),
  );
  const blocks = allBlocks
    .filter((block) => block.type === "workflow")
    .filter((block) =>
      rows.some(
        (row) =>
          row.rowId === block.fallback_row_id &&
          row.kind === "assistantText" &&
          row.productTurnId === block.product_turn_id,
      ),
    );
  const envelopes = (contentBlocks ?? []).flatMap((raw) => {
    const parsed = conversationShareContentEnvelopeSchema.safeParse(raw);
    return parsed.success &&
      rows.some(
        (row) =>
          row.kind === "assistantText" &&
          row.rowId === parsed.data.fallback_row_id &&
          row.productTurnId === parsed.data.product_turn_id,
      )
      ? [parsed.data]
      : [];
  });
  const claimed = new Set(envelopes.map((block) => block.fallback_row_id));
  const claimedResources = new Set(allBlocks.flatMap((block) => block.resource_ids));
  const fallbacks = new Map(
    rows.flatMap((row) => (row.kind === "assistantText" ? [[row.rowId, row.text] as const] : [])),
  );
  const allUnits = buildConversationTurnRenderUnits(rows);
  const units = new Map(
    buildConversationTurnRenderUnits(
      rows.filter(
        (row) =>
          !claimed.has(row.rowId) &&
          !(row.kind === "artifact" && claimedResources.has(row.artifactVersionId)),
      ),
    ).map((unit) => [unit.key, unit]),
  );

  const openShareExternalUrl = useCallback((url: string) => {
    try {
      const parsed = new URL(url);
      if (parsed.protocol !== "http:" && parsed.protocol !== "https:") return;
      if (/^(localhost|127\..*|0\.0\.0\.0|\[::1\])$/iu.test(parsed.hostname)) return;
      window.open(parsed.toString(), "_blank", "noopener,noreferrer");
    } catch {
      // External links come from untrusted Markdown; when parsing fails they stay inert and are not handed to the browser's unknown protocol.
    }
  }, []);
  const labels: ReadonlyLabels = {
    artifactPreview: intl.formatMessage({ id: "conversationShare.readonly.artifactPreview" }),
    unsupportedRows: intl.formatMessage({ id: "conversationShare.readonly.unsupportedRows" }),
  };
  const artifactOpenContext = useMemo<ArtifactOpenContextValue | null>(() => {
    if (
      !workspacePath ||
      artifactWorkspaceRelativePaths.size === 0 ||
      (!onOpenFileLink && !onOpenCodeViewer) ||
      !artifactOpenAction
    ) {
      return null;
    }

    return {
      artifactWorkspaceRelativePaths,
      workspacePath,
      openAction: artifactOpenAction,
      ...(workspaceIdentity ? { workspaceIdentity } : {}),
      ...(workspaceRemoteSessionId ? { workspaceRemoteSessionId } : {}),
      ...(onOpenFileLink ? { onOpenFileLink } : {}),
      ...(onOpenCodeViewer ? { onOpenCodeViewer } : {}),
    };
  }, [
    artifactOpenAction,
    artifactWorkspaceRelativePaths,
    onOpenCodeViewer,
    onOpenFileLink,
    workspaceIdentity,
    workspacePath,
    workspaceRemoteSessionId,
  ]);
  return (
    <ToolSnapshotContext.Provider value={toolSnapshots}>
      <ToolPresentationCapabilitiesProvider
        value={{
          readonly: true,
          resourceUrl: (ref) => artifactUrls.get(ref),
          normalizeOutputText: (text) => normalizeConversationShareMarkdown(text, artifactNames),
        }}
      >
        <TooltipProvider delayDuration={0}>
          <PluginReferenceIconProvider value={null}>
            <ArtifactOpenContext.Provider value={artifactOpenContext}>
              <div
                className="@container/conversation flex flex-col"
                data-conversation-share-timeline
              >
                {unsupportedRowCount > 0 ? (
                  // Neutral informational semantics, not the yellow warning: the share itself has no error, only this build cannot recognize a few of its rows.
                  <div
                    data-conversation-share-unsupported-notice="true"
                    className="mx-4 mb-2 flex items-center gap-2 rounded-md border border-border/60 px-3 py-2 text-ui-xs text-foreground-subtle"
                  >
                    <InfoIcon aria-hidden="true" className="size-3.5 shrink-0" />
                    <span className="min-w-0 break-words">{labels.unsupportedRows}</span>
                  </div>
                ) : null}
                {allUnits.map((original) => {
                  const unit = units.get(original.key);
                  const turnBlocks = blocks.filter(
                    (block) =>
                      block.product_turn_id === original.header?.productTurnId &&
                      !(
                        block.payload.unavailable &&
                        !block.payload.run &&
                        block.payload.artifacts.length === 0
                      ),
                  );
                  // A known but hidden placeholder block still claims the summary, to avoid the placeholder text appearing again as a fallback after the card is deleted.
                  const fallbackBlocks = envelopes.filter(
                    (block) =>
                      block.product_turn_id === original.header?.productTurnId &&
                      !blocks.some((known) => known.id === block.id),
                  );
                  return (
                    <Fragment key={original.key}>
                      {unit ? (
                        <ReadonlyTurn
                          unit={unit}
                          locale={locale}
                          theme={theme}
                          codePreviewSettings={codePreviewSettings}
                          artifactUrls={artifactUrls}
                          artifactNames={artifactNames}
                          labels={labels}
                          onOpenExternalUrl={openShareExternalUrl}
                        />
                      ) : null}
                      {turnBlocks.length ? (
                        <div className="min-w-0 px-4 pb-5 @md/conversation:px-6">
                          <ConversationShareContent
                            blocks={turnBlocks}
                            fallbacks={fallbacks}
                            artifactUrls={artifactUrls}
                            locale={locale}
                            onOpenResource={
                              artifactOpenContext && onOpenFileLink
                                ? (id) => {
                                    const path = workspacePath
                                      ? resolveImportedArtifactPath(
                                          workspacePath,
                                          artifactWorkspaceRelativePaths.get(id),
                                        )
                                      : null;
                                    if (path && workspacePath)
                                      onOpenFileLink({
                                        path,
                                        label: artifactNames.get(id) ?? path,
                                        workspacePath,
                                        workspaceIdentity,
                                        workspaceRemoteSessionId,
                                      });
                                  }
                                : undefined
                            }
                          />
                        </div>
                      ) : null}
                      {fallbackBlocks.map((block) => (
                        <div
                          key={block.id}
                          className="px-4 pb-5 @md/conversation:px-6"
                          data-share-content-fallback={block.id}
                        >
                          <MessageResponse>
                            {fallbacks.get(block.fallback_row_id) ?? ""}
                          </MessageResponse>
                        </div>
                      ))}
                    </Fragment>
                  );
                })}
              </div>
            </ArtifactOpenContext.Provider>
          </PluginReferenceIconProvider>
        </TooltipProvider>
      </ToolPresentationCapabilitiesProvider>
    </ToolSnapshotContext.Provider>
  );
}
