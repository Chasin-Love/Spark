import type { MarkdownSelectionTarget } from "@/lib/conversationSelectionReference.js";
/* eslint-disable max-lines -- PreviewPane content routing carries text, image, media, Office, PDF and PPTX rendering at the same time. */
import type { BundledTheme } from "shiki";
import { useMemo, type Ref, type SyntheticEvent, type UIEventHandler } from "react";
import type { FileBinaryPreview, FileMediaPreview, FileTextSlice } from "@spark/shared";
import { inferCodeLanguage } from "@/lib/codeViewer.js";
import type { CodeViewerSource } from "@/lib/codeViewer.js";
import { useSparkIntl } from "@/i18n/IntlProvider.js";
import type { CodePreviewSettings } from "@/store/index.js";
import type { CodeCommentLabels } from "@/components/ui/code-viewer.js";
import { MarkdownPreviewContent } from "@/previewPaneMarkdownContent.js";
import { CodeContent } from "@/previewPaneCodeContent.js";
import { ImagePreviewContent, SvgPreviewContent } from "@/previewPaneImageContent.js";
import type { WorkspaceFileDragPayload } from "@/lib/workspaceFileDrag.js";
import { PreviewPaneMediaContent } from "@/previewPaneMediaContent.js";
import { PdfPreviewContent } from "@/previewPanePdfContent.js";
import { PptxPreviewContent } from "@/previewPanePptxContent.js";
import { PatchFallbackContent } from "@/previewPanePatchFallbackContent.js";
import { DiffViewer } from "@/components/ui/diff-viewer.js";
import type { PdfViewerLabels, PdfViewerSource } from "@/components/ui/pdf-viewer.js";
import type { PptxPreviewViewerLabels } from "@/components/ui/pptx-preview-viewer.js";
import type { CodeCommentPreview, CodeCommentRange } from "@/lib/codeCommentContext.js";
import type { Theme } from "@/useTheme.js";
import type { OfficeFilePreviewKind } from "@/lib/officeFilePreview.js";
import { PreviewPaneOfficeContent } from "@/previewPaneOfficeContent.js";
import type { PptxElementReferenceSource } from "@/lib/pptxElementReference.js";
import type { MediaCodeViewerSource, PptxReferencePreviewNavigation } from "@/lib/codeViewer.js";
import { resolveCodeReviewContentProjection } from "@/previewPaneCodeReview.js";

interface PreviewPaneContentProps {
  source: CodeViewerSource;
  filePreview: FileTextSlice | null;
  fileTooLarge: boolean;
  loadingInitial: boolean;
  loadingImagePreview: boolean;
  imagePreview: FileMediaPreview | null;
  imageFileReference?: WorkspaceFileDragPayload;
  loadImageDownloadSource?: () => Promise<string>;
  mediaSource: MediaCodeViewerSource | null;
  loadingMediaPreview: boolean;
  mediaPreviewUrl: string | null;
  onMediaError: (event: SyntheticEvent<HTMLMediaElement>) => void;
  onMediaLoadedMetadata: (event: SyntheticEvent<HTMLMediaElement>) => void;
  loadingPdfPreview: boolean;
  pdfViewerSource: PdfViewerSource | null;
  pdfViewerLabels: PdfViewerLabels;
  loadingOfficePreview: boolean;
  officePreview: FileBinaryPreview | null;
  officePreviewKind: OfficeFilePreviewKind | null;
  loadingPptxPreview: boolean;
  pptxPreviewData: ArrayBuffer | null;
  pptxViewerLabels: PptxPreviewViewerLabels;
  pptxReferenceSource: PptxElementReferenceSource | null;
  pptxReferenceNavigation: PptxReferencePreviewNavigation | null;
  pptxReferenceNavigationReady: boolean;
  error: string | null;
  codePreviewSettings: CodePreviewSettings;
  codeTheme: BundledTheme;
  resolvedTheme: "light" | "dark";
  /** App theme (store coupling stripped): passed through to the markdown/mermaid preview, defaulting to "system" when absent. */
  theme?: Theme;
  workspacePath?: string;
  onOpenBrowserUrl?: (url: string) => void;
  markdownSelectionTarget?: MarkdownSelectionTarget;
  markdownViewMode: "preview" | "code";
  svgViewMode: "preview" | "code";
  wrapLongLines: boolean;
  codeComments: readonly CodeCommentPreview[];
  enableCodeLineSelection?: boolean;
  enableCodeGutterUtility?: boolean;
  codeCommentLabels: CodeCommentLabels;
  onSubmitCodeComment?: (params: {
    range: CodeCommentRange;
    selectedText: string;
    comment: string;
  }) => void;
  onDeleteCodeComment?: (commentId: string) => void;
  onScroll?: UIEventHandler<HTMLDivElement>;
  scrollContainerRef?: Ref<HTMLDivElement>;
  appliedFocusRequestId?: string;
  onFocusRequestApplied?: (requestId: string) => void;
}

