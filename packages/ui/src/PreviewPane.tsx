import { createPortal } from "react-dom";
import type { MarkdownSelectionTarget } from "@/lib/conversationSelectionReference.js";
/* eslint-disable max-lines -- PreviewPane currently carries file reading, image and Office preview, markdown/code rendering and the top path breadcrumb together; further splitting continues along header/body boundaries. */
import {
  Fragment,
  type CSSProperties,
  type SyntheticEvent,
  useCallback,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
} from "react";
import { ChevronRightIcon, Ellipsis, EyeIcon, FileCode2Icon } from "lucide-react";
import { nanoid } from "nanoid";
import { Button } from "@/components/ui/button.js";
import { toast } from "@/components/ui/toast.js";
import { cn } from "@/components/lib/utils.js";
import type { FileBinaryPreview, FileMediaPreview, FileTextSlice } from "@spark/shared";
import { TID_PREVIEW_PANE } from "@spark/shared/test-ids";
import { useWorkspaceServices } from "@/hooks/useWorkspaceServices.js";
import { usePptxFileWatch } from "@/hooks/usePptxFileWatch.js";
import { useSparkIntl } from "@/i18n/IntlProvider.js";
import { usePdfViewerLabels, usePptxViewerLabels } from "@/hooks/usePreviewViewerLabels.js";
import {
  FILE_VIEWER_MAX_TEXT_BYTES,
  createDiffSourceFilePreviewSource,
  inferImageMediaType,
  inferMediaPreview,
  isPdfPreviewPath,
  isPptxPreviewPath,
  type CodeViewerSource,
  type MediaCodeViewerSource,
} from "@/lib/codeViewer.js";
import type { PdfViewerSource } from "@/components/ui/pdf-viewer.js";
import { normalizeCodeViewerSource } from "@/lib/codeViewerSource.js";
import { FileDisplayIcon, resolveFileDisplayDescriptor } from "@/lib/fileDisplay.js";
import { getPathLeaf, isAbsoluteFilePath } from "@/lib/path.js";
import { decodeBase64ToArrayBuffer, getOfficeFilePreviewKind } from "@/lib/officeFilePreview.js";
import { OpenSplitButton } from "@/OpenSplitButton.js";
import { logger } from "@/logger.js";
import { useSparkStore } from "@/store/StoreProvider.js";
import { useCodeCommentPreviewStore } from "@/store/codeCommentPreviewStore.js";
import { resolveTheme } from "@/useTheme.js";
import {
  DropdownMenu,
  DropdownMenuCheckboxItem,
  DropdownMenuContent,
  DropdownMenuLabel,
  DropdownMenuRadioGroup,
  DropdownMenuRadioItem,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu.js";
import { PreviewPaneContent } from "@/previewPaneContent.js";
import {
  dispatchCodeCommentAddToChat,
  dispatchCodeCommentRemoveFromChat,
  isCodeCommentMarkedRemoved,
  type CodeCommentPreview,
  type CodeCommentRange,
} from "@/lib/codeCommentContext.js";
import {
  getWorkspaceFileRelativePath,
  isWorkspaceFilePathInside,
} from "@/workspace-file-tree/model.js";
import type { WorkspaceFileDragPayload } from "@/lib/workspaceFileDrag.js";
import {
  assertPptxPreviewDataComplete,
  isPptxPreviewIncompleteFileError,
  readPptxPreviewData,
} from "@/lib/pptxPreviewData.js";

interface CodeViewerBreadcrumbData {
  rootLabel: string | null;
  parentSegments: string[];
  fileLabel: string;
  fileIconSrc: string | null;
}

type BreadcrumbMaskState = "none" | "left" | "right" | "both";

const BREADCRUMB_MASK_CLASS_BY_STATE: Record<BreadcrumbMaskState, string> = {
  none: "",
  left: "[mask-image:linear-gradient(to_right,transparent_0,black_16px,black_100%)] [-webkit-mask-image:linear-gradient(to_right,transparent_0,black_16px,black_100%)]",
  right:
    "[mask-image:linear-gradient(to_right,black_0,black_calc(100%-16px),transparent_100%)] [-webkit-mask-image:linear-gradient(to_right,black_0,black_calc(100%-16px),transparent_100%)]",
  both: "[mask-image:linear-gradient(to_right,transparent_0,black_16px,black_calc(100%-16px),transparent_100%)] [-webkit-mask-image:linear-gradient(to_right,transparent_0,black_16px,black_calc(100%-16px),transparent_100%)]",
};
const PREVIEW_PANE_DEFERRED_PLACEHOLDER_LINE_WIDTHS = [
  44, 72, 58, 86, 64, 78, 52, 90, 68, 48, 82, 60,
] as const;
const EMPTY_CODE_COMMENT_PREVIEWS: readonly CodeCommentPreview[] = [];

function normalizeBreadcrumbPathSegments(path: string): string[] {
  return path.replace(/\\/g, "/").split("/").filter(Boolean);
}

function isMarkdownSource(source: CodeViewerSource): boolean {
  return source.type === "text" && source.language === "markdown";
}

function isSvgSource(source: CodeViewerSource): boolean {
  return source.type === "text" && source.path?.toLowerCase().endsWith(".svg") === true;
}

function isMarkdownFilePath(path?: string): boolean {
  if (!path) {
    return false;
  }

  const normalizedPath = path.toLowerCase();
  return normalizedPath.endsWith(".md") || normalizedPath.endsWith(".markdown");
}

export function isPreviewPaneMissingFileError(error: unknown): boolean {
  if (typeof error === "object" && error !== null && "code" in error) {
    const code = (error as { code?: unknown }).code;
    if (code === "ENOENT") {
      return true;
    }
  }

  const message = error instanceof Error ? error.message : String(error);
  return /\bENOENT\b/i.test(message) || /no such file or directory/i.test(message);
}

export function shouldToastPptxReferenceFileMissing(
  source: CodeViewerSource | null,
  error: unknown,
): boolean {
  return (
    source?.type === "pptx" &&
    source.referenceNavigation !== undefined &&
    isPreviewPaneMissingFileError(error)
  );
}

export function isPreviewPaneFileTooLargeError(error: unknown): boolean {
  const message = error instanceof Error ? error.message : String(error);
  return /file is too large to preview/i.test(message);
}

export function getPreviewPaneSafeErrorMessage(error: unknown, sourcePath: string): string {
  const message = error instanceof Error ? error.message : String(error);
  if (!isAbsoluteFilePath(sourcePath)) {
    return message;
  }

  const sourceLeaf = getPathLeaf(sourcePath);
  const pathVariants = new Set([
    sourcePath,
    sourcePath.replace(/\\/g, "/"),
    sourcePath.replace(/\//g, "\\"),
  ]);

  let safeMessage = message;
  for (const pathVariant of pathVariants) {
    if (pathVariant !== sourceLeaf) {
      safeMessage = safeMessage.split(pathVariant).join(sourceLeaf);
    }
  }
  return safeMessage;
}

export function resolvePptxPreviewReadErrorMessage(
  error: unknown,
  options: {
    sourcePath: string;
    fileMissingMessage: string;
    legacyFileTooLargeMessage: string;
    incompleteFileMessage: string;
  },
): string {
  if (isPreviewPaneMissingFileError(error)) {
    return options.fileMissingMessage;
  }
  if (isPreviewPaneFileTooLargeError(error)) {
    return options.legacyFileTooLargeMessage;
  }
  if (isPptxPreviewIncompleteFileError(error)) {
    return options.incompleteFileMessage;
  }
  return getPreviewPaneSafeErrorMessage(error, options.sourcePath);
}

export function readPreviewPaneScrollMetrics(
  container: Pick<HTMLElement, "scrollHeight" | "scrollTop"> | null,
) {
  if (!container) {
    return null;
  }

  return {
    scrollHeight: container.scrollHeight,
    scrollTop: container.scrollTop,
  };
}

export function resolvePreviewPaneTextFileResult(result: FileTextSlice): {
  filePreview: FileTextSlice | null;
  fileTooLarge: boolean;
} {
  if (result.isBinary) {
    return {
      filePreview: result,
      fileTooLarge: false,
    };
  }

  return result.truncated
    ? {
        filePreview: null,
        fileTooLarge: true,
      }
    : {
        filePreview: result,
        fileTooLarge: false,
      };
}

function isSvgFilePath(path?: string): boolean {
  return path?.toLowerCase().endsWith(".svg") ?? false;
}

function getFileImageMediaType(path?: string): string | null {
  const mediaType = inferImageMediaType(path);
  return mediaType && mediaType !== "image/svg+xml" ? mediaType : null;
}

// Aligned with the service layer readFileRange default segment size; one range request maps to one RPC call.
const PDF_RANGE_CHUNK_BYTES = 256 * 1024;
// Small PDFs loop-pull the whole file directly (few round trips, the simplest render path); past the threshold, pdf.js range loads segments on demand.
const PDF_FULL_READ_MAX_BYTES = 2 * 1024 * 1024;
export const PPTX_MAX_FILE_BYTES = 64 * 1024 * 1024;

export function isPptxPreviewFileTooLarge(size: number): boolean {
  return size > PPTX_MAX_FILE_BYTES;
}

function PreviewPaneDeferredHeavyContent({ style }: { style?: CSSProperties }) {
  return (
    <div
      aria-hidden="true"
      className="h-full w-full overflow-hidden bg-background"
      data-preview-pane-heavy-content-deferred="true"
      style={style}
    >
      {/* Bugfix: the large-file CodeViewer cannot be shown during the resize/sliver phase, but leaving only blank space would clearly flicker.
          A few static code-line textures keep the visual weight of the preview area, so a thousand-line Shadow DOM does not take part in the visible layout. */}
      <div
        className="sticky top-0 flex h-full min-h-0 flex-col gap-1.5 overflow-hidden p-3"
        data-preview-pane-heavy-content-placeholder="true"
      >
        {PREVIEW_PANE_DEFERRED_PLACEHOLDER_LINE_WIDTHS.map((width, index) => (
          <div key={`${width}-${index}`} className="flex h-4 shrink-0 items-center gap-2">
            <span className="h-3 w-8 shrink-0 rounded-sm bg-surface" />
            <span className="h-3 rounded-sm bg-surface-hover" style={{ width: `${width}%` }} />
          </div>
        ))}
      </div>
    </div>
  );
}

export function resolvePreviewPaneImageSource(
  source: CodeViewerSource | null,
): Extract<CodeViewerSource, { type: "image" }> | null {
  if (!source) {
    return null;
  }

  if (source.type === "image") {
    return source;
  }

  if (source.type !== "file") {
    return null;
  }

  const mediaType = getFileImageMediaType(source.path);
  if (!mediaType) {
    return null;
  }

  return {
    type: "image",
    title: source.title,
    path: source.path,
    mediaType,
  };
}

export function resolvePreviewPaneMediaSource(
  source: CodeViewerSource | null,
): MediaCodeViewerSource | null {
  if (!source) return null;
  if (source.type === "media") return source;
  if (source.type !== "file") return null;
  const media = inferMediaPreview(source.path);
  if (!media) return null;
  return { ...source, type: "media", ...media };
}

export function resolveMediaPlaybackErrorMessageId(
  code: number | undefined,
): "codeViewer.mediaUnsupported" | "codeViewer.mediaLoadFailed" {
  return code === 3 || code === 4 ? "codeViewer.mediaUnsupported" : "codeViewer.mediaLoadFailed";
}

export function resolvePreviewPanePdfSource(
  source: CodeViewerSource | null,
): Extract<CodeViewerSource, { type: "pdf" }> | null {
  if (!source) {
    return null;
  }

  if (source.type === "pdf") {
    return source;
  }

  if (source.type !== "file" || !isPdfPreviewPath(source.path)) {
    return null;
  }

  return {
    type: "pdf",
    title: source.title,
    path: source.path,
  };
}

export function resolvePreviewPanePptxSource(
  source: CodeViewerSource | null,
): Extract<CodeViewerSource, { type: "pptx" }> | null {
  if (!source) {
    return null;
  }

  if (source.type === "pptx") {
    return source;
  }

  if (source.type !== "file" || !isPptxPreviewPath(source.path)) {
    return null;
  }

  return {
    ...source,
    type: "pptx",
  };
}

export function shouldShowPreviewPaneHeaderDivider(source: CodeViewerSource | null): boolean {
  return Boolean(
    resolvePreviewPanePdfSource(source) ||
    resolvePreviewPanePptxSource(source) ||
    resolvePreviewPaneMediaSource(source) ||
    (source?.type === "file" && getOfficeFilePreviewKind(source.path)),
  );
}

function isPlainCodeSource(source: CodeViewerSource | null): boolean {
  if (!source) {
    return false;
  }

  if (source.type === "text") {
    return !isMarkdownSource(source) && !isSvgSource(source);
  }

  if (source.type === "file") {
    return (
      !isMarkdownFilePath(source.path) &&
      !isSvgFilePath(source.path) &&
      !getFileImageMediaType(source.path) &&
      // PDF, Office and PPTX go through dedicated read-only previews with no source view, and no word-wrap toggle should appear either.
      !isPdfPreviewPath(source.path) &&
      !getOfficeFilePreviewKind(source.path) &&
      !isPptxPreviewPath(source.path)
    );
  }

  if (source.type === "media") return false;

  if (source.type === "code-review") {
    return true;
  }

  return false;
}

export function getPreviewPaneDisplayOptions(
  source: CodeViewerSource | null,
  viewModes: {
    markdownViewMode?: "preview" | "code";
    svgViewMode?: "preview" | "code";
  } = {},
) {
  const canToggleMarkdownView =
    source !== null &&
    (isMarkdownSource(source) || (source.type === "file" && isMarkdownFilePath(source.path)));
  const canToggleSvgView =
    source !== null &&
    (isSvgSource(source) || (source.type === "file" && isSvgFilePath(source.path)));
  const canToggleCodeWrap =
    isPlainCodeSource(source) ||
    (canToggleMarkdownView && viewModes.markdownViewMode === "code") ||
    (canToggleSvgView && viewModes.svgViewMode === "code");

  return {
    canToggleCodeWrap,
    canToggleMarkdownView,
    canToggleSvgView,
    hasMoreMenu: canToggleMarkdownView || canToggleSvgView || canToggleCodeWrap,
  };
}

function buildCodeViewerBreadcrumb(
  source: CodeViewerSource,
  workspacePath?: string,
): CodeViewerBreadcrumbData | null {
  const sourcePath = source.path;
  if (!sourcePath) {
    if (!source.title.trim()) {
      return null;
    }

    return {
      rootLabel: null,
      parentSegments: [],
      fileLabel: source.title,
      fileIconSrc: null,
    };
  }

  const normalizedSourcePath = sourcePath.replace(/\\/g, "/");
  const normalizedWorkspacePath = workspacePath?.replace(/\\/g, "/").replace(/\/+$/, "") ?? null;
  const sourceLeaf = getPathLeaf(sourcePath);
  const descriptor = resolveFileDisplayDescriptor(sourcePath);
  if (
    normalizedWorkspacePath &&
    (normalizedSourcePath === normalizedWorkspacePath ||
      normalizedSourcePath.startsWith(`${normalizedWorkspacePath}/`))
  ) {
    const relativePath =
      normalizedSourcePath === normalizedWorkspacePath
        ? ""
        : normalizedSourcePath.slice(normalizedWorkspacePath.length + 1);
    const relativeSegments = normalizeBreadcrumbPathSegments(relativePath);

    return {
      rootLabel: getPathLeaf(normalizedWorkspacePath),
      parentSegments: relativeSegments.slice(0, -1),
      fileLabel: relativeSegments.at(-1) ?? sourceLeaf,
      fileIconSrc: descriptor.fileIconSrc,
    };
  }

  const sourceSegments = normalizeBreadcrumbPathSegments(normalizedSourcePath);
  return {
    rootLabel: sourcePath.startsWith("/") ? "/" : (sourceSegments[0] ?? null),
    parentSegments: sourcePath.startsWith("/")
      ? sourceSegments.slice(0, -1)
      : sourceSegments.slice(1, -1),
    fileLabel: sourceSegments.at(-1) ?? sourceLeaf,
    fileIconSrc: descriptor.fileIconSrc,
  };
}

export function resolvePreviewPaneImageFileReference(
  source: CodeViewerSource | null,
  workspacePath?: string,
  targetWorkspaceKey?: string,
): WorkspaceFileDragPayload | undefined {
  const sourceWorkspacePath = source?.workspacePath ?? workspacePath;
  const workspaceIdentity = source?.workspaceIdentity?.trim();
  if (!source?.path || !sourceWorkspacePath) return undefined;
  const sourceWorkspaceKey = workspaceIdentity || sourceWorkspacePath;
  const sourceIsRemote = Boolean(workspaceIdentity || source.workspaceRemoteSessionId);
  const targetIsRemote = Boolean(
    workspacePath && targetWorkspaceKey && targetWorkspaceKey !== workspacePath,
  );
  // Local files keep the file tree's cross-workspace absolute references; remote must match identity - another Host's path must not go to the current draft.
  if ((sourceIsRemote || targetIsRemote) && sourceWorkspaceKey !== targetWorkspaceKey)
    return undefined;
  return {
    type: "file",
    workspacePath: sourceWorkspacePath,
    ...(workspaceIdentity ? { workspaceIdentity } : {}),
    path: source.path,
    // Preview allows paths outside the workspace; the file tree's relative-path helper returns only the filename for external files, which would mis-point at a same-named file.
    relativePath: isWorkspaceFilePathInside(sourceWorkspacePath, source.path)
      ? getWorkspaceFileRelativePath(sourceWorkspacePath, source.path)
      : source.path,
    name: getPathLeaf(source.path) || source.title,
  };
}

export function PreviewPane({
  source: rawSource,
  workspacePath,
  onOpenBrowserUrl,
  onOpenCodeViewer,
  renderHeavyContent = true,
  headerContainer,
  markdownSelectionTarget,
  appliedFocusRequestId,
  onFocusRequestApplied,
}: {
  source: CodeViewerSource | null;
  onClose: () => void;
  workspacePath?: string;
  onOpenBrowserUrl?: (url: string) => void;
  onOpenCodeViewer?: (source: CodeViewerSource) => void;
  renderHeavyContent?: boolean;
  /** The file manager puts the breadcrumb and the directory switch in one toolbar, while preview still maintains file operations. */
  headerContainer?: HTMLElement | null;
  markdownSelectionTarget?: MarkdownSelectionTarget;
  /** File-link locate requests this preview tab has already served; when equal to source.focusRequestId it does not scroll again, only keeping the highlight. */
  appliedFocusRequestId?: string;
  /** Report the request id after a file-link locate succeeds; the side panel state records it onto the tab. */
  onFocusRequestApplied?: (requestId: string) => void;
}) {
  const { intl } = useSparkIntl();
  const theme = useSparkStore((state) => state.theme);
  const codePreviewSettings = useSparkStore((state) => state.codePreviewSettings);
  const source = useMemo(
    () => (rawSource ? normalizeCodeViewerSource(rawSource) : null),
    [rawSource],
  );
  const sourceWorkspacePath = source?.workspacePath ?? workspacePath;
  const imageFileReference = useMemo(
    () =>
      resolvePreviewPaneImageFileReference(
        source,
        workspacePath,
        markdownSelectionTarget?.workspaceKey,
      ),
    [source, workspacePath, markdownSelectionTarget?.workspaceKey],
  );
  const { fileService, fileWatcherService, mediaPreviewService } = useWorkspaceServices(
    sourceWorkspacePath,
    source?.workspaceRemoteSessionId,
    source?.workspaceIdentity,
  );
  const sourceFilePath = source?.path;
  const loadImageDownloadSource = useCallback(async () => {
    if (!sourceFilePath) throw new Error("Image source path is unavailable");
    // SVG text preview decodes as UTF-8; downloads must read the raw bytes from the same-source Host, preserving other encodings and the XML declaration.
    const original = await fileService.readMediaPreview({ path: sourceFilePath });
    return `data:${original.mediaType};base64,${original.dataBase64}`;
  }, [fileService, sourceFilePath]);
  const [filePreview, setFilePreview] = useState<FileTextSlice | null>(null);
  const [fileTooLarge, setFileTooLarge] = useState(false);
  const [loadingInitial, setLoadingInitial] = useState(false);
  const [loadingImagePreview, setLoadingImagePreview] = useState(false);
  const [imagePreview, setImagePreview] = useState<FileMediaPreview | null>(null);
  const [loadingMediaPreview, setLoadingMediaPreview] = useState(false);
  const [mediaPreviewUrl, setMediaPreviewUrl] = useState<string | null>(null);
  const [mediaPreviewId, setMediaPreviewId] = useState<string | null>(null);
  const mediaPreviewGenerationRef = useRef(0);
  const mediaRefreshAttemptedRef = useRef(false);
  const mediaRefreshInFlightRef = useRef(false);
  const mediaRefreshTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const mediaPlaybackRestoreRef = useRef<{
    currentTime: number;
    paused: boolean;
    volume: number;
    muted: boolean;
  } | null>(null);
  const [loadingPdfPreview, setLoadingPdfPreview] = useState(false);
  const [pdfViewerSource, setPdfViewerSource] = useState<PdfViewerSource | null>(null);
  const [officePreview, setOfficePreview] = useState<FileBinaryPreview | null>(null);
  const [loadingOfficePreview, setLoadingOfficePreview] = useState(false);
  const [loadingPptxPreview, setLoadingPptxPreview] = useState(false);
  const [pptxPreviewData, setPptxPreviewData] = useState<ArrayBuffer | null>(null);
  const [validatedPptxReferenceNavigationRequestId, setValidatedPptxReferenceNavigationRequestId] =
    useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [markdownViewMode, setMarkdownViewMode] = useState<"preview" | "code">("preview");
  const [svgViewMode, setSvgViewMode] = useState<"preview" | "code">("preview");
  const [wrapLongLinesOverride, setWrapLongLinesOverride] = useState<boolean | null>(null);
  const [breadcrumbMaskState, setBreadcrumbMaskState] = useState<BreadcrumbMaskState>("none");
  const breadcrumbScrollRef = useRef<HTMLDivElement | null>(null);
  const breadcrumbContentRef = useRef<HTMLDivElement | null>(null);
  const scrollContainerRef = useRef<HTMLDivElement | null>(null);
  const preservedScrollMetricsRef = useRef({
    scrollHeight: 0,
    scrollTop: 0,
  });
  const previousRenderHeavyContentRef = useRef(renderHeavyContent);
  const resolvedTheme = resolveTheme(theme);
  const codeTheme =
    resolvedTheme === "dark" ? codePreviewSettings.darkTheme : codePreviewSettings.lightTheme;
  const imageSource = useMemo(() => resolvePreviewPaneImageSource(source), [source]);
  const mediaSource = useMemo(() => resolvePreviewPaneMediaSource(source), [source]);
  const pdfSource = useMemo(() => resolvePreviewPanePdfSource(source), [source]);
  const officePreviewKind = useMemo(
    () => (source?.type === "file" ? getOfficeFilePreviewKind(source.path) : null),
    [source],
  );
  const pptxSource = useMemo(() => resolvePreviewPanePptxSource(source), [source]);
  const showDocumentHeaderDivider = shouldShowPreviewPaneHeaderDivider(source);
  const pptxSourcePath = pptxSource?.path ?? null;
  const pptxReferenceNavigation = pptxSource?.referenceNavigation ?? null;
  const { ready: pptxFileWatchReady, reloadGeneration: pptxReloadGeneration } = usePptxFileWatch({
    filePath: pptxSourcePath,
    fileWatcherService,
  });
  const diffFilePreviewSource = useMemo(
    () =>
      source?.type === "patch" || source?.type === "multi-file-diff"
        ? createDiffSourceFilePreviewSource(source, sourceWorkspacePath)
        : null,
    [source, sourceWorkspacePath],
  );
  const fileSource =
    (source?.type === "file" || source?.type === "code-review") &&
    !imageSource &&
    !pdfSource &&
    !officePreviewKind &&
    !pptxSource &&
    !mediaSource
      ? source
      : null;
  const codeCommentBucket = useMemo(
    () =>
      source?.type !== "code-review" && source?.path && sourceWorkspacePath
        ? {
            workspacePath: sourceWorkspacePath,
            workspaceIdentity: source.workspaceIdentity,
            sourcePath: source.path,
          }
        : null,
    [source, sourceWorkspacePath],
  );
  const codeComments = useCodeCommentPreviewStore((state) =>
    // code-review does not read the Composer comment store, but this selector must never return a fresh [] per evaluation,
    // or it would break useSyncExternalStore's stable snapshot contract and trigger infinite updates.
    codeCommentBucket ? state.getComments(codeCommentBucket) : EMPTY_CODE_COMMENT_PREVIEWS,
  );
  const addCodeCommentPreview = useCodeCommentPreviewStore((state) => state.addComment);
  const removeCodeCommentPreview = useCodeCommentPreviewStore((state) => state.removeComment);
  const breadcrumb = useMemo(
    () => (source ? buildCodeViewerBreadcrumb(source, sourceWorkspacePath) : null),
    [source, sourceWorkspacePath],
  );
  const canOpenDiffFilePreview = Boolean(diffFilePreviewSource && onOpenCodeViewer);
  const wrapLongLines = wrapLongLinesOverride ?? codePreviewSettings.wrapLongLines;
  const canCreateCodeComment = Boolean(
    source?.type !== "code-review" && source?.path && sourceWorkspacePath,
  );
  const displayOptions = useMemo(
    () =>
      getPreviewPaneDisplayOptions(source, {
        markdownViewMode,
        svgViewMode,
      }),
    [markdownViewMode, source, svgViewMode],
  );
  const { canToggleCodeWrap, canToggleMarkdownView, canToggleSvgView, hasMoreMenu } =
    displayOptions;
  const codeCommentLabels = useMemo(
    () => ({
      addComment: intl.formatMessage({ id: "codeViewer.comment.add" }),
      addCommentTooltip: intl.formatMessage({
        id: "codeViewer.comment.addTooltip",
      }),
      commentPlaceholder: intl.formatMessage({
        id: "codeViewer.comment.placeholder",
      }),
      submitComment: intl.formatMessage({ id: "codeViewer.comment.submit" }),
      cancelComment: intl.formatMessage({ id: "common.cancel" }),
      deleteComment: intl.formatMessage({ id: "codeViewer.comment.delete" }),
      commentLine: intl.formatMessage({ id: "codeViewer.comment.line" }),
      commentRange: intl.formatMessage({ id: "codeViewer.comment.range" }),
    }),
    [intl],
  );
  // The PDF / PPTX labels are shared with dwf's workflow-artifact tab (see that hook's comment):
  // both labels interfaces require every field, and writing two copies means a miss is not a type error but an untranslated line of copy.
  const pdfViewerLabels = usePdfViewerLabels();
  const pptxViewerLabels = usePptxViewerLabels();

  useEffect(() => {
    if (!source) {
      return;
    }

    setMarkdownViewMode(
      source.type !== "code-review" && (isMarkdownSource(source) || isMarkdownFilePath(source.path))
        ? "preview"
        : "code",
    );
    setSvgViewMode(
      source.type !== "code-review" && (isSvgSource(source) || isSvgFilePath(source.path))
        ? "preview"
        : "code",
    );
    setWrapLongLinesOverride(null);
  }, [source]);

  const handleSubmitCodeComment = useCallback(
    (params: { range: CodeCommentRange; selectedText: string; comment: string }) => {
      if (!source?.path || !sourceWorkspacePath) {
        return;
      }

      const normalizedComment = params.comment.trim();
      const commentId = nanoid();
      dispatchCodeCommentAddToChat({
        id: commentId,
        workspacePath: sourceWorkspacePath,
        workspaceIdentity: source.workspaceIdentity,
        sourcePath: source.path,
        sourceTitle: source.title,
        startLine: params.range.startLine,
        endLine: params.range.endLine,
        selectedText: params.selectedText,
        comment: normalizedComment,
        contextLabel: intl.formatMessage({
          id: "codeViewer.comment.contextLabel",
        }),
        commentLabel: intl.formatMessage({
          id: "codeViewer.comment.commentLabel",
        }),
      });
      if (
        isCodeCommentMarkedRemoved({
          id: commentId,
          workspacePath: sourceWorkspacePath,
          workspaceIdentity: source.workspaceIdentity,
        })
      ) {
        return;
      }
      addCodeCommentPreview({
        workspacePath: sourceWorkspacePath,
        workspaceIdentity: source.workspaceIdentity,
        sourcePath: source.path,
        comment: {
          id: commentId,
          sourcePath: source.path,
          sourceTitle: source.title,
          startLine: params.range.startLine,
          endLine: params.range.endLine,
          selectedText: params.selectedText,
          comment: normalizedComment,
        },
      });
    },
    [addCodeCommentPreview, intl, source, sourceWorkspacePath],
  );

  const handleDeleteCodeComment = useCallback(
    (commentId: string) => {
      if (!source?.path || !sourceWorkspacePath) {
        return;
      }
      removeCodeCommentPreview({
        workspacePath: sourceWorkspacePath,
        workspaceIdentity: source.workspaceIdentity,
        sourcePath: source.path,
        id: commentId,
      });
      dispatchCodeCommentRemoveFromChat({
        id: commentId,
        workspacePath: sourceWorkspacePath,
        workspaceIdentity: source.workspaceIdentity,
      });
    },
    [removeCodeCommentPreview, source, sourceWorkspacePath],
  );

  const rememberScrollMetrics = useCallback(() => {
    const metrics = readPreviewPaneScrollMetrics(scrollContainerRef.current);
    if (!metrics) {
      return;
    }

    preservedScrollMetricsRef.current = metrics;
  }, []);

  useLayoutEffect(() => {
    const viewport = breadcrumbScrollRef.current;
    if (!viewport) {
      return;
    }

    // Interaction note: on first open of a long path, what the user cares about most is the trailing filename.
    // Here, after breadcrumb content changes, only the initial scroll goes to the far right; later manual scrolling is not forced back.
    const frameId = requestAnimationFrame(() => {
      viewport.scrollLeft = Math.max(0, viewport.scrollWidth - viewport.clientWidth);
    });

    return () => {
      cancelAnimationFrame(frameId);
    };
  }, [breadcrumb, headerContainer]);

  useLayoutEffect(() => {
    const viewport = breadcrumbScrollRef.current;
    const content = breadcrumbContentRef.current;
    if (!viewport || !content) {
      setBreadcrumbMaskState("none");
      return;
    }

    const updateMaskState = () => {
      const maxScrollLeft = viewport.scrollWidth - viewport.clientWidth;
      if (maxScrollLeft <= 1) {
        setBreadcrumbMaskState("none");
        return;
      }

      const hasHiddenLeft = viewport.scrollLeft > 1;
      const hasHiddenRight = viewport.scrollLeft < maxScrollLeft - 1;
      setBreadcrumbMaskState(
        hasHiddenLeft && hasHiddenRight
          ? "both"
          : hasHiddenLeft
            ? "left"
            : hasHiddenRight
              ? "right"
              : "none",
      );
    };

    // RAF-based debounce to coalesce resize events
    let rafId: number | null = null;
    let latestCallback = updateMaskState;
    const debouncedUpdate = () => {
      if (rafId !== null) return;
      rafId = requestAnimationFrame(() => {
        rafId = null;
        latestCallback();
      });
    };

    updateMaskState();
    viewport.addEventListener("scroll", updateMaskState, { passive: true });

    if (typeof ResizeObserver === "undefined") {
      window.addEventListener("resize", debouncedUpdate);
      return () => {
        viewport.removeEventListener("scroll", updateMaskState);
        window.removeEventListener("resize", debouncedUpdate);
        if (rafId !== null) cancelAnimationFrame(rafId);
      };
    }

    const resizeObserver = new ResizeObserver(() => {
      latestCallback = updateMaskState;
      debouncedUpdate();
    });
    resizeObserver.observe(viewport);
    resizeObserver.observe(content);
    window.addEventListener("resize", debouncedUpdate);

    return () => {
      viewport.removeEventListener("scroll", updateMaskState);
      resizeObserver.disconnect();
      window.removeEventListener("resize", debouncedUpdate);
      if (rafId !== null) cancelAnimationFrame(rafId);
    };
  }, [breadcrumb, headerContainer]);

  useEffect(() => {
    let disposed = false;

    preservedScrollMetricsRef.current = {
      scrollHeight: 0,
      scrollTop: 0,
    };
    setFilePreview(null);
    setFileTooLarge(false);
    setError(null);
    setLoadingInitial(Boolean(fileSource));
    if (scrollContainerRef.current) {
      scrollContainerRef.current.scrollTop = 0;
    }

    if (!fileSource) {
      return () => {
        disposed = true;
      };
    }

    // Decoding and rendering transport chunks directly as multiple documents would garble text mid-UTF-8-character
    // and reset line numbers to 1 per chunk. Text preview now reads only the service's full allowed cap;
    // when a non-binary result returns truncated, the partial text is dropped with a file-too-large hint - chunks are no longer spliced.
    void fileService
      .readTextFile({
        path: fileSource.path,
        offset: 0,
        length: FILE_VIEWER_MAX_TEXT_BYTES,
      })
      .then((result) => {
        if (disposed) {
          return;
        }

        const nextFileState = resolvePreviewPaneTextFileResult(result);
        setFilePreview(nextFileState.filePreview);
        setFileTooLarge(nextFileState.fileTooLarge);
      })
      .catch((readError: unknown) => {
        if (disposed) {
          return;
        }

        logger.error(`[PreviewPane] Failed to read the file path=${fileSource.path}:`, readError);
        setError(
          isPreviewPaneMissingFileError(readError)
            ? intl.formatMessage({ id: "codeViewer.fileMissing" })
            : readError instanceof Error
              ? readError.message
              : String(readError),
        );
      })
      .finally(() => {
        if (!disposed) {
          setLoadingInitial(false);
        }
      });

    return () => {
      disposed = true;
    };
  }, [fileService, fileSource, intl]);

  useEffect(() => {
    let disposed = false;

    if (!imageSource) {
      setImagePreview(null);
      setLoadingImagePreview(false);
      return () => {
        disposed = true;
      };
    }

    setLoadingImagePreview(true);
    setImagePreview(null);
    setError(null);

    void fileService
      .readMediaPreview({ path: imageSource.path })
      .then((result) => {
        if (disposed) {
          return;
        }

        setImagePreview(result);
      })
      .catch((previewError: unknown) => {
        if (disposed) {
          return;
        }

        logger.error(`[PreviewPane] Failed to read the image preview path=${imageSource.path}:`, previewError);
        setError(
          isPreviewPaneMissingFileError(previewError)
            ? intl.formatMessage({ id: "codeViewer.fileMissing" })
            : previewError instanceof Error
              ? previewError.message
              : String(previewError),
        );
      })
      .finally(() => {
        if (!disposed) {
          setLoadingImagePreview(false);
        }
      });

    return () => {
      disposed = true;
    };
  }, [fileService, imageSource, intl]);

  useEffect(() => {
    let disposed = false;
    let objectUrl: string | null = null;
    let preparedPreviewId: string | null = null;
    const generation = ++mediaPreviewGenerationRef.current;

    if (!mediaSource) {
      setLoadingMediaPreview(false);
      setMediaPreviewUrl(null);
      setMediaPreviewId(null);
      mediaRefreshAttemptedRef.current = false;
      if (mediaRefreshTimerRef.current) clearTimeout(mediaRefreshTimerRef.current);
      mediaRefreshTimerRef.current = null;
      mediaPlaybackRestoreRef.current = null;
      return () => {
        disposed = true;
      };
    }

    setLoadingMediaPreview(true);
    setMediaPreviewUrl(null);
    setMediaPreviewId(null);
    setError(null);
    mediaRefreshAttemptedRef.current = false;
    mediaRefreshInFlightRef.current = false;
    if (mediaRefreshTimerRef.current) clearTimeout(mediaRefreshTimerRef.current);
    mediaRefreshTimerRef.current = null;
    mediaPlaybackRestoreRef.current = null;
    if (!mediaPreviewService) {
      setLoadingMediaPreview(false);
      setError(intl.formatMessage({ id: "codeViewer.mediaUnavailable" }));
      return () => {
        disposed = true;
      };
    }

    void mediaPreviewService
      .prepare({
        path: mediaSource.path,
        expectedKind: mediaSource.kind,
      })
      .then((preview) => {
        const previewId = "previewId" in preview ? preview.previewId : null;
        if (previewId) preparedPreviewId = previewId;
        if (disposed || generation !== mediaPreviewGenerationRef.current) {
          if (previewId && mediaPreviewService?.release) {
            void mediaPreviewService.release({ previewId }).catch(() => undefined);
          }
          return;
        }
        if ("url" in preview) {
          if (previewId) setMediaPreviewId(previewId);
          setMediaPreviewUrl(preview.url);
        } else {
          objectUrl = URL.createObjectURL(
            new Blob([decodeBase64ToArrayBuffer(preview.dataBase64)], {
              type: preview.mediaType,
            }),
          );
          setMediaPreviewUrl(objectUrl);
        }
      })
      .catch((previewError: unknown) => {
        if (disposed || generation !== mediaPreviewGenerationRef.current) return;
        logger.error("[PreviewPane] Failed to read the media preview", {
          path: mediaSource.path,
          error: previewError instanceof Error ? previewError.message : String(previewError),
        });
        setError(
          isPreviewPaneMissingFileError(previewError)
            ? intl.formatMessage({ id: "codeViewer.fileMissing" })
            : previewError instanceof Error
              ? previewError.message
              : String(previewError),
        );
      })
      .finally(() => {
        if (!disposed && generation === mediaPreviewGenerationRef.current) {
          setLoadingMediaPreview(false);
        }
      });

    return () => {
      disposed = true;
      if (objectUrl) URL.revokeObjectURL(objectUrl);
      if (mediaRefreshTimerRef.current) clearTimeout(mediaRefreshTimerRef.current);
      mediaRefreshTimerRef.current = null;
      if (preparedPreviewId && mediaPreviewService?.release) {
        void mediaPreviewService.release({ previewId: preparedPreviewId }).catch(() => undefined);
      }
    };
  }, [intl, mediaPreviewService, mediaSource]);

  const handleMediaError = useCallback(
    (event: SyntheticEvent<HTMLMediaElement>) => {
      const mediaElement = event.currentTarget;
      const refreshPlaybackUrl = mediaPreviewService?.refreshPlaybackUrl;
      if (!mediaPreviewId || !refreshPlaybackUrl) {
        setError(
          intl.formatMessage({
            id: resolveMediaPlaybackErrorMessageId(mediaElement.error?.code),
          }),
        );
        return;
      }
      if (mediaRefreshAttemptedRef.current || mediaRefreshInFlightRef.current) {
        setError(intl.formatMessage({ id: "codeViewer.mediaLoadFailed" }));
        return;
      }

      mediaRefreshAttemptedRef.current = true;
      const generation = mediaPreviewGenerationRef.current;
      mediaPlaybackRestoreRef.current = {
        currentTime: Number.isFinite(mediaElement.currentTime) ? mediaElement.currentTime : 0,
        paused: mediaElement.paused,
        volume: mediaElement.volume,
        muted: mediaElement.muted,
      };
      setError(null);
      mediaRefreshTimerRef.current = setTimeout(() => {
        mediaRefreshTimerRef.current = null;
        if (generation !== mediaPreviewGenerationRef.current) return;
        mediaRefreshInFlightRef.current = true;
        void refreshPlaybackUrl({ previewId: mediaPreviewId })
          .then(({ url }) => {
            if (generation === mediaPreviewGenerationRef.current) setMediaPreviewUrl(url);
          })
          .catch(() => {
            if (generation === mediaPreviewGenerationRef.current) {
              setError(intl.formatMessage({ id: "codeViewer.mediaLoadFailed" }));
            }
          })
          .finally(() => {
            mediaRefreshInFlightRef.current = false;
          });
      }, 500);
    },
    [intl, mediaPreviewId, mediaPreviewService],
  );

  const handleMediaLoadedMetadata = useCallback((event: SyntheticEvent<HTMLMediaElement>) => {
    const restore = mediaPlaybackRestoreRef.current;
    if (!restore) return;
    const mediaElement = event.currentTarget;
    mediaElement.volume = restore.volume;
    mediaElement.muted = restore.muted;
    try {
      mediaElement.currentTime = restore.currentTime;
    } catch {
      // When media metadata is not fully ready, the browser continues handling it later and the player load is not blocked.
    }
    if (!restore.paused) void mediaElement.play().catch(() => undefined);
    mediaPlaybackRestoreRef.current = null;
  }, []);

  useEffect(() => {
    let disposed = false;

    if (!pdfSource) {
      setPdfViewerSource(null);
      setLoadingPdfPreview(false);
      return () => {
        disposed = true;
      };
    }

    setLoadingPdfPreview(true);
    setPdfViewerSource(null);
    setError(null);

    const path = pdfSource.path;
    const readWholeFile = async (totalBytes: number): Promise<Uint8Array | null> => {
      const chunks: Uint8Array[] = [];
      let offset = 0;
      while (offset < totalBytes) {
        const chunk = await fileService.readFileRange({
          path,
          offset,
          length: PDF_RANGE_CHUNK_BYTES,
        });
        if (disposed) {
          return null;
        }
        if (chunk.length === 0) {
          // When the file is truncated during reading, return what was read and let pdf.js judge completeness, avoiding an infinite loop
          break;
        }
        chunks.push(chunk);
        offset += chunk.length;
      }
      const data = new Uint8Array(offset);
      let position = 0;
      for (const chunk of chunks) {
        data.set(chunk, position);
        position += chunk.length;
      }
      return data;
    };

    void (async () => {
      const fileStat = await fileService.stat({ path });
      if (disposed) {
        return;
      }

      if (typeof fileStat.size !== "number") {
        // Version-skew fallback: an old remote's stat returns no size and certainly has no readFileRange,
        // so fall back to the old whole-file base64 channel (keeping its 8MB cap, with overage going through catch error copy).
        const preview = await fileService.readMediaPreview({ path });
        if (disposed) {
          return;
        }
        setPdfViewerSource(`data:application/pdf;base64,${preview.dataBase64}`);
        return;
      }

      if (fileStat.size <= PDF_FULL_READ_MAX_BYTES) {
        const data = await readWholeFile(fileStat.size);
        if (!disposed && data) {
          setPdfViewerSource(data);
        }
        return;
      }

      const totalBytes = fileStat.size;
      setPdfViewerSource({
        totalBytes,
        requestRange: (offset, length) => fileService.readFileRange({ path, offset, length }),
      });
    })()
      .catch((previewError: unknown) => {
        if (disposed) {
          return;
        }

        logger.error(`[PreviewPane] Failed to read the PDF preview path=${path}:`, previewError);
        setError(
          isPreviewPaneMissingFileError(previewError)
            ? intl.formatMessage({ id: "codeViewer.fileMissing" })
            : previewError instanceof Error
              ? previewError.message
              : String(previewError),
        );
      })
      .finally(() => {
        if (!disposed) {
          setLoadingPdfPreview(false);
        }
      });

    return () => {
      disposed = true;
    };
  }, [fileService, pdfSource, intl]);

  useEffect(() => {
    let disposed = false;

    if (!officePreviewKind || source?.type !== "file") {
      setOfficePreview(null);
      setLoadingOfficePreview(false);
      return () => {
        disposed = true;
      };
    }

    setLoadingOfficePreview(true);
    setOfficePreview(null);
    setError(null);

    void fileService
      .readBinaryPreview({ path: source.path })
      .then((result) => {
        if (!disposed) {
          setOfficePreview(result);
        }
      })
      .catch((previewError: unknown) => {
        if (disposed) {
          return;
        }

        logger.error("[PreviewPane] Failed to read the Office file preview", {
          path: source.path,
          error: previewError instanceof Error ? previewError.message : String(previewError),
        });
        setError(
          isPreviewPaneMissingFileError(previewError)
            ? intl.formatMessage({ id: "codeViewer.fileMissing" })
            : isPreviewPaneFileTooLargeError(previewError)
              ? intl.formatMessage({ id: "codeViewer.officeTooLarge" })
              : previewError instanceof Error
                ? previewError.message
                : String(previewError),
        );
      })
      .finally(() => {
        if (!disposed) {
          setLoadingOfficePreview(false);
        }
      });

    return () => {
      disposed = true;
    };
  }, [fileService, intl, officePreviewKind, source]);

  useEffect(() => {
    const navigation = pptxReferenceNavigation;
    if (!navigation || !pptxSourcePath) {
      setValidatedPptxReferenceNavigationRequestId(null);
      return;
    }
    let disposed = false;
    setValidatedPptxReferenceNavigationRequestId(null);
    void fileService
      .stat({ path: pptxSourcePath })
      .then(() => {
        if (!disposed) {
          setValidatedPptxReferenceNavigationRequestId(navigation.requestId);
        }
      })
      .catch((navigationError: unknown) => {
        if (!disposed && shouldToastPptxReferenceFileMissing(pptxSource, navigationError)) {
          toast(
            intl.formatMessage({
              id: "chat.pptxElements.previewFileMissing",
            }),
          );
        }
      });
    return () => {
      disposed = true;
    };
  }, [fileService, intl, pptxReferenceNavigation, pptxSource, pptxSourcePath]);

  useEffect(() => {
    let disposed = false;

    if (!pptxSourcePath) {
      setPptxPreviewData(null);
      setLoadingPptxPreview(false);
      return () => {
        disposed = true;
      };
    }

    if (!pptxFileWatchReady) {
      setPptxPreviewData(null);
      setLoadingPptxPreview(true);
      setError(null);
      return () => {
        disposed = true;
      };
    }

    setLoadingPptxPreview(true);
    setPptxPreviewData(null);
    setError(null);

    const path = pptxSourcePath;
    void (async () => {
      const fileStat = await fileService.stat({ path });
      if (disposed) {
        return;
      }

      if (typeof fileStat.size !== "number") {
        // Compatibility with old remotes: an old Host has no size/range capability, so only the existing 8MB base64 channel works.
        const preview = await fileService.readMediaPreview({ path });
        if (!disposed) {
          setPptxPreviewData(decodeBase64ToArrayBuffer(preview.dataBase64));
        }
        return;
      }

      if (isPptxPreviewFileTooLarge(fileStat.size)) {
        setError(intl.formatMessage({ id: "codeViewer.pptx.fileTooLarge" }));
        return;
      }

      const data = await readPptxPreviewData({
        fileSize: fileStat.size,
        readRange: (offset, length) => fileService.readFileRange({ path, offset, length }),
        isDisposed: () => disposed,
      });
      if (disposed || !data) {
        return;
      }

      // The file may be replaced with a different-sized version mid-segmented-read; a second stat stops the old version's
      // prefix from being parsed as a complete PPTX. Same-size content replacement still needs a Host-provided fingerprint to detect; the existing protocol is not extended for now.
      const currentFileStat = await fileService.stat({ path });
      if (disposed) {
        return;
      }
      assertPptxPreviewDataComplete({
        expectedBytes: fileStat.size,
        actualBytes: data.byteLength,
        observedFileSize: currentFileStat.size,
      });

      setPptxPreviewData(data);
    })()
      .catch((previewError: unknown) => {
        if (disposed) {
          return;
        }

        if (isPptxPreviewIncompleteFileError(previewError)) {
          logger.warn("[PreviewPane] The PPTX file was read incompletely, parsing of the partial data was blocked", {
            path,
            expectedBytes: previewError.expectedBytes,
            actualBytes: previewError.actualBytes,
            observedFileSize: previewError.observedFileSize,
          });
        } else {
          logger.error(`[PreviewPane] Failed to read the PPTX preview path=${path}:`, previewError);
        }
        // The old Host's 8MB base64 channel splices the absolute path into the English over-limit error; showing it verbatim would both mislead
        // the user and leak the remote directory. Here the real 8MB compatibility boundary is kept, and other errors show only the filename.
        setError(
          resolvePptxPreviewReadErrorMessage(previewError, {
            sourcePath: path,
            fileMissingMessage: intl.formatMessage({ id: "codeViewer.fileMissing" }),
            legacyFileTooLargeMessage: intl.formatMessage({
              id: "codeViewer.pptx.legacyFileTooLarge",
            }),
            incompleteFileMessage: intl.formatMessage({ id: "codeViewer.pptx.incomplete" }),
          }),
        );
      })
      .finally(() => {
        if (!disposed) {
          setLoadingPptxPreview(false);
        }
      });

    return () => {
      disposed = true;
    };
  }, [fileService, intl, pptxFileWatchReady, pptxReloadGeneration, pptxSourcePath]);

  const handlePreviewContentScroll = useCallback(() => {
    rememberScrollMetrics();
  }, [rememberScrollMetrics]);

  useLayoutEffect(() => {
    if (!renderHeavyContent) {
      return;
    }

    if (!previousRenderHeavyContentRef.current) {
      return;
    }

    rememberScrollMetrics();
  }, [filePreview, rememberScrollMetrics, renderHeavyContent, source]);

  useLayoutEffect(() => {
    const wasRenderingHeavyContent = previousRenderHeavyContentRef.current;
    previousRenderHeavyContentRef.current = renderHeavyContent;

    if (!renderHeavyContent) {
      return;
    }

    if (wasRenderingHeavyContent) {
      return;
    }

    const container = scrollContainerRef.current;
    const preservedScrollTop = preservedScrollMetricsRef.current.scrollTop;
    if (!container || preservedScrollTop <= 0) {
      return;
    }

    const frameId = requestAnimationFrame(() => {
      container.scrollTop = Math.min(
        preservedScrollTop,
        Math.max(0, container.scrollHeight - container.clientHeight),
      );
    });

    return () => {
      cancelAnimationFrame(frameId);
    };
  }, [renderHeavyContent, source]);

  if (!source) {
    return null;
  }

  const handleOpenDiffFilePreview = () => {
    if (!diffFilePreviewSource) {
      return;
    }

    onOpenCodeViewer?.(diffFilePreviewSource);
  };

  const deferredBodyStyle: CSSProperties | undefined =
    !renderHeavyContent && preservedScrollMetricsRef.current.scrollHeight > 0
      ? {
          height: `${preservedScrollMetricsRef.current.scrollHeight}px`,
        }
      : undefined;

  const viewMenuItems = hasMoreMenu ? (
    <>
      {canToggleMarkdownView ? (
        <>
          <DropdownMenuLabel>
            {intl.formatMessage({ id: "codeViewer.markdownMode" })}
          </DropdownMenuLabel>
          <DropdownMenuRadioGroup
            value={markdownViewMode}
            onValueChange={(value) => {
              setMarkdownViewMode(value as "preview" | "code");
            }}
          >
            <DropdownMenuRadioItem value="preview">
              <EyeIcon className="size-4" />
              {intl.formatMessage({
                id: "codeViewer.markdownPreview",
              })}
            </DropdownMenuRadioItem>
            <DropdownMenuRadioItem value="code">
              <FileCode2Icon className="size-4" />
              {intl.formatMessage({
                id: "codeViewer.markdownSource",
              })}
            </DropdownMenuRadioItem>
          </DropdownMenuRadioGroup>
        </>
      ) : null}
      {canToggleSvgView ? (
        <>
          {canToggleMarkdownView ? <DropdownMenuSeparator /> : null}
          <DropdownMenuLabel>{intl.formatMessage({ id: "codeViewer.svgMode" })}</DropdownMenuLabel>
          <DropdownMenuRadioGroup
            value={svgViewMode}
            onValueChange={(value) => {
              setSvgViewMode(value as "preview" | "code");
            }}
          >
            <DropdownMenuRadioItem value="preview">
              <EyeIcon className="size-4" />
              {intl.formatMessage({ id: "codeViewer.svgPreview" })}
            </DropdownMenuRadioItem>
            <DropdownMenuRadioItem value="code">
              <FileCode2Icon className="size-4" />
              {intl.formatMessage({ id: "codeViewer.svgSource" })}
            </DropdownMenuRadioItem>
          </DropdownMenuRadioGroup>
        </>
      ) : null}
      {canToggleCodeWrap ? (
        <>
          {canToggleMarkdownView || canToggleSvgView ? <DropdownMenuSeparator /> : null}
          <DropdownMenuCheckboxItem
            checked={wrapLongLines}
            onCheckedChange={(checked) => {
              setWrapLongLinesOverride(Boolean(checked));
            }}
          >
            <FileCode2Icon className="size-4" />
            {intl.formatMessage({ id: "codeViewer.wrapLines" })}
          </DropdownMenuCheckboxItem>
        </>
      ) : null}
    </>
  ) : null;

  const header = (
    <div
      className={cn(
        "flex h-10 min-w-0 shrink-0 items-center gap-2",
        !headerContainer && "bg-surface/30",
        !headerContainer && showDocumentHeaderDivider && "border-b border-border",
      )}
    >
      <div
        ref={breadcrumbScrollRef}
        className={cn(
          "min-w-0 flex-1 overflow-x-auto !scrollbar-hide",
          BREADCRUMB_MASK_CLASS_BY_STATE[breadcrumbMaskState],
        )}
      >
        <div
          ref={breadcrumbContentRef}
          className="flex min-w-max items-center px-3 gap-0.5 text-ui-base text-foreground-subtle"
        >
          {breadcrumb?.rootLabel ? (
            <span className="shrink-0 text-foreground-subtle">{breadcrumb.rootLabel}</span>
          ) : null}
          {breadcrumb?.rootLabel ? (
            <ChevronRightIcon className="size-3.5 shrink-0 text-foreground-subtlest" />
          ) : null}
          {breadcrumb?.parentSegments.map((segment, index) => (
            <Fragment key={`${segment}-${index}`}>
              <span className="shrink-0">{segment}</span>
              <ChevronRightIcon className="size-3.5 shrink-0 text-foreground-subtlest" />
            </Fragment>
          ))}

          <span className="inline-flex min-w-0 items-center gap-1 text-foreground">
            {breadcrumb?.fileIconSrc ? (
              <FileDisplayIcon src={breadcrumb.fileIconSrc} size={14} className="shrink-0" />
            ) : null}
            <span className="truncate">{breadcrumb?.fileLabel ?? source.title}</span>
          </span>
        </div>
      </div>

      <div className="flex shrink-0 pr-1.5 items-center gap-2">
        {canOpenDiffFilePreview ? (
          <Button
            type="button"
            size="default"
            variant="ghost"
            className="shrink-0 rounded-lg text-foreground-subtle hover:text-foreground"
            data-diff-source-preview-trigger
            onClick={handleOpenDiffFilePreview}
            title={intl.formatMessage({
              id: "codeViewer.openSourcePreview",
            })}
            aria-label={intl.formatMessage({
              id: "codeViewer.openSourcePreview",
            })}
          >
            <FileCode2Icon className="size-3.5" data-icon="inline-start" />
            <span>
              {intl.formatMessage({
                id: "codeViewer.openSourcePreview",
              })}
            </span>
          </Button>
        ) : null}
        {/* Content without a path has no file actions; keep the only view entry. Files with a path are all gathered into the Open dropdown. */}
        {!source.path && viewMenuItems ? (
          <DropdownMenu>
            <DropdownMenuTrigger asChild>
              <Button
                type="button"
                size="icon-md"
                variant="ghost"
                className="shrink-0 text-foreground-subtle hover:text-foreground"
                aria-label={intl.formatMessage({ id: "common.more" })}
                title={intl.formatMessage({ id: "common.more" })}
              >
                <Ellipsis className="size-3.5" />
              </Button>
            </DropdownMenuTrigger>
            <DropdownMenuContent align="end" className="w-64 max-w-[calc(100vw-1rem)]">
              {viewMenuItems}
            </DropdownMenuContent>
          </DropdownMenu>
        ) : null}
        {source.path && (
          <OpenSplitButton
            openDefaultOnPrimary
            viewMenuItems={viewMenuItems}
            target={{
              type: "file",
              path: source.path,
              title: source.title,
              label: getPathLeaf(source.path),
              // The file menu keeps the workspace the preview already resolved, avoiding losing the source when only the outer workspacePath is passed.
              previewSource: { ...source, workspacePath: sourceWorkspacePath },
            }}
            onOpenCodeViewer={onOpenCodeViewer}
          />
        )}
      </div>
    </div>
  );

  return (
    <aside
      data-testid={TID_PREVIEW_PANE}
      className="flex h-full flex-col overflow-hidden bg-background"
    >
      {headerContainer ? createPortal(header, headerContainer) : header}
      <div className="min-h-0 flex-1">
        {renderHeavyContent ? (
          <PreviewPaneContent
            source={pptxSource ?? imageSource ?? pdfSource ?? mediaSource ?? source}
            filePreview={filePreview}
            fileTooLarge={fileTooLarge}
            loadingInitial={loadingInitial}
            loadingImagePreview={loadingImagePreview}
            imagePreview={imagePreview}
            imageFileReference={imageFileReference}
            loadImageDownloadSource={sourceFilePath ? loadImageDownloadSource : undefined}
            mediaSource={mediaSource}
            loadingMediaPreview={loadingMediaPreview}
            mediaPreviewUrl={mediaPreviewUrl}
            onMediaError={handleMediaError}
            onMediaLoadedMetadata={handleMediaLoadedMetadata}
            loadingPdfPreview={loadingPdfPreview}
            pdfViewerSource={pdfViewerSource}
            pdfViewerLabels={pdfViewerLabels}
            loadingOfficePreview={loadingOfficePreview}
            officePreview={officePreview}
            officePreviewKind={officePreviewKind}
            loadingPptxPreview={loadingPptxPreview}
            pptxPreviewData={pptxPreviewData}
            pptxViewerLabels={pptxViewerLabels}
            pptxReferenceSource={
              pptxSource && sourceWorkspacePath
                ? {
                    workspacePath: sourceWorkspacePath,
                    ...(pptxSource.workspaceIdentity
                      ? { workspaceIdentity: pptxSource.workspaceIdentity }
                      : {}),
                    ...(pptxSource.workspaceRemoteSessionId
                      ? { remoteSessionId: pptxSource.workspaceRemoteSessionId }
                      : {}),
                    sourcePath: pptxSource.path,
                    sourceTitle: pptxSource.title,
                  }
                : null
            }
            pptxReferenceNavigation={pptxReferenceNavigation}
            pptxReferenceNavigationReady={
              pptxReferenceNavigation !== null &&
              validatedPptxReferenceNavigationRequestId === pptxReferenceNavigation.requestId
            }
            error={error}
            codePreviewSettings={codePreviewSettings}
            codeTheme={codeTheme}
            resolvedTheme={resolvedTheme}
            theme={theme}
            workspacePath={sourceWorkspacePath}
            onOpenBrowserUrl={onOpenBrowserUrl}
            markdownSelectionTarget={
              markdownSelectionTarget &&
              (source.workspaceIdentity?.trim() || sourceWorkspacePath) ===
                markdownSelectionTarget.workspaceKey
                ? markdownSelectionTarget
                : undefined
            }
            markdownViewMode={markdownViewMode}
            svgViewMode={svgViewMode}
            wrapLongLines={wrapLongLines}
            codeComments={codeComments}
            enableCodeLineSelection={canCreateCodeComment}
            enableCodeGutterUtility={canCreateCodeComment}
            codeCommentLabels={codeCommentLabels}
            onSubmitCodeComment={handleSubmitCodeComment}
            onDeleteCodeComment={handleDeleteCodeComment}
            // PreviewPane's outer layer is only a flex shell; real scrolling happens in the concrete content component's overflow container.
            // That container's position must be saved before collapsing the side panel unmounts the heavy content.
            onScroll={handlePreviewContentScroll}
            scrollContainerRef={scrollContainerRef}
            appliedFocusRequestId={appliedFocusRequestId}
            onFocusRequestApplied={onFocusRequestApplied}
          />
        ) : (
          <PreviewPaneDeferredHeavyContent style={deferredBodyStyle} />
        )}
      </div>
    </aside>
  );
}
