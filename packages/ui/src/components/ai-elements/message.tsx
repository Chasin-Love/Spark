/*
 * Derived from vercel/ai-elements (packages/elements/src/message.tsx).
 * Copyright 2023 Vercel, Inc. Licensed under Apache-2.0.
 * Modified by Forge: local integration, formatting and adaptations.
 * See THIRD-PARTY-NOTICES.md in the repository root for license and provenance.
 */
"use client";

import { isGlanceClick, requestGlance } from "@/lib/glanceRequest.js";
import { Button } from "../ui/button.js";
import { ButtonGroup, ButtonGroupText } from "../ui/button-group.js";
import { cn } from "../lib/utils.js";
import { cjk } from "@streamdown/cjk";
import { code } from "@streamdown/code";
import { createMathPlugin } from "@streamdown/math";
import { mermaid } from "@streamdown/mermaid";
import type { EditorInfo, FileStat, OpenInEditorOptions } from "@spark/shared";
import type { UIMessage } from "ai";
import {
  ChevronLeftIcon,
  ChevronRightIcon,
  CopyIcon,
  ExternalLinkIcon,
  FolderOpenIcon,
  PanelRightIcon,
} from "lucide-react";
import remarkCjkFriendlyGfmStrikethrough from "remark-cjk-friendly-gfm-strikethrough";
import type {
  ComponentProps,
  ErrorInfo,
  HTMLAttributes,
  MouseEvent as ReactMouseEvent,
  ReactElement,
  ReactNode,
} from "react";
import {
  Component,
  createContext,
  forwardRef,
  isValidElement,
  memo,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useRef,
  useState,
} from "react";
import type { BundledTheme } from "shiki";
import { defaultRehypePlugins, defaultRemarkPlugins, Streamdown } from "streamdown";
import type { Pluggable, PluggableList } from "unified";
import { CodeBlock, CodeBlockHeader } from "@/components/ai-elements/code-block.js";
import {
  ContextMenu,
  ContextMenuContent,
  ContextMenuItem,
  ContextMenuSeparator,
  ContextMenuTrigger,
} from "@/components/ui/context-menu.js";
import { MarkdownBlockquote } from "@/components/ai-elements/markdown-blockquote.js";
import {
  MarkdownListItem,
  MarkdownOrderedList,
  MarkdownUnorderedList,
} from "@/components/ai-elements/markdown-list.js";
import {
  MarkdownTable,
  MarkdownTableBody,
  MarkdownTableCell,
  MarkdownTableHead,
  MarkdownTableHeader,
  MarkdownTableRow,
} from "@/components/ai-elements/markdown-table.js";
import {
  MarkdownImage,
  MarkdownImageParagraph,
  normalizeConsecutiveMarkdownImageBlocks,
  type MarkdownImageProps,
} from "@/components/ai-elements/markdown-image.js";
import { STREAMDOWN_CONTROLS } from "@/components/ai-elements/streamdown-controls.js";
import { resolveMessageLinkOpenTarget } from "@/embeddedBrowserHelpers.js";
import { buildFileLinkLineFocus, type CodeViewerSource } from "@/lib/codeViewer.js";
import { persistLastSelectedEditorId } from "@/lib/editorPreference.js";
import {
  FileDisplayIcon,
  FOLDER_FILE_ICON_SRC,
  resolveFileDisplayDescriptor,
} from "@/lib/fileDisplay.js";
import {
  normalizeWorkspaceRelativeFilePath,
  parseMarkdownFileLinkTarget,
  resolveMarkdownFileLink,
  type MarkdownFileLinkLineRange,
} from "@/lib/markdownFileLink.js";
import { stripBalancedAssistantPathQuotes } from "@/lib/assistantPathQuotes.js";
import { normalizeMarkdownCjkBareUrls } from "@/lib/markdownCjkBareUrl.js";
import { getPathLeaf } from "@/lib/path.js";
import { getWorkspaceFileRelativePath } from "@/workspace-file-tree/model.js";
import { resolveWorkspaceEditorSelection } from "@/lib/workspaceEditorSelection.js";
import {
  getFileManagerLabel,
  sortInstalledEditorsForFileTree,
} from "@/workspace-file-tree/helpers.js";
import type { CodePreviewSettings } from "@/lib/codePreviewSettings.js";
import { DEFAULT_CODE_PREVIEW_SETTINGS } from "@/lib/codePreviewSettings.js";
import { useSparkStore } from "@/store/StoreProvider.js";
import { ControlHintTooltip } from "@/ControlHintTooltip.js";
import { useOptionalPlatform, usePlatform } from "@/hooks/usePlatform.js";
import { FileApplicationChoices, FileSaveAsMenuItem } from "@/file-menu/index.js";
import { useFileApplications } from "@/file-menu/index.js";
import { useWorkspaceServices } from "@/hooks/useWorkspaceServices.js";
import { useFileContextActions } from "@/hooks/useFileContextActions.js";
import { useWorkspaceOpenInEditorTarget } from "@/hooks/useWorkspaceOpenInEditorTarget.js";
import { useOptionalServices } from "@/hooks/useServices.js";
import { useSparkIntl } from "@/i18n/IntlProvider.js";
import { logger } from "@/logger.js";
import type { Theme } from "@/useTheme.js";
import { createSparkFileCitationRemarkPlugin } from "@/lib/sparkFileCitationRemarkPlugin.js";
import { windowsFileLinkEscapeRemarkPlugin } from "@/lib/windowsFileLinkEscapeRemarkPlugin.js";
import { projectSparkFileCitations } from "@/lib/sparkFileCitation.js";
import { rewriteMarkdownArtifactImageSources } from "@spark/shared";

export type MessageProps = HTMLAttributes<HTMLDivElement> & {
  from: UIMessage["role"];
};

export const Message = ({ className, from, ...props }: MessageProps) => (
  <div
    className={cn(
      "group flex w-full flex-col gap-2",
      from === "user" ? "is-user ml-auto justify-end" : "is-assistant",
      className,
    )}
    {...props}
  />
);

export type MessageContentProps = HTMLAttributes<HTMLDivElement>;

export const MessageContent = ({ children, className, ...props }: MessageContentProps) => (
  <div
    className={cn(
      "is-user:dark flex w-fit min-w-0 max-w-full flex-col gap-2 overflow-hidden text-ui-base",
      "group-[.is-user]:ml-auto group-[.is-user]:rounded-lg group-[.is-user]:bg-secondary group-[.is-user]:px-4 group-[.is-user]:py-3 group-[.is-user]:text-foreground",
      "group-[.is-assistant]:text-foreground",
      className,
    )}
    {...props}
  >
    {children}
  </div>
);

export type MessageActionsProps = ComponentProps<"div">;

export const MessageActions = ({ className, children, ...props }: MessageActionsProps) => (
  <div className={cn("flex items-center gap-1", className)} {...props}>
    {children}
  </div>
);

export type MessageActionProps = ComponentProps<typeof Button> & {
  tooltip?: string;
  label?: string;
};

export const MessageAction = ({
  tooltip,
  children,
  label,
  variant = "ghost",
  size = "icon-sm",
  ...props
}: MessageActionProps) => {
  const button = (
    <Button size={size} type="button" variant={variant} {...props}>
      {children}
      <span className="sr-only">{label || tooltip}</span>
    </Button>
  );

  if (tooltip) {
    return (
      <ControlHintTooltip title={tooltip} side="bottom">
        {button}
      </ControlHintTooltip>
    );
  }

  return button;
};

interface MessageBranchContextType {
  currentBranch: number;
  totalBranches: number;
  goToPrevious: () => void;
  goToNext: () => void;
  branches: ReactElement[];
  setBranches: (branches: ReactElement[]) => void;
}

const MessageBranchContext = createContext<MessageBranchContextType | null>(null);

const useMessageBranch = () => {
  const context = useContext(MessageBranchContext);

  if (!context) {
    throw new Error("MessageBranch components must be used within MessageBranch");
  }

  return context;
};

export type MessageBranchProps = HTMLAttributes<HTMLDivElement> & {
  defaultBranch?: number;
  onBranchChange?: (branchIndex: number) => void;
};

export const MessageBranch = ({
  defaultBranch = 0,
  onBranchChange,
  className,
  ...props
}: MessageBranchProps) => {
  const [currentBranch, setCurrentBranch] = useState(defaultBranch);
  const [branches, setBranches] = useState<ReactElement[]>([]);

  const handleBranchChange = useCallback(
    (newBranch: number) => {
      setCurrentBranch(newBranch);
      onBranchChange?.(newBranch);
    },
    [onBranchChange],
  );

  const goToPrevious = useCallback(() => {
    const newBranch = currentBranch > 0 ? currentBranch - 1 : branches.length - 1;
    handleBranchChange(newBranch);
  }, [currentBranch, branches.length, handleBranchChange]);

  const goToNext = useCallback(() => {
    const newBranch = currentBranch < branches.length - 1 ? currentBranch + 1 : 0;
    handleBranchChange(newBranch);
  }, [currentBranch, branches.length, handleBranchChange]);

  const contextValue = useMemo<MessageBranchContextType>(
    () => ({
      branches,
      currentBranch,
      goToNext,
      goToPrevious,
      setBranches,
      totalBranches: branches.length,
    }),
    [branches, currentBranch, goToNext, goToPrevious],
  );

  return (
    <MessageBranchContext.Provider value={contextValue}>
      <div className={cn("grid w-full gap-2 [&>div]:pb-0", className)} {...props} />
    </MessageBranchContext.Provider>
  );
};

export type MessageBranchContentProps = HTMLAttributes<HTMLDivElement>;

export const MessageBranchContent = ({ children, ...props }: MessageBranchContentProps) => {
  const { currentBranch, setBranches, branches } = useMessageBranch();
  const childrenArray = useMemo(
    () => (Array.isArray(children) ? children : [children]),
    [children],
  );

  // Use useEffect to update branches when they change
  useEffect(() => {
    if (branches.length !== childrenArray.length) {
      setBranches(childrenArray);
    }
  }, [childrenArray, branches, setBranches]);

  return childrenArray.map((branch, index) => (
    <div
      className={cn(
        "grid gap-2 overflow-hidden [&>div]:pb-0",
        index === currentBranch ? "block" : "hidden",
      )}
      key={branch.key}
      {...props}
    >
      {branch}
    </div>
  ));
};

export type MessageBranchSelectorProps = ComponentProps<typeof ButtonGroup>;

export const MessageBranchSelector = ({ className, ...props }: MessageBranchSelectorProps) => {
  const { totalBranches } = useMessageBranch();

  // Don't render if there's only one branch
  if (totalBranches <= 1) {
    return null;
  }

  return (
    <ButtonGroup
      className={cn(
        "[&>*:not(:first-child)]:rounded-l-md [&>*:not(:last-child)]:rounded-r-md",
        className,
      )}
      orientation="horizontal"
      {...props}
    />
  );
};

export type MessageBranchPreviousProps = ComponentProps<typeof Button>;

export const MessageBranchPrevious = ({ children, ...props }: MessageBranchPreviousProps) => {
  const { goToPrevious, totalBranches } = useMessageBranch();

  return (
    <Button
      aria-label="Previous branch"
      disabled={totalBranches <= 1}
      onClick={goToPrevious}
      size="icon-sm"
      type="button"
      variant="ghost"
      {...props}
    >
      {children ?? <ChevronLeftIcon size={14} />}
    </Button>
  );
};

export type MessageBranchNextProps = ComponentProps<typeof Button>;

