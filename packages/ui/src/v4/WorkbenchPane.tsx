import {
  RemoteConversationBanner,
  RemoteConversationDisconnected,
} from "@/project-sidebar/RemoteConversationDisconnected.js";
/* oxlint-disable eslint(max-lines) -- WorkbenchLeafPane centrally carries pane focus, the per-pane provider and the recovery guard; splitting would make the focus/session binding chain jump across files. */
// Split-screen leaf pane: Focus layer shell + per-pane data surface wiring + recovery guard. Host = V4WorkspaceChatArea.
import { memo, useCallback, useEffect, useMemo, useState, type CSSProperties, type DragEvent, type ReactNode } from "react";
import {
  PANE_DRAG_MIME,
  sessionDropSide,
  usePaneSessionDrop,
  usePaneSplitControls,
} from "@/v4/paneSplitControlsContext.js";
import {
  clearActiveWorkbenchSessionDragPayload,
  parseWorkbenchSessionDragPayload,
  WORKBENCH_SESSION_DRAG_MIME,
} from "@/v4/workbenchDragDrop.js";
import { TID_V4_PANE_SHELL, testId } from "@spark/shared/test-ids";
import type {
  GitChangeSourceId,
  GitRepositorySummary,
  SparkProvider,
  SparkTaskChangeSummary,
} from "@spark/shared";
import { cn } from "@/components/lib/utils.js";
import { useServices } from "@/hooks/useServices.js";
import type { CodeViewerSource } from "@/lib/codeViewer.js";
import type { AssistantPreviewCardsAutoOpenRequest } from "@/lib/assistantPreviewCards.js";
import type { OpenAutomationsMain } from "@/lib/taskNavigationHistory.js";
import type { MessageFileLinkTarget } from "@/components/ai-elements/message.js";
import type {
  OpenScopedSubagentSideTabRequest,
  OpenBackgroundBashSideTabRequest,
  OpenScopedSubagentDirectorySideTabRequest,
  OpenSelectionSideChatRequest,
  OpenScopedPlanDetailSideTabRequest,
  OpenScopedWorkflowActorSessionSideTabRequest,
  OpenScopedWorkflowArtifactSideTabRequest,
  OpenScopedWorkflowRunSideTabRequest,
  OpenScopedWorkflowRunDirectorySideTabRequest,
  OpenScopedWorkflowWorkspaceSideTabRequest,
  SyncSubagentSessionTabsRequest,
} from "@/lib/workspaceSidePane.js";
import { SessionPane } from "@/v4/SessionPane.js";
import type { PaneWorkspaceBadge } from "@/v4/ConversationHeader.js";
import { type RegisterConversationDropTarget } from "@/v4/composer/conversationDropTarget.js";
import { V4PaneConversationProvider } from "@/v4/V4ConversationContext.js";
import {
  paneWorkspaceKey,
  V4_PRIMARY_PANE_ID,
  type PaneBinding,
  type PaneWorkspaceScope,
} from "@/v4/paneLayoutStore.js";
import type { WorkbenchSessionBinding } from "@/v4/workbenchGroupStore.js";
import {
  acquireSessionsIndex,
  releaseSessionsIndex,
  type SessionsIndexScope,
} from "@/v4/sessionsIndexRegistry.js";
import { rectStyle, type RectExpr } from "@/v4/workbenchLayout.js";
import type {
  ChatSearchResultHighlightRequest,
  ConversationFindMatchState,
} from "@/v4/legacyChatViewTypes.js";

interface ChatPaneShellProps {
  paneId: string;
  focused: boolean;
  /** In a single-pane layout the focus frame is not drawn (unambiguous, avoiding visual noise). */
  showFocusIndicator: boolean;
  onFocusRequest: (paneId: string) => void;
  /** Absolutely positioned rect (the calc expression computed by the layout layer). */
  style: CSSProperties;
  hidden?: boolean;
  children: ReactNode;
  restoredUnvalidated?: boolean;
}

const INACTIVE_PANE_OVERLAY_STYLE: CSSProperties = {
  backgroundColor: "color-mix(in oklab, var(--color-background) 34%, transparent)",
  backdropFilter: "brightness(0.94) saturate(0.94)",
};

/**
 * Focus layer shell: click/focus anywhere inside the pane -> focus that pane (capture, without disturbing subtree interaction).
 * memo + stable callbacks: a focus switch only flips data-focused/border class names, without affecting the pane's content subtree.
 */
