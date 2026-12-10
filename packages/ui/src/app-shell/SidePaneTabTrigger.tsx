import { SPARK_AGENT_PROVIDER } from "@spark/shared";
import { useSubagents } from "@/hooks/useSubagents.js";
import { SUBAGENT_WORKFLOW_COLOR } from "@/lib/subagentColors.js";
import {
  WorkflowAgentFace,
  SubagentCollectionIcon,
} from "@/components/workflow-timeline/WorkflowAgentFace.js";
/* oxlint-disable eslint(max-lines) -- the sidebar tab trigger centrally maintains drag, context menu and assorted icons; this change only adds Browser residency test attributes, not splitting existing interactions for line count. */
import { useRef, type CSSProperties } from "react";
import { useSortable } from "@dnd-kit/sortable";
import { CSS } from "@dnd-kit/utilities";
import {
  FolderOpenIcon,
  PuzzleIcon,
  BotMessageSquareIcon,
  BugIcon,
  FileIcon,
  FileCode2Icon,
  FileDiffIcon,
  MapIcon,
  MessageSquareTextIcon,
  PlugIcon,
  NotepadTextIcon,
  PackageIcon,
  PaletteIcon,
  ScrollTextIcon,
  ShieldCheckIcon,
  SquareTerminalIcon,
  TerminalIcon,
  WaypointsIcon,
  Workflow as WorkflowIcon,
  XIcon,
} from "lucide-react";
import { cn } from "@/components/lib/utils.js";
import {
  ContextMenu,
  ContextMenuContent,
  ContextMenuItem,
  ContextMenuTrigger,
} from "@/components/ui/context-menu.js";
import { TabsTrigger } from "@/components/ui/tabs.js";
import { FileDisplayIcon, resolveFileDisplayDescriptor } from "@/lib/fileDisplay.js";
import type { WorkspaceSidePaneTab } from "@/lib/workspaceSidePane.js";
import { Button } from "@/components/ui/button.js";
import { BrowserUseTabIcon } from "@/app-shell/BrowserUseTabIcon.js";
import { BrowserTabFavicon } from "@/app-shell/BrowserTabFavicon.js";
import { SidePaneTabTitleTooltip } from "@/app-shell/SidePaneTabTitleTooltip.js";
import { resolveExtensionIcon, resolveLocalizedText } from "@/extension-slots/index.js";