export const MessageBranchNext = ({ children, ...props }: MessageBranchNextProps) => {
  const { goToNext, totalBranches } = useMessageBranch();

  return (
    <Button
      aria-label="Next branch"
      disabled={totalBranches <= 1}
      onClick={goToNext}
      size="icon-sm"
      type="button"
      variant="ghost"
      {...props}
    >
      {children ?? <ChevronRightIcon size={14} />}
    </Button>
  );
};

export type MessageBranchPageProps = HTMLAttributes<HTMLSpanElement>;

export const MessageBranchPage = ({ className, ...props }: MessageBranchPageProps) => {
  const { currentBranch, totalBranches } = useMessageBranch();

  return (
    <ButtonGroupText
      className={cn("border-none bg-transparent text-muted-foreground shadow-none", className)}
      {...props}
    >
      {currentBranch + 1} of {totalBranches}
    </ButtonGroupText>
  );
};

export type MessageResponseProps = {
  /** Office mode's formal answer forces wrapping, without overriding the user's saved code-preview setting. */
  forceCodeWrap?: boolean;
  className?: string;
  children?: ReactNode;
  dir?: "auto" | "ltr" | "rtl";
  streaming?: boolean;
  workspacePath?: string;
  workspaceHomePath?: string;
  workspaceIdentity?: string;
  workspaceRemoteSessionId?: string;
  sessionId?: string;
  readAttachment?: (params: {
    sessionId: string;
    ref: string;
  }) => Promise<{ bytes: Uint8Array; mediaType: string } | { url: string; mediaType: string }>;
  /**
   * The app theme (store coupling stripped): decides whether code-block highlighting uses the light/dark theme.
   * Passed in by the caller from upper state; defaults to "system", following the OS, as the fallback for old call sites pending deletion.
   */
  theme?: Theme;
  /**
   * The code-preview settings (store coupling stripped): passed in by the caller, reference stability required.
   * Defaults to DEFAULT_CODE_PREVIEW_SETTINGS.
   */
  codePreviewSettings?: CodePreviewSettings;
  onOpenCodeViewer?: (source: CodeViewerSource) => void;
  onOpenFileLink?: (target: MessageFileLinkTarget) => void;
  onOpenExternalUrl?: (url: string) => void;
  /** Enabled only for the Assistant body: projects complete spark-file-citations into the existing file links. */
  renderSparkFileCitations?: boolean;
};

export interface MessageFileLinkTarget {
  path: string;
  label: string;
  /** Only a display hint for directories with an explicit trailing slash; must re-stat before opening a third-party app. */
  pathKind?: NonNullable<OpenInEditorOptions["pathKind"]>;
  relativePath?: string;
  workspacePath?: string;
  workspaceIdentity?: string;
  workspaceRemoteSessionId?: string;
  /**
   * The line-number segment in a link (`a.ts:42`, `a.ts#L30-L35`, `a.ts:30-35,40-42`); located and highlighted when the preview opens.
   * The parse result is kept as-is; validation and truncation happen when the preview opens (docs/ui/preview-pane.md "File links with line numbers").
   */
  lineRanges?: readonly MarkdownFileLinkLineRange[];
}

// @streamdown/math does not parse `$...$` inline formulas by default, so block-level `$$...$$` in customer messages
// renders while `$c(\mathbf{r})$` displays as-is; chat messages need to tolerate common Markdown/LaTeX output.
const messageMathPlugin = createMathPlugin({ singleDollarTextMath: true });

function disableSingleTilde(plugin: Pluggable): Pluggable {
  if (!Array.isArray(plugin)) {
    return typeof plugin === "function" ? [plugin, { singleTilde: false }] : plugin;
  }

  const [attacher, existingOptions] = plugin;
  return [
    attacher,
    {
      ...(typeof existingOptions === "object" && existingOptions !== null ? existingOptions : {}),
      singleTilde: false,
    },
  ];
}

const messageCjkRemarkPluginsAfter = cjk.remarkPluginsAfter.map((plugin) => {
  const attacher = Array.isArray(plugin) ? plugin[0] : plugin;
  return attacher === remarkCjkFriendlyGfmStrikethrough ? disableSingleTilde(plugin) : plugin;
});
const messageCjkPlugin: typeof cjk = {
  ...cjk,
  remarkPlugins: [...cjk.remarkPluginsBefore, ...messageCjkRemarkPluginsAfter],
  remarkPluginsAfter: messageCjkRemarkPluginsAfter,
};
const streamdownPlugins = { cjk: messageCjkPlugin, code, math: messageMathPlugin, mermaid };
const messageLinkSafety = { enabled: false } as const;
// `decoration-dashed` would draw the original fine dotted underline as short segments; here only the underline's
// appearance timing changes, keeping `dotted` for the original visual form.
const messageLinkClassName =
  "wrap-anywhere text-ui-base font-medium text-icon-blue no-underline decoration-dotted underline-offset-4 hover:underline";
// `items-center` makes inline-flex use the browser-synthesized baseline, and a fixed top offset drifts with platform fonts.
// Changed so the text child provides the real baseline; the icon centers only within the link's own line box, desktop and mobile web sharing one semantics.
const messageFileLinkClassName =
  "inline-flex max-w-full items-baseline gap-1 align-baseline text-icon-blue text-ui-base no-underline decoration-dotted underline-offset-4 hover:underline";
// Markdown used to inherit the compact UI font size, leaving body, headings, links and tables without their own reading hierarchy.
// Here an explicit font-size hierarchy is defined, with headings scaling with the UI font-size token, ensuring chat, preview and tool panels reusing MessageResponse stay consistent.
const messageMarkdownHeadingClassNames = {
  h1: "mt-6 mb-4 text-ui-xl font-semibold",
  h2: "mt-6 mb-4 text-ui-lg font-semibold",
  h3: "mt-6 mb-4 text-ui-base font-semibold",
  h4: "mt-6 mb-4 text-ui-base font-semibold",
  h5: "mt-6 mb-4 text-ui-base font-medium",
  h6: "mt-6 mb-4 text-ui-base font-normal",
} as const;
const languageClassNamePattern = /(?:^|\s)language-([^\s]+)/;
const fileUrlProtocolPattern = /^file:\/\//i;
const windowsDriveAbsolutePathPattern = /^[a-zA-Z]:[\\/]/;
const knownExtensionlessFileNames = new Set([
  "dockerfile",
  "gemfile",
  "license",
  "makefile",
  "readme",
]);
const markdownFencePattern = /^(?: {0,3})(`{3,}|~{3,})/;
const likelyMathSyntaxPattern = /[\\{}^_=+\-*/<>|()[\]∇∂∫∑√∞≈≠≤≥±×÷πΠα-ωΑ-Ω]/u;
const texCommandPattern = /\\[A-Za-z]+/;
const simpleMathIdentifierPattern = /^(?:[A-Za-z]|[a-z][A-Za-z0-9]{1,2}|\d+(?:\.\d+)?)$/;
const compactCurrencyRangePrefixPattern = /^(?:\d[\d,]*(?:\.\d+)?|\.\d+)[+\-*/]$/;
const compactCurrencyAmountStartPattern = /^(?:\d|\.\d)/;

type MarkdownCodeProps = ComponentProps<"code"> & {
  node?: unknown;
  "data-block"?: unknown;
};
type MarkdownHeadingProps = ComponentProps<"h1"> & {
  node?: unknown;
};
type MarkdownStrongProps = ComponentProps<"strong"> & {
  node?: unknown;
};
type MessageStreamdownMode = "static" | "streaming";
type HastElementNode = {
  type?: string;
  tagName?: string;
  /** A text node's content; word-by-word emerging re-splits text nodes by word. */
  value?: string;
  properties?: Record<string, unknown>;
  children?: HastElementNode[];
};
type MessageResponseBoundaryScope = {
  markdownLength: number;
  mode: MessageStreamdownMode;
  renderStreaming: boolean;
};

interface MessageResponseMarkdownBoundaryProps {
  children: ReactNode;
  className?: string;
  fallbackText: string;
  resetKey: string;
  scope: MessageResponseBoundaryScope;
}

interface MessageResponseMarkdownBoundaryState {
  error: Error | null;
}

function hashMarkdownCacheKey(markdown: string): string {
  let hash = 2166136261;
  for (let index = 0; index < markdown.length; index += 1) {
    hash ^= markdown.charCodeAt(index);
    hash = Math.imul(hash, 16777619);
  }

  return `${markdown.length}:${hash >>> 0}`;
}

function normalizeMarkdownRenderError(error: unknown): Error {
  return error instanceof Error
    ? error
    : new Error(typeof error === "string" ? error : "Unknown markdown render error");
}

function getMarkdownFence(line: string): { marker: string; length: number } | null {
  const match = markdownFencePattern.exec(line);

  if (!match) {
    return null;
  }

  const sequence = match[1] ?? "";
  return {
    marker: sequence[0] ?? "",
    length: sequence.length,
  };
}

function isEscapedMarkdownCharacter(text: string, index: number): boolean {
  let slashCount = 0;

  for (let cursor = index - 1; cursor >= 0 && text[cursor] === "\\"; cursor--) {
    slashCount++;
  }

  return slashCount % 2 === 1;
}

function isSingleDollarDelimiter(text: string, index: number): boolean {
  return (
    text[index] === "$" &&
    text[index - 1] !== "$" &&
    text[index + 1] !== "$" &&
    !isEscapedMarkdownCharacter(text, index)
  );
}

function findClosingSingleDollarDelimiter(text: string, startIndex: number): number {
  for (let index = startIndex; index < text.length; index++) {
    if (isSingleDollarDelimiter(text, index)) {
      return index;
    }
  }

  return -1;
}

function isLikelySingleDollarMath(content: string): boolean {
  if (!content || content !== content.trim() || /[\r\n]/.test(content)) {
    return false;
  }

  if (texCommandPattern.test(content) || likelyMathSyntaxPattern.test(content)) {
    return true;
  }

  if (!/\s/.test(content) && simpleMathIdentifierPattern.test(content)) {
    return true;
  }

  return false;
}

function isLikelyCompactCurrencyRangeText(
  text: string,
  closingIndex: number,
  content: string,
): boolean {
  if (!compactCurrencyRangePrefixPattern.test(content)) {
    return false;
  }

  return compactCurrencyAmountStartPattern.test(text.slice(closingIndex + 1));
}

function normalizeSingleDollarMathInText(text: string): string {
  if (!text.includes("$")) {
    return text;
  }

  let output = "";

  for (let index = 0; index < text.length; index++) {
    if (!isSingleDollarDelimiter(text, index)) {
      output += text[index];
      continue;
    }

    const closingIndex = findClosingSingleDollarDelimiter(text, index + 1);

    if (closingIndex === -1) {
      output += text[index];
      continue;
    }

    const content = text.slice(index + 1, closingIndex);

    if (isLikelyCompactCurrencyRangeText(text, closingIndex, content)) {
      // In a tight price range like `$5-$10`, the second `$` would be misread as a formula closer.
      // Only the current `$` is escaped, letting the whole span keep rendering as plain text with the dollar signs preserved.
      output += "\\$";
      continue;
    }

    if (isLikelySingleDollarMath(content)) {
      output += text.slice(index, closingIndex + 1);
      index = closingIndex;
      continue;
    }

    // With singleDollarTextMath on, plain text like `$5 ... $10` / `$HOME ... $PATH`
    // would be misread as formulas. Only the current `$` is escaped, letting later `$` keep scanning as literal text.
    output += "\\$";
  }

  return output;
}

function normalizeSingleDollarMathOutsideInlineCode(line: string): string {
  let output = "";
  let cursor = 0;

  while (cursor < line.length) {
    const codeStart = line.indexOf("`", cursor);

    if (codeStart === -1) {
      output += normalizeSingleDollarMathInText(line.slice(cursor));
      break;
    }

    output += normalizeSingleDollarMathInText(line.slice(cursor, codeStart));

    let codeFenceEnd = codeStart + 1;
    while (line[codeFenceEnd] === "`") {
      codeFenceEnd++;
    }

    const codeMarker = line.slice(codeStart, codeFenceEnd);
    const codeEnd = line.indexOf(codeMarker, codeFenceEnd);

    if (codeEnd === -1) {
      output += normalizeSingleDollarMathInText(line.slice(codeStart));
      break;
    }

    output += line.slice(codeStart, codeEnd + codeMarker.length);
    cursor = codeEnd + codeMarker.length;
  }

  return output;
}