function isSvgPath(path?: string): boolean {
  return path?.toLowerCase().endsWith(".svg") ?? false;
}

export function getPreviewPaneErrorTextClass(
  error: string | null,
  fileMissingMessage: string,
): "text-destructive" | "text-foreground-subtlest" {
  return error === fileMissingMessage ? "text-foreground-subtlest" : "text-destructive";
}

/**
 * File-link line-number ranges → line-number ranges for CodeViewer positioning and highlighting. Clamped by the file's line count: an end line past the end is clamped to the last line;
 * a range whose start line is past the line count is dropped; when all are dropped it returns null, and the preview shows from the beginning as before without an error
 * (docs/ui/preview-pane.md "File links with line numbers").
 */
function resolveFileLinkFocusedRanges(
  lineRanges: readonly CodeCommentRange[] | undefined,
  content: string,
): CodeCommentRange[] | null {
  if (!lineRanges?.length) return null;
  // Start line ≥ 1 and end line ≥ start line were already normalized in buildFileLinkLineFocus.
  // Bugfix: counting lines by split also counts the empty string after the trailing newline as a line (a 150-line file gives 151), so `:140-999` was clamped to
  // a nonexistent line 151, the span's end line could not be found when positioning, and the preview did not scroll. @pierre/diffs does not render the empty line after a trailing newline, so it is deducted here on the same basis.
  const lines = content.split(/\r\n|\r|\n/);
  const lineCount =
    lines.length > 1 && lines[lines.length - 1] === "" ? lines.length - 1 : lines.length;
  const ranges = lineRanges
    .filter(({ startLine }) => startLine <= lineCount)
    .map(({ startLine, endLine }) => ({ startLine, endLine: Math.min(endLine, lineCount) }));
  return ranges.length > 0 ? ranges : null;
}