// Tabs line up at 156px equal width by default; when space runs short they shrink evenly with identical grow/shrink parameters down to 60px,
// after which the outer scroll container takes the overflow, keeping title length from changing each tab's width.
// With no independent cap on the title, a long web page title keeps widening the tab; both the main tab and the drag overlay clamp only the title body, keeping icons, badges and the close button from being squeezed.
export function SortableSidePaneTabTrigger({
  tab,
  title,
  closeTabLabel,
  closeTabMenuLabel,
  closeOtherTabsLabel,
  closeAllTabsLabel,
  diffBadgeLabel,
  isActive,
  onActivateTab,
  onCloseTab,
  onCloseOtherTabs,
  onCloseAllTabs,
  canCloseOtherTabs,
}: {
  tab: WorkspaceSidePaneTab;
  title: string;
  closeTabLabel: string;
  closeTabMenuLabel: string;
  closeOtherTabsLabel: string;
  closeAllTabsLabel: string;
  diffBadgeLabel: string;
  isActive: boolean;
  onActivateTab: (tabId: string) => void;
  onCloseTab: (tabId: string) => void;
  onCloseOtherTabs: (tabId: string) => void;
  onCloseAllTabs: () => void;
  canCloseOtherTabs: boolean;
}) {
  const wasDraggingRef = useRef(false);
  const { attributes, listeners, setNodeRef, transform, transition, isDragging } = useSortable({
    id: tab.id,
  });
  const normalizedTransform = transform
    ? {
        ...transform,
        // Horizontal tabs are fixed-height controls; dragging allows only horizontal displacement.
        // dnd-kit carries scale info; clamp it back to 1 here, keeping the tab from being temporarily compressed or stretched.
        scaleX: 1,
        scaleY: 1,
      }
    : null;
  const style: CSSProperties = {
    transform: CSS.Transform.toString(normalizedTransform),
    transition,
    zIndex: isDragging ? 10 : undefined,
    opacity: isDragging ? 0.85 : 1,
  };

  if (isDragging) {
    wasDraggingRef.current = true;
  }

  const tabTrigger = (
    <TabsTrigger value={tab.id} asChild>
      <div
        ref={setNodeRef}
        data-side-pane-tab-id={tab.id}
        data-browser-tab-residency={"residency" in tab ? tab.residency : undefined}
        data-active={isActive ? "" : undefined}
        data-state={isActive ? "active" : "inactive"}
        style={style}
        {...attributes}
        {...listeners}
        onPointerDown={(event) => {
          listeners?.onPointerDown?.(event);
          // A side pane tab has its own close button, so the outer layer cannot render as a button.
          // Otherwise it becomes button nested in button, which browsers correct in production builds, misaligning tab/close/drag events.
          // Here TabsTrigger asChild carries the Radix state, the real DOM becomes a div, and the close button stays a native button.
          event.preventDefault();
        }}
        onClick={(event) => {
          // Browsers may dispatch both click and auxclick for a middle-click; intercept at the click stage first,
          // avoiding activating an inactive tab before closing it.
          if (event.button === 1) {
            event.preventDefault();
            event.stopPropagation();
            return;
          }

          if (wasDraggingRef.current) {
            wasDraggingRef.current = false;
            event.preventDefault();
            return;
          }

          onActivateTab(tab.id);
        }}
        onAuxClick={(event) => {
          if (event.button !== 1) return;

          // Side Pane tabs used to have only left-click activation and an explicit close button; middle-click would trigger
          // the browser's default auto-scroll, and some browsers would activate the tab first. Now uniformly at the auxclick stage
          // we cancel the default and close the target tab, keeping the active tab unchanged.
          event.preventDefault();
          event.stopPropagation();
          onCloseTab(tab.id);
        }}
        className={cn(
          "group relative inline-flex items-center gap-1 [corner-shape:superellipse(1.5)]",
          "flex-[1_1_9.75rem] !h-7 min-w-15 max-w-39 justify-start overflow-hidden rounded-md border px-1.5 pr-2 text-ui-base font-medium whitespace-nowrap transition-all focus-visible:border-ring focus-visible:ring-[3px] focus-visible:ring-ring/50 focus-visible:outline-1 focus-visible:outline-ring",
          "!border-transparent !bg-transparent text-foreground-subtle !rounded-lg",
          "hover:text-foreground",
          !isActive && "hover:!bg-hover",
          // With TabsTrigger asChild wrapped further by ContextMenuTrigger, Radix's active marker does not reliably land on the real tab div.
          // Here a controlled isActive backfills data-active / data-state, so Tailwind's active variant can hit.
          "data-active:!bg-selected data-active:text-foreground data-active:shadow-[0_1px_2px_-1px_rgb(0_0_0/0.08)]",
          "cursor-default",
          isDragging && "cursor-grabbing shadow-md",
        )}
      >
        <SidePaneTabItemContent
          tab={tab}
          title={title}
          diffBadgeLabel={diffBadgeLabel}
          closeVisible={isActive}
          revealCloseOnHover
        />
        <Button
          type="button"
          variant="ghost"
          size="icon-xs"
          aria-label={closeTabLabel}
          className={cn(
            "absolute right-1 top-1/2 -translate-y-1/2 rounded-md",
            !isActive &&
              "pointer-events-none opacity-0 group-hover:pointer-events-auto group-hover:opacity-100 group-focus-within:pointer-events-auto group-focus-within:opacity-100",
          )}
          onPointerDown={(event) => {
            event.stopPropagation();
          }}
          onClick={(event) => {
            event.preventDefault();
            event.stopPropagation();
            onCloseTab(tab.id);
          }}
        >
          <XIcon className="size-3" />
        </Button>
      </div>
    </TabsTrigger>
  );

  return (
    <ContextMenu>
      <SidePaneTabTitleTooltip isDragging={isDragging} title={title}>
        <ContextMenuTrigger asChild>{tabTrigger}</ContextMenuTrigger>
      </SidePaneTabTitleTooltip>
      <ContextMenuContent className="w-44">
        <ContextMenuItem onSelect={() => onCloseTab(tab.id)}>{closeTabMenuLabel}</ContextMenuItem>
        <ContextMenuItem disabled={!canCloseOtherTabs} onSelect={() => onCloseOtherTabs(tab.id)}>
          {closeOtherTabsLabel}
        </ContextMenuItem>
        <ContextMenuItem onSelect={onCloseAllTabs}>{closeAllTabsLabel}</ContextMenuItem>
      </ContextMenuContent>
    </ContextMenu>
  );
}