function normalizeMessageSingleDollarMath(markdown: string): string {
  if (!markdown.includes("$")) {
    return markdown;
  }

  let output = "";
  let cursor = 0;
  let activeFence: { marker: string; length: number } | null = null;

  while (cursor < markdown.length) {
    const newlineIndex = markdown.indexOf("\n", cursor);
    const lineEnd = newlineIndex === -1 ? markdown.length : newlineIndex;
    const line = markdown.slice(cursor, lineEnd);
    const newline = newlineIndex === -1 ? "" : "\n";
    const fence = getMarkdownFence(line);

    if (activeFence) {
      output += line + newline;

      if (fence && fence.marker === activeFence.marker && fence.length >= activeFence.length) {
        activeFence = null;
      }
    } else {
      output += normalizeSingleDollarMathOutsideInlineCode(line) + newline;

      if (fence) {
        activeFence = fence;
      }
    }

    cursor = lineEnd + newline.length;
  }

  return output;
}

export function resolveMessageStreamdownMode(renderStreaming: boolean): MessageStreamdownMode {
  // In production builds, users hit React #185, with the stack landing at MessageResponse -> Streamdown.
  // Previously, finished long messages also went through streaming mode for block caching; Streamdown's internal block state
  // On some historical markdown it kept re-syncing state. Now only real streaming output enters streaming,
  // and historical/finished content is pinned to static, avoiding rejoining the update loop on remount.
  return renderStreaming ? "streaming" : "static";
}

class MessageResponseMarkdownBoundary extends Component<
  MessageResponseMarkdownBoundaryProps,
  MessageResponseMarkdownBoundaryState
> {
  state: MessageResponseMarkdownBoundaryState = { error: null };

  static getDerivedStateFromError(error: unknown): MessageResponseMarkdownBoundaryState {
    return { error: normalizeMarkdownRenderError(error) };
  }

  override componentDidCatch(error: unknown, errorInfo: ErrorInfo) {
    const normalizedError = normalizeMarkdownRenderError(error);
    logger.warn("[MessageResponse] markdown render failed, fell back to plain text", {
      errorName: normalizedError.name,
      errorMessage: normalizedError.message,
      componentStack: errorInfo.componentStack,
      markdownLength: this.props.scope.markdownLength,
      mode: this.props.scope.mode,
      renderStreaming: this.props.scope.renderStreaming,
    });
  }

  override componentDidUpdate(previousProps: MessageResponseMarkdownBoundaryProps) {
    if (this.state.error && previousProps.resetKey !== this.props.resetKey) {
      this.setState({ error: null });
    }
  }

  override render() {
    if (this.state.error) {
      return (
        <div className={this.props.className}>
          {/* When a single markdown render fails, degrade to plain text, so the error does not keep bubbling to the conversation area boundary. */}
          {this.props.fallbackText}
        </div>
      );
    }

    return this.props.children;
  }
}

function formatMarkdownFileLinkTargetHref(href: string): string {
  const parsedTarget = parseMarkdownFileLinkTarget(href);
  // A Windows drive letter's `C:` would be treated by rehype-harden as an unknown URI scheme,
  // and replaced with `[blocked]` before the custom file-link renderer runs. Temporarily patching it to `/C:/...`
  // lets the safety layer pass it as an ordinary path; resolveMarkdownFileLink restores it symmetrically on a Windows Host.
  const path = windowsDriveAbsolutePathPattern.test(parsedTarget.path)
    ? `/${parsedTarget.path.replaceAll("\\", "/")}`
    : fileUrlProtocolPattern.test(href)
      ? parsedTarget.path
      : parsedTarget.path.startsWith("./") ||
          parsedTarget.path.startsWith("/") ||
          parsedTarget.path.startsWith("#") ||
          parsedTarget.path.startsWith("../") ||
          /^[a-zA-Z][a-zA-Z\d+.-]*:/.test(parsedTarget.path)
        ? parsedTarget.path
        : `./${parsedTarget.path}`;
  if (parsedTarget.lineRanges.length === 0) {
    return path;
  }

  if (parsedTarget.columnNumber !== null) {
    return `${path}:${parsedTarget.lineNumber}:${parsedTarget.columnNumber}`;
  }

  // Ranges and multi-segments are uniformly rewritten into colon form (`#L30-L35` -> `:30-35`); writing only the start line would lose the end line and the other segments here.
  return `${path}:${formatMarkdownFileLinkLineRanges(parsedTarget.lineRanges)}`;
}

function formatMarkdownFileLinkLineRanges(lineRanges: readonly MarkdownFileLinkLineRange[]) {
  return lineRanges
    .map(({ startLine, endLine }) =>
      startLine === endLine ? `${startLine}` : `${startLine}-${endLine}`,
    )
    .join(",");
}

function shouldRewriteMarkdownFileLinkHref(href: string): boolean {
  if (resolveMarkdownFileLink(undefined, href)) {
    return true;
  }

  const parsedTarget = parseMarkdownFileLinkTarget(href);
  return (
    Boolean(parsedTarget.path) &&
    !parsedTarget.path.startsWith("/") &&
    !parsedTarget.path.startsWith("#") &&
    !parsedTarget.path.startsWith("../") &&
    !/^[a-zA-Z][a-zA-Z\d+.-]*:/.test(parsedTarget.path) &&
    // If an out-of-bounds path went through rehype rewrite/harden first, its `..` could be lost to URL normalization,
    // and the click layer could not restore the original escape intent; the relative-path lexical boundary check must be reused before rewriting.
    normalizeWorkspaceRelativeFilePath(parsedTarget.path) !== null &&
    // Bare-filename links like `[README.md](README.md)` used not to be rewritten before harden,
    // and Streamdown would render them as unsafe `[blocked]` links. A bare path with an extension is treated as a workspace file,
    // first normalized to `./README.md`, then handed to the unified file-link opening logic.
    (parsedTarget.path.includes("/") ||
      parsedTarget.path.includes("\\") ||
      hasFileExtension(getPathLeaf(parsedTarget.path)))
  );
}

function rewriteLocalFileMarkdownTargetsRehypePlugin() {
  return (tree: HastElementNode) => {
    const visitNode = (node: HastElementNode) => {
      const targetProperty = node.tagName === "a" ? "href" : node.tagName === "img" ? "src" : null;
      if (
        node.type === "element" &&
        targetProperty &&
        typeof node.properties?.[targetProperty] === "string" &&
        shouldRewriteMarkdownFileLinkHref(node.properties[targetProperty])
      ) {
        // Markdown images go through rehype-harden just like links. `file://` would be hard-blocked by the safety layer,
        // and a bare filename would be read as an unknown URL; here they are uniformly normalized into local/relative paths before harden.
        node.properties[targetProperty] = formatMarkdownFileLinkTargetHref(
          node.properties[targetProperty],
        );
      }

      node.children?.forEach(visitNode);
    };

    visitNode(tree);
  };
}

const messageRehypePlugins: PluggableList = [
  rewriteLocalFileMarkdownTargetsRehypePlugin,
  ...Object.values(defaultRehypePlugins),
];

/* Character-by-character / word-by-word emerging. Design and historical lessons in docs/streaming-markdown-reveal.md.
   The core constraint: never generate a second copy of the body - the DOM text is complete from the first frame; only opacity changes.
   All three historical generations maintained a visibleText growing over time, element heights growing frame by frame,
   constantly colliding with virtual scrolling's measurement and bottom-following, and every one was eventually reverted. */

/** Code-block highlighting is async, and character-by-character would fight the highlight result; svg and formulas are likewise not split.
    Only code blocks under pre are skipped; inline code fades in as one whole unit (see the note in the plugin). */
const REVEAL_SKIP_TAGS = new Set(["pre", "svg", "math"]);
/** The maximum interval between two adjacent units starting their fade-in: when output is slow, characters appear at this pace. */
const REVEAL_MAX_INTERVAL_MS = 40;
/** Maximum lag: any unit starts fading in at most this long after arrival. It also caps accumulated delay for a large single-frame batch -
    Streamdown's built-in animation failed exactly on having no cap: stagger 40ms x 1000 words = the last word visible only 40 seconds later. */
const REVEAL_MAX_LAG_MS = 250;
/** The target-lag floor for fast models: any smaller leaves no buffer, and bursts squeeze into a lump. */
const REVEAL_MIN_LAG_MS = 80;
/** Target lag is about this many units' arrival time; and no less than this multiple of the interval between two adjacent batches,
    so even at a mobile replayable 150ms frame it covers the inter-batch gap, never finishing one batch, stalling, then starting the next. */
const REVEAL_LAG_UNITS = 6;
const REVEAL_LAG_GAP_FACTOR = 1.5;
/** When the queue already exceeds the target lag, each batch still spreads over at least this long, falling back stepwise, never jumping together. */
const REVEAL_MIN_SPREAD_MS = 15;
/** Two batches arriving farther apart than this count as a pause and do not update the arrival speed. */
const REVEAL_PAUSE_MS = 300;
const REVEAL_RATE_ALPHA = 0.3;
/** When two commits land too close together, estimate speed by this interval, avoiding a spuriously high instantaneous speed. */
const REVEAL_MIN_GAP_MS = 10;
/** With no speed reference yet, estimate this batch's arrival interval as one frame (desktop flushWindowMs). */
const REVEAL_FIRST_WINDOW_MS = 30;
/** A single-frame source-text delta beyond this is not a live delta but a mount / backfill / session switch, and the whole message does not animate.
    The guard sits at message level: with progress recorded per block, a single block's word cap cannot stop a whole-section replay where
    "each paragraph individually stays under the limit". Desktop frames are 30ms, and a normal delta is a dozen-odd characters. */
const REVEAL_MAX_DELTA_CHARS = 600;
/** Only the tail block keeps changing; earlier blocks are frozen by Streamdown's memo and no longer run the plugin,
    so recording only the most recent few blocks is enough. */
const REVEAL_COMMITTED_BLOCK_CAP = 16;
/** The next version of the same block may rewrite the last few characters of the old text (trailing whitespace trimmed, punctuation remend completed),
    so allow this much tail divergence; the divergent part may only be whitespace and punctuation, see revealPredecessorLength. */
const REVEAL_TAIL_SLACK_CHARS = 8;
/** Word character: if one appears in the divergent tail of the old version, it is a different piece of content. */
const REVEAL_WORD_CHAR_RE = /[\p{L}\p{N}]/u;
const REVEAL_FALLBACK_WORD_RE = /\s+|[\p{L}\p{N}_]+|[^\s\p{L}\p{N}_]/gu;
const REVEAL_CJK_RE = /[\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}]/u;

let cachedWordSegmenter: Intl.Segmenter | null | undefined;

