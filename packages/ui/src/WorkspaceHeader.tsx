import type {
  SparkProvider,
  SparkTaskMeta,
  SparkTaskChangeSummary,
  EditorInfo,
  GitRepositorySummary,
  RemoteTarget,
  UserInfo,
} from "@spark/shared";
import { useState } from "react";
import { TID_WORKSPACE_HEADER } from "@spark/shared/test-ids";
import type { ConversationDropTargetController } from "@/v4/composer/conversationDropTarget.js";
import { cn } from "@/components/lib/utils.js";
import {
  WorkspaceHeaderActionSection,
  type WorkspaceHeaderState,
  WorkspaceHeaderTitleSection,
} from "@/WorkspaceHeaderSections.js";
import type { WorkspaceHeaderVariant } from "@/WorkspaceHeaderSections/shared.js";
import { useNativeEdgeCursorAvailable } from "@/nativeEdgeCursor.js";
import { isTopBarAutoHideEnabled, requestTopBarReveal, useTopBarRevealed } from "@/topBarAutoHide.js";

/**
 * When the sidebar is collapsed, the top-left overlay (sidebar toggle, forward/back, new, update) covers the content area's top bar, which needs the left whitespace yielded here.
 * WorkspaceHeader and the Side Pane full view's tab bar share this rule.
 */
export function resolveTopOverlayLeadingPaddingClass({
  isSidebarVisible,
  isMacDesktop,
  isMacFullscreen,
  hasUpdateReady,
}: {
  isSidebarVisible: boolean;
  isMacDesktop?: boolean;
  isMacFullscreen?: boolean;
  hasUpdateReady?: boolean;
}): string | false {
  if (isSidebarVisible) return false;
  if (isMacDesktop) {
    if (hasUpdateReady) return isMacFullscreen ? "pl-48" : "pl-66";
    return isMacFullscreen ? "pl-38" : "pl-58";
  }
  return hasUpdateReady ? "pl-44" : "pl-38";
}