const ChatPaneShell = memo(function ChatPaneShell({
  paneId,
  focused,
  showFocusIndicator,
  onFocusRequest,
  style,
  hidden = false,
  children,
  restoredUnvalidated = false,
}: ChatPaneShellProps) {
  const handleFocusRequest = useCallback(() => {
    onFocusRequest(paneId);
  }, [onFocusRequest, paneId]);
  const splitControls = usePaneSplitControls();
  const sessionDrop = usePaneSessionDrop();
  const [sessionDropSideHint, setSessionDropSideHint] = useState<"left" | "right" | null>(null);
  // v116 item 31: a chat dragged from the sidebar over a pane shows which half it will take, and splits on drop.
  // Capture phase: the composer inside the pane has its own drop handling and must not swallow this.
  const handleSessionDragOverCapture = useCallback(
    (event: DragEvent<HTMLDivElement>) => {
      if (!sessionDrop || !Array.from(event.dataTransfer.types).includes(WORKBENCH_SESSION_DRAG_MIME)) {
        return;
      }
      event.preventDefault();
      event.stopPropagation();
      event.dataTransfer.dropEffect = "move";
      setSessionDropSideHint(sessionDropSide(event.clientX, event.currentTarget.getBoundingClientRect()));
    },
    [sessionDrop],
  );
  const handleSessionDragLeaveCapture = useCallback((event: DragEvent<HTMLDivElement>) => {
    if (!event.currentTarget.contains(event.relatedTarget as Node | null)) {
      setSessionDropSideHint(null);
    }
  }, []);
  const handleSessionDropCapture = useCallback(
    (event: DragEvent<HTMLDivElement>) => {
      if (!sessionDrop || !Array.from(event.dataTransfer.types).includes(WORKBENCH_SESSION_DRAG_MIME)) {
        return;
      }
      const payload = parseWorkbenchSessionDragPayload(event.dataTransfer);
      setSessionDropSideHint(null);
      if (!payload) {
        return;
      }
      event.preventDefault();
      event.stopPropagation();
      clearActiveWorkbenchSessionDragPayload();
      sessionDrop.dropSession(paneId, sessionDropSide(event.clientX, event.currentTarget.getBoundingClientRect()), payload);
    },
    [sessionDrop, paneId],
  );
  const handleDragOver = useCallback(
    (event: DragEvent<HTMLDivElement>) => {
      if (splitControls && event.dataTransfer.types.includes(PANE_DRAG_MIME)) {
        event.preventDefault();
        event.dataTransfer.dropEffect = "move";
      }
    },
    [splitControls],
  );
  const handleDrop = useCallback(
    (event: DragEvent<HTMLDivElement>) => {
      const from = event.dataTransfer.getData(PANE_DRAG_MIME);
      if (splitControls && from) {
        event.preventDefault();
        splitControls.swapPanes(from, paneId);
      }
    },
    [splitControls, paneId],
  );

  return (
    <div
      onDragOver={handleDragOver}
      onDrop={handleDrop}
      onDragOverCapture={handleSessionDragOverCapture}
      onDragLeaveCapture={handleSessionDragLeaveCapture}
      onDropCapture={handleSessionDropCapture}
      data-testid={testId(TID_V4_PANE_SHELL, paneId)}
      data-pane-id={paneId}
      data-focused={focused ? "true" : "false"}
      data-restored-unvalidated={restoredUnvalidated ? "true" : "false"}
      onPointerDownCapture={handleFocusRequest}
      onFocusCapture={handleFocusRequest}
      style={style}
      className={cn(
        "absolute flex min-h-0 min-w-0 flex-col",
        hidden && "hidden",
        showFocusIndicator && "rounded-lg p-[3px]",
        showFocusIndicator && focused && "ring-2 ring-inset ring-[var(--color-brand)]",
        showFocusIndicator && !focused && "ring-1 ring-inset ring-[var(--color-border)]",
      )}
    >
      {showFocusIndicator && !focused ? (
        <div
          aria-hidden="true"
          data-v4-pane-inactive-overlay="true"
          style={INACTIVE_PANE_OVERLAY_STYLE}
          className="pointer-events-none absolute inset-0 z-30 rounded-md transition-[background-color,backdrop-filter]"
        />
      ) : null}
      {sessionDropSideHint ? (
        <div
          aria-hidden="true"
          data-testid="spark-pane-session-drop-hint"
          className={cn(
            "pointer-events-none absolute inset-y-0 z-40 w-1/2 rounded-md bg-[var(--color-brand)]/20 ring-2 ring-inset ring-[var(--color-brand)]",
            sessionDropSideHint === "left" ? "left-0" : "right-0",
          )}
        />
      ) : null}
      {children}
    </div>
  );
});