function getWordSegmenter(): Intl.Segmenter | null {
  if (cachedWordSegmenter !== undefined) return cachedWordSegmenter;
  cachedWordSegmenter =
    typeof Intl !== "undefined" && typeof Intl.Segmenter === "function"
      ? new Intl.Segmenter(undefined, { granularity: "word" })
      : null;
  return cachedWordSegmenter;
}

/** Latin by word, CJK by character. The segmenter is cached per module: constructing a new one every frame is unaffordable while streaming.
    Bugfix: Chinese originally used word granularity too, and ICU dictionary segmentation grouped "拍板" and "决策" each into one unit,
    so two characters appeared together with no per-character typing effect; segments containing CJK characters are therefore split again by code point. */
function segmentRevealUnits(text: string): string[] {
  const segmenter = getWordSegmenter();
  const words = segmenter
    ? Array.from(segmenter.segment(text), ({ segment }) => segment)
    : (text.match(REVEAL_FALLBACK_WORD_RE) ?? [text]);
  const units: string[] = [];
  for (const word of words) {
    if (REVEAL_CJK_RE.test(word)) units.push(...Array.from(word));
    else units.push(word);
  }
  return units;
}

/*
 * Bugfix: progress was originally one revealed length for the whole message, but Streamdown renders per block in streaming mode, each block
 * running its own rehype pass over its own content (J.map(Block) in the chunk), so the tree the plugin receives is one block and offset is an
 * in-block offset. The two numbers are not in the same coordinate system: after the first paragraph finished revealing with revealed=500, the
 * second paragraph's offset starts at 0, and its first 500 characters were all treated as "settled" and appeared instantly. So progress is now
 * recorded per block text: the current block takes the longest common prefix with the most recent committed block text, and only what follows
 * the prefix counts as new. A new paragraph's common prefix is about 0, so it reveals from the first word; remend's completion of unclosed
 * markdown only changes the tail and likewise animates only what comes after the divergence, without replaying the whole paragraph.
 */
type StreamingRevealState = {
  /** The most recently committed block render texts; the plugin only reads them during render. */
  committed: string[];
  /** This round's block render texts, submitted to committed by MessageResponse's effect. */
  pending: string[];
  /** The reveal clock: the start time of the last scheduled unit (performance.now timeline), carrying the rhythm across frames. */
  clock: number;
  /** EWMA of the arrival speed (units / ms); undefined while there is no reference yet. Updated after commit. */
  rate: number | undefined;
  /** EWMA of the interval (ms) between two adjacent rounds of new-unit arrivals. */
  gap: number | undefined;
  /** When the previous round of new units arrived. */
  arrival: number;
  /** This round's per-block schedule, indexed by block render text; merged into the clock and arrival speed after commit. */
  pendingSchedules: Map<string, RevealPlan>;
  /** Whether this frame is a pure-append live delta; if not, or the delta is too large, the whole message does not animate. */
  incremental: boolean;
};

type RevealPlan = {
  /** The scheduling instant, i.e. when this batch of units arrived. */
  now: number;
  start: number;
  interval: number;
  end: number;
  count: number;
};

function createStreamingRevealState(): StreamingRevealState {
  return {
    committed: [],
    pending: [],
    clock: Number.NEGATIVE_INFINITY,
    rate: undefined,
    gap: undefined,
    arrival: Number.NEGATIVE_INFINITY,
    pendingSchedules: new Map(),
    incremental: false,
  };
}

/** A non-prefix change means a snapshot backfill, a session switch, or a model rewrite. The whole stretch is then treated as settled,
    and the body must never be trimmed to the old progress - the historical "switch back and the opening is swallowed" bug came from exactly that. */
function isIncrementalRevealSource(previous: string, next: string): boolean {
  return (
    next.length > previous.length &&
    next.length - previous.length <= REVEAL_MAX_DELTA_CHARS &&
    next.startsWith(previous)
  );
}

function commonPrefixLength(left: string, right: string): number {
  const limit = Math.min(left.length, right.length);
  let index = 0;
  while (index < limit && left.charCodeAt(index) === right.charCodeAt(index)) index += 1;
  return index;
}

/**
 * Is entry an older version of text's block: return its revealed length if so, 0 otherwise.
 * Only an entry whose almost entire text is a prefix of the current text counts as an old version; another passage that merely starts with
 * the same words shares only a small common prefix, which must not count as progress.
 *
 * Bugfix: the original rule only required "the old text, apart from its last 8 characters, is a prefix of the current text". An old text
 * shorter than 8 characters satisfies that for any common prefix: an ordered list's first frame "\n列表项三\n" was taken as the new version
 * of an unordered list's old entry "\n列表项一\n" (common prefix "\n列表项"), so "列" "表" "项" and the number were all marked settled and
 * appeared without fading in; adjacent short headings "Step 1" "Step 2" were the same.
 * The next version of the same block only rewrites trailing whitespace and punctuation (trailing whitespace trimmed, remend completions), so a word character in the divergent tail means different content.
 * Trade-off: misjudging "not an old version" leaves the mounted units' keys unchanged and costs a few schedule slots; misjudging "is an
 * old version" makes new units appear instantly. The former is cheaper, so the rule errs on the strict side.
 */
function revealPredecessorLength(text: string, entry: string): number {
  const prefix = commonPrefixLength(text, entry);
  if (prefix === 0) return 0;
  const tail = entry.slice(prefix);
  return tail.length <= REVEAL_TAIL_SLACK_CHARS && !REVEAL_WORD_CHAR_RE.test(tail) ? prefix : 0;
}

function resolveRevealedLength(blockText: string, committed: readonly string[]): number {
  let revealed = 0;
  for (const entry of committed) {
    revealed = Math.max(revealed, revealPredecessorLength(blockText, entry));
  }
  return revealed;
}

/**
 * Called after MessageResponse's commit. Timing rationale: in streaming mode Streamdown's block list updates in its own
 * useEffect via startTransition, and the Block render of the new content happens in the transition after
 * MessageResponse's commit. So what is committed here is the pending recorded by the previous transition, and the next
 * transition reads exactly the progress "already revealed in the previous frame".
 */
function commitStreamingReveal(state: StreamingRevealState) {
  if (state.pendingSchedules.size > 0) {
    let count = 0;
    let arrival = Number.NEGATIVE_INFINITY;
    for (const planned of state.pendingSchedules.values()) {
      state.clock = Math.max(state.clock, planned.end);
      count += planned.count;
      arrival = Math.max(arrival, planned.now);
    }
    state.pendingSchedules.clear();
    // Arrival speed updates only while output is continuous: the first batch after a pause keeps the pre-pause speed,
    // otherwise a pause would estimate the speed as extremely slow and a burst's whole sentence would be scheduled at that slow pace.
    const gap = arrival - state.arrival;
    if (gap <= REVEAL_PAUSE_MS) {
      const instant = count / Math.max(gap, REVEAL_MIN_GAP_MS);
      state.rate =
        state.rate === undefined
          ? instant
          : state.rate + (instant - state.rate) * REVEAL_RATE_ALPHA;
      state.gap = state.gap === undefined ? gap : state.gap + (gap - state.gap) * REVEAL_RATE_ALPHA;
    }
    state.arrival = arrival;
  }
  if (state.pending.length === 0) return;
  let committed = state.committed;
  for (const text of state.pending) {
    if (text.length === 0) continue;
    // A block's new text replaces its old version: the old entry is removed so it neither occupies a slot nor gets mistaken later
    // for another block's old version. The same rule as resolveRevealedLength is used for the check.
    // Bugfix: this used to delete only on a strict prefix. The next version of "\n列表项一\n" was "\n列表项一 revealClock\n"
    // (the trailing newline was rewritten, not a strict prefix), so the old entry lingered and was later mistaken by an ordered list as its old version.
    // The same text pushed twice by StrictMode double-rendering is also deduplicated here.
    committed = committed.filter((entry) => revealPredecessorLength(text, entry) === 0);
    committed.push(text);
  }
  state.committed = committed.slice(-REVEAL_COMMITTED_BLOCK_CAP);
  state.pending = [];
}

type RevealSlot =
  | { kind: "text"; parent: HastElementNode; index: number; start: number; units: string[] }
  | { kind: "element"; node: HastElementNode; start: number }
  | { kind: "marker"; node: HastElementNode; start: number };

/** Adds reveal attributes to an existing hast element; an existing style is appended to, not overwritten. */
function mergeRevealProperties(node: HastElementNode, extra: Record<string, string>) {
  const existingStyle = node.properties?.style;
  node.properties = {
    ...node.properties,
    ...extra,
    ...(typeof existingStyle === "string" && existingStyle && extra.style
      ? { style: `${existingStyle};${extra.style}` }
      : {}),
  };
}

function collectHastText(node: HastElementNode): string {
  if (node.type === "text") return node.value ?? "";
  return (node.children ?? []).map(collectHastText).join("");
}

function isMathCodeElement(node: HastElementNode): boolean {
  const className = node.properties?.className;
  return (
    Array.isArray(className) &&
    className.some((name) => name === "language-math" || name === "math-inline")
  );
}

type RevealSchedule = { now: number; start: number; interval: number };

function clampRevealMs(value: number, min: number, max: number): number {
  return Math.min(max, Math.max(min, value));
}

/**
 * Schedules this frame's newly arrived units, returning the first unit's start time and the interval between adjacent units.
 *
 * Bugfix: originally every batch jumped within 30ms (step = 30ms / batch size, at most 8 staggered), and batches did not connect.
 * Models and networks are bursty by nature, and the upstream 30ms merge made them chunkier: a batch of 8 words faded in almost simultaneously,
 * then a pause - it looked like blocks appearing one at a time. Now a cross-frame reveal clock connects them: a new batch is scheduled after
 * the last unit of the previous batch, and the whole batch spreads before "now + target lag".
 *   - Slow output: ample time, the interval takes the cap REVEAL_MAX_INTERVAL_MS, readable character by character;
 *   - Backlog grows: less time available, the interval shortens automatically; once the queue exceeds the target lag,
 *     each batch still spreads over at least REVEAL_MIN_SPREAD_MS, falling back stepwise, never jumping together.
 * Speed cannot be estimated only from "how long since the previous batch": when a burst follows a pause, the earlier batch fills its slow-paced
 * schedule while the later one has no time left and appears all at once, chunking again. With lag-based scheduling the earlier batch only occupies time up to the cap.
 *
 * Bugfix: the target lag was originally a fixed 250ms. A unit is one CJK character or one English word; common models emit 30-60 units/s,
 * fast ones over 100. Above 25 units/s the queue stayed pinned at 250ms, plus a 300ms fade-in, so on a fast model a character took about
 * 460ms to reach 90% opacity and rendering looked like it could not keep up. Now the target lag scales with arrival speed,
 * buffering about REVEAL_LAG_UNITS units.
 *
 * Bugfix: the first adaptive-lag version also shortened the fade-in duration with speed (clamp(8 x unit interval, 120, 300)).
 * A real model emits about 150 units/s, so the duration was squeezed to 120ms: ease-out reaches 38% in 30ms and 91% in 90ms,
 * each character only gradient across 2-3 frames, and every model looked animation-less. Whether the fade is perceptible depends only on
 * how many frames a single character spends transitioning, not on output speed, so the duration is fixed to styles.css's --forge-reveal-duration and only the delay is scheduled here.
 * The schedule is written only into transition-delay; the DOM text is still complete in one pass, no rAF or timer needed.
 */