export function SidePaneTabDragOverlay({
  tab,
  title,
  diffBadgeLabel,
}: {
  tab: WorkspaceSidePaneTab;
  title: string;
  diffBadgeLabel: string;
}) {
  return (
    <div
      className={cn(
        "inline-flex !h-7 w-39 min-w-15 max-w-39 items-center justify-start gap-1.5 whitespace-nowrap rounded-lg border border-transparent bg-selected px-1.5 pr-1 text-ui-base font-medium text-foreground shadow-md",
        "cursor-grabbing [corner-shape:superellipse(1.5)]",
      )}
    >
      <SidePaneTabItemContent tab={tab} title={title} diffBadgeLabel={diffBadgeLabel} />
    </div>
  );
}

function SidePaneTabItemContent({
  tab,
  title,
  diffBadgeLabel,
  closeVisible = false,
  revealCloseOnHover = false,
}: {
  tab: WorkspaceSidePaneTab;
  title: string;
  diffBadgeLabel: string;
  closeVisible?: boolean;
  revealCloseOnHover?: boolean;
}) {
  return (
    <span
      data-side-pane-tab-content=""
      className={cn(
        "flex min-w-0 flex-1 items-center gap-1 overflow-hidden whitespace-nowrap [mask-image:linear-gradient(to_right,black_calc(100%-var(--tab-fade-offset)-0.5rem),transparent_calc(100%-var(--tab-fade-offset)))]",
        closeVisible ? "[--tab-fade-offset:1.25rem]" : "[--tab-fade-offset:0px]",
        revealCloseOnHover &&
          "group-hover:[--tab-fade-offset:1.25rem] group-focus-within:[--tab-fade-offset:1.25rem]",
      )}
    >
      <span className="flex size-4 shrink-0 items-center justify-center">
        <SidePaneTabIcon tab={tab} />
      </span>
      <span data-side-pane-tab-title="" className="shrink-0 whitespace-nowrap">
        {title}
      </span>
      {isDiffPreviewTab(tab) ? (
        <span className="ml-0.5 shrink-0 rounded-full border border-border bg-surface px-1 py-0 text-ui-xs leading-3 text-foreground-subtle">
          {diffBadgeLabel}
        </span>
      ) : null}
    </span>
  );
}

function isDiffPreviewTab(tab: WorkspaceSidePaneTab): boolean {
  return (
    tab.type === "code-viewer" &&
    (tab.source.type === "patch" || tab.source.type === "multi-file-diff")
  );
}