interface PaneRestoredGuardProps {
  paneId: string;
  scope: PaneWorkspaceScope;
  sessionId: string;
  onConfirmed: (paneId: string) => void;
  onMissing: (paneId: string) => void;
}

/**
 * Persistence recovery guard (generalized per pane): a binding restored from localStorage may point to a deleted session
 * (the deletion happened in the last run / another window). Use the sessions-index of the pane's own scope (isolated by
 * endpoint + workspaceKey) and, after the first real snapshot (workspaceId ready), do one
 * existence check: present -> clear restoredUnvalidated; deleted -> closePane collapses gracefully.
 * Do not use useWorkspaceSessionsIndexItems -- its aggregate memo, computed from an empty store set before
 * the subscription effect, would misjudge "loaded and not present"; connect directly to the registry store, and when
 * a subscription error / remote endpoint is absent (disconnected proxy rejects), make no judgment, and the pane stays in
 * the error / waiting-for-connection state, left to the pane's own retry as a fallback, with no wrong close.
 * It must be mounted inside V4PaneConversationProvider: useServices takes the pane's own accessor
 * (a remote pane goes through the corresponding remote connection's sessions-index, and does not wrongly query the local host).
 */
function PaneRestoredGuard({
  paneId,
  scope,
  sessionId,
  onConfirmed,
  onMissing,
}: PaneRestoredGuardProps) {
  const services = useServices();
  const agentService = services.sparkAgentService;
  const { workspacePath, workspaceIdentity, remoteSessionId } = scope;

  useEffect(() => {
    if (!agentService) {
      return;
    }
    const indexScope: SessionsIndexScope = {
      workspaceKey: paneWorkspaceKey({ workspacePath, workspaceIdentity }),
      workspacePath,
      ...(workspaceIdentity ? { workspaceIdentity } : {}),
      ...(remoteSessionId ? { endpointKey: remoteSessionId } : {}),
    };
    const store = acquireSessionsIndex(indexScope, agentService);
    let disposed = false;
    let settled = false;
    const evaluate = () => {
      if (disposed || settled || store.getState().workspaceId === null) {
        return;
      }
      settled = true;
      const exists = store.getSessions().some((summary) => summary.sessionId === sessionId);
      if (exists) {
        onConfirmed(paneId);
      } else {
        onMissing(paneId);
      }
    };
    const unsubscribe = store.subscribe(evaluate);
    evaluate();
    return () => {
      disposed = true;
      unsubscribe();
      releaseSessionsIndex(indexScope, store);
    };
  }, [
    agentService,
    paneId,
    sessionId,
    workspacePath,
    workspaceIdentity,
    remoteSessionId,
    onConfirmed,
    onMissing,
  ]);

  return null;
}