function planRevealSchedule(
  state: StreamingRevealState,
  blockText: string,
  count: number,
): RevealSchedule {
  const now = performance.now();
  // The same block rendered again before committing (a transition was interrupted and redone): reuse the existing schedule;
  // otherwise it would queue behind itself a second time and the delay would double.
  const planned = state.pendingSchedules.get(blockText);
  if (planned) return { now, start: planned.start, interval: planned.interval };
  // Within one render round, later blocks schedule right after earlier blocks.
  // The prefix version of the current text is the same block's interrupted, discarded render, whose units never hit the screen:
  // it must not be scheduled after (that would invent a stretch of delay), and its unit count must not feed the arrival speed at commit.
  let clock = state.clock;
  for (const [key, entry] of state.pendingSchedules) {
    if (blockText.startsWith(key)) state.pendingSchedules.delete(key);
    else clock = Math.max(clock, entry.end);
  }
  // The per-unit arrival interval; with no speed reference yet, treat this batch as arriving within one frame.
  const perUnit = state.rate !== undefined ? 1 / state.rate : REVEAL_FIRST_WINDOW_MS / count;
  const lag = clampRevealMs(
    Math.max(REVEAL_LAG_UNITS * perUnit, REVEAL_LAG_GAP_FACTOR * (state.gap ?? 0)),
    REVEAL_MIN_LAG_MS,
    REVEAL_MAX_LAG_MS,
  );
  // The tail of the queue: the last scheduled unit's start time, no earlier than now.
  const tail = Math.max(clock, now);
  const ceiling = Math.max(0, now + REVEAL_MAX_LAG_MS - tail);
  const available = Math.min(ceiling, Math.max(now + lag - tail, REVEAL_MIN_SPREAD_MS));
  const interval = Math.min(REVEAL_MAX_INTERVAL_MS, available / count);
  const start = Math.max(now, clock + interval);
  state.pendingSchedules.set(blockText, {
    now,
    start,
    interval,
    end: start + (count - 1) * interval,
    count,
  });
  return { now, start, interval };
}

/**
 * The plugin instance must stay reference-stable per message: Streamdown's Block comparator compares the rehypePlugins array
 * by reference, and a new reference invalidates every block into a reparse.
 *
 * Bugfix: plugin instances' function names must be unique. Streamdown's unified processor cache is module-level (one per App,
 * LRU of 100), keyed by the plugin function's name, not its reference. The instances were all called streamingRevealRehypePlugin,
 * so once the first streaming message built a processor, every later message hit it and got the first message's plugin instance,
 * reading and writing the first message's state: sometimes every character was treated as settled with no animation at all,
 * sometimes progress never advanced and the schedule went haywire, appearing intermittently on second rounds and new sessions.
 * Naming them by increasing sequence number gives each message its own processor, matching Streamdown's built-in animation plugin (rehypeAnimate$N).
 */
let streamingRevealPluginSeq = 0;

function createStreamingRevealPlugin(state: StreamingRevealState) {
  const plugin = function streamingRevealRehypePlugin() {
    return (tree: HastElementNode) => {
      const slots: RevealSlot[] = [];
      const blockTexts: string[] = [];
      let offset = 0;

      const walk = (node: HastElementNode, skip: boolean) => {
        const children = node.children;
        if (!children) return;
        for (let index = 0; index < children.length; index += 1) {
          const child = children[index];
          if (child === undefined) continue;
          if (child.type === "text") {
            const value = child.value ?? "";
            if (value.length === 0) continue;
            if (!skip) {
              slots.push({
                kind: "text",
                parent: node,
                index,
                start: offset,
                units: segmentRevealUnits(value),
              });
            }
            // Skipped text still counts toward the block text: it occupies offsets, and prefix comparison must match render order.
            blockTexts.push(value);
            offset += value.length;
            continue;
          }
          const tagName = child.tagName;
          const childSkip = skip || (tagName !== undefined && REVEAL_SKIP_TAGS.has(tagName));
          /* Bugfix: list bullets and numbers are li::marker pseudo-elements, not text nodes, so no span can wrap them,
             and they always appeared the moment the li mounted. The 2026-06 keyframes version was deleted together with the typewriter rewrite.
             Here the li's marker is scheduled as a unit in the rhythm, just before the li's first character;
             the style changes ::marker's color (opacity does not work on ::marker), see styles.css. */
          if (!childSkip && tagName === "li") {
            slots.push({ kind: "marker", node: child, start: offset });
          }
          /* Bugfix: code was originally skipped together with pre, so inline code never faded in and mounted fully lit;
             while the characters to its left were still fading in, the inline code looked like it appeared first. A code block is pre > code,
             already skipped via pre, so any code reaching here is inline code, scheduled as one unit per element.
             An inline formula is still code.math-inline at this point and is later replaced wholesale by rehype-katex, so it only counts offsets, no scheduling. */
          if (!childSkip && tagName === "code") {
            const text = collectHastText(child);
            if (text.length === 0) continue;
            if (!isMathCodeElement(child))
              slots.push({ kind: "element", node: child, start: offset });
            blockTexts.push(text);
            offset += text.length;
            continue;
          }
          walk(child, childSkip);
        }
      };
      walk(tree, false);

      const blockText = blockTexts.join("");
      // Progress must be recorded even on a frame that does not animate, or the next frame would treat this whole stretch as new.
      state.pending.push(blockText);
      if (slots.length === 0) return;
      // A non-delta frame (mount, backfill, session switch) counts the whole stretch as revealed; use infinity rather than the text length,
      // otherwise an empty li with no text at the end yet would be treated as a new unit and its bullet would fade in on backfill.
      const revealed = state.incremental
        ? resolveRevealedLength(blockText, state.committed)
        : Number.POSITIVE_INFINITY;

      /* Units are classified new or old by whether their start crosses the progress. A unit crossing the progress is the same element mounted in the
         previous frame, now extended (Latin tokens often deliver a word split into several pieces, and the key by sibling index stays unchanged),
         @starting-style will not replay for it, and marking it new would only waste a schedule slot. CJK is split by character, so it has no moving token-boundary problem. */
      let fresh = 0;
      for (const slot of slots) {
        if (slot.kind !== "text") {
          if (slot.start >= revealed) fresh += 1;
          continue;
        }
        let cursor = slot.start;
        for (const unit of slot.units) {
          if (cursor >= revealed && unit.trim().length > 0) fresh += 1;
          cursor += unit.length;
        }
      }
      const schedule = fresh > 0 ? planRevealSchedule(state, blockText, fresh) : undefined;
      let revealIndex = 0;
      const nextRevealDelay = () => {
        const delay = schedule
          ? schedule.start + revealIndex * schedule.interval - schedule.now
          : 0;
        revealIndex += 1;
        return `${delay.toFixed(1)}ms`;
      };
      // Only the delay is written; the duration always comes from styles.css's --forge-reveal-duration.
      const nextRevealProperties = () => ({
        "data-forge-reveal": "new",
        style: `--forge-reveal-delay:${nextRevealDelay()}`,
      });

      /*
       * Bugfix: originally only this frame's new words got wrapped in spans, and settled words were unwrapped back to plain text.
       * hast-util-to-jsx-runtime generates keys by "tag name + sibling index" (span-0, span-1...), so the next frame's new word got
       * span-0, which was the previous frame's old word's DOM element: React only changed the text, the new word never restarted its
       * animation, and the old word's animation broke off after one frame (30ms) when its span was torn down. Now every unit in a
       * block keeps its span for the whole streaming session: the body only appends, old units' span positions stay put and their DOM
       * persists; new units appear at the end, get fresh keys, and are guaranteed to be freshly mounted. new / settled only decides
       * whether it fades in at mount, see styles.css's @starting-style; new on an already-mounted element does not replay.
       */
      const replacements = new Map<HastElementNode, Map<number, HastElementNode[]>>();
      for (const slot of slots) {
        if (slot.kind === "marker") {
          // The bullet takes one schedule slot, placed right before this li's first character. Its delay uses a separate variable name,
          // it cannot reuse --forge-reveal-delay: the value on li would be inherited by the settled characters inside it.
          mergeRevealProperties(
            slot.node,
            slot.start >= revealed
              ? {
                  "data-forge-reveal-marker": "new",
                  style: `--forge-reveal-marker-delay:${nextRevealDelay()}`,
                }
              : { "data-forge-reveal-marker": "settled" },
          );
          continue;
        }
        if (slot.kind === "element") {
          // The inline-code renderer passes attributes through to <code>, so the background and the text fade in on schedule together.
          mergeRevealProperties(
            slot.node,
            slot.start >= revealed ? nextRevealProperties() : { "data-forge-reveal": "settled" },
          );
          continue;
        }
        let cursor = slot.start;
        const out: HastElementNode[] = [];
        for (const unit of slot.units) {
          if (unit.trim().length === 0) {
            out.push({ type: "text", value: unit });
          } else {
            out.push({
              type: "element",
              tagName: "span",
              properties:
                cursor >= revealed ? nextRevealProperties() : { "data-forge-reveal": "settled" },
              children: [{ type: "text", value: unit }],
            });
          }
          cursor += unit.length;
        }
        if (out.length === 0) continue;
        let perParent = replacements.get(slot.parent);
        if (!perParent) {
          perParent = new Map();
          replacements.set(slot.parent, perParent);
        }
        perParent.set(slot.index, out);
      }

      // One parent can have several text nodes replaced; splicing one by one would invalidate the later indices,
      // so the children are rebuilt in one pass per parent.
      for (const [parent, perParent] of replacements) {
        const children = parent.children;
        if (!children) continue;
        const next: HastElementNode[] = [];
        for (let index = 0; index < children.length; index += 1) {
          const replacement = perParent.get(index);
          const child = children[index];
          if (replacement) next.push(...replacement);
          else if (child !== undefined) next.push(child);
        }
        parent.children = next;
      }
    };
  };
  streamingRevealPluginSeq += 1;
  Object.defineProperty(plugin, "name", {
    value: `streamingRevealRehypePlugin$${streamingRevealPluginSeq}`,
  });
  return plugin;
}

const messageDefaultRemarkPlugins: PluggableList = Object.entries(defaultRemarkPlugins).map(
  ([name, plugin]) => {
    if (name !== "gfm") {
      return plugin;
    }

    // remark-gfm and Streamdown's CJK strikethrough extension both enable singleTilde by default,
    // and the latter also overrides the former's parse result; both must be disabled together for `~text~` to keep its literal text per the GFM spec.
    return disableSingleTilde(plugin);
  },
);

function resolveMessageCodeTheme(
  theme: Theme,
  codePreviewSettings: { lightTheme: BundledTheme; darkTheme: BundledTheme },
): BundledTheme {
  if (theme === "system" && typeof window !== "undefined") {
    return window.matchMedia("(prefers-color-scheme: dark)").matches
      ? codePreviewSettings.darkTheme
      : codePreviewSettings.lightTheme;
  }

  return theme === "dark" || theme === "zai-dark"
    ? codePreviewSettings.darkTheme
    : codePreviewSettings.lightTheme;
}

export function buildMessageStreamdownRenderKey(params: {
  attachmentReaderEpoch?: number;
  codeBlockTheme: BundledTheme;
  fontSizePx: number;
  renderSparkFileCitations?: boolean;
  sessionId?: string;
  workspacePath?: string;
  workspaceHomePath?: string;
  workspaceIdentity?: string;
  workspaceRemoteSessionId?: string;
  wrapLongLines: boolean;
}): string {
  // streaming/static is only a parse mode and must not take part in the React key; otherwise streaming state flicker would unmount
  // the whole markdown subtree, making already-shown body text re-trigger the fade-in animation.
  return [
    params.sessionId ?? "",
    params.attachmentReaderEpoch ?? 0,
    params.codeBlockTheme,
    params.fontSizePx,
    params.wrapLongLines ? "wrap" : "scroll",
    params.renderSparkFileCitations ? "citations" : "plain",
    params.workspacePath ?? "",
    params.workspaceHomePath ?? "",
    params.workspaceIdentity ?? "",
    params.workspaceRemoteSessionId ?? "",
  ].join(":");
}