export function SidePaneTabIcon({ tab }: { tab: WorkspaceSidePaneTab }) {
  if (tab.type === "file-manager") return <FolderOpenIcon className="size-3.5" />;
  // The plan-detail tab is opened by the switch-mode (ExitPlanMode) tool call card, whose source card
  // uses NotepadTextIcon; the tab must match its source, avoiding an icon jump after click. Not ListChecksIcon:
  // that would collide with the status panel Todo section's icon, and semantically leans todo rather than a plan document.
  if (tab.type === "plan-detail") {
    return <NotepadTextIcon className="size-3.5" />;
  }
  if (tab.type === "plugin-ui") {
    return <PlugIcon className="size-3.5" />;
  }
  if (tab.type === "extension-view") {
    // Only whitelisted icons render; everything else gets the generic plugin icon (DESIGN.md "Extension slots").
    const Icon = resolveExtensionIcon(tab.icon);
    return <Icon className="size-3.5" />;
  }
  if (tab.type === "extension-logs") return <ScrollTextIcon className="size-3.5" />;
  // Same convention: the source card (CreateWorkflow) uses lucide Workflow, and the tab must match it.
  if (tab.type === "workflow-run") {
    return <WorkflowIcon className="size-3.5" />;
  }
  // The run catalog and a single run's details use different icons, distinguishing a list entry from one run.
  if (tab.type === "workflow-directory") {
    return <WorkflowIcon className="size-4" />;
  }
  // An actor transcript is "one actor's conversation record": neither a whole run (Workflow) nor a sub-agent
  // session (Bot). The three must be distinguishable at a glance on the tab strip - their visibility and reclamation semantics all differ.
  if (tab.type === "workflow-actor-session") {
    return <BotMessageSquareIcon className="size-3.5" />;
  }
  // Script transcript and script pill share the same glyph (terminal): source and tab match, no jump on open.
  if (tab.type === "workflow-workspace") {
    return <TerminalIcon className="size-3.5" />;
  }
  // Varying the artifact tab's icon **by kind** is wrong: tab-strip icons must be stable before opening (when a tab restores from memory
  // its metadata has not been read back yet). So one fixed "deliverable" icon; kind distinction belongs to the tab's inner header and cards.
  if (tab.type === "workflow-artifact") {
    return <PackageIcon className="size-3.5" />;
  }
  if (tab.type === "selection-side-chat") {
    return <MessageSquareTextIcon className="size-3.5" />;
  }
  if (tab.type === "subagent-session") {
    return <SubagentTabAvatar tab={tab} />;
  }

  if (tab.type === "subagent-directory") {
    // The label entry uses 16px, needing to override the shared avatar's default 20px minimum size.
    return <SubagentCollectionIcon className="size-4 min-h-4! min-w-4!" />;
  }

  if (tab.type === "browser") {
    return <BrowserTabFavicon faviconUrl={tab.faviconUrl} />;
  }

  if (tab.type === "browser-permissions") {
    return <ShieldCheckIcon className="size-3.5" />;
  }

  if (tab.type === "git") {
    return <FileDiffIcon className="size-3.5" />;
  }

  if (tab.type === "treemapping") {
    return <MapIcon className="size-3.5" />;
  }

  if (tab.type === "whiteboard") {
    return <PaletteIcon className="size-3.5" />;
  }

  if (tab.type === "model-trajectory") {
    return <WaypointsIcon className="size-3.5" />;
  }

  if (tab.type === "new-tab") return <FileIcon className="size-3.5" />;
  if (tab.type === "plugin-market") return <PuzzleIcon className="size-3.5" />;

  if (tab.type === "developer-tools") {
    return <BugIcon className="size-3.5" />;
  }

  if (tab.type === "terminal" || tab.type === "bash-output") {
    return <SquareTerminalIcon className="size-3.5" />;
  }

  // Same as getSidePaneTabTitle - a browser-use tab has no source, and without intercepting here it would fall through
  // to `tab.source.type` below and crash reading undefined.type.
  // After agent navigation, faviconUrl is backfilled by the <webview> favicon event, showing the real icon like a human browser tab;
  // default (about:blank/not fetched) falls back to the globe icon.
  if (tab.type === "browser-use") {
    return <BrowserUseTabIcon tab={tab} />;
  }

  if (tab.source.type === "patch") {
    const fileDisplayTarget = getPatchFileDisplayTarget(tab.source);
    if (fileDisplayTarget) {
      const descriptor = resolveFileDisplayDescriptor(fileDisplayTarget);
      return <FileDisplayIcon src={descriptor.fileIconSrc} size={14} className="shrink-0" />;
    }

    return <FileDiffIcon className="size-3.5" />;
  }

  if (tab.source.type === "multi-file-diff") {
    if (tab.source.path) {
      const descriptor = resolveFileDisplayDescriptor(tab.source.path);
      return <FileDisplayIcon src={descriptor.fileIconSrc} size={14} className="shrink-0" />;
    }

    return <FileDiffIcon className="size-3.5" />;
  }

  if (tab.source.path) {
    const descriptor = resolveFileDisplayDescriptor(tab.source.path);
    return <FileDisplayIcon src={descriptor.fileIconSrc} size={14} className="shrink-0" />;
  }

  return <FileCode2Icon className="size-3.5" />;
}

function isUsablePatchFileTarget(target: string | null | undefined): target is string {
  const trimmedTarget = target?.trim();
  return Boolean(trimmedTarget && trimmedTarget !== "/dev/null");
}

function unquoteDiffPath(path: string): string {
  const trimmedPath = path.trim();
  if (trimmedPath.length >= 2 && trimmedPath.startsWith('"') && trimmedPath.endsWith('"')) {
    return trimmedPath.slice(1, -1);
  }

  return trimmedPath;
}