/** The shell-side binding of the primary pane (activeTaskId selection state + callbacks, not entering paneLayoutStore). */
export interface WorkbenchShellBinding {
  workspacePath: string;
  workspaceIdentity?: string;
  remoteSessionId?: string;
  /** Prompt template telemetry currently covers only Desktop. */
  isDesktop?: boolean;
  readOnly?: boolean;
  readOnlyReason?: string;
  allowEscapeStopOutsidePane?: boolean;
  compactForRemoteControl?: boolean;
  sessionId: string | null;
  /** The task the Shell actually has active now; when a split pane takes over the active task, it does not equal the primary sessionId. */
  activeSessionId?: string | null;
  activeSelectionSideChatSessionId?: string | null;
  provider?: SparkProvider;
  onSessionCreated?: (sessionId: string, origin?: "draft-promotion") => void;
  onSessionDeleted?: () => void;
  draftComposerHeader?: ReactNode;
  onPrimaryDraftDropTargetControllerChange?: RegisterConversationDropTarget;
  gitSummary?: GitRepositorySummary | null;
  gitDirtyFileCount?: number;
  gitWorktreeReviewSourceId?: GitChangeSourceId | null;
  gitWorktreeChangeSummary?: { added: number; removed: number } | null;
  activeTaskChangeSummary?: SparkTaskChangeSummary | null;
  onRefreshGit?: () => void;
  onOpenGitReview?: (sourceId?: GitChangeSourceId) => void;
  onOpenBrowserUrl?: (url: string) => void;
  onOpenAutomationsMain?: OpenAutomationsMain;
  onOpenCodeViewer?: (source: CodeViewerSource) => void;
  onAutoOpenAssistantPptx?: (request: AssistantPreviewCardsAutoOpenRequest) => void;
  onOpenFileLink?: (target: MessageFileLinkTarget) => void;
  onOpenBackgroundBash?: (request: OpenBackgroundBashSideTabRequest) => void;
  onOpenSubagentSession?: (request: OpenScopedSubagentSideTabRequest) => void;
  onOpenSubagentDirectory?: (request: OpenScopedSubagentDirectorySideTabRequest) => void;
  onSyncSubagentSessionTabs?: (request: SyncSubagentSessionTabsRequest) => void;
  onOpenSelectionSideChat?: (request: OpenSelectionSideChatRequest) => void;
  onOpenPlanDetail?: (request: OpenScopedPlanDetailSideTabRequest) => void;
  /** Plugin UI sidebar: sent down to SessionPane via the shell binding on the same path as onOpenPlanDetail. */
  onOpenWorkflowRun?: (request: OpenScopedWorkflowRunSideTabRequest) => void;
  onOpenWorkflowArtifact?: (request: OpenScopedWorkflowArtifactSideTabRequest) => void;
  onOpenWorkflowRunDirectory?: (request: OpenScopedWorkflowRunDirectorySideTabRequest) => void;
  onOpenWorkflowActorSession?: (request: OpenScopedWorkflowActorSessionSideTabRequest) => void;
  onOpenWorkflowWorkspace?: (request: OpenScopedWorkflowWorkspaceSideTabRequest) => void;
  conversationFindQuery?: string;
  conversationFindActiveIndex?: number;
  conversationFindNavigationRequestId?: number;
  onConversationFindMatchStateChange?: (state: ConversationFindMatchState) => void;
  searchResultHighlightRequest?: ChatSearchResultHighlightRequest | null;
  onSearchResultHighlightDone?: (requestId: number) => void;
}

export interface WorkbenchLeafPaneProps {
  paneId: string;
  rect: RectExpr;
  /** The full-view floating window shows only the focused pane; the other panes are hidden but not unmounted. */
  hidden?: boolean;
  focused: boolean;
  showFocusIndicator: boolean;
  shellWorkspaceKey: string;
  /** The binding of a non-primary pane; the primary passes null (using the shell binding). */
  binding: PaneBinding | null;
  /** The explicit binding of the primary pane in a session workbench group; null when there is no group. */
  primaryBinding?: WorkbenchSessionBinding | null;
  shell: WorkbenchShellBinding;
  onFocusRequest: (paneId: string) => void;
  onClosePane: (paneId: string) => void;
  onConfirmRestoredSession: (paneId: string) => void;
  onBindSession: (paneId: string, sessionId: string) => boolean | void;
  onPaneActiveSessionChange?: (
    scope: PaneWorkspaceScope,
    sessionId: string,
    origin?: "draft-promotion",
  ) => void;
}

function workspaceBadgeFor(scope: PaneWorkspaceScope): PaneWorkspaceBadge {
  const label = scope.workspacePath.split(/[\\/]/).filter(Boolean).pop() ?? scope.workspacePath;
  return {
    label,
    workspacePath: scope.workspacePath,
    remote: Boolean(scope.workspaceIdentity || scope.remoteSessionId),
  };
}