const attachmentReaderEpochs = new WeakMap<
  NonNullable<MessageResponseProps["readAttachment"]>,
  number
>();
let nextAttachmentReaderEpoch = 1;

function getAttachmentReaderEpoch(readAttachment: MessageResponseProps["readAttachment"]): number {
  if (!readAttachment) return 0;
  const existing = attachmentReaderEpochs.get(readAttachment);
  if (existing !== undefined) return existing;
  const epoch = nextAttachmentReaderEpoch++;
  attachmentReaderEpochs.set(readAttachment, epoch);
  return epoch;
}

function getCodeLanguage(className?: string): string {
  return className?.match(languageClassNamePattern)?.[1] ?? "text";
}

function extractCodeText(children: ReactNode): string {
  if (typeof children === "string" || typeof children === "number") {
    return String(children);
  }

  if (Array.isArray(children)) {
    return children.map(extractCodeText).join("");
  }

  if (isValidElement<{ children?: ReactNode }>(children)) {
    return extractCodeText(children.props.children);
  }

  return "";
}

function extractLinkLabelText(children: ReactNode): string {
  return extractCodeText(children).trim();
}

function hasFileExtension(pathLeaf: string): boolean {
  return /\.[^./\\]+$/.test(pathLeaf);
}

function isExplicitDirectoryMarkdownLink(path: string, href: string): boolean {
  const trimmedHref = href.trim();
  return /[\\/]$/.test(trimmedHref) || /[\\/]$/.test(path);
}

export function buildMessageFileLinkTarget(input: {
  href: string;
  label: string;
  path: string;
  lineRanges?: readonly MarkdownFileLinkLineRange[];
  workspacePath?: string;
  workspaceIdentity?: string;
  workspaceRemoteSessionId?: string;
}): MessageFileLinkTarget {
  // Whether a filename has an extension says nothing about its filesystem type; extensionless files like env, hosts, config
  // used to be misjudged as directories. Only an explicit trailing slash is kept as an icon hint here; opening must stat again.
  const pathKind = isExplicitDirectoryMarkdownLink(input.path, input.href)
    ? ("directory" as const)
    : undefined;
  return {
    path: input.path,
    label: input.label,
    pathKind,
    relativePath: input.workspacePath
      ? getWorkspaceFileRelativePath(input.workspacePath, input.path)
      : input.label,
    workspacePath: input.workspacePath,
    workspaceIdentity: input.workspaceIdentity,
    workspaceRemoteSessionId: input.workspaceRemoteSessionId,
    // Bugfix: resolveMarkdownFileLink had already resolved the line number, but only the path was kept here,
    // so opening the preview lost the line number and always stopped at line 1. All line segments are kept and handed to the preview-opening entry point for positioning.
    lineRanges: input.lineRanges?.length ? input.lineRanges : undefined,
  };
}

export async function openMessageFileLinkInEditor({
  editorId,
  fileLink,
  openInEditor,
  remoteTarget,
  statFile,
}: {
  editorId: string;
  fileLink: MessageFileLinkTarget;
  openInEditor: (
    editorId: string,
    path: string,
    options: OpenInEditorOptions,
  ) => Promise<{ success: boolean; error?: string }>;
  remoteTarget?: OpenInEditorOptions["remoteTarget"];
  statFile: (params: { path: string }) => Promise<Pick<FileStat, "type">>;
}) {
  // The markdown render layer cannot reliably tell file from directory by name. Here the real type is fetched at action time via
  // the current workspace scope's file service; if stat fails, no native application is invoked.
  const fileStat = await statFile({ path: fileLink.path });
  return openInEditor(editorId, fileLink.path, {
    pathKind: fileStat.type,
    remoteTarget,
    workspaceIdentity: fileLink.workspaceIdentity,
  });
}

function trimCodeFenceTrailingNewlines(codeText: string): string {
  return codeText.replace(/\n+$/, "");
}

function isExternalWebHref(href: string): boolean {
  try {
    const protocol = new URL(href).protocol;
    return protocol === "http:" || protocol === "https:";
  } catch {
    return false;
  }
}

interface MessageExternalLinkProps extends ComponentProps<"button"> {
  href: string;
  onOpenExternalUrl: (url: string) => void;
}

function MessageExternalLink({
  children,
  className,
  href,
  onClick,
  onOpenExternalUrl,
  ...props
}: MessageExternalLinkProps) {
  const { intl } = useSparkIntl();
  const platform = useOptionalPlatform();
  const handleOpen = useCallback(
    (options: { forceExternal?: boolean; forceInApp?: boolean } = {}) => {
      // Interaction semantics: the local/private-network whitelist only decides the left-click default target; the two right-click open actions each force their own target.
      // The menu's "Open" used to reuse the left-click default, so a public link (like a Feishu doc) would jump to the system browser on both entries.
      const target = resolveMessageLinkOpenTarget({ href, ...options });
      logger.debug("[MessageExternalLink] Open a Markdown external link", {
        forceExternal: Boolean(options.forceExternal),
        forceInApp: Boolean(options.forceInApp),
        href,
        target,
      });

      if (target === "app-browser" || !platform) {
        // Share / plain Web have no Desktop PlatformProvider; still hand off to the caller's safe URL handler,
        // otherwise MessageResponse degrades the whole Markdown tree to plain text for lack of host context.
        onOpenExternalUrl(href);
        return;
      }

      platform.openExternal(href);
    },
    [href, onOpenExternalUrl, platform],
  );
  const handleClick = useCallback(
    (event: ReactMouseEvent<HTMLButtonElement>) => {
      onClick?.(event);
      if (event.defaultPrevented) {
        return;
      }

      handleOpen({ forceExternal: event.metaKey || event.ctrlKey });
    },
    [handleOpen, onClick],
  );
  const handleCopyLink = async () => {
    try {
      if (!navigator.clipboard?.writeText) {
        throw new Error("clipboard-unavailable");
      }
      await navigator.clipboard.writeText(href);
    } catch (error) {
      logger.warn("[MessageExternalLink] Failed to copy the link", {
        error: error instanceof Error ? error.message : String(error),
      });
    }
  };

  return (
    <ContextMenu>
      <ContextMenuTrigger asChild>
        <button
          type="button"
          className={cn(
            messageLinkClassName,
            "cursor-pointer bg-transparent p-0 text-left",
            className,
          )}
          title={href}
          {...props}
          // Markdown external links used to be uniformly downgraded to spans: users saw a link but could not click it.
          // Native a-tag navigation is still blocked here, but not every http/https link is sent to the built-in browser by default anymore.
          onClick={handleClick}
        >
          {children}
        </button>
      </ContextMenuTrigger>
      <ContextMenuContent className="w-52">
        {/* A generic "Open" cannot say what the target is; the two open actions are in the same group, with text and icons distinguishing the built-in and external browser. */}
        <ContextMenuItem onSelect={() => handleOpen({ forceInApp: true })}>
          <PanelRightIcon className="size-4" />
          <span>{intl.formatMessage({ id: "chat.message.link.openInForge" })}</span>
        </ContextMenuItem>
        <ContextMenuItem onSelect={() => handleOpen({ forceExternal: true })}>
          <ExternalLinkIcon className="size-4" />
          <span>{intl.formatMessage({ id: "chat.previewCards.openExternal" })}</span>
        </ContextMenuItem>
        <ContextMenuSeparator />
        <ContextMenuItem onSelect={() => void handleCopyLink()}>
          <CopyIcon className="size-4" />
          <span>{intl.formatMessage({ id: "chat.previewCards.copyLink" })}</span>
        </ContextMenuItem>
      </ContextMenuContent>
    </ContextMenu>
  );
}

interface MessageFileLinkButtonProps extends ComponentProps<"button"> {
  fileIconSrc: string;
  fileLink: MessageFileLinkTarget;
  onOpen: () => void;
}

const MessageFileLinkButton = forwardRef<HTMLButtonElement, MessageFileLinkButtonProps>(
  function MessageFileLinkButton(
    { children, className, fileIconSrc, fileLink, onOpen, ...props },
    ref,
  ) {
    return (
      <button
        ref={ref}
        type="button"
        className={cn(messageFileLinkClassName, "cursor-pointer", className)}
        title={fileLink.path}
        onClick={(event) => {
          // v35 Glance: Alt+click previews the file in a floating card instead of opening a side-pane tab.
          if (isGlanceClick(event)) {
            event.preventDefault();
            requestGlance(fileLink);
            return;
          }
          onOpen();
        }}
        {...props}
      >
        <FileDisplayIcon src={fileIconSrc} size={16} className="ml-0.5 shrink-0 self-center" />
        <span className="min-w-0 self-baseline truncate">{children}</span>
      </button>
    );
  },
);

interface MessageFileLinkProps {
  className?: string;
  fileIconSrc: string;
  fileLink: MessageFileLinkTarget;
  onOpen: () => void;
}

function MessageFileLink(props: MessageFileLinkProps) {
  const services = useOptionalServices();
  if (!services)
    return <MessageFileLinkButton {...props}>{props.fileLink.label}</MessageFileLinkButton>;
  return <ScopedMessageFileLink {...props} />;
}