function stripDiffPathPrefix(path: string): string {
  const unquotedPath = unquoteDiffPath(path);
  if (unquotedPath.startsWith("a/") || unquotedPath.startsWith("b/")) {
    return unquotedPath.slice(2);
  }

  return unquotedPath;
}

function parseDiffHeaderPath(headerValue: string): string | null {
  const trimmedValue = headerValue.trim();
  if (!trimmedValue) {
    return null;
  }

  if (trimmedValue.startsWith('"')) {
    const quotedPathMatch = trimmedValue.match(/^"((?:\\.|[^"\\])+)"/);
    return quotedPathMatch?.[1] ? stripDiffPathPrefix(quotedPathMatch[1]) : null;
  }

  const pathWithoutTimestamp = trimmedValue.split("\t", 1)[0]?.trim();
  return pathWithoutTimestamp ? stripDiffPathPrefix(pathWithoutTimestamp) : null;
}

function parseDiffGitLinePath(line: string): string | null {
  const gitPathMatch = line.match(
    /^diff --git (?:"((?:\\.|[^"\\])*)"|(\S+)) (?:"((?:\\.|[^"\\])*)"|(\S+))$/,
  );
  const nextPath = gitPathMatch?.[3] ?? gitPathMatch?.[4];
  const previousPath = gitPathMatch?.[1] ?? gitPathMatch?.[2];
  const normalizedNextPath = nextPath ? stripDiffPathPrefix(nextPath) : null;
  if (isUsablePatchFileTarget(normalizedNextPath)) {
    return normalizedNextPath;
  }

  const normalizedPreviousPath = previousPath ? stripDiffPathPrefix(previousPath) : null;
  return isUsablePatchFileTarget(normalizedPreviousPath) ? normalizedPreviousPath : null;
}

function getPatchHeaderFileDisplayTarget(patch: string): string | null {
  for (const line of patch.split(/\r?\n/)) {
    const diffGitTarget = parseDiffGitLinePath(line);
    if (diffGitTarget) {
      return diffGitTarget;
    }

    if (line.startsWith("+++ ")) {
      const nextFileTarget = parseDiffHeaderPath(line.slice(4));
      if (isUsablePatchFileTarget(nextFileTarget)) {
        // Some file diff sources carry no path, and the title may be just "Diff".
        // Here we take the real filename from the unified diff's file header, then hand it to fileDisplay to resolve the file-type icon.
        return nextFileTarget;
      }
    }
  }

  for (const line of patch.split(/\r?\n/)) {
    if (!line.startsWith("--- ")) {
      continue;
    }

    const previousFileTarget = parseDiffHeaderPath(line.slice(4));
    if (isUsablePatchFileTarget(previousFileTarget)) {
      return previousFileTarget;
    }
  }

  return null;
}

export function getPatchFileDisplayTarget(source: {
  path?: string;
  title: string;
  patch: string;
}): string | null {
  if (isUsablePatchFileTarget(source.path)) {
    return source.path;
  }

  const patchHeaderTarget = getPatchHeaderFileDisplayTarget(source.patch);
  if (patchHeaderTarget) {
    return patchHeaderTarget;
  }

  // Diffs for added/deleted files sometimes pass source.path as /dev/null.
  // /dev/null is not a business filename; using it directly for icon detection would always land on document. Here we fall back to title only when the path is invalid.
  return isUsablePatchFileTarget(source.title) ? source.title : null;
}