export function PreviewPaneContent({
  source,
  filePreview,
  fileTooLarge,
  loadingInitial,
  loadingImagePreview,
  imagePreview,
  imageFileReference,
  loadImageDownloadSource,
  mediaSource,
  loadingMediaPreview,
  mediaPreviewUrl,
  onMediaError,
  onMediaLoadedMetadata,
  loadingPdfPreview,
  pdfViewerSource,
  pdfViewerLabels,
  loadingOfficePreview,
  officePreview,
  officePreviewKind,
  loadingPptxPreview,
  pptxPreviewData,
  pptxViewerLabels,
  pptxReferenceSource,
  pptxReferenceNavigation,
  pptxReferenceNavigationReady,
  error,
  codePreviewSettings,
  codeTheme,
  resolvedTheme,
  theme,
  workspacePath,
  onOpenBrowserUrl,
  markdownSelectionTarget,
  markdownViewMode,
  svgViewMode,
  wrapLongLines,
  codeComments,
  enableCodeLineSelection = false,
  enableCodeGutterUtility = false,
  codeCommentLabels,
  onSubmitCodeComment,
  onDeleteCodeComment,
  onScroll,
  scrollContainerRef,
  appliedFocusRequestId,
  onFocusRequestApplied,
}: PreviewPaneContentProps) {
  const { intl } = useSparkIntl();
  const fileMissingMessage = intl.formatMessage({ id: "codeViewer.fileMissing" });
  const mediaLabels = {
    loading: intl.formatMessage({ id: "codeViewer.loadingMedia" }),
    unavailable: intl.formatMessage({ id: "codeViewer.mediaUnavailable" }),
    unsupported: intl.formatMessage({ id: "codeViewer.mediaUnsupported" }),
  };
  const multiFileDiffFiles = useMemo(() => {
    if (source.type !== "multi-file-diff") {
      return null;
    }

    // DiffViewer is a memo component; when the preview pane's parent scroll/loading state refreshes,
    // inline JSX oldFile/newFile would create new objects and force the diff to re-render.
    return {
      oldFile: {
        name: source.path ?? source.title,
        contents: source.beforeContent,
        cacheKey: `old:${source.path ?? source.title}:${source.beforeContent.length}:${source.beforeContent.slice(0, 100)}:${source.beforeContent.slice(-100)}`,
      },
      newFile: {
        name: source.path ?? source.title,
        contents: source.afterContent,
        cacheKey: `new:${source.path ?? source.title}:${source.afterContent.length}:${source.afterContent.slice(0, 100)}:${source.afterContent.slice(-100)}`,
      },
    };
  }, [
    source.type,
    source.type === "multi-file-diff" ? source.afterContent : null,
    source.type === "multi-file-diff" ? source.beforeContent : null,
    source.type === "multi-file-diff" ? source.path : null,
    source.type === "multi-file-diff" ? source.title : null,
  ]);

  if (source.type === "patch") {
    return (
      // Fallback branch: the patch is not markdown/code/image, but still needs standalone rendering.
      <PatchFallbackContent
        patch={source.patch}
        codePreviewSettings={codePreviewSettings}
        resolvedTheme={resolvedTheme}
        sourcePath={source.path}
        sourceTitle={source.title}
      />
    );
  }

  if (source.type === "multi-file-diff" && multiFileDiffFiles) {
    return (
      <DiffViewer
        oldFile={multiFileDiffFiles.oldFile}
        newFile={multiFileDiffFiles.newFile}
        diffClassName="block"
        fontSizePx={codePreviewSettings.fontSizePx}
        lightTheme={codePreviewSettings.lightTheme}
        darkTheme={codePreviewSettings.darkTheme}
        themeType={resolvedTheme}
      />
    );
  }

  if (source.type === "text") {
    const isMarkdownSource = source.language === "markdown";
    const isSvgSource = isSvgPath(source.path);
    if (isMarkdownSource && markdownViewMode === "preview") {
      return (
        <MarkdownPreviewContent
          selectionTarget={markdownSelectionTarget}
          sourceKey={
            source.path ??
            JSON.stringify([source.title, source.type === "text" ? source.content : ""])
          }
          sourceTitle={source.path ?? source.title}
          sourcePath={source.path}
          content={source.content}
          workspacePath={workspacePath}
          theme={theme}
          codePreviewSettings={codePreviewSettings}
          onOpenBrowserUrl={onOpenBrowserUrl}
        />
      );
    }

    if (isSvgSource && svgViewMode === "preview") {
      return (
        <SvgPreviewContent
          title={source.title}
          svgContent={source.content}
          fileReference={imageFileReference}
          sourcePath={source.path}
          loadDownloadSource={loadImageDownloadSource}
        />
      );
    }

    return (
      <CodeContent
        code={source.content}
        language={source.language}
        codePreviewSettings={codePreviewSettings}
        codeTheme={codeTheme}
        theme={theme}
        wrapLongLines={wrapLongLines}
        comments={codeComments}
        enableLineSelection={enableCodeLineSelection}
        enableGutterUtility={enableCodeGutterUtility}
        labels={codeCommentLabels}
        onSubmitCodeComment={onSubmitCodeComment}
        onDeleteCodeComment={onDeleteCodeComment}
        onScroll={onScroll}
        scrollContainerRef={scrollContainerRef}
      />
    );
  }

  if (source.type === "image") {
    if (loadingImagePreview || (!error && !imagePreview)) {
      return (
        <div className="p-3 text-ui-base text-foreground-subtle">
          {intl.formatMessage({ id: "codeViewer.loadingImage" })}
        </div>
      );
    }

    if (error || !imagePreview) {
      const errorMessage = error ?? intl.formatMessage({ id: "codeViewer.imageUnavailable" });
      return (
        <div
          className={`p-3 text-ui-base ${
            error ? getPreviewPaneErrorTextClass(error, fileMissingMessage) : "text-destructive"
          }`}
        >
          {errorMessage}
        </div>
      );
    }

    return (
      <ImagePreviewContent
        title={source.title}
        imageSource={`data:${imagePreview.mediaType};base64,${imagePreview.dataBase64}`}
        sourcePath={source.path}
        fileReference={imageFileReference}
      />
    );
  }

  if (source.type === "media" && mediaSource) {
    return (
      <PreviewPaneMediaContent
        error={error}
        labels={mediaLabels}
        loading={loadingMediaPreview}
        onMediaError={onMediaError}
        onMediaLoadedMetadata={onMediaLoadedMetadata}
        source={mediaSource}
        url={mediaPreviewUrl}
      />
    );
  }

  if (source.type === "pdf") {
    if (loadingPdfPreview || (!error && !pdfViewerSource)) {
      return (
        <div className="p-3 text-ui-base text-foreground-subtle">
          {intl.formatMessage({ id: "codeViewer.loadingPdf" })}
        </div>
      );
    }

    if (error || !pdfViewerSource) {
      const errorMessage = error ?? intl.formatMessage({ id: "codeViewer.pdfUnavailable" });
      return (
        <div
          className={`p-3 text-ui-base ${
            error ? getPreviewPaneErrorTextClass(error, fileMissingMessage) : "text-destructive"
          }`}
        >
          {errorMessage}
        </div>
      );
    }

    return <PdfPreviewContent source={pdfViewerSource} labels={pdfViewerLabels} />;
  }

  if (source.type === "file" && officePreviewKind) {
    return (
      <PreviewPaneOfficeContent
        error={error}
        kind={officePreviewKind}
        loading={loadingOfficePreview}
        onOpenBrowserUrl={onOpenBrowserUrl}
        preview={officePreview}
        resolvedTheme={resolvedTheme}
        sourcePath={source.path}
      />
    );
  }

  if (source.type === "pptx") {
    if (loadingPptxPreview || (!error && !pptxPreviewData)) {
      return (
        <div className="p-3 text-ui-base text-foreground-subtle">
          {intl.formatMessage({ id: "codeViewer.loadingPptx" })}
        </div>
      );
    }

    if (error || !pptxPreviewData) {
      const errorMessage = error ?? intl.formatMessage({ id: "codeViewer.pptxUnavailable" });
      return (
        <div
          className={`p-3 text-ui-base ${
            error ? getPreviewPaneErrorTextClass(error, fileMissingMessage) : "text-destructive"
          }`}
        >
          {errorMessage}
        </div>
      );
    }

    return (
      <PptxPreviewContent
        data={pptxPreviewData}
        labels={pptxViewerLabels}
        fileName={source.path}
        onOpenBrowserUrl={onOpenBrowserUrl}
        {...(pptxReferenceSource ? { referenceSource: pptxReferenceSource } : {})}
        {...(pptxReferenceNavigation ? { referenceNavigation: pptxReferenceNavigation } : {})}
        referenceNavigationReady={pptxReferenceNavigationReady}
      />
    );
  }

  if (loadingInitial && !filePreview) {
    return (
      <div className="p-3 text-ui-base text-foreground-subtle">
        {intl.formatMessage({ id: "codeViewer.loadingFile" })}
      </div>
    );
  }

  if (error && !filePreview) {
    return (
      <div
        className={`p-3 text-ui-base ${getPreviewPaneErrorTextClass(error, fileMissingMessage)}`}
      >
        {error}
      </div>
    );
  }

  if (fileTooLarge) {
    return (
      <div className="p-3 text-ui-base text-foreground-subtle">
        {intl.formatMessage({ id: "codeViewer.fileTooLarge" })}
      </div>
    );
  }

  if (!filePreview) {
    return null;
  }

  if (filePreview.isBinary) {
    return (
      <div className="p-3 text-ui-base text-foreground-subtle">
        {intl.formatMessage({ id: "codeViewer.binary" })}
      </div>
    );
  }

  if (filePreview.content.length === 0) {
    return (
      <div className="p-3 text-ui-base text-foreground-subtle">
        {intl.formatMessage({ id: "codeViewer.empty" })}
      </div>
    );
  }

  const fileLanguage = inferCodeLanguage(source.path, filePreview.content);
  const codeReviewProjection =
    source.type === "code-review"
      ? resolveCodeReviewContentProjection(source, filePreview.content)
      : null;
  // Bugfix: the line numbers of a file link used to be dropped when the preview opened, CodeViewer got no positioning range, and always stayed at line 1.
  // Here the existing focusRequestId positioning trigger of code review is reused; focusRequestId is newly generated on every click,
  // so reusing a same-file tab also scrolls again. The highlight and scroll rules for ranges and multiple segments are handled by CodeViewer's focusedLineRanges.
  // Bugfix: focusRequestId stays resident in source, and when CodeViewer remounts (tab switch, sidebar collapse, resize) or content refreshes
  // it would position again, flushing the position the user scrolled to back to the link line. The highlight follows lineRanges only; positioning is given only to requests not yet executed,
  // and executed ones are filtered by appliedFocusRequestId on the tab (the single source is in the side panel state, since a component ref is lost on remount).
  const fileLinkFocusedRanges =
    source.type === "file"
      ? resolveFileLinkFocusedRanges(source.lineRanges, filePreview.content)
      : null;
  const fileLinkFocusRequestId =
    source.type === "file" && source.focusRequestId !== appliedFocusRequestId
      ? source.focusRequestId
      : undefined;
  const isMarkdownFile = fileLanguage === "markdown";
  const isSvgFile = isSvgPath(source.path);
  if (source.type !== "code-review" && isMarkdownFile && markdownViewMode === "preview") {
    return (
      <MarkdownPreviewContent
        selectionTarget={markdownSelectionTarget}
        sourceKey={source.path ?? source.title}
        sourceTitle={source.path ?? source.title}
        sourcePath={source.path}
        content={filePreview.content}
        workspacePath={workspacePath}
        onOpenBrowserUrl={onOpenBrowserUrl}
      />
    );
  }

  if (source.type !== "code-review" && isSvgFile && svgViewMode === "preview") {
    return (
      <SvgPreviewContent
        title={source.title}
        svgContent={filePreview.content}
        fileReference={imageFileReference}
        sourcePath={source.path}
        loadDownloadSource={loadImageDownloadSource}
      />
    );
  }

  return (
    <CodeContent
      code={filePreview.content}
      language={fileLanguage}
      codePreviewSettings={codePreviewSettings}
      codeTheme={codeTheme}
      theme={theme}
      wrapLongLines={wrapLongLines}
      comments={codeReviewProjection?.inlineComments ?? codeComments}
      topComment={codeReviewProjection?.topComment}
      topCommentShowRange={false}
      topCommentNotice={
        codeReviewProjection?.targetLineOutOfRange
          ? intl.formatMessage({ id: "codeViewer.review.targetLineMissing" })
          : undefined
      }
      focusedRange={codeReviewProjection?.focusedRange}
      focusedLineRanges={fileLinkFocusedRanges}
      focusRequestId={
        source.type === "code-review"
          ? source.review.requestId
          : fileLinkFocusedRanges
            ? fileLinkFocusRequestId
            : undefined
      }
      onFocusRequestApplied={source.type === "file" ? onFocusRequestApplied : undefined}
      enableLineSelection={source.type === "code-review" ? false : enableCodeLineSelection}
      enableGutterUtility={source.type === "code-review" ? false : enableCodeGutterUtility}
      labels={codeCommentLabels}
      onSubmitCodeComment={source.type === "code-review" ? undefined : onSubmitCodeComment}
      onDeleteCodeComment={source.type === "code-review" ? undefined : onDeleteCodeComment}
      onScroll={onScroll}
      scrollContainerRef={scrollContainerRef}
    />
  );
}