function ScopedMessageFileLink({ className, fileIconSrc, fileLink, onOpen }: MessageFileLinkProps) {
  const { intl } = useSparkIntl();
  const platform = usePlatform();
  const services = useWorkspaceServices(
    fileLink.workspacePath,
    fileLink.workspaceRemoteSessionId,
    fileLink.workspaceIdentity,
  );
  const [pathKind, setPathKind] = useState<"file" | "directory" | null>(null);
  const openInEditorContext = useWorkspaceOpenInEditorTarget({
    workspacePath: fileLink.workspacePath,
    workspaceIdentity: fileLink.workspaceIdentity,
    workspaceRemoteSessionId: fileLink.workspaceRemoteSessionId,
  });
  const isRemote = Boolean(
    fileLink.workspaceIdentity ||
    fileLink.workspaceRemoteSessionId ||
    openInEditorContext.isRemoteWorkspace,
  );
  // Same source as OpenSplitButton's "Open in Finder / Explorer": only local or WSL can be located; remote hosts like SSH do not show it.
  const fileActions = useFileContextActions({
    canOpenLocalFileManager: Boolean(platform.canOpenLocalFiles),
    isRemoteWorkspace: isRemote,
    remoteTarget: openInEditorContext.remoteTarget,
    workspaceIdentity: fileLink.workspaceIdentity,
  });
  const canReveal = fileActions.canRevealInFileManager({ path: fileLink.path });
  const fileApplications = useFileApplications(
    { path: fileLink.path, pathKind: "file", workspaceIdentity: fileLink.workspaceIdentity },
    isRemote,
  );
  const [editors, setEditors] = useState<EditorInfo[]>([]);
  const [loadingEditors, setLoadingEditors] = useState(false);
  const sortedEditors: Array<EditorInfo & { isDefault?: boolean }> = useMemo(
    () =>
      pathKind === "file" && !isRemote
        ? fileApplications.apps.map((app) => ({ ...app, iconDataUrl: app.iconDataUrl ?? "" }))
        : isRemote && !openInEditorContext.remoteTarget
          ? []
          : resolveWorkspaceEditorSelection({
              installedEditors: editors,
              selectedEditorId: null,
              remoteTarget: openInEditorContext.remoteTarget,
            }).availableEditors,
    [editors, openInEditorContext, pathKind, isRemote, fileApplications.apps],
  );
  const query = useRef(0);
  const queryKey = `${fileLink.path}\u0000${fileLink.workspaceIdentity ?? ""}\u0000${fileLink.workspaceRemoteSessionId ?? ""}`;
  const currentQueryKey = useRef(queryKey);
  currentQueryKey.current = queryKey;
  useEffect(() => {
    setPathKind(null);
    setEditors([]);
    setLoadingEditors(false);
    query.current += 1;
    return () => {
      query.current += 1;
    };
  }, [queryKey]);

  const loadEditors = useCallback(async () => {
    if (loadingEditors) return;
    const request = ++query.current;
    setLoadingEditors(true);
    try {
      const stat = await services.fileService.stat({ path: fileLink.path });
      if (request !== query.current || currentQueryKey.current !== queryKey) return;
      setPathKind(stat.type);
      if (stat.type === "file" && !isRemote) {
        await fileApplications.load();
        return;
      }
      const installedEditors = await platform.getInstalledEditors();
      if (request === query.current && currentQueryKey.current === queryKey)
        setEditors(installedEditors);
    } catch (error) {
      logger.warn("[MessageResponse] Failed to get the open options for the markdown link", {
        path: fileLink.path,
        error: error instanceof Error ? error.message : String(error),
      });
    } finally {
      if (request === query.current) setLoadingEditors(false);
    }
  }, [
    fileLink.path,
    loadingEditors,
    platform,
    services,
    isRemote,
    fileApplications.load,
    queryKey,
  ]);

  const hasDefaultShortcut =
    pathKind === "file" &&
    !isRemote &&
    Boolean(platform.canOpenLocalFiles && platform.openExternalFile);

  const handleOpenInEditor = (editor: EditorInfo) => {
    if (pathKind === "file" && !isRemote) {
      void fileApplications.open({ ...editor, isDefault: false });
      return;
    }
    if (!services) {
      logger.warn("[MessageResponse] Cannot confirm the file type of the markdown link", {
        editorId: editor.id,
        path: fileLink.path,
        error: "workspace-file-service-unavailable",
      });
      return;
    }

    persistLastSelectedEditorId(editor.id);
    void openMessageFileLinkInEditor({
      editorId: editor.id,
      fileLink,
      openInEditor: (editorId, path, options) => platform.openInEditor(editorId, path, options),
      remoteTarget: openInEditorContext.remoteTarget,
      statFile: (params) => services.fileService.stat(params),
    })
      .then((result) => {
        if (result.success) {
          return;
        }

        logger.warn("[MessageResponse] Failed to open the markdown file link in a third-party app", {
          editorId: editor.id,
          path: fileLink.path,
          error: result.error ?? "unknown-error",
        });
      })
      .catch((error) => {
        logger.warn("[MessageResponse] Cannot confirm the file type of the markdown link", {
          editorId: editor.id,
          path: fileLink.path,
          error: error instanceof Error ? error.message : String(error),
        });
      });
  };

  return (
    <ContextMenu onOpenChange={(open) => open && void loadEditors()}>
      <ContextMenuTrigger asChild>
        <MessageFileLinkButton
          className={className}
          fileIconSrc={fileIconSrc}
          fileLink={fileLink}
          onOpen={onOpen}
        >
          {fileLink.label}
        </MessageFileLinkButton>
      </ContextMenuTrigger>
      <ContextMenuContent className="w-64 max-w-[calc(100vw-1rem)]">
        <ContextMenuItem onSelect={onOpen}>
          <PanelRightIcon aria-hidden="true" className="size-4" />
          {intl.formatMessage({ id: "common.open" })}
        </ContextMenuItem>
        {platform.canOpenLocalFiles && (!isRemote || openInEditorContext.remoteTarget) && (
          <FileApplicationChoices
            variant="context"
            applications={sortedEditors}
            loading={loadingEditors}
            onOpenDefault={
              hasDefaultShortcut ? () => void fileApplications.openDefault() : undefined
            }
            onSelect={handleOpenInEditor}
          />
        )}
        <ContextMenuSeparator />
        {canReveal && (
          <ContextMenuItem
            onSelect={() =>
              // File: open its containing directory with it selected; directory: open that directory directly. Before stat returns, judge by the link hint.
              void fileActions.revealFileInFileManager({
                path: fileLink.path,
                kind: (pathKind ?? fileLink.pathKind) === "directory" ? "directory" : "file",
              })
            }
          >
            <FolderOpenIcon className="size-4" />
            {getFileManagerLabel(intl)}
          </ContextMenuItem>
        )}
        {pathKind === "file" && (
          <FileSaveAsMenuItem
            variant="context"
            path={fileLink.path}
            workspacePath={fileLink.workspacePath}
            workspaceIdentity={fileLink.workspaceIdentity}
            workspaceRemoteSessionId={fileLink.workspaceRemoteSessionId}
          />
        )}
        <ContextMenuSeparator />
        <ContextMenuItem
          onSelect={() => void fileActions.copyAbsolutePath({ path: fileLink.path })}
        >
          <CopyIcon className="size-4" />
          {intl.formatMessage({ id: "fileActions.copyAbsolutePath" })}
        </ContextMenuItem>
        <ContextMenuItem
          onSelect={() =>
            void fileActions.copyRelativePath({
              path: fileLink.path,
              relativePath: fileLink.relativePath ?? fileLink.label,
            })
          }
        >
          <CopyIcon className="size-4" />
          {intl.formatMessage({ id: "fileActions.copyRelativePath" })}
        </ContextMenuItem>
      </ContextMenuContent>
    </ContextMenu>
  );
}

function MessageMarkdownHeading({
  className,
  headingLevel,
  node: _node,
  ...props
}: MarkdownHeadingProps & {
  headingLevel: keyof typeof messageMarkdownHeadingClassNames;
}) {
  const headingClassName = cn(messageMarkdownHeadingClassNames[headingLevel], className);
  const dataStreamdown = `heading-${headingLevel.slice(1)}`;

  if (headingLevel === "h1") {
    return <h1 className={headingClassName} data-streamdown={dataStreamdown} {...props} />;
  }

  if (headingLevel === "h2") {
    return <h2 className={headingClassName} data-streamdown={dataStreamdown} {...props} />;
  }

  if (headingLevel === "h3") {
    return <h3 className={headingClassName} data-streamdown={dataStreamdown} {...props} />;
  }

  if (headingLevel === "h4") {
    return <h4 className={headingClassName} data-streamdown={dataStreamdown} {...props} />;
  }

  if (headingLevel === "h5") {
    return <h5 className={headingClassName} data-streamdown={dataStreamdown} {...props} />;
  }

  return <h6 className={headingClassName} data-streamdown={dataStreamdown} {...props} />;
}

export const messageResponsePropsAreEqual = (
  prevProps: Readonly<MessageResponseProps>,
  nextProps: Readonly<MessageResponseProps>,
): boolean =>
  prevProps.children === nextProps.children &&
  prevProps.forceCodeWrap === nextProps.forceCodeWrap &&
  nextProps.streaming === prevProps.streaming &&
  nextProps.workspacePath === prevProps.workspacePath &&
  nextProps.workspaceHomePath === prevProps.workspaceHomePath &&
  nextProps.workspaceIdentity === prevProps.workspaceIdentity &&
  nextProps.workspaceRemoteSessionId === prevProps.workspaceRemoteSessionId &&
  nextProps.sessionId === prevProps.sessionId &&
  nextProps.readAttachment === prevProps.readAttachment &&
  nextProps.renderSparkFileCitations === prevProps.renderSparkFileCitations &&
  nextProps.theme === prevProps.theme &&
  nextProps.codePreviewSettings === prevProps.codePreviewSettings &&
  nextProps.onOpenCodeViewer === prevProps.onOpenCodeViewer &&
  nextProps.onOpenFileLink === prevProps.onOpenFileLink &&
  nextProps.onOpenExternalUrl === prevProps.onOpenExternalUrl;