export function WorkspaceHeader({
  variant = "task",

  draftDropTargetController,
  readOnlyReason,
  workspaceAbsPath,
  remoteSessionId,
  workspaceIdentity,
  remoteTarget,
  localWorkspacePath,
  projectName,
  activeTaskTitle,
  activeTaskChangeSummary,
  hasUpdateReady,
  activeTaskId,
  user,
  activeTraceId,
  activeSessionId,
  activeTaskProvider,
  resolvedActiveTaskMeta,
  sessionLogPath,
  nativeSessionLogProvider,
  nativeSessionLogPath,
  nativeSessionLogExists,
  nativeSessionLogLoading,
  providerWorkspaceConfigPath,
  providerWorkspaceConfigExists,
  providerWorkspaceConfigLoading,
  workspaceHeaderState,
  gitSummary,
  gitDirtyFileCount,
  isMacDesktop,
  isMacFullscreen,
  isWindowsDesktop,
  isWebRemoteControl = false,

  isDesktop,
  simplifyForNarrowRemote = false,
  isSidebarVisible,
  isTerminalOpen,
  isSidePaneOpen,
  onRefreshGit,
  onToggleTerminal,
  onToggleSidePane,
  toggleSidePaneShortcutLabel,
  onReloadSession,
  reloadSessionDisabled,
  reloadSessionPending,
}: {
  variant?: WorkspaceHeaderVariant;
  draftDropTargetController?: ConversationDropTargetController | null;
  readOnlyReason?: string;
  workspaceAbsPath: string;
  remoteSessionId?: string;
  workspaceIdentity?: string;
  remoteTarget?: RemoteTarget;
  localWorkspacePath?: string;
  projectName: string;
  activeTaskTitle: string;
  activeTaskChangeSummary?: SparkTaskChangeSummary | null;
  hasUpdateReady: boolean;
  activeTaskId: string | null;
  user?: UserInfo | null;
  activeTraceId: string | null;
  activeSessionId: string | null;
  activeTaskProvider: SparkProvider | null;
  resolvedActiveTaskMeta?: SparkTaskMeta | null;
  sessionLogPath: string | null;
  nativeSessionLogProvider: SparkProvider | null;
  nativeSessionLogPath: string | null;
  nativeSessionLogExists: boolean;
  nativeSessionLogLoading: boolean;
  providerWorkspaceConfigPath: string | null;
  providerWorkspaceConfigExists: boolean;
  providerWorkspaceConfigLoading: boolean;
  workspaceHeaderState: WorkspaceHeaderState;
  gitSummary: GitRepositorySummary;
  gitDirtyFileCount: number;
  isMacDesktop?: boolean;
  isMacFullscreen?: boolean;
  isWindowsDesktop?: boolean;
  reserveWindowControls?: boolean;
  isWebRemoteControl?: boolean;
  windowsWindowControlsRightPaddingPx?: number;
  isDesktop?: boolean;
  simplifyForNarrowRemote?: boolean;
  isSidebarVisible: boolean;
  isTerminalOpen: boolean;
  isSidePaneOpen: boolean;
  onRefreshGit: () => void;
  onToggleTerminal: () => void;
  onToggleBrowser: () => void;
  onToggleSidePane: () => void;
  toggleSidePaneShortcutLabel?: string;
  onReloadSession: (options?: {
    resumeTaskId?: string | null;
    provider?: SparkProvider | null;
  }) => void | Promise<void>;
  reloadSessionDisabled?: boolean;
  reloadSessionPending?: boolean;
  onCreateTask: () => void;
  onOpenWorkspace: () => void;
  allowOpenWorkspace?: boolean;
}) {
  const [selectedEditor, setSelectedEditor] = useState<EditorInfo | null>(null);
  // Linux and Windows share the inline window controls; the old floating controls' title-bar area is no longer reserved.
  const usesInlineWindowControls = Boolean(isWindowsDesktop || (isDesktop && !isMacDesktop));
  const headerWindowControlsPaddingClass = resolveTopOverlayLeadingPaddingClass({
    isSidebarVisible,
    isMacDesktop,
    isMacFullscreen,
    hasUpdateReady,
  });

  // Windows/Linux desktop only: collapsed until the mouse reaches the top edge (default ON).
  const autoHideEnabled = usesInlineWindowControls && !isWebRemoteControl && isTopBarAutoHideEnabled();
  const topBarRevealed = useTopBarRevealed(autoHideEnabled);
  // v15: reactive, so the fallback hover strip unmounts as soon as the real native feed proves alive.
  const nativeEdgeCursorAvailable = useNativeEdgeCursorAvailable();

  return (
    <>
    {autoHideEnabled && !topBarRevealed && !nativeEdgeCursorAvailable ? (
      // Full-width hover strip along the top edge (no-drag, so the window drag region cannot swallow the pointer).
      <div
        aria-hidden="true"
        data-top-bar-hover-strip="true"
        onPointerEnter={requestTopBarReveal}
        onMouseEnter={requestTopBarReveal}
        className="fixed inset-x-0 top-0 z-[44] h-8 bg-transparent [app-region:no-drag]"
      />
    ) : null}
    <header
      data-testid={TID_WORKSPACE_HEADER}
      data-workspace-header-variant={variant}
      data-top-bar-auto-hide={autoHideEnabled ? (topBarRevealed ? "revealed" : "collapsed") : undefined}
      className={cn(
        "@container/workspace-header relative flex w-full shrink-0 border-b",
        // Zen compact mode: the collapsed strip stays in layout (8px), is drag area and hover target, and grows in layout
        // (height 0.15s ease-in-out) with the contents fading in (opacity 0.15s ease-in-out), instead of sliding over the page.
        // v15: the strip and the revealed bar use the window bezel colour, so the bar reads as the bezel coming down.
        autoHideEnabled
          ? "overflow-hidden bg-background-win-alt transition-[height] duration-150 ease-in-out motion-reduce:transition-none"
          : "h-12",
        autoHideEnabled && (topBarRevealed ? "h-9" : "h-2 border-transparent"),
        variant === "draft" ? "border-transparent" : "border-border/50",
      )}
    >
      {variant === "draft" && draftDropTargetController?.active ? (
        <div
          className="absolute inset-0 z-40 bg-accent/55 backdrop-blur-sm pointer-events-auto [app-region:no-drag]"
          data-testid="new-task-draft-drop-mask"
          onDragOver={draftDropTargetController.onDragOver}
          onDragLeave={draftDropTargetController.onDragLeave}
          onDrop={draftDropTargetController.onDrop}
        />
      ) : null}
      <div
        className={cn(
          // Runtime logging confirmed the padding animation after a sidebar toggle still triggers layout every frame; the reserved space lands together with the sidebar.
          autoHideEnabled ? "flex h-9 flex-1 min-w-0 items-center justify-between gap-2 overflow-hidden px-2 py-0.5 [app-region:drag]" : "flex h-12 flex-1 min-w-0 items-center justify-between gap-2 overflow-hidden p-2 [app-region:drag]",
          autoHideEnabled && "transition-opacity duration-150 ease-in-out motion-reduce:transition-none",
          autoHideEnabled && !topBarRevealed && "opacity-0",
          // With the old caption menu removed, the right margin cannot keep being zeroed, or the terminal button would press against the panel border.
          headerWindowControlsPaddingClass,
        )}
      >
        {variant === "task" || remoteTarget || workspaceIdentity || remoteSessionId ? (
          <WorkspaceHeaderTitleSection
            variant={variant}
            readOnlyReason={readOnlyReason}
            workspaceAbsPath={workspaceAbsPath}
            remoteSessionId={remoteSessionId}
            workspaceIdentity={workspaceIdentity}
            remoteTarget={remoteTarget}
            localWorkspacePath={localWorkspacePath}
            projectName={projectName}
            activeTaskTitle={activeTaskTitle}
            activeTaskChangeSummary={activeTaskChangeSummary}
            activeTaskId={activeTaskId}
            activeTraceId={activeTraceId}
            activeSessionId={activeSessionId}
            activeTaskProvider={activeTaskProvider}
            resolvedActiveTaskMeta={resolvedActiveTaskMeta}
            gitSummary={gitSummary}
            gitDirtyFileCount={gitDirtyFileCount}
            sessionLogPath={sessionLogPath}
            nativeSessionLogProvider={nativeSessionLogProvider}
            nativeSessionLogPath={nativeSessionLogPath}
            nativeSessionLogExists={nativeSessionLogExists}
            nativeSessionLogLoading={nativeSessionLogLoading}
            providerWorkspaceConfigPath={providerWorkspaceConfigPath}
            providerWorkspaceConfigExists={providerWorkspaceConfigExists}
            providerWorkspaceConfigLoading={providerWorkspaceConfigLoading}
            workspaceHeaderState={workspaceHeaderState}
            isMacDesktop={isMacDesktop}
            isMacFullscreen={isMacFullscreen}
            isWindowsDesktop={isWindowsDesktop}
            isWebRemoteControl={isWebRemoteControl}
            simplifyForNarrowRemote={simplifyForNarrowRemote}
            selectedEditor={selectedEditor}
            onReloadSession={onReloadSession}
            reloadSessionDisabled={reloadSessionDisabled}
            reloadSessionPending={reloadSessionPending}
            onRefreshGit={onRefreshGit}
          />
        ) : (
          <div className="min-w-0 flex-1" aria-hidden="true" />
        )}
        <WorkspaceHeaderActionSection
          variant={variant}
          activeTaskId={activeTaskId}
          user={user}
          readOnlyReason={readOnlyReason}
          workspaceAbsPath={workspaceAbsPath}
          workspaceIdentity={workspaceIdentity}
          remoteSessionId={remoteSessionId}
          remoteTarget={remoteTarget}
          isWebRemoteControl={isWebRemoteControl}
          isDesktop={isDesktop}
          isTerminalOpen={isTerminalOpen}
          isSidePaneOpen={isSidePaneOpen}
          onToggleTerminal={onToggleTerminal}
          onToggleSidePane={onToggleSidePane}
          toggleSidePaneShortcutLabel={toggleSidePaneShortcutLabel}
          simplifyForNarrowRemote={simplifyForNarrowRemote}
          hideHelpMenu={false}
          showWindowControls={usesInlineWindowControls}
          // Panel action buttons keep the macOS compact style; Windows/Linux window controls follow the rightmost Header.
          onSelectedEditorChange={setSelectedEditor}
        />
      </div>
    </header>
    </>
  );
}