export function getSidePaneTabTitle(
  tab: WorkspaceSidePaneTab,
  formatMessage: (descriptor: { id: string }, values?: Record<string, string>) => string,
  /** Extension view titles map by language, read at render time in the current UI language. */
  locale = "en-US",
): string {
  if (tab.type === "plan-detail") {
    return formatMessage({ id: "planTool.panel.planTab" });
  }
  // The display name is a fallback frozen when the card opened; run identity is always the runId (that segment in the tab id).
  if (tab.type === "workflow-run") {
    return tab.workflowName?.trim() || formatMessage({ id: "sidePane.workflowRun" });
  }
  if (tab.type === "workflow-directory") {
    return formatMessage({ id: "sidePane.workflowDirectory" });
  }
  // The instance ordinal must stay in the title: instances of the same lane family share the one name in the script, and without the ordinal the tab strip would show
  // two indistinguishable "reviewer" tabs. Concatenated, not a localized template - per the selection-side-chat precedent.
  if (tab.type === "workflow-actor-session") {
    const name = tab.actorName?.trim() || formatMessage({ id: "sidePane.workflowActor" });
    return `${name} #${tab.ordinal}`;
  }
  // The title is the run name (one script transcript per run); the type label "Script steps" lives in the tooltip.
  if (tab.type === "workflow-workspace") {
    return tab.workflowName?.trim() || formatMessage({ id: "sidePane.workflowScript" });
  }
  // The display name is a fallback frozen at open time; artifact identity is always (runId, artifactId) (those two segments in the tab id).
  if (tab.type === "workflow-artifact") {
    return (
      tab.title?.trim() || tab.artifactId || formatMessage({ id: "sidePane.workflowArtifact" })
    );
  }
  if (tab.type === "selection-side-chat") {
    return `${formatMessage({ id: "sidePane.selectionChat" })} ${tab.ordinal}`;
  }
  if (tab.type === "subagent-session") {
    return tab.title?.trim() || formatMessage({ id: "sidePane.subagent" });
  }

  if (tab.type === "subagent-directory") {
    return formatMessage({ id: "sidePane.subagentDirectory" });
  }

  if (tab.type === "browser") {
    const pageTitle = tab.title?.trim();
    return pageTitle || formatMessage({ id: "browser.title" });
  }

  if (tab.type === "browser-permissions") {
    return formatMessage({ id: "browser.permission.settings" });
  }

  if (tab.type === "git") {
    return formatMessage({ id: "sidePane.review" });
  }

  if (tab.type === "treemapping") {
    return formatMessage({ id: "treemapping.title" });
  }

  if (tab.type === "whiteboard") {
    return tab.title || formatMessage({ id: "whiteboard.title" });
  }

  if (tab.type === "model-trajectory") {
    return tab.title?.trim() || formatMessage({ id: "modelTrajectory.title" });
  }

  if (tab.type === "new-tab") return formatMessage({ id: "sidePane.newTab" });
  if (tab.type === "plugin-market") return formatMessage({ id: "workspace.openPluginsSettings" });

  if (tab.type === "developer-tools") {
    return formatMessage({ id: "developerTools.title" });
  }

  if (tab.type === "terminal" || tab.type === "bash-output") {
    return tab.title || formatMessage({ id: "terminal.title" });
  }

  // The browser-use tab was not dispatched here before and would fall through to `tab.source.title` at the bottom,
  // but a browser-use tab has no source field -> reading undefined.title triggered a React crash (taking down the whole workspace subtree).
  // Use the page title (backfilled by getState after agent navigation), defaulting to the browser.title copy.
  if (tab.type === "browser-use") {
    return tab.title?.trim() || formatMessage({ id: "browser.title" });
  }

  if (tab.type === "plugin-ui") {
    return tab.title.trim() || formatMessage({ id: "sidePane.pluginUi" });
  }

  if (tab.type === "extension-view") {
    return (
      resolveLocalizedText(tab.title, locale) || formatMessage({ id: "extensions.view.title" })
    );
  }

  if (tab.type === "extension-logs") return formatMessage({ id: "extensions.logs.title" });

  if (tab.type === "file-manager")
    return tab.source?.title || formatMessage({ id: "fileManager.title" });
  return tab.source.title || formatMessage({ id: "codeViewer.title" });
}

function SubagentTabAvatar({
  tab,
}: {
  tab: Extract<WorkspaceSidePaneTab, { type: "subagent-session" }>;
}) {
  const { agents } = useSubagents(tab.workspacePath, SPARK_AGENT_PROVIDER, tab.workspaceIdentity);
  const key = tab.subagentType.trim().toLowerCase();
  const color = agents.find(
    (agent) => agent.name.trim().toLowerCase() === key || agent.id.trim().toLowerCase() === key,
  )?.color;
  return (
    <WorkflowAgentFace
      avatarIndex={undefined}
      name={tab.subagentType}
      color={color ? SUBAGENT_WORKFLOW_COLOR[color] : undefined}
      status={undefined}
      idle
      // The avatar's default minimum size is 20px; compact labels must override it too, or size does not take effect.
      className="size-3.5 min-h-3.5! min-w-3.5!"
    />
  );
}