export const MessageResponse = memo(
  ({
    className,
    streaming = false,
    forceCodeWrap = false,
    onOpenCodeViewer,
    onOpenFileLink,
    onOpenExternalUrl,
    renderSparkFileCitations = false,
    workspacePath,
    workspaceHomePath,
    workspaceIdentity,
    workspaceRemoteSessionId,
    sessionId,
    readAttachment,
    theme = "system",
    codePreviewSettings = DEFAULT_CODE_PREVIEW_SETTINGS,
    children,
  }: MessageResponseProps) => {
    const wrapLongLines = forceCodeWrap || codePreviewSettings.wrapLongLines;
    const rawMarkdown = useMemo(() => extractCodeText(children), [children]);
    const renderStreaming = streaming;
    const projectedCitationMarkdown = useMemo(
      () =>
        renderSparkFileCitations
          ? projectSparkFileCitations(rawMarkdown, { streaming: renderStreaming }).visibleText
          : rawMarkdown,
      [rawMarkdown, renderStreaming, renderSparkFileCitations],
    );
    const targetMarkdown = useMemo(
      () =>
        rewriteMarkdownArtifactImageSources(
          normalizeMessageSingleDollarMath(
            normalizeMarkdownCjkBareUrls(
              normalizeConsecutiveMarkdownImageBlocks(projectedCitationMarkdown),
            ),
          ),
        ),
      [projectedCitationMarkdown],
    );
    const streamdownMode = resolveMessageStreamdownMode(renderStreaming);
    // Word-by-word reveal: the plugin instance mounts once per message and its reference must stay stable - Streamdown's Block comparator
    // compares the rehypePlugins array by reference, and a new reference invalidates every block into a reparse.
    const revealStateRef = useRef(createStreamingRevealState());
    const revealPreviousSourceRef = useRef("");
    const revealPlugin = useMemo(() => createStreamingRevealPlugin(revealStateRef.current), []);
    // During render it only judges and only reads progress; committing happens after commit (timing in commitStreamingReveal),
    // so StrictMode double-renders and discarded renders read the same progress and never animate a word twice.
    // A re-render with unchanged text (theme or other prop changes) keeps the previous judgment: the previous frame's transition
    // may not have run yet, and re-judging would misclassify it as non-incremental because "nothing new arrived".
    if (targetMarkdown !== revealPreviousSourceRef.current) {
      revealStateRef.current.incremental =
        renderStreaming &&
        isIncrementalRevealSource(revealPreviousSourceRef.current, targetMarkdown);
    }
    useEffect(() => {
      commitStreamingReveal(revealStateRef.current);
      revealPreviousSourceRef.current = targetMarkdown;
    });
    const messageRehypePluginsWithReveal = useMemo<PluggableList>(
      () => (renderStreaming ? [...messageRehypePlugins, revealPlugin] : messageRehypePlugins),
      [renderStreaming, revealPlugin],
    );
    const messageRemarkPlugins = useMemo<PluggableList>(
      () => [
        // Passing remarkPlugins explicitly overrides Streamdown's default plugins;
        // citation must be passed together with the default GFM plugins, or tables degrade into plain paragraphs.
        ...messageDefaultRemarkPlugins,
        // The `\.` in a Windows absolute-path link is eaten as a punctuation escape during remark parsing,
        // and the original text is already gone by the rehype phase. This restoration must take effect unconditionally, not gated behind the citation switch.
        windowsFileLinkEscapeRemarkPlugin,
        ...(renderSparkFileCitations && workspacePath
          ? [createSparkFileCitationRemarkPlugin(workspacePath, workspaceHomePath)]
          : []),
      ],
      [renderSparkFileCitations, workspaceHomePath, workspacePath],
    );
    const responseClassName = cn(
      "size-full text-ui-base leading-[1.75] tracking-wide [&>*:first-child]:mt-0 [&>*:last-child]:mb-0",
      className,
    );
    const fallbackClassName = cn(responseClassName, "whitespace-pre-wrap break-words");
    const boundaryResetKey = useMemo(
      () =>
        renderStreaming
          ? `streaming:${streamdownMode}`
          : `${streamdownMode}:${renderSparkFileCitations ? "citations" : "plain"}:${hashMarkdownCacheKey(targetMarkdown)}`,
      [renderStreaming, renderSparkFileCitations, streamdownMode, targetMarkdown],
    );
    const boundaryScope = useMemo<MessageResponseBoundaryScope>(
      () => ({
        markdownLength: targetMarkdown.length,
        mode: streamdownMode,
        renderStreaming,
      }),
      [renderStreaming, streamdownMode, targetMarkdown.length],
    );
    const codeBlockTheme = useMemo(
      () => resolveMessageCodeTheme(theme, codePreviewSettings),
      [codePreviewSettings, theme],
    );
    const shikiTheme = useMemo(
      () =>
        [codePreviewSettings.lightTheme, codePreviewSettings.darkTheme] as [
          BundledTheme,
          BundledTheme,
        ],
      [codePreviewSettings.lightTheme, codePreviewSettings.darkTheme],
    );
    const streamdownRenderKey = useMemo(() => {
      return (
        buildMessageStreamdownRenderKey({
          attachmentReaderEpoch: getAttachmentReaderEpoch(readAttachment),
          codeBlockTheme,
          fontSizePx: codePreviewSettings.fontSizePx,
          renderSparkFileCitations,
          sessionId,
          workspacePath,
          workspaceHomePath,
          workspaceIdentity,
          workspaceRemoteSessionId,
          wrapLongLines,
        }) + (forceCodeWrap ? ":wrap-locked" : "")
      );
    }, [
      codeBlockTheme,
      codePreviewSettings.fontSizePx,
      wrapLongLines,
      forceCodeWrap,
      renderSparkFileCitations,
      readAttachment,
      sessionId,
      workspaceHomePath,
      workspacePath,
      workspaceIdentity,
      workspaceRemoteSessionId,
    ]);
    const messageComponents = useMemo(
      () => ({
        a: ({
          children,
          className: linkClassName,
          href,
          node: _node,
        }: ComponentProps<"a"> & { node?: unknown }) => {
          const resolvedHref =
            typeof href === "string" ? stripBalancedAssistantPathQuotes(href) : "";
          const fileLink = resolveMarkdownFileLink(workspacePath, resolvedHref, {
            homePath: workspaceHomePath,
          });

          if (fileLink && (onOpenFileLink || onOpenCodeViewer)) {
            const descriptor = resolveFileDisplayDescriptor(fileLink.path);
            const fileName = descriptor.fileName || getPathLeaf(fileLink.path);
            const labelText = extractLinkLabelText(children) || fileName;
            const fileLinkTarget = buildMessageFileLinkTarget({
              href: resolvedHref,
              path: fileLink.path,
              lineRanges: fileLink.lineRanges,
              label: labelText,
              workspacePath,
              workspaceIdentity,
              workspaceRemoteSessionId,
            });
            const fileIconSrc =
              fileLinkTarget.pathKind === "directory"
                ? FOLDER_FILE_ICON_SRC
                : descriptor.fileIconSrc;
            return (
              <MessageFileLink
                className={linkClassName}
                fileIconSrc={fileIconSrc}
                fileLink={fileLinkTarget}
                onOpen={() => {
                  if (onOpenFileLink) {
                    onOpenFileLink(fileLinkTarget);
                    return;
                  }
                  onOpenCodeViewer?.({
                    type: "file",
                    title: getPathLeaf(fileLink.path),
                    path: fileLink.path,
                    ...buildFileLinkLineFocus(fileLink.lineRanges),
                    workspacePath,
                    workspaceIdentity,
                    workspaceRemoteSessionId,
                  });
                }}
              />
            );
          }

          if (isExternalWebHref(resolvedHref) && onOpenExternalUrl) {
            return (
              <MessageExternalLink
                className={linkClassName}
                href={resolvedHref}
                onOpenExternalUrl={onOpenExternalUrl}
              >
                {children}
              </MessageExternalLink>
            );
          }

          return (
            <span
              className={cn(messageLinkClassName, linkClassName)}
              title={resolvedHref || undefined}
            >
              {children}
            </span>
          );
        },
        img: (imageProps: MarkdownImageProps) => (
          <MarkdownImage
            {...imageProps}
            workspacePath={workspacePath}
            workspaceHomePath={workspaceHomePath}
            sessionId={sessionId}
            readAttachment={readAttachment}
          />
        ),
        p: MarkdownImageParagraph,
        h1: (headingProps: MarkdownHeadingProps) => (
          <MessageMarkdownHeading {...headingProps} headingLevel="h1" />
        ),
        h2: (headingProps: MarkdownHeadingProps) => (
          <MessageMarkdownHeading {...headingProps} headingLevel="h2" />
        ),
        h3: (headingProps: MarkdownHeadingProps) => (
          <MessageMarkdownHeading {...headingProps} headingLevel="h3" />
        ),
        h4: (headingProps: MarkdownHeadingProps) => (
          <MessageMarkdownHeading {...headingProps} headingLevel="h4" />
        ),
        h5: (headingProps: MarkdownHeadingProps) => (
          <MessageMarkdownHeading {...headingProps} headingLevel="h5" />
        ),
        h6: (headingProps: MarkdownHeadingProps) => (
          <MessageMarkdownHeading {...headingProps} headingLevel="h6" />
        ),
        strong: ({
          className: strongClassName,
          node: _node,
          ...strongProps
        }: MarkdownStrongProps) => (
          <strong className={cn("font-medium", strongClassName)} {...strongProps} />
        ),
        code: ({
          children,
          className: codeClassName,
          node: _node,
          ...codeProps
        }: MarkdownCodeProps) => {
          const isBlockCode = "data-block" in codeProps;

          if (!isBlockCode) {
            return (
              <code
                className={cn(
                  "rounded-md bg-markdown-inline-code/50 mx-0.5 px-1.5 py-0.5 font-mono text-ui-sm",
                  codeClassName,
                )}
                {...codeProps}
              >
                {children}
              </code>
            );
          }

          const codeText = trimCodeFenceTrailingNewlines(extractCodeText(children));
          const language = getCodeLanguage(codeClassName);

          return (
            <CodeBlock
              className="my-4 border border-border bg-card"
              code={codeText}
              // Code fences in a streaming message are repeatedly split and remounted by Streamdown.
              // Highlighting starts only after the message finishes, avoiding the async highlighter stacking with message-stream updates to trigger React #185.
              enableSyntaxHighlighting={!renderStreaming}
              fontSizePx={codePreviewSettings.fontSizePx}
              language={language}
              renderMermaid={!renderStreaming}
              theme={codeBlockTheme}
              appTheme={theme}
              wrapLongLines={wrapLongLines}
            >
              <CodeBlockHeader
                className="pl-3 pr-2 pt-2"
                language={language}
                showWrapButton={!forceCodeWrap}
              />
            </CodeBlock>
          );
        },
        blockquote: MarkdownBlockquote,
        li: MarkdownListItem,
        ol: MarkdownOrderedList,
        table: MarkdownTable,
        tbody: MarkdownTableBody,
        td: MarkdownTableCell,
        th: MarkdownTableHead,
        thead: MarkdownTableHeader,
        tr: MarkdownTableRow,
        ul: MarkdownUnorderedList,
      }),
      [
        codeBlockTheme,
        codePreviewSettings.fontSizePx,
        wrapLongLines,
        forceCodeWrap,
        onOpenFileLink,
        onOpenCodeViewer,
        onOpenExternalUrl,
        readAttachment,
        renderStreaming,
        sessionId,
        theme,
        workspaceHomePath,
        workspacePath,
        workspaceIdentity,
        workspaceRemoteSessionId,
      ],
    );

    return (
      <MessageResponseMarkdownBoundary
        className={fallbackClassName}
        fallbackText={targetMarkdown}
        resetKey={boundaryResetKey}
        scope={boundaryScope}
      >
        <Streamdown
          key={streamdownRenderKey}
          className={responseClassName}
          // Streamdown itself is memoized, and its compare function ignores components. On an app light/dark switch,
          // codeBlockTheme only exists inside the custom code renderer's closure; without changing the key, the current task's already-mounted
          // markdown code blocks would not re-run the renderer and would regain the right theme only after switching tasks triggers a rebuild.
          // The artifact reader/session likewise only exists inside the img renderer's closure. When the permission context changes, the markdown
          // subtree must remount, releasing old blob URLs and ensuring later reads use only the current session's reader.
          // Finished messages used to keep running in streaming mode, which triggered remend's "unclosed markdown completion" on the body.
          // On a code fragment like `./src/**/*`, remend misjudged it as unclosed bold and appended `**` at the end.
          // A performance optimization once enabled block streaming mode for long historical messages too, to reuse the chunked cache; virtual scrolling / lazy rendering
          // frequently remounts historical messages, and in production some markdown then triggered React #185 inside Streamdown.
          // This is reined back in here: only real streaming output uses streaming parsing; finished content always uses static.
          mode={streamdownMode}
          components={messageComponents}
          parseIncompleteMarkdown={streaming}
          // Streamdown's built-in code renderer's highlighted-body repeatedly setStates between the highlighted result and the raw fallback,
          // and some historical messages triggered React #185 on restore. Markdown parsing is kept here,
          // but code blocks go through this project's own stable CodeBlock renderer instead.
          // Note: Streamdown's default link behavior stays disabled here, uniformly taken over by the custom a renderer above.
          // That way workspace file links and http/https external links both go through our own safe routing; other protocols stay unclickable.
          linkSafety={messageLinkSafety}
          plugins={streamdownPlugins}
          controls={STREAMDOWN_CONTROLS}
          // Streamdown's harden plugin marks file:// as [blocked] before the custom a renderer runs.
          // Here the file URI is first normalized into a local-path href, so resolveMarkdownFileLink uniformly takes the preview / file-tree opening path later.
          rehypePlugins={messageRehypePluginsWithReveal}
          remarkPlugins={messageRemarkPlugins}
          shikiTheme={shikiTheme}
          // The markdown body's streaming fade-in made whole stretches of historical text flicker again on re-render.
          // The streaming parse mode is kept here, but Streamdown's built-in animation is disabled (its stylesheet was never imported, it has no cap,
          // and it cannot adapt its speed). The word-by-word body reveal is handled by messageRehypePluginsWithReveal above.
          animated={false}
          isAnimating={false}
        >
          {targetMarkdown}
        </Streamdown>
      </MessageResponseMarkdownBoundary>
    );
  },
  messageResponsePropsAreEqual,
);

MessageResponse.displayName = "MessageResponse";

export type MessageToolbarProps = ComponentProps<"div">;

export const MessageToolbar = ({ className, children, ...props }: MessageToolbarProps) => (
  <div className={cn("mt-4 flex w-full items-center justify-between gap-4", className)} {...props}>
    {children}
  </div>
);