export function WorkbenchLeafPane({
  paneId,
  rect,
  hidden = false,
  focused,
  showFocusIndicator,
  shellWorkspaceKey,
  binding,
  primaryBinding,
  shell,
  onFocusRequest,
  onClosePane,
  onConfirmRestoredSession,
  onBindSession,
  onPaneActiveSessionChange,
}: WorkbenchLeafPaneProps) {
  const isPrimary = paneId === V4_PRIMARY_PANE_ID;
  const isGroupPrimary = isPrimary && Boolean(primaryBinding);
  const scope = useMemo<PaneWorkspaceScope>(() => {
    if (!isPrimary && binding) {
      return binding.workspaceScope;
    }
    if (isPrimary && primaryBinding) {
      return primaryBinding.workspaceScope;
    }
    return {
      workspacePath: shell.workspacePath,
      ...(shell.workspaceIdentity ? { workspaceIdentity: shell.workspaceIdentity } : {}),
      ...(shell.remoteSessionId ? { remoteSessionId: shell.remoteSessionId } : {}),
    };
  }, [
    isPrimary,
    binding,
    primaryBinding,
    shell.workspacePath,
    shell.workspaceIdentity,
    shell.remoteSessionId,
  ]);

  const style = useMemo(() => rectStyle(rect), [rect]);

  const handleClosePane = useCallback(() => {
    onClosePane(paneId);
  }, [onClosePane, paneId]);
  const handleSessionDeleted = useCallback(() => {
    if (isGroupPrimary) {
      // Deleting a group primary used to only close the layout, while the shell still pointed to the deleted session.
      // After accepted, the group must be dissolved first, and then the shell returns to the current workspace draft; the secondary
      // only restores an ordinary session identity, and must not be implicitly promoted here.
      handleClosePane();
      shell.onSessionDeleted?.();
      return;
    }
    if (isPrimary) {
      shell.onSessionDeleted?.();
      return;
    }
    handleClosePane();
  }, [handleClosePane, isGroupPrimary, isPrimary, shell.onSessionDeleted]);
  const handleBindSession = useCallback(
    (createdSessionId: string, origin?: "draft-promotion") => {
      const shouldSyncShellActive = onBindSession(paneId, createdSessionId) !== false;
      if (shouldSyncShellActive) {
        onPaneActiveSessionChange?.(scope, createdSessionId, origin);
      }
    },
    [onBindSession, onPaneActiveSessionChange, paneId, scope],
  );
  const handleSessionCreated = useCallback(
    (createdSessionId: string, origin?: "draft-promotion") => {
      if (isPrimary && !primaryBinding) {
        // When a dragged-in session is already next to the primary draft, the first send cannot just update the shell.
        // The workbench host must first bind the draft pane in place and take over the whole layout; otherwise focusing the
        // secondary afterwards would rewrite the shell activeTaskId, and the primary would fall back to a draft for lack of an independent binding.
        onBindSession(paneId, createdSessionId);
        shell.onSessionCreated?.(createdSessionId, origin);
        return;
      }
      handleBindSession(createdSessionId, origin);
    },
    [handleBindSession, isPrimary, onBindSession, paneId, primaryBinding, shell.onSessionCreated],
  );
  if (!isPrimary && !binding) {
    // sanitize/migration guarantees a non-primary leaf always has a binding; this is defensive rendering at the transfer moment.
    return null;
  }

  const isShellWorkspace = paneWorkspaceKey(scope) === shellWorkspaceKey;
  const sessionId = isPrimary
    ? (primaryBinding?.sessionId ?? shell.sessionId)
    : (binding?.sessionId ?? null);
  const readOnly = Boolean(
    (isPrimary ? primaryBinding?.readOnly : binding?.readOnly) ||
    (isShellWorkspace && shell.readOnly),
  );
  const shouldUseShellStatusPanel = isShellWorkspace;
  const paneSearchResultHighlightRequest =
    sessionId === shell.searchResultHighlightRequest?.taskId
      ? shell.searchResultHighlightRequest
      : null;

  return (
    <ChatPaneShell
      paneId={paneId}
      focused={focused}
      showFocusIndicator={showFocusIndicator}
      onFocusRequest={onFocusRequest}
      style={style}
      hidden={hidden}
      restoredUnvalidated={Boolean((isPrimary ? primaryBinding : binding)?.restoredUnvalidated)}
    >
      <V4PaneConversationProvider
        scope={scope}
        sessionId={sessionId}
        unavailableFallback={<RemoteConversationDisconnected {...scope} sessionId={sessionId} />}
        disconnectedBanner={<RemoteConversationBanner {...scope} sessionId={sessionId} />}
      >
        {(isPrimary ? primaryBinding : binding)?.restoredUnvalidated && sessionId ? (
          <PaneRestoredGuard
            paneId={paneId}
            scope={scope}
            sessionId={sessionId}
            onConfirmed={onConfirmRestoredSession}
            onMissing={onClosePane}
          />
        ) : null}
        <SessionPane
          paneId={paneId}
          readOnly={readOnly}
          readOnlyReason={isShellWorkspace ? shell.readOnlyReason : undefined}
          sessionId={sessionId}
          openTrigger={isPrimary ? "sidebar" : "split"}
          activeSelectionSideChatSessionId={resolvePaneActiveSelectionSideChatSessionId(
            sessionId,
            shell.activeSessionId ?? shell.sessionId,
            shell.activeSelectionSideChatSessionId,
          )}
          workspacePath={scope.workspacePath}
          workspaceIdentity={scope.workspaceIdentity}
          remoteSessionId={scope.remoteSessionId}
          isDesktop={shell.isDesktop}
          compactForRemoteControl={shell.compactForRemoteControl ?? false}
          provider={isPrimary && isShellWorkspace ? shell.provider : undefined}
          onSessionCreated={handleSessionCreated}
          onSessionDeleted={handleSessionDeleted}
          focused={focused}
          allowEscapeStopOutsidePane={shell.allowEscapeStopOutsidePane}
          onClosePane={isPrimary ? undefined : handleClosePane}
          workspaceBadge={!isPrimary && !isShellWorkspace ? workspaceBadgeFor(scope) : undefined}
          draftComposerHeader={isPrimary && !primaryBinding ? shell.draftComposerHeader : undefined}
          // Only the draft page header needs the upstream drag controller. Uploading it for an ordinary session would send the Composer's closure back to the shell layer,
          // and via the shell layer callback connect back to the old SessionPane, forming a cross-session snapshot / store retention chain.
          onDropTargetControllerChange={
            isPrimary && !primaryBinding && sessionId === null
              ? shell.onPrimaryDraftDropTargetControllerChange
              : undefined
          }
          gitSummary={shouldUseShellStatusPanel ? shell.gitSummary : undefined}
          gitDirtyFileCount={shouldUseShellStatusPanel ? shell.gitDirtyFileCount : undefined}
          gitWorktreeReviewSourceId={
            shouldUseShellStatusPanel ? shell.gitWorktreeReviewSourceId : undefined
          }
          gitWorktreeChangeSummary={
            shouldUseShellStatusPanel ? shell.gitWorktreeChangeSummary : undefined
          }
          activeTaskChangeSummary={isPrimary ? shell.activeTaskChangeSummary : undefined}
          onRefreshGit={shouldUseShellStatusPanel ? shell.onRefreshGit : undefined}
          onOpenGitReview={shouldUseShellStatusPanel ? shell.onOpenGitReview : undefined}
          onOpenBrowserUrl={shell.onOpenBrowserUrl}
          onOpenAutomationsMain={shell.onOpenAutomationsMain}
          onOpenCodeViewer={shell.onOpenCodeViewer}
          onAutoOpenAssistantPptx={shell.onAutoOpenAssistantPptx}
          onOpenFileLink={shell.onOpenFileLink}
          onOpenSubagentSession={shell.onOpenSubagentSession}
          onOpenBackgroundBash={shell.onOpenBackgroundBash}
          onOpenSubagentDirectory={shell.onOpenSubagentDirectory}
          onSyncSubagentSessionTabs={shell.onSyncSubagentSessionTabs}
          onOpenSelectionSideChat={shell.onOpenSelectionSideChat}
          onOpenPlanDetail={shell.onOpenPlanDetail}
          onOpenWorkflowRun={shell.onOpenWorkflowRun}
          onOpenWorkflowArtifact={shell.onOpenWorkflowArtifact}
          onOpenWorkflowRunDirectory={shell.onOpenWorkflowRunDirectory}
          onOpenWorkflowActorSession={shell.onOpenWorkflowActorSession}
          onOpenWorkflowWorkspace={shell.onOpenWorkflowWorkspace}
          conversationFindQuery={focused ? shell.conversationFindQuery : ""}
          conversationFindActiveIndex={focused ? (shell.conversationFindActiveIndex ?? -1) : -1}
          conversationFindNavigationRequestId={
            focused ? (shell.conversationFindNavigationRequestId ?? 0) : 0
          }
          onConversationFindMatchStateChange={
            focused ? shell.onConversationFindMatchStateChange : undefined
          }
          searchResultHighlightRequest={paneSearchResultHighlightRequest}
          onSearchResultHighlightDone={shell.onSearchResultHighlightDone}
        />
      </V4PaneConversationProvider>
    </ChatPaneShell>
  );
}

export function resolvePaneActiveSelectionSideChatSessionId(
  paneSessionId: string | null,
  shellActiveSessionId: string | null,
  activeSelectionSideChatSessionId: string | null | undefined,
): string | null {
  return paneSessionId && paneSessionId === shellActiveSessionId
    ? (activeSelectionSideChatSessionId ?? null)
    : null;
}
