/* eslint-disable max-lines -- Side pane tab state centrally maintains the open, reuse, close and ordering rules of Browser/Git/CodeViewer/Treemapping/Whiteboard; splitting requires migrating the existing memory restore logic in sync. */
import {
  createUuid,
  type BrowserTabResidencyState,
  type BrowserViewRestoredTabShell,
} from "@spark/shared";
import type { PluginUiSidePaneTab } from "@/plugin-ui/contract.js";
import type {
  ExtensionLogsSidePaneTab,
  ExtensionViewSidePaneTab,
} from "@/extension-slots/contract.js";
import { inferMediaPreview, isPptxPreviewPath, type CodeViewerSource } from "@/lib/codeViewer.js";
import { normalizeCodeViewerSource } from "@/lib/codeViewerSource.js";

export interface BrowserSidePaneTab {
  id: string;
  type: "browser";
  /** The conversation ownership frozen when the tab was opened; null means draft state. */
  ownerTaskId?: string | null;
  /** Workspace isolation key (workspaceIdentity || workspacePath). */
  workspaceKey?: string | null;
  remoteSessionId?: string | null;
  faviconUrl?: string | null;
  initialUrl?: string | null;
  /** A popup triggered by an Agent-controlled page; the persisted display preferences of a human browser should not be applied. */
  agentOpened?: boolean;
  openedAt?: number;
  title?: string | null;
  residency?: BrowserTabResidencyState;
  residencyGeneration?: number;
}

export type BrowserSidePaneMetadata = Partial<Pick<BrowserSidePaneTab, "faviconUrl" | "title">>;

export const BROWSER_USE_OPERATION_INDICATOR_DURATION_MS = 5_000;

export interface BrowserPermissionsSidePaneTab {
  id: string;
  type: "browser-permissions";
  origin: string;
  ownerTaskId?: string | null;
  workspaceKey?: string | null;
  openedAt?: number;
}

export interface GitSidePaneTab {
  id: "git";
  type: "git";
  ownerTaskId?: string | null;
  workspaceKey?: string | null;
  openedAt?: number;
}

export interface FileManagerTarget {
  workspacePath: string;
  workspaceName?: string;
  workspaceIdentity?: string;
  workspaceRemoteSessionId?: string;
  revealPath?: string;
  temporaryExternalDirectory?: boolean;
}

export interface FileManagerSidePaneTab {
  id: string;
  type: "file-manager";
  ownerTaskId?: string | null;
  workspaceKey?: string | null;
  openedAt?: number;
  target: FileManagerTarget;
  source: CodeViewerSource | null;
}

export interface CodeViewerSidePaneTab {
  id: string;
  type: "code-viewer";
  ownerTaskId?: string | null;
  workspaceKey?: string | null;
  openedAt?: number;
  source: CodeViewerSource;
  sourceKey: string | null;
  /**
   * File-link focus requests already executed (source.focusRequestId). Bugfix: focusRequestId stays in source,
   * and when CodeViewer remounts or content refreshes the focus effect would run once more, flushing the position the user scrolled to back to the link row.
   * It is recorded on the tab rather than rewriting source: changing source would make the preview re-read the file and reset the view mode. In memory only, not persisted.
   */
  appliedFocusRequestId?: string;
}

export type TreemappingSidePaneSource =
  | { kind: "current" }
  | { kind: "message"; messageId: string; turnIndex?: number };

export interface TreemappingSidePaneTab {
  id: "treemapping";
  type: "treemapping";
  ownerTaskId?: string | null;
  workspaceKey?: string | null;
  openedAt?: number;
  source?: TreemappingSidePaneSource;
}

export interface WhiteboardSidePaneTab {
  id: string;
  type: "whiteboard";
  ownerTaskId?: string | null;
  workspaceKey?: string | null;
  boardId: string;
  openedAt?: number;
  title: string;
}

export interface ModelTrajectorySidePaneTab {
  id: string;
  type: "model-trajectory";
  ownerTaskId?: string | null;
  workspaceKey?: string | null;
  openedAt?: number;
  /** Target task/session id; model-io matches by this id. */
  taskId: string;
  title?: string | null;
}

export interface PluginMarketSidePaneTab {
  id: "plugin-market";
  type: "plugin-market";
  ownerTaskId?: string | null;
  workspaceKey?: string | null;
  openedAt?: number;
}

export interface DeveloperToolsSidePaneTab {
  id: "developer-tools";
  type: "developer-tools";
  ownerTaskId?: string | null;
  workspaceKey?: string | null;
  openedAt?: number;
}

export interface TerminalSidePaneTab {
  id: string;
  type: "terminal";
  ownerTaskId?: string | null;
  workspaceKey?: string | null;
  openedAt?: number;
  title: string;
  cwd?: string;
  remoteSessionId?: string | null;
}

/** The browser-use controlled browser view (renderer `<webview>` + main CDP). */
export interface BrowserUseSidePaneTab {
  id: string;
  type: "browser-use";
  ownerTaskId?: string | null;
  workspaceKey?: string | null;
  remoteSessionId?: string | null;
  sessionId: string;
  /** The opaque IAB tab identity allocated by main, also the webview attach key. */
  tabId: string;
  browserId?: string;
  browserGeneration?: number;
  openedAt?: number;
  title?: string | null;
  faviconUrl?: string | null;
  residency?: BrowserTabResidencyState;
  residencyGeneration?: number;
  /** The URL of the shell restored by main, used only to recognize automatic restore commits, and does not trigger renderer navigation. */
  restoreUrl?: string | null;
  /** The UI indication deadline of the most recent agent browser-use operation. */
  browserUseOperationUntil?: number;
  /** The monotonic version corresponding to a model layout command; the target view uses it to rebuild the ResizeObserver baseline. */
  browserUseResizeBaselineVersion?: number;
}

export interface OpenBackgroundBashSideTabRequest {
  workspacePath: string;
  workspaceIdentity?: string;
  remoteSessionId?: string;
  rootSessionId: string;
  sessionId: string;
  workId: string;
  title: string;
}

export interface BackgroundBashSidePaneTab extends OpenBackgroundBashSideTabRequest {
  id: string;
  type: "bash-output";
  workspaceKey: string;
  ownerTaskId: string;
  openedAt?: number;
}

export interface SubagentSessionSidePaneTab {
  id: string;
  type: "subagent-session";
  ownerTaskId?: string | null;
  openedAt?: number;
  workspaceKey: string;
  workspacePath: string;
  workspaceIdentity?: string;
  remoteSessionId?: string;
  rootSessionId: string;
  parentSessionId: string;
  childSessionId: string;
  subagentType: string;
  title: string;
}

export interface SubagentDirectorySidePaneTab {
  id: string;
  type: "subagent-directory";
  ownerTaskId?: string | null;
  openedAt?: number;
  workspaceKey: string;
  workspacePath: string;
  workspaceIdentity?: string;
  remoteSessionId?: string;
  rootSessionId: string;
  parentSessionId: string;
}

export interface SelectionSideChatPaneTab {
  id: string;
  type: "selection-side-chat";
  ownerTaskId?: string | null;
  openedAt?: number;
  workspaceKey: string;
  workspacePath: string;
  workspaceIdentity?: string;
  remoteSessionId?: string;
  parentSessionId: string;
  childSessionId: string;
  ordinal: number;
}

export interface PlanDetailSidePaneTab {
  id: string;
  type: "plan-detail";
  ownerTaskId?: string | null;
  openedAt?: number;
  workspaceKey: string;
  workspacePath: string;
  workspaceIdentity?: string;
  remoteSessionId?: string;
  parentSessionId: string;
  toolCallId: string;
  markdown: string;
  planFilePath?: string;
}

export interface OpenPlanDetailSideTabRequest {
  parentSessionId: string;
  toolCallId: string;
  markdown: string;
  planFilePath?: string;
}

/**
 * The detail-page tab of a workflow run.
 *
 * The identity is the **run** (`runId`), not the tool call that launched it: one CreateWorkflow starts only one run,
 * but the run is the key shared by the engine, the journal and `cancelBackgroundWork {workId}`
 * (`workId ≡ taskId ≡ runId`). `toolCallId` still has to be carried: the static causal graph is in the display of that tool-call row,
 * and the detail page uses it to find the graph in the parent session's projection.
 *
 * ## This tab deliberately has **no GC**, do not add one
 *
 * Both reclamation rules that look natural are wrong:
 *
 * - **Do not close it when the run is evicted by `WORKFLOW_RUNS_LIMITS.maxRuns` (8 entries).** The event log of the detail page reads the
 *   **journal**, not the `workflowRuns` projection. An evicted run loses only the live overlay state, and its event log
 *   is still **complete**: that is exactly the scenario where a user keeps this tab (to look back at how a finished run went).
 *   Closing it automatically amounts to destroying with one's own hands the only persistent view of a finished run. Eviction only degrades to the empty state in the detail page
 *   saying it is no longer within live tracking, and the wording must also be honest: what is lost is live state, and the run itself has not disappeared.
 * - **Do not close it when the parent session is edited / retried.** The run identity does not become invalid because the conversation is rewritten; at most that tool
 *   call row is no longer in the window, which likewise only degrades to "no graph to draw", not "this tab should vanish".
 *
 * Visibility is already narrowed by `parentSessionId` (same as plan-detail), so the tab does not leak into other conversations.
 * The reclamation of `syncSubagentSessionSidePaneTabs` applies only to subagent-session; do not extend it over here.
 */
export interface WorkflowRunSidePaneTab {
  id: string;
  type: "workflow-run";
  ownerTaskId?: string | null;
  openedAt?: number;
  workspaceKey: string;
  workspacePath: string;
  workspaceIdentity?: string;
  remoteSessionId?: string;
  parentSessionId: string;
  toolCallId: string;
  runId: string;
  /** The display name frozen at open time, used only as a title fallback when the projection is absent (run evicted / cold start). */
  workflowName?: string;
  /** Landing point: expand this station, list all, scroll the section header to the top. Absent means stay where it is. */
  focusPhaseId?: string;
}

export interface OpenWorkflowRunSideTabRequest {
  parentSessionId: string;
  toolCallId: string;
  runId: string;
  workflowName?: string;
  /** Landing point: the detail page expands this station, lists all, scrolls to the section header. Absent means stay where it is. */
  phaseId?: string;
  /**
   * After "Configure" the panel follows the workflow:
   * the tab showing this run is replaced **in place** by the new run's tab: the same position, keeping its name and ownership. If there is no such
   * tab (already closed), nothing is done: the panel does not reopen for this.
   */
  replaceRunId?: string;
}

/**
 * The workflow run directory tab of a conversation.
 *
 * The identity is the **conversation** (`parentSessionId`): a conversation has only one run directory, so repeated clicks on the footer row idempotently
 * focus the same tab, isomorphic with `subagent-directory`.
 *
 * This tab carries no run data: the directory page itself reads one page of the journal by `parentSessionId` (the single
 * source of truth for the run directory). Freezing a summary into the tab would make "opening a restored tab after restart" show
 * a stale list, and it exists precisely for that moment after a restart.
 */
export interface WorkflowRunDirectorySidePaneTab {
  id: string;
  type: "workflow-directory";
  ownerTaskId?: string | null;
  openedAt?: number;
  workspaceKey: string;
  workspacePath: string;
  workspaceIdentity?: string;
  remoteSessionId?: string;
  parentSessionId: string;
}

export interface OpenWorkflowRunDirectorySideTabRequest {
  parentSessionId: string;
}

/**
 * The transcript tab of one dwf actor instance.
 *
 * The identity is the **actor session**: one instance has one real persistent session, so `actorSessionId` is the tab identity.
 * `runId` / `siteId` / `ordinal` are carried together for the title, search and troubleshooting: they are journal keys,
 * while the session id is minted by the run service from `(runId, actorRef)` and should not be reverse-decoded by the renderer.
 *
 * ## Why an **independent type**, not a variant marker added to `subagent-session`
 *
 * `syncSubagentSessionSidePaneTabs` deletes subagent tabs whose `childSessionId` is not in `validChildSessionIds`,
 * and an actor session is **never in** that set (it is not a child session of a sub-agent). Reusing
 * that type would mean: every time the parent session's subagent projection updates, this tab is reclaimed once. The only fix would be to teach that
 * reclamation to recognize a variant marker, which is the same amount of work, only hiding the invariant inside the reclamation logic.
 *
 * Two other places would also clash: the visibility of a subagent tab is narrowed by `rootSessionId` (an actor tab needs
 * `parentSessionId`, same as workflow-run), and `lastActiveSubagentTabByRootRef` remembers the active tab by
 * `rootSessionId`: an actor tab does not have, and should not have, a root session.
 *
 * ## GC: same as `workflow-run`, **none**, do not add one
 *
 * An actor session continues to exist after the run ends (that is exactly the durable audit bought by persisting to the database). The run being evicted by the 8-run
 * cap, the parent session being edited/retried, and run settlement: none of the three should close a transcript that is still readable.
 * Visibility is already narrowed by `parentSessionId`, so it also does not leak into other conversations.
 */
export interface WorkflowActorSessionSidePaneTab {
  id: string;
  type: "workflow-actor-session";
  ownerTaskId?: string | null;
  openedAt?: number;
  workspaceKey: string;
  workspacePath: string;
  workspaceIdentity?: string;
  remoteSessionId?: string;
  parentSessionId: string;
  runId: string;
  /**
   * The actor session id: the session that the nested read-only SessionPane reads. **May be absent**: a tab opened from a pill that has not started yet
   * has no session when opened; the panel looks for it in the live projection by
   * slot, and self-heals once found. The identity is not here, it is in (runId, siteId, ordinal).
   */
  actorSessionId?: string;
  /** The actor site id and ordinal: together with runId they are the tab's identity, and never take part in naming. */
  siteId: string;
  ordinal: number;
  /** The name written in the script (`agent("reviewer")`); absent when analysis cannot get the literal, and the title falls back to the localized one. */
  actorName?: string;
}

export interface OpenWorkflowActorSessionSideTabRequest {
  parentSessionId: string;
  runId: string;
  /** The session id known at open time; absent for a slot that has not started. */
  actorSessionId?: string;
  siteId: string;
  ordinal: number;
  actorName?: string;
}

export interface OpenScopedWorkflowActorSessionSideTabRequest extends OpenWorkflowActorSessionSideTabRequest {
  workspacePath: string;
  workspaceIdentity?: string;
  remoteSessionId?: string;
}

/**
 * The **script transcript** tab of one workflow run:
 * each call of `files.*` / `git.*` / `world.run` in the script is replayed as one tool card.
 *
 * At the same logical level as the actor transcript (both are "what some participant in the run did"), but the workspace has no session,
 * so it is its own type rather than a variant of the actor tab: the panel does not embed SessionPane, but takes two journal queries
 * and draws the cards itself. The identity is **(workspace, parent session, run)**: one run has one tab, whichever station it is opened from;
 * `focusPhaseId` is only the landing point (scroll to the first card of that station), and it lands afresh on every open.
 *
 * GC: same as `workflow-actor-session`, **none**: journal rows continue to exist after the run ends, and this replay exists
 * precisely for after-the-fact audit. Visibility is narrowed by `parentSessionId`.
 */
export interface WorkflowWorkspaceSidePaneTab {
  id: string;
  type: "workflow-workspace";
  ownerTaskId?: string | null;
  openedAt?: number;
  workspaceKey: string;
  workspacePath: string;
  workspaceIdentity?: string;
  remoteSessionId?: string;
  parentSessionId: string;
  /** The id of the tool call that launched the run: the static graph (phase names, step labels) hangs on that row, the same path as the workflow-run tab. */
  toolCallId: string;
  runId: string;
  /** The display name frozen at open time, used only as a title fallback when the projection is absent. */
  workflowName?: string;
  /** Landing point: scroll to the first card of this station; a station not reached yet lands at the end. Absent means stay where it is. */
  focusPhaseId?: string;
}

export interface OpenWorkflowWorkspaceSideTabRequest {
  parentSessionId: string;
  toolCallId: string;
  runId: string;
  workflowName?: string;
  phaseId?: string;
}

export interface OpenScopedWorkflowWorkspaceSideTabRequest extends OpenWorkflowWorkspaceSideTabRequest {
  workspacePath: string;
  workspaceIdentity?: string;
  remoteSessionId?: string;
}

/**
 * The full-size viewing tab of one dwf **artifact**.
 *
 * ⚠ Terminology: the artifact here is the output the script publishes for the user to see via `artifact.*` (a file / a piece of markdown /
 * a dashboard projected from the journal), **not** the engine-internal `RunSettlement.artifact`, the "script top-level
 * return value".
 *
 * The identity is **(run, artifact id)**, without the version: repeatedly publishing the same artifact is a new version of the same thing, and clicking again
 * should **focus the already-open tab and flip to the latest version**, not open two side-by-side tabs v1 / v2. `version` is therefore only the
 * initial landing point at open time (neither the notification chip nor the hub chip carries a version number, and absent means the latest version), and the version stepper in the header
 * is the real version navigation.
 *
 * ## GC: same as `workflow-run`, **none**, do not add one
 *
 * The artifact's bytes are copied into the store at publish time (the convention that publishing pins), so for a run evicted by the 8-run cap,
 * or even one whose whole conversation was rewritten by an edit, its artifacts are still **completely readable**: that is exactly the scenario where a user
 * keeps this tab. Visibility is already narrowed by `parentSessionId`, and the tab does not leak into other conversations.
 */
export interface WorkflowArtifactSidePaneTab {
  id: string;
  type: "workflow-artifact";
  ownerTaskId?: string | null;
  openedAt?: number;
  workspaceKey: string;
  workspacePath: string;
  workspaceIdentity?: string;
  remoteSessionId?: string;
  parentSessionId: string;
  runId: string;
  /** The artifact id (a compile-time literal in the script, `[A-Za-z0-9_.-]` ≤ 64). */
  artifactId: string;
  /** The initial version at open time; absent means the latest. **Not part of the tab identity**: see the comment on the type. */
  version?: number;
  /** The display name frozen at open time, used only as a title fallback when metadata is absent (cold restore / old CLI). */
  title?: string;
}

export interface OpenWorkflowArtifactSideTabRequest {
  parentSessionId: string;
  runId: string;
  artifactId: string;
  version?: number;
  title?: string;
  /**
   * The contentType of the latest version (carried whenever the surface's summary can carry it). `useAppPanels.handleOpenWorkflowArtifact`
   * uses it to decide whether an html artifact opens a browser tab directly or an artifact tab; absent always opens the artifact tab.
   */
  contentType?: string;
  /**
   * The workspace-relative original path. Only surfaces that have already merged the journal (the run side panel) can carry it; when absent,
   * `handleOpenWorkflowArtifact` looks up the journal itself to fill it in: the summary deliberately does not carry it (state frame size).
   */
  sourcePath?: string;
}

export interface OpenScopedWorkflowArtifactSideTabRequest extends OpenWorkflowArtifactSideTabRequest {
  workspacePath: string;
  workspaceIdentity?: string;
  remoteSessionId?: string;
}

export interface OpenScopedWorkflowRunSideTabRequest extends OpenWorkflowRunSideTabRequest {
  workspacePath: string;
  workspaceIdentity?: string;
  remoteSessionId?: string;
}

export interface OpenScopedWorkflowRunDirectorySideTabRequest extends OpenWorkflowRunDirectorySideTabRequest {
  workspacePath: string;
  workspaceIdentity?: string;
  remoteSessionId?: string;
}

export interface OpenScopedPlanDetailSideTabRequest extends OpenPlanDetailSideTabRequest {
  workspacePath: string;
  workspaceIdentity?: string;
  remoteSessionId?: string;
}

export interface OpenSelectionSideChatRequest {
  workspacePath: string;
  workspaceIdentity?: string;
  remoteSessionId?: string;
  parentSessionId: string;
  childSessionId: string;
  /** When the active child is determined not to exist, the host atomically replaces the corresponding old tab. */
  replacesChildSessionId?: string;
}

export interface OpenSubagentSideTabRequest {
  rootSessionId?: string;
  parentSessionId: string;
  childSessionId: string;
  subagentType: string;
  title: string;
}

export interface OpenSubagentDirectorySideTabRequest {
  rootSessionId?: string;
  parentSessionId: string;
}

export interface OpenScopedSubagentDirectorySideTabRequest extends OpenSubagentDirectorySideTabRequest {
  workspacePath: string;
  workspaceIdentity?: string;
  remoteSessionId?: string;
}

export interface SyncSubagentSessionTabsRequest {
  rootSessionId: string;
  parentSessionId: string;
  validChildSessionIds: readonly string[];
}

export interface OpenScopedSubagentSideTabRequest extends OpenSubagentSideTabRequest {
  workspacePath: string;
  workspaceIdentity?: string;
  remoteSessionId?: string;
}

export interface NewTabSidePaneTab {
  id: string;
  type: "new-tab";
  ownerTaskId?: string | null;
  workspaceKey?: string | null;
  openedAt?: number;
}

export type WorkspaceSidePaneTab =
  | FileManagerSidePaneTab
  | NewTabSidePaneTab
  | BackgroundBashSidePaneTab
  | BrowserSidePaneTab
  | BrowserPermissionsSidePaneTab
  | GitSidePaneTab
  | CodeViewerSidePaneTab
  | TreemappingSidePaneTab
  | WhiteboardSidePaneTab
  | ModelTrajectorySidePaneTab
  | PluginMarketSidePaneTab
  | DeveloperToolsSidePaneTab
  | TerminalSidePaneTab
  | BrowserUseSidePaneTab
  | SubagentSessionSidePaneTab
  | SubagentDirectorySidePaneTab
  | SelectionSideChatPaneTab
  | PlanDetailSidePaneTab
  | PluginUiSidePaneTab
  | ExtensionViewSidePaneTab
  | ExtensionLogsSidePaneTab
  | WorkflowRunSidePaneTab
  | WorkflowRunDirectorySidePaneTab
  | WorkflowActorSessionSidePaneTab
  | WorkflowWorkspaceSidePaneTab
  | WorkflowArtifactSidePaneTab;

/**
 * The page and CDP lifecycle of Browser/browser-use depend on the `<webview>` staying connected to the DOM.
 * When the panel is collapsed or switched to another conversation it must still be mounted in the background, and page state can be destroyed only by explicitly closing the tab.
 */
export function shouldMountSidePaneContent(
  isVisible: boolean,
  tabs: readonly WorkspaceSidePaneTab[],
): boolean {
  return (
    isVisible ||
    tabs.some(
      (tab) => tab.type === "browser" || tab.type === "browser-use" || tab.type === "bash-output",
    )
  );
}

export function shouldMountBrowserTabGuest(
  tab: BrowserSidePaneTab | BrowserUseSidePaneTab,
): boolean {
  return tab.residency !== "suspended" && tab.residency !== "suspend-pending";
}

export interface WorkspaceSidePaneState {
  tabs: WorkspaceSidePaneTab[];
  activeTabId: string;
}

export function normalizeWorkspaceSidePaneState(
  current: WorkspaceSidePaneState | null,
): WorkspaceSidePaneState | null {
  if (!current) {
    return null;
  }

  // Treemapping currently needs to be hidden from the sidebar. Older versions may have already written the treemapping tab
  // into the workspace-level side pane memory, so it is filtered uniformly at the state boundary here, to avoid the entry still appearing after restore.
  const filteredTabs = current.tabs.filter((tab) => tab.type !== "treemapping");
  if (filteredTabs.length === 0) {
    return null;
  }

  // Side-chat tabs created before multi-open introduced `ordinal` (HMR/same-window old in-memory state) do not have this
  // field, and taking part directly in getNextSelectionSideChatOrdinal would yield NaN/undefined and cause title
  // number conflicts. Here, at the state boundary, the smallest available number is backfilled grouped by parent, keeping existing numbers unchanged.
  let migratedOrdinal = false;
  const tabs = filteredTabs.map((tab, index, allTabs) => {
    if (tab.type !== "selection-side-chat" || Number.isInteger(tab.ordinal)) {
      return tab;
    }
    // A tab already backfilled in this iteration is replaced in place in allTabs, and naturally carries an integer ordinal into the occupancy judgment.
    const used = new Set(
      allTabs.flatMap((candidate) =>
        candidate.type === "selection-side-chat" &&
        candidate.workspaceKey === tab.workspaceKey &&
        candidate.parentSessionId === tab.parentSessionId &&
        Number.isInteger(candidate.ordinal)
          ? [candidate.ordinal]
          : [],
      ),
    );
    let ordinal = 1;
    while (used.has(ordinal)) ordinal += 1;
    migratedOrdinal = true;
    const migrated: SelectionSideChatPaneTab = { ...tab, ordinal };
    allTabs[index] = migrated;
    return migrated;
  });

  const activeTabId =
    current.activeTabId === "" || tabs.some((tab) => tab.id === current.activeTabId)
      ? current.activeTabId
      : tabs[tabs.length - 1]!.id;
  if (
    !migratedOrdinal &&
    tabs.length === current.tabs.length &&
    activeTabId === current.activeTabId
  ) {
    return current;
  }

  return {
    tabs,
    activeTabId,
  };
}

function createBrowserSidePaneTab(options?: {
  tabId?: string;
  initialUrl?: string | null;
  ownerTaskId?: string | null;
  workspaceKey?: string | null;
  remoteSessionId?: string | null;
  agentOpened?: boolean;
}): BrowserSidePaneTab {
  return {
    id: options?.tabId ?? `browser:${createUuid()}`,
    type: "browser",
    ...(options?.ownerTaskId !== undefined ? { ownerTaskId: options.ownerTaskId } : {}),
    ...(options?.workspaceKey !== undefined ? { workspaceKey: options.workspaceKey } : {}),
    // A human tab never used to write remoteSessionId, while stampSidePaneTabsOwnership only fills in
    // tabs whose ownerTaskId is undefined: anything created with ownerTaskId already set (open link / terminal URL / popup / share)
    // permanently lacks this field under remote. On the attach side the renderer falls back to workspaceRemoteSessionId to freeze main's
    // owner, while the close side compares against the empty value on the tab, and after the scope mismatch the tab can never be closed. Freeze at creation.
    ...(options?.remoteSessionId ? { remoteSessionId: options.remoteSessionId } : {}),
    faviconUrl: null,
    initialUrl: options?.initialUrl ?? null,
    ...(options?.agentOpened ? { agentOpened: true } : {}),
    openedAt: Date.now(),
    title: null,
  };
}

function createGitSidePaneTab(): GitSidePaneTab {
  return { id: "git", type: "git", openedAt: Date.now() };
}

function createTreemappingSidePaneTab(
  source: TreemappingSidePaneSource = { kind: "current" },
): TreemappingSidePaneTab {
  return {
    id: "treemapping",
    type: "treemapping",
    openedAt: Date.now(),
    source,
  };
}

function createModelTrajectorySidePaneTab(options: {
  taskId: string;
  title?: string | null;
}): ModelTrajectorySidePaneTab {
  return {
    // The same task reuses the same tab, to avoid opening multiple copies of the same trace.
    id: `model-trajectory:${options.taskId}`,
    type: "model-trajectory",
    openedAt: Date.now(),
    taskId: options.taskId,
    title: options.title ?? null,
  };
}

function createDeveloperToolsSidePaneTab(): DeveloperToolsSidePaneTab {
  return {
    id: "developer-tools",
    type: "developer-tools",
    openedAt: Date.now(),
  };
}

function createTerminalSidePaneTab(options: {
  title: string;
  cwd?: string;
  remoteSessionId?: string | null;
}): TerminalSidePaneTab {
  return {
    id: `terminal:${createUuid()}`,
    type: "terminal",
    openedAt: Date.now(),
    title: options.title,
    ...(options.cwd ? { cwd: options.cwd } : {}),
    ...(options.remoteSessionId ? { remoteSessionId: options.remoteSessionId } : {}),
  };
}

export function encodeSidePaneTabIdPart(value: string): string {
  return encodeURIComponent(value);
}

export function createSubagentSessionSidePaneTab(options: {
  workspaceKey: string;
  workspacePath: string;
  workspaceIdentity?: string;
  remoteSessionId?: string;
  rootSessionId?: string;
  parentSessionId: string;
  childSessionId: string;
  subagentType: string;
  title: string;
}): SubagentSessionSidePaneTab {
  const rootSessionId = options.rootSessionId ?? options.parentSessionId;
  return {
    id: [
      "subagent-session",
      encodeSidePaneTabIdPart(options.workspaceKey),
      encodeSidePaneTabIdPart(rootSessionId),
      encodeSidePaneTabIdPart(options.childSessionId),
    ].join(":"),
    type: "subagent-session",
    openedAt: Date.now(),
    workspaceKey: options.workspaceKey,
    workspacePath: options.workspacePath,
    ...(options.workspaceIdentity ? { workspaceIdentity: options.workspaceIdentity } : {}),
    ...(options.remoteSessionId ? { remoteSessionId: options.remoteSessionId } : {}),
    rootSessionId,
    parentSessionId: options.parentSessionId,
    childSessionId: options.childSessionId,
    subagentType: options.subagentType,
    title: options.title.trim(),
  };
}

export function createSubagentDirectorySidePaneTab(options: {
  workspaceKey: string;
  workspacePath: string;
  workspaceIdentity?: string;
  remoteSessionId?: string;
  rootSessionId?: string;
  parentSessionId: string;
}): SubagentDirectorySidePaneTab {
  const rootSessionId = options.rootSessionId ?? options.parentSessionId;
  return {
    id: [
      "subagent-directory",
      encodeSidePaneTabIdPart(options.workspaceKey),
      encodeSidePaneTabIdPart(rootSessionId),
      encodeSidePaneTabIdPart(options.parentSessionId),
    ].join(":"),
    type: "subagent-directory",
    openedAt: Date.now(),
    workspaceKey: options.workspaceKey,
    workspacePath: options.workspacePath,
    ...(options.workspaceIdentity ? { workspaceIdentity: options.workspaceIdentity } : {}),
    ...(options.remoteSessionId ? { remoteSessionId: options.remoteSessionId } : {}),
    rootSessionId,
    parentSessionId: options.parentSessionId,
  };
}

export function createSelectionSideChatPaneTab(
  options: OpenSelectionSideChatRequest & {
    workspaceKey: string;
    ordinal: number;
  },
): SelectionSideChatPaneTab {
  return {
    id: [
      "selection-side-chat",
      encodeSidePaneTabIdPart(options.workspaceKey),
      encodeSidePaneTabIdPart(options.parentSessionId),
      encodeSidePaneTabIdPart(options.childSessionId),
    ].join(":"),
    type: "selection-side-chat",
    openedAt: Date.now(),
    workspaceKey: options.workspaceKey,
    workspacePath: options.workspacePath,
    ...(options.workspaceIdentity ? { workspaceIdentity: options.workspaceIdentity } : {}),
    ...(options.remoteSessionId ? { remoteSessionId: options.remoteSessionId } : {}),
    parentSessionId: options.parentSessionId,
    childSessionId: options.childSessionId,
    ordinal: options.ordinal,
  };
}

export function createPlanDetailSidePaneTab(
  options: OpenScopedPlanDetailSideTabRequest & { workspaceKey: string },
): PlanDetailSidePaneTab {
  return {
    id: [
      "plan-detail",
      encodeSidePaneTabIdPart(options.workspaceKey),
      encodeSidePaneTabIdPart(options.parentSessionId),
      encodeSidePaneTabIdPart(options.toolCallId),
    ].join(":"),
    type: "plan-detail",
    openedAt: Date.now(),
    workspaceKey: options.workspaceKey,
    workspacePath: options.workspacePath,
    ...(options.workspaceIdentity ? { workspaceIdentity: options.workspaceIdentity } : {}),
    ...(options.remoteSessionId ? { remoteSessionId: options.remoteSessionId } : {}),
    parentSessionId: options.parentSessionId,
    toolCallId: options.toolCallId,
    markdown: options.markdown,
    ...(options.planFilePath ? { planFilePath: options.planFilePath } : {}),
  };
}

function createWorkflowRunSidePaneTab(
  options: OpenScopedWorkflowRunSideTabRequest & { workspaceKey: string },
): WorkflowRunSidePaneTab {
  return {
    // Structured id: the same run under the same workspace + session is always the same tab, and repeated clicks are idempotent.
    id: [
      "workflow-run",
      encodeSidePaneTabIdPart(options.workspaceKey),
      encodeSidePaneTabIdPart(options.parentSessionId),
      encodeSidePaneTabIdPart(options.runId),
    ].join(":"),
    type: "workflow-run",
    openedAt: Date.now(),
    workspaceKey: options.workspaceKey,
    workspacePath: options.workspacePath,
    ...(options.workspaceIdentity ? { workspaceIdentity: options.workspaceIdentity } : {}),
    ...(options.remoteSessionId ? { remoteSessionId: options.remoteSessionId } : {}),
    parentSessionId: options.parentSessionId,
    toolCallId: options.toolCallId,
    runId: options.runId,
    ...(options.workflowName ? { workflowName: options.workflowName } : {}),
    ...(options.phaseId ? { focusPhaseId: options.phaseId } : {}),
  };
}

function createWorkflowRunDirectorySidePaneTab(
  options: OpenScopedWorkflowRunDirectorySideTabRequest & { workspaceKey: string },
): WorkflowRunDirectorySidePaneTab {
  return {
    // Structured id: a conversation has only one run directory, so repeated clicks on the footer row idempotently focus the same tab.
    id: [
      "workflow-directory",
      encodeSidePaneTabIdPart(options.workspaceKey),
      encodeSidePaneTabIdPart(options.parentSessionId),
    ].join(":"),
    type: "workflow-directory",
    openedAt: Date.now(),
    workspaceKey: options.workspaceKey,
    workspacePath: options.workspacePath,
    ...(options.workspaceIdentity ? { workspaceIdentity: options.workspaceIdentity } : {}),
    ...(options.remoteSessionId ? { remoteSessionId: options.remoteSessionId } : {}),
    parentSessionId: options.parentSessionId,
  };
}

function createWorkflowActorSessionSidePaneTab(
  options: OpenScopedWorkflowActorSessionSideTabRequest & { workspaceKey: string },
): WorkflowActorSessionSidePaneTab {
  return {
    // Structured id: the same slot under the same workspace + conversation is always the same tab, and repeated clicks are idempotent.
    // The identity is (runId, siteId@ordinal) rather than the session id: the tab can be opened before the session exists (an unstarted
    // pill), and opening it from either end, with or without a session, must land on the same tab; runId is in the id, so same-named instances
    // of two runs still do not collide.
    id: [
      "workflow-actor-session",
      encodeSidePaneTabIdPart(options.workspaceKey),
      encodeSidePaneTabIdPart(options.parentSessionId),
      encodeSidePaneTabIdPart(options.runId),
      encodeSidePaneTabIdPart(`${options.siteId}@${options.ordinal}`),
    ].join(":"),
    type: "workflow-actor-session",
    openedAt: Date.now(),
    workspaceKey: options.workspaceKey,
    workspacePath: options.workspacePath,
    ...(options.workspaceIdentity ? { workspaceIdentity: options.workspaceIdentity } : {}),
    ...(options.remoteSessionId ? { remoteSessionId: options.remoteSessionId } : {}),
    parentSessionId: options.parentSessionId,
    runId: options.runId,
    ...(options.actorSessionId ? { actorSessionId: options.actorSessionId } : {}),
    siteId: options.siteId,
    ordinal: options.ordinal,
    ...(options.actorName ? { actorName: options.actorName } : {}),
  };
}

function createWorkflowWorkspaceSidePaneTab(
  options: OpenScopedWorkflowWorkspaceSideTabRequest & { workspaceKey: string },
): WorkflowWorkspaceSidePaneTab {
  return {
    // Structured id: (workspace, parent session, run). The phase is **not in** the id: one run has one script transcript,
    // and whether it is opened from the plan station or the verify station it is the same tab, only the landing point differs.
    id: [
      "workflow-workspace",
      encodeSidePaneTabIdPart(options.workspaceKey),
      encodeSidePaneTabIdPart(options.parentSessionId),
      encodeSidePaneTabIdPart(options.runId),
    ].join(":"),
    type: "workflow-workspace",
    openedAt: Date.now(),
    workspaceKey: options.workspaceKey,
    workspacePath: options.workspacePath,
    ...(options.workspaceIdentity ? { workspaceIdentity: options.workspaceIdentity } : {}),
    ...(options.remoteSessionId ? { remoteSessionId: options.remoteSessionId } : {}),
    parentSessionId: options.parentSessionId,
    toolCallId: options.toolCallId,
    runId: options.runId,
    ...(options.workflowName ? { workflowName: options.workflowName } : {}),
    ...(options.phaseId ? { focusPhaseId: options.phaseId } : {}),
  };
}

function createWorkflowArtifactSidePaneTab(
  options: OpenScopedWorkflowArtifactSideTabRequest & { workspaceKey: string },
): WorkflowArtifactSidePaneTab {
  return {
    // Structured id: **without the version**. v1 and v2 of the same artifact are two moments of the same thing, and clicking again
    // (notification chip / hub chip / side panel card) should only focus the same tab and flip to the new version, not open two side by side.
    id: [
      "workflow-artifact",
      encodeSidePaneTabIdPart(options.workspaceKey),
      encodeSidePaneTabIdPart(options.parentSessionId),
      encodeSidePaneTabIdPart(options.runId),
      encodeSidePaneTabIdPart(options.artifactId),
    ].join(":"),
    type: "workflow-artifact",
    openedAt: Date.now(),
    workspaceKey: options.workspaceKey,
    workspacePath: options.workspacePath,
    ...(options.workspaceIdentity ? { workspaceIdentity: options.workspaceIdentity } : {}),
    ...(options.remoteSessionId ? { remoteSessionId: options.remoteSessionId } : {}),
    parentSessionId: options.parentSessionId,
    runId: options.runId,
    artifactId: options.artifactId,
    ...(options.version === undefined ? {} : { version: options.version }),
    ...(options.title ? { title: options.title } : {}),
  };
}

function createWhiteboardSidePaneTab(options: {
  boardId: string;
  title: string;
}): WhiteboardSidePaneTab {
  return {
    id: `whiteboard:${options.boardId}`,
    type: "whiteboard",
    boardId: options.boardId,
    openedAt: Date.now(),
    title: options.title,
  };
}

function getCodeViewerTabSourceKey(source: CodeViewerSource): string | null {
  const workspaceScope = source.workspaceIdentity?.trim()
    ? source.workspaceIdentity.trim()
    : (source.workspacePath ?? "");
  const scopedKeyPrefix = workspaceScope ? `${workspaceScope}:` : "";
  // The file tree represents PPTX as a generic `file` source, while reverse-opening from a reference uses the `pptx`
  // source with navigation intent. The old key directly contained source.type, splitting the same workspace path into two tabs.
  // The source type is only the entry representation, not the file identity; only PPTX is normalized here, to avoid widening the semantics of other preview types.
  const resourceType =
    source.type === "pptx" || (source.type === "file" && isPptxPreviewPath(source.path))
      ? "pptx"
      : source.type === "media" || (source.type === "file" && inferMediaPreview(source.path))
        ? "media"
        : source.type;

  if (
    source.type === "file" ||
    source.type === "code-review" ||
    source.type === "image" ||
    source.type === "media" ||
    source.type === "pdf" ||
    source.type === "pptx"
  ) {
    return `${scopedKeyPrefix}${resourceType}:${source.path}`;
  }

  if (source.type === "text" && source.path) {
    return `${scopedKeyPrefix}${source.type}:${source.path}`;
  }

  if (source.type === "patch") {
    // A file diff used to reuse a tab only by path, so different patches of the same file produced in different rounds
    // would overwrite each other, looking like "the diff panel can open only one tab". The patch content digest is put into the key here,
    // so different diffs can be kept side by side, while repeated clicks on the same diff still reuse the existing tab.
    return `${scopedKeyPrefix}patch:${source.path ?? source.title}:${hashCodeViewerContent(source.patch)}`;
  }

  if (source.type === "multi-file-diff") {
    return `${scopedKeyPrefix}multi-file-diff:${source.path ?? source.title}:${hashCodeViewerContent(`${source.beforeContent}\0${source.afterContent}`)}`;
  }

  return null;
}

function hashCodeViewerContent(content: string): string {
  let hash = 0;
  for (let index = 0; index < content.length; index += 1) {
    hash = (hash * 31 + content.charCodeAt(index)) | 0;
  }

  return Math.abs(hash).toString(36);
}

function createCodeViewerSidePaneTab(source: CodeViewerSource): CodeViewerSidePaneTab {
  const normalizedSource = normalizeCodeViewerSource(source);
  const sourceKey = getCodeViewerTabSourceKey(normalizedSource);
  return {
    id: sourceKey ? `code-viewer:${sourceKey}` : `code-viewer:${createUuid()}`,
    type: "code-viewer",
    openedAt: Date.now(),
    source: normalizedSource,
    sourceKey,
  };
}

function findTabIndexById(tabs: WorkspaceSidePaneTab[], tabId: string): number {
  return tabs.findIndex((tab) => tab.id === tabId);
}

export function activateSidePaneTab(
  current: WorkspaceSidePaneState | null,
  tab: WorkspaceSidePaneTab,
): WorkspaceSidePaneState {
  if (!current) {
    return {
      tabs: [tab],
      activeTabId: tab.id,
    };
  }

  const existingIndex = findTabIndexById(current.tabs, tab.id);
  if (existingIndex >= 0) {
    const nextTabs = [...current.tabs];
    nextTabs[existingIndex] = tab;
    return {
      tabs: nextTabs,
      activeTabId: tab.id,
    };
  }

  return {
    tabs: [...current.tabs, tab],
    activeTabId: tab.id,
  };
}

export function getActiveSidePaneTab(
  current: WorkspaceSidePaneState | null,
): WorkspaceSidePaneTab | null {
  if (!current) {
    return null;
  }

  return current.tabs.find((tab) => tab.id === current.activeTabId) ?? null;
}

/** Normalizes null/undefined of draft state, for the sidebar to isolate by conversation. */
export function sidePaneOwnerKey(taskId: string | null | undefined): string {
  return taskId ?? "__draft__";
}

export interface SidePaneVisibilityScope {
  workspaceKey: string | null;
  ownerTaskId: string | null;
  pluginUiSessionId?: string | null;
  pluginUiWorkspaceKey?: string | null;
}

function sidePaneTabMatchesWorkspace(
  tab: WorkspaceSidePaneTab,
  activeWorkspaceKey: string | null,
): boolean {
  return tab.workspaceKey == null || tab.workspaceKey === activeWorkspaceKey;
}

/**
 * When a new tab is committed to the shared side pane state, the workspace and conversation ownership are frozen uniformly.
 * browser-use carries its own event-source ownership, so an already-marked tab must never be overwritten by the current UI scope.
 */
export function stampSidePaneTabsOwnership(
  state: WorkspaceSidePaneState | null,
  ownership: {
    ownerTaskId: string | null;
    workspaceKey: string | null;
    remoteSessionId?: string | null;
  },
): WorkspaceSidePaneState | null {
  if (!state) return state;
  let changed = false;
  const tabs = state.tabs.map((tab) => {
    if (tab.ownerTaskId !== undefined && tab.workspaceKey != null) return tab;
    changed = true;
    return {
      ...tab,
      // A shortcut entry may have written owner but not workspace; the two are filled in independently, otherwise recently closed would leak across workspaces.
      ownerTaskId: tab.ownerTaskId === undefined ? ownership.ownerTaskId : tab.ownerTaskId,
      workspaceKey: tab.workspaceKey ?? ownership.workspaceKey,
      ...(tab.ownerTaskId === undefined &&
      (tab.type === "browser" || tab.type === "browser-use") &&
      ownership.remoteSessionId
        ? { remoteSessionId: ownership.remoteSessionId }
        : {}),
    } as WorkspaceSidePaneTab;
  });
  return changed ? { ...state, tabs } : state;
}

/** Display and operation must share the ownership judgment; the old parent-only branch would mistake a new type for a public tab. */
export function isSidePaneTabVisibleInScope(
  tab: WorkspaceSidePaneTab,
  scope: SidePaneVisibilityScope,
): boolean {
  if (tab.type === "plugin-ui") {
    return (
      sidePaneTabMatchesWorkspace(tab, scope.pluginUiWorkspaceKey ?? scope.workspaceKey) &&
      tab.parentSessionId ===
        (scope.pluginUiSessionId === undefined ? scope.ownerTaskId : scope.pluginUiSessionId)
    );
  }
  if (!sidePaneTabMatchesWorkspace(tab, scope.workspaceKey)) return false;
  switch (tab.type) {
    case "git":
    case "developer-tools":
    // Extension views are workspace-level (docs/plugins/extension-host.md §8): they are kept after a draft's first send and after switching sessions.
    case "extension-view":
    // Extension logs are likewise workspace-level (§16.8).
    case "extension-logs":
    case "plugin-market":
    case "treemapping":
      return true;
    case "browser-use":
      return tab.sessionId === scope.ownerTaskId;
    case "subagent-session":
    case "subagent-directory":
    case "bash-output":
      return tab.rootSessionId === scope.ownerTaskId;
    case "selection-side-chat":
    case "plan-detail":
    case "workflow-run":
    case "workflow-directory":
    case "workflow-actor-session":
    case "workflow-workspace":
    case "workflow-artifact":
      return tab.parentSessionId === scope.ownerTaskId;
    case "browser":
    case "browser-permissions":
    case "file-manager":
    case "code-viewer":
    case "whiteboard":
    case "model-trajectory":
    case "new-tab":
    case "terminal":
      return sidePaneOwnerKey(tab.ownerTaskId) === sidePaneOwnerKey(scope.ownerTaskId);
  }
}

/** A task-exclusive tab: visible in that task's scope and not visible in a no-task scope; workspace-level tabs and unowned tabs do not count. */
export function isSidePaneTabOwnedByTask(
  tab: WorkspaceSidePaneTab,
  workspaceKey: string,
  taskId: string,
): boolean {
  return (
    isSidePaneTabVisibleInScope(tab, { workspaceKey, ownerTaskId: taskId }) &&
    !isSidePaneTabVisibleInScope(tab, { workspaceKey, ownerTaskId: null })
  );
}

// A new tab page is only an empty entry and is not migrated: previously a draft that opened only a new tab page would have the new task carry it after the first send and expand the sidebar.
const DRAFT_ADOPTABLE_TAB_TYPES = new Set<WorkspaceSidePaneTab["type"]>([
  "browser",
  "browser-permissions",
  "file-manager",
  "code-viewer",
  "whiteboard",
  "model-trajectory",
  "terminal",
]);

/** When a draft's first send upgrades it to a real task, migrates the visible tabs in the draft scope owned by ownerTaskId to the new task. */
export function adoptDraftSidePaneTabs(
  state: WorkspaceSidePaneState | null,
  scope: { workspaceKey: string | null; ownerTaskId: string },
): { sidePaneState: WorkspaceSidePaneState | null; adoptedTabs: WorkspaceSidePaneTab[] } {
  if (!state) return { sidePaneState: state, adoptedTabs: [] };
  const draftScope = { workspaceKey: scope.workspaceKey, ownerTaskId: null };
  const adoptedTabs: WorkspaceSidePaneTab[] = [];
  const tabs = state.tabs.map((tab) => {
    if (!DRAFT_ADOPTABLE_TAB_TYPES.has(tab.type) || !isSidePaneTabVisibleInScope(tab, draftScope)) {
      return tab;
    }
    const adopted = { ...tab, ownerTaskId: scope.ownerTaskId } as WorkspaceSidePaneTab;
    adoptedTabs.push(adopted);
    return adopted;
  });
  return {
    sidePaneState: adoptedTabs.length > 0 ? { ...state, tabs } : state,
    adoptedTabs,
  };
}

export function getVisibleSidePaneTabs(
  tabs: readonly WorkspaceSidePaneTab[],
  scope: SidePaneVisibilityScope,
): WorkspaceSidePaneTab[] {
  return tabs.filter((tab) => isSidePaneTabVisibleInScope(tab, scope));
}

export function resolveActiveTabForOwner(
  state: WorkspaceSidePaneState | null,
  scope: SidePaneVisibilityScope,
  preferredTabId?: string | null,
): string | null {
  if (!state) return null;
  const visibleTabs = getVisibleSidePaneTabs(state.tabs, scope);
  if (visibleTabs.length === 0) return null;
  if (preferredTabId && visibleTabs.some((tab) => tab.id === preferredTabId)) {
    return preferredTabId;
  }
  if (visibleTabs.some((tab) => tab.id === state.activeTabId)) {
    return state.activeTabId;
  }
  return visibleTabs.at(-1)?.id ?? null;
}

/**
 * When the conversation scope switches, resolves the active tab and the collapsed state together.
 *
 * When the target conversation has no preferredTabId, it must not keep the previous conversation's collapsed state, nor simply
 * override the state with "expand if there is a visible tab". Otherwise, after the user actively collapses in A, switches to B and back to A, A's visible tab would
 * still auto-expand it. Now the caller passes in the current conversation's active preference; only without a preference does it keep the default of "expand with tabs, collapse without tabs".
 */
export function resolveSidePaneScopeState(
  state: WorkspaceSidePaneState | null,
  scope: SidePaneVisibilityScope,
  preferredTabId?: string | null,
  collapsedPreference?: boolean,
): {
  sidePaneState: WorkspaceSidePaneState | null;
  isSidePaneCollapsed: boolean;
} {
  const activeTabId = resolveActiveTabForOwner(state, scope, preferredTabId);
  return {
    sidePaneState:
      state && state.activeTabId !== (activeTabId ?? "")
        ? { ...state, activeTabId: activeTabId ?? "" }
        : state,
    // A draft collapses by default when re-entered; a historical expand preference from an empty scope must not generate a new tab.
    isSidePaneCollapsed:
      activeTabId === null ||
      (scope.ownerTaskId === null &&
        !state?.tabs.some((tab) => tab.id === activeTabId && tab.type === "plugin-ui"))
        ? true
        : (collapsedPreference ?? false),
  };
}

export function restoreSidePaneTab(
  current: WorkspaceSidePaneState | null,
  tab: WorkspaceSidePaneTab,
): WorkspaceSidePaneState {
  return activateSidePaneTab(current, {
    ...tab,
    openedAt: tab.openedAt ?? Date.now(),
  });
}

export function activateBrowserSidePane(
  current: WorkspaceSidePaneState | null,
  options?: {
    tabId?: string;
    initialUrl?: string | null;
    forceNew?: boolean;
    ownerTaskId?: string | null;
    workspaceKey?: string | null;
    remoteSessionId?: string | null;
    agentOpened?: boolean;
  },
): WorkspaceSidePaneState {
  if (!options?.forceNew && !options?.tabId && !options?.initialUrl) {
    const ownerKey = sidePaneOwnerKey(options?.ownerTaskId);
    const existingBrowserTab = current?.tabs.find(
      (tab): tab is BrowserSidePaneTab =>
        tab.type === "browser" && sidePaneOwnerKey(tab.ownerTaskId) === ownerKey,
    );
    if (existingBrowserTab) {
      return activateSidePaneTab(current, existingBrowserTab);
    }
  }

  return activateSidePaneTab(current, createBrowserSidePaneTab(options));
}

/** Open/reuse the site permission settings tab: only one tab is kept per same site + same workspace + same conversation. */
export function openBrowserPermissionsSidePane(
  current: WorkspaceSidePaneState | null,
  options: Pick<BrowserPermissionsSidePaneTab, "origin" | "ownerTaskId" | "workspaceKey">,
): WorkspaceSidePaneState {
  const existing = current?.tabs.find(
    (tab) =>
      tab.type === "browser-permissions" &&
      tab.origin === options.origin &&
      tab.workspaceKey === options.workspaceKey &&
      sidePaneOwnerKey(tab.ownerTaskId) === sidePaneOwnerKey(options.ownerTaskId),
  );
  return activateSidePaneTab(
    current,
    existing ?? {
      ...options,
      id: `browser-permissions:${createUuid()}`,
      type: "browser-permissions",
      openedAt: Date.now(),
    },
  );
}

export function openBrowserSidePane(
  current: WorkspaceSidePaneState | null,
  options?: {
    tabId?: string;
    initialUrl?: string | null;
    ownerTaskId?: string | null;
    workspaceKey?: string | null;
    remoteSessionId?: string | null;
    activate?: boolean;
    agentOpened?: boolean;
  },
): WorkspaceSidePaneState {
  const next = activateBrowserSidePane(current, {
    ...options,
    forceNew: true,
  });
  if (options?.activate !== false) return next;
  return { ...next, activeTabId: current?.activeTabId ?? "" };
}

/**
 * Claims the browser tab for the same URL under the same workspace/owner.
 *
 * The caller (`useAppPanels`) needs to know the landing tab's id **first** before sending it a navigation request, so lookup and opening
 * are split into two steps: this locates, and `openOrActivateBrowserSidePaneByUrl` lands with the same criterion. Both share it,
 * so it cannot happen that "A is looked up but B is opened".
 */
export function findBrowserSidePaneTabByUrl(
  current: WorkspaceSidePaneState | null,
  options: {
    initialUrl: string;
    ownerTaskId?: string | null;
    workspaceKey?: string | null;
  },
): BrowserSidePaneTab | undefined {
  const ownerKey = sidePaneOwnerKey(options.ownerTaskId);
  return current?.tabs.find(
    (tab): tab is BrowserSidePaneTab =>
      tab.type === "browser" &&
      tab.initialUrl === options.initialUrl &&
      sidePaneOwnerKey(tab.ownerTaskId) === ownerKey &&
      sidePaneTabMatchesWorkspace(tab, options.workspaceKey ?? null),
  );
}

/**
 * URL-keyed reuse: the same URL in the same workspace/session only activates the existing tab.
 *
 * Two users: the share link of share handover, and direct open of html artifacts. Both are the same sentence, "take me to this
 * address", not "open another browser". On reuse it does **not** change any field of the tab (`initialUrl` is the key),
 * and having the webview fetch the bytes again is done by the caller sending a separate navigation request.
 */
export function openOrActivateBrowserSidePaneByUrl(
  current: WorkspaceSidePaneState | null,
  options: {
    initialUrl: string;
    /** The tab id used on creation; absent means generate on the spot. Ignored when an existing tab is hit. */
    tabId?: string;
    ownerTaskId?: string | null;
    workspaceKey?: string | null;
    remoteSessionId?: string | null;
  },
): WorkspaceSidePaneState {
  const existing = findBrowserSidePaneTabByUrl(current, options);
  if (existing) return activateSidePaneTab(current, existing);
  return activateBrowserSidePane(current, {
    initialUrl: options.initialUrl,
    ...(options.tabId ? { tabId: options.tabId } : {}),
    ownerTaskId: options.ownerTaskId,
    workspaceKey: options.workspaceKey,
    ...(options.remoteSessionId ? { remoteSessionId: options.remoteSessionId } : {}),
  });
}

/** Opens or updates a controlled browser-use tab; ready replay is idempotent by tabId. */
export function openBrowserUseSidePane(
  current: WorkspaceSidePaneState | null,
  options: {
    workspaceKey: string;
    sessionId: string;
    tabId: string;
    browserId?: string;
    browserGeneration?: number;
    remoteSessionId?: string;
    title?: string;
    activate?: boolean;
  },
): WorkspaceSidePaneState {
  const id = `browser-use:${options.tabId}`;
  const existing = current?.tabs.find(
    (tab): tab is BrowserUseSidePaneTab => tab.type === "browser-use" && tab.id === id,
  );
  const remoteSessionId = options.remoteSessionId ?? existing?.remoteSessionId;
  const tab: BrowserUseSidePaneTab = {
    id,
    type: "browser-use",
    ownerTaskId: options.sessionId,
    workspaceKey: options.workspaceKey,
    ...(remoteSessionId ? { remoteSessionId } : {}),
    sessionId: options.sessionId,
    tabId: options.tabId,
    ...(options.browserId ? { browserId: options.browserId } : {}),
    ...(options.browserGeneration !== undefined
      ? { browserGeneration: options.browserGeneration }
      : {}),
    openedAt: existing?.openedAt ?? Date.now(),
    ...((options.title ?? existing?.title)
      ? { title: options.title ?? existing?.title ?? null }
      : {}),
    ...(existing?.faviconUrl !== undefined ? { faviconUrl: existing.faviconUrl } : {}),
    ...(existing?.residency !== undefined ? { residency: existing.residency } : {}),
    ...(existing?.residencyGeneration !== undefined
      ? { residencyGeneration: existing.residencyGeneration }
      : {}),
    ...(existing?.browserUseOperationUntil !== undefined
      ? { browserUseOperationUntil: existing.browserUseOperationUntil }
      : {}),
    ...(existing?.browserUseResizeBaselineVersion !== undefined
      ? {
          browserUseResizeBaselineVersion: existing.browserUseResizeBaselineVersion,
        }
      : {}),
  };

  if (options.activate !== false) {
    return activateSidePaneTab(current, tab);
  }
  if (!current) {
    return { tabs: [tab], activeTabId: "" };
  }
  const existingIndex = findTabIndexById(current.tabs, tab.id);
  if (existingIndex >= 0) {
    const tabs = [...current.tabs];
    tabs[existingIndex] = tab;
    return { ...current, tabs };
  }
  return { ...current, tabs: [...current.tabs, tab] };
}

export interface BrowserUseSidePaneScope {
  workspaceKey: string;
  remoteSessionId?: string;
  ownerTaskId: string | null;
}

/** ready/show events may only activate their origin workspace + session, and background events only mount the guest. */
export function applyBrowserUseSidePaneEvent(
  current: WorkspaceSidePaneState | null,
  options: {
    workspaceKey: string;
    remoteSessionId?: string;
    sessionId: string;
    tabId: string;
    browserId?: string;
    browserGeneration?: number;
  },
  activeScope: BrowserUseSidePaneScope,
): { state: WorkspaceSidePaneState; shouldReveal: boolean } {
  const shouldReveal =
    options.workspaceKey === activeScope.workspaceKey &&
    (options.remoteSessionId ?? "") === (activeScope.remoteSessionId ?? "") &&
    options.sessionId === activeScope.ownerTaskId;
  return {
    state: openBrowserUseSidePane(current, {
      ...options,
      activate: shouldReveal,
    }),
    shouldReveal,
  };
}

/** visibility only selects shells that ready has already created; a late event must not rebuild a closed tab. */
export function applyBrowserUseSidePaneVisibilityEvent(
  current: WorkspaceSidePaneState | null,
  options: {
    workspaceKey: string;
    remoteSessionId?: string;
    sessionId: string;
    tabId: string;
    browserId?: string;
    browserGeneration?: number;
  },
  activeScope: BrowserUseSidePaneScope,
): {
  state: WorkspaceSidePaneState | null;
  shouldReveal: boolean;
  didMatch: boolean;
} {
  const target = current?.tabs.find(
    (tab): tab is BrowserUseSidePaneTab =>
      tab.type === "browser-use" &&
      tab.tabId === options.tabId &&
      tab.workspaceKey === options.workspaceKey &&
      (tab.remoteSessionId ?? "") === (options.remoteSessionId ?? "") &&
      tab.sessionId === options.sessionId &&
      (options.browserId === undefined || tab.browserId === options.browserId) &&
      (options.browserGeneration === undefined ||
        tab.browserGeneration === options.browserGeneration),
  );
  if (!target) {
    // The old visibility path reused ready's open helper. After main has closed the tab, a queued
    // late visible=true would rebuild in the renderer a zombie shell with no main authority, and clicking close afterwards would certainly
    // fail. visibility is a selection signal and may only hit a shell that exists and whose scope/generation match exactly.
    return { state: current, shouldReveal: false, didMatch: false };
  }

  const shouldReveal =
    options.workspaceKey === activeScope.workspaceKey &&
    (options.remoteSessionId ?? "") === (activeScope.remoteSessionId ?? "") &&
    options.sessionId === activeScope.ownerTaskId;
  return {
    state: shouldReveal ? setActiveSidePaneTab(current, target.id) : current,
    shouldReveal,
    didMatch: true,
  };
}

export function applyBrowserTabResidencyEvent(
  current: WorkspaceSidePaneState | null,
  event: {
    tabId: string;
    workspaceKey?: string;
    remoteSessionId?: string;
    sessionId?: string;
    browserId?: string;
    browserGeneration?: number;
    generation: number;
    residency: Extract<
      BrowserTabResidencyState,
      "live-visible" | "live-background" | "suspended" | "restoring"
    >;
  },
): WorkspaceSidePaneState | null {
  if (!current) return current;
  const index = current.tabs.findIndex(
    (tab) =>
      (tab.type === "browser" && tab.id === event.tabId) ||
      (tab.type === "browser-use" && tab.tabId === event.tabId),
  );
  if (index < 0) return current;
  const target = current.tabs[index] as BrowserSidePaneTab | BrowserUseSidePaneTab;
  if (event.workspaceKey !== undefined && target.workspaceKey !== event.workspaceKey)
    return current;
  if (
    Object.hasOwn(event, "remoteSessionId") &&
    (target.remoteSessionId ?? "") !== (event.remoteSessionId ?? "")
  ) {
    return current;
  }
  if (
    event.sessionId !== undefined &&
    (target.type === "browser-use"
      ? target.sessionId !== event.sessionId
      : (target.ownerTaskId ?? "unscoped") !== event.sessionId)
  ) {
    return current;
  }
  if ((target.residencyGeneration ?? 0) > event.generation) return current;
  const tabs = [...current.tabs];
  tabs[index] = {
    ...target,
    ...(target.type === "browser-use" && event.browserId ? { browserId: event.browserId } : {}),
    ...(target.type === "browser-use" && event.browserGeneration !== undefined
      ? { browserGeneration: event.browserGeneration }
      : {}),
    residency: event.residency,
    residencyGeneration: event.generation,
  };
  return { ...current, tabs };
}

export function restoreBrowserTabShells(
  current: WorkspaceSidePaneState | null,
  shells: readonly BrowserViewRestoredTabShell[],
  scope?: {
    workspaceKey: string;
    remoteSessionId?: string;
    sessionId: string;
  },
): WorkspaceSidePaneState {
  let next: WorkspaceSidePaneState = current ?? { tabs: [], activeTabId: "" };
  const hadActiveTabInScope = Boolean(
    scope &&
    current?.tabs.some(
      (tab) =>
        tab.id === current.activeTabId &&
        (tab.type === "browser" || tab.type === "browser-use") &&
        tab.workspaceKey === scope.workspaceKey &&
        (tab.remoteSessionId ?? "") === (scope.remoteSessionId ?? "") &&
        (tab.type === "browser-use"
          ? tab.sessionId === scope.sessionId
          : (tab.ownerTaskId ?? "unscoped") === scope.sessionId),
    ),
  );
  for (const shell of shells) {
    const existing = next.tabs.find(
      (tab) =>
        (tab.type === "browser" && tab.id === shell.tabId) ||
        (tab.type === "browser-use" && tab.tabId === shell.tabId),
    );
    if (existing) continue;
    const tab: BrowserSidePaneTab | BrowserUseSidePaneTab =
      shell.origin === "agent"
        ? {
            id: `browser-use:${shell.tabId}`,
            type: "browser-use",
            ownerTaskId: shell.sessionId,
            workspaceKey: shell.workspaceKey,
            ...(shell.remoteSessionId ? { remoteSessionId: shell.remoteSessionId } : {}),
            sessionId: shell.sessionId,
            tabId: shell.tabId,
            browserId: shell.browserId,
            browserGeneration: shell.browserGeneration,
            openedAt: shell.openedAt,
            title: shell.title,
            faviconUrl: shell.faviconUrl,
            restoreUrl: shell.restoreUrl,
            residency: "suspended",
            residencyGeneration: 0,
          }
        : {
            id: shell.tabId,
            type: "browser",
            // Bug cause: the draft-state in-memory owner is null, but the IPC/persistence layer encodes it as "unscoped";
            // cold restore must decode symmetrically, otherwise although the tab has been restored into state, it would be permanently hidden by the draft scope.
            ownerTaskId: shell.sessionId === "unscoped" ? null : shell.sessionId,
            workspaceKey: shell.workspaceKey,
            ...(shell.remoteSessionId ? { remoteSessionId: shell.remoteSessionId } : {}),
            initialUrl: shell.restoreUrl,
            title: shell.title,
            faviconUrl: shell.faviconUrl,
            openedAt: shell.openedAt,
            residency: "suspended",
            residencyGeneration: 0,
          };
    next = {
      tabs: [...next.tabs, tab],
      activeTabId: next.activeTabId || tab.id,
    };
  }
  if (scope && !hadActiveTabInScope) {
    const preferred = shells
      .filter(
        (shell) =>
          shell.workspaceKey === scope.workspaceKey &&
          (shell.remoteSessionId ?? "") === (scope.remoteSessionId ?? "") &&
          shell.sessionId === scope.sessionId,
      )
      .sort(
        (left, right) =>
          (right.lastSelectedAt ?? Number.NEGATIVE_INFINITY) -
            (left.lastSelectedAt ?? Number.NEGATIVE_INFINITY) ||
          left.openedAt - right.openedAt ||
          left.tabId.localeCompare(right.tabId),
      )[0];
    if (preferred) {
      // Bug cause: the old restore directly activated the first by openedAt, and the persisted lastSelectedAt was not consumed at all.
      // The tab strip still keeps its original order by openedAt, and only separately selects the most recently used item of the current scope.
      next = {
        ...next,
        activeTabId:
          preferred.origin === "agent" ? `browser-use:${preferred.tabId}` : preferred.tabId,
      };
    }
  }
  return next;
}

export function openFileManagerSidePane(
  current: WorkspaceSidePaneState | null,
  target: FileManagerTarget,
): WorkspaceSidePaneState {
  return activateSidePaneTab(current, {
    id: `file-manager:${createUuid()}`,
    type: "file-manager",
    target,
    source: null,
    openedAt: Date.now(),
  });
}

/**
 * Records that a preview tab's file-link focus request has been executed. After that the same request no longer triggers scrolling and keeps only the highlight;
 * a new click carries a new focusRequestId, different from the one recorded here, and focuses as usual.
 * When the request has been replaced by a new click (the id on source differs), it is not recorded, so an old report does not swallow the new request.
 */
export function markCodeViewerFocusRequestApplied(
  current: WorkspaceSidePaneState | null,
  tabId: string,
  requestId: string,
): WorkspaceSidePaneState | null {
  if (!current) return current;
  const target = current.tabs.find((tab) => tab.id === tabId);
  if (
    target?.type !== "code-viewer" ||
    target.source.type !== "file" ||
    target.source.focusRequestId !== requestId ||
    target.appliedFocusRequestId === requestId
  ) {
    return current;
  }
  return {
    ...current,
    tabs: current.tabs.map((tab) =>
      tab.id === tabId ? { ...target, appliedFocusRequestId: requestId } : tab,
    ),
  };
}

export function navigateFileManagerSidePane(
  current: WorkspaceSidePaneState | null,
  tabId: string,
  source: CodeViewerSource,
): WorkspaceSidePaneState | null {
  if (!current) return current;
  const normalizedSource = normalizeCodeViewerSource(source);
  return {
    ...current,
    // Navigation updates only the target instance, activates no other Tab, and changes neither the instance id nor the task ownership.
    tabs: current.tabs.map((tab) => {
      if (tab.id !== tabId) return tab;
      if (tab.type === "file-manager") return { ...tab, source: normalizedSource };
      if (tab.type === "code-viewer") {
        return {
          ...tab,
          source: normalizedSource,
          sourceKey: getCodeViewerTabSourceKey(normalizedSource),
        };
      }
      return tab;
    }),
  };
}

export function openCodeViewerSidePane(
  current: WorkspaceSidePaneState | null,
  source: CodeViewerSource,
  ownerTaskId?: string | null,
): WorkspaceSidePaneState {
  // When the same file/image is clicked repeatedly in a message, the right panel must not be replaced as a whole,
  // or what the user just looked at in another pane would be lost directly. The existing code viewer tab is reused by a stable sourceKey here,
  // which both avoids opening a row of same-named tabs and refreshes to the latest source on reopening.
  const nextTab = createCodeViewerSidePaneTab(source);
  if (!current || nextTab.sourceKey === null) {
    return activateSidePaneTab(current, nextTab);
  }

  const ownerKey = sidePaneOwnerKey(ownerTaskId);
  const matchedTab = current.tabs.find(
    (tab): tab is CodeViewerSidePaneTab =>
      tab.type === "code-viewer" &&
      tab.sourceKey === nextTab.sourceKey &&
      sidePaneOwnerKey(tab.ownerTaskId) === ownerKey,
  );
  // After file navigation the old instance still holds the original id; reopening the original path must allocate a new id, to avoid overwriting the file being viewed.
  if (!matchedTab && current.tabs.some((tab) => tab.id === nextTab.id)) {
    nextTab.id = `code-viewer:${createUuid()}`;
  }
  return activateSidePaneTab(
    current,
    matchedTab ? { ...matchedTab, source: nextTab.source } : nextTab,
  );
}

/**
 * Opens a group of code preview tabs at once.
 *
 * When automatically opening generated artifacts, openCodeViewerSidePane cannot be called one by one: committing one by one makes the right
 * panel go through several intermediate states, and the last one unexpectedly becomes active. This reuses the single-file
 * sourceKey/owner rules to wrap up in batch, and finally activates one tab in the order specified by the caller.
 */
export function openCodeViewerSidePanes(
  current: WorkspaceSidePaneState | null,
  sources: readonly CodeViewerSource[],
  ownerTaskId?: string | null,
  activeIndex = 0,
): WorkspaceSidePaneState {
  if (sources.length === 0) {
    return current ?? { tabs: [], activeTabId: "" };
  }

  let next: WorkspaceSidePaneState | null = current;
  const openedTabIds: string[] = [];
  const seenSourceKeys = new Set<string>();

  for (const source of sources) {
    const normalizedSource = normalizeCodeViewerSource(source);
    const sourceKey = getCodeViewerTabSourceKey(normalizedSource);
    // sourceKey is a workspace-scoped stable identity; a repeated path in the same batch is opened only once.
    if (sourceKey !== null && seenSourceKeys.has(sourceKey)) continue;
    if (sourceKey !== null) seenSourceKeys.add(sourceKey);

    next = openCodeViewerSidePane(next, normalizedSource, ownerTaskId);
    const activeTab = getActiveSidePaneTab(next);
    if (activeTab?.type === "code-viewer") {
      openedTabIds.push(activeTab.id);
    }
  }

  if (!next || openedTabIds.length === 0) {
    return next ?? { tabs: [], activeTabId: "" };
  }

  const safeIndex = Math.min(Math.max(activeIndex, 0), openedTabIds.length - 1);
  return {
    ...next,
    activeTabId: openedTabIds[safeIndex]!,
  };
}

export function activateGitSidePane(
  current: WorkspaceSidePaneState | null,
): WorkspaceSidePaneState {
  return activateSidePaneTab(current, createGitSidePaneTab());
}

export function activateTreemappingSidePane(
  current: WorkspaceSidePaneState | null,
  source?: TreemappingSidePaneSource,
): WorkspaceSidePaneState {
  return activateSidePaneTab(current, createTreemappingSidePaneTab(source));
}

export function openWhiteboardSidePane(
  current: WorkspaceSidePaneState | null,
  options: {
    boardId: string;
    title: string;
  },
): WorkspaceSidePaneState {
  return activateSidePaneTab(current, createWhiteboardSidePaneTab(options));
}

export function openModelTrajectorySidePane(
  current: WorkspaceSidePaneState | null,
  options: {
    taskId: string;
    title?: string | null;
  },
): WorkspaceSidePaneState {
  return activateSidePaneTab(current, createModelTrajectorySidePaneTab(options));
}

export function activatePluginMarketSidePane(
  current: WorkspaceSidePaneState | null,
): WorkspaceSidePaneState {
  return activateSidePaneTab(current, { id: "plugin-market", type: "plugin-market" });
}

export function activateDeveloperToolsSidePane(
  current: WorkspaceSidePaneState | null,
): WorkspaceSidePaneState {
  return activateSidePaneTab(current, createDeveloperToolsSidePaneTab());
}

/** Opens or focuses the extension log tab (§16.8): a fixed id, one per sidebar. */
export function activateExtensionLogsSidePane(
  current: WorkspaceSidePaneState | null,
): WorkspaceSidePaneState {
  return activateSidePaneTab(current, {
    id: "extension-logs",
    type: "extension-logs",
    openedAt: Date.now(),
  });
}

/** Opens or focuses the extension view tab: the id is derived from the view's global id, and the same view is opened only once. */
export function activateExtensionViewSidePane(
  current: WorkspaceSidePaneState | null,
  tab: ExtensionViewSidePaneTab,
): WorkspaceSidePaneState {
  return activateSidePaneTab(current, { ...tab, openedAt: tab.openedAt ?? Date.now() });
}

function isAppScopedExtensionViewTab(tab: WorkspaceSidePaneTab): tab is ExtensionViewSidePaneTab {
  return tab.type === "extension-view" && tab.appScoped === true && !tab.input;
}

/**
 * Moves app-scoped extension view tabs when switching workspaces (docs/plugins/extension-host.md §18.1 H5).
 * At any moment these tabs are only in the current workspace's side pane record: removed from the old record (previous), appended to the end of the new record with ownership re-recorded (next).
 * They are only moved, not copied, so closing one in any workspace closes it, and it does not reappear on returning to the old workspace.
 * The tab object and id are unchanged, the content is not unmounted, and the instance id is unchanged. The new record's original current tab is unchanged; when the new record is empty, the first moved tab becomes the current tab.
 * Returns null when there is no tab to move.
 */
export function moveAppScopedExtensionViewTabs(
  previous: WorkspaceSidePaneState | null,
  next: WorkspaceSidePaneState | null,
  workspaceKey: string | null,
): { previous: WorkspaceSidePaneState | null; next: WorkspaceSidePaneState | null } | null {
  const moving = (previous?.tabs ?? []).filter(isAppScopedExtensionViewTab);
  if (moving.length === 0) return null;
  const remaining = moving.reduce<WorkspaceSidePaneState | null>(
    (state, tab) => closeSidePaneTab(state, tab.id),
    previous,
  );
  const existing = new Set((next?.tabs ?? []).map((tab) => tab.id));
  const added = moving
    .filter((tab) => !existing.has(tab.id))
    .map((tab): WorkspaceSidePaneTab => ({ ...tab, workspaceKey }));
  const tabs = [...(next?.tabs ?? []), ...added];
  if (tabs.length === 0) return { previous: remaining, next: null };
  return { previous: remaining, next: { tabs, activeTabId: next?.activeTabId || tabs[0]!.id } };
}

export function openTerminalSidePane(
  current: WorkspaceSidePaneState | null,
  options: { title: string; cwd?: string; remoteSessionId?: string | null },
): WorkspaceSidePaneState {
  return activateSidePaneTab(current, createTerminalSidePaneTab(options));
}

export function openSubagentSessionSidePane(
  current: WorkspaceSidePaneState | null,
  options: {
    workspaceKey: string;
    workspacePath: string;
    workspaceIdentity?: string;
    remoteSessionId?: string;
    rootSessionId?: string;
    parentSessionId: string;
    childSessionId: string;
    subagentType: string;
    title: string;
  },
): WorkspaceSidePaneState {
  const nextTab = createSubagentSessionSidePaneTab(options);
  const existing = current?.tabs.find(
    (tab): tab is SubagentSessionSidePaneTab =>
      tab.type === "subagent-session" && tab.id === nextTab.id,
  );
  const nextTitle = options.title.trim();
  return activateSidePaneTab(
    current,
    existing
      ? {
          ...existing,
          workspacePath: options.workspacePath,
          ...(options.workspaceIdentity ? { workspaceIdentity: options.workspaceIdentity } : {}),
          ...(options.remoteSessionId ? { remoteSessionId: options.remoteSessionId } : {}),
          rootSessionId: options.rootSessionId ?? options.parentSessionId,
          parentSessionId: options.parentSessionId,
          subagentType: options.subagentType,
          // During HMR, in-memory tabs of the old structure may be reused; when a new entry has no title, the known title is kept,
          // but it never falls back to the old type + ordinal display rule again.
          title: nextTitle || existing.title || "",
        }
      : nextTab,
  );
}

export function openSubagentDirectorySidePane(
  current: WorkspaceSidePaneState | null,
  options: {
    workspaceKey: string;
    workspacePath: string;
    workspaceIdentity?: string;
    remoteSessionId?: string;
    rootSessionId?: string;
    parentSessionId: string;
  },
): WorkspaceSidePaneState {
  const nextTab = createSubagentDirectorySidePaneTab(options);
  const existing = current?.tabs.find(
    (tab): tab is SubagentDirectorySidePaneTab =>
      tab.type === "subagent-directory" && tab.id === nextTab.id,
  );
  return activateSidePaneTab(current, existing ? { ...existing, ...nextTab } : nextTab);
}

export function syncSubagentSessionSidePaneTabs(
  current: WorkspaceSidePaneState | null,
  options: SyncSubagentSessionTabsRequest,
): WorkspaceSidePaneState | null {
  if (!current) return null;
  const validChildSessionIds = new Set(options.validChildSessionIds);
  const removedTabs = current.tabs.filter(
    (tab) =>
      tab.type === "subagent-session" &&
      tab.rootSessionId === options.rootSessionId &&
      tab.parentSessionId === options.parentSessionId &&
      !validChildSessionIds.has(tab.childSessionId),
  );
  if (removedTabs.length === 0) return current;
  const removedIds = new Set(removedTabs.map((tab) => tab.id));
  const tabs = current.tabs.filter((tab) => !removedIds.has(tab.id));
  if (tabs.length === 0) return null;
  if (!removedIds.has(current.activeTabId)) return { ...current, tabs };
  const directory = tabs.find(
    (tab) => tab.type === "subagent-directory" && tab.rootSessionId === options.rootSessionId,
  );
  if (directory) return { tabs, activeTabId: directory.id };
  const removedIndex = current.tabs.findIndex((tab) => tab.id === current.activeTabId);
  const previous = tabs[Math.max(0, Math.min(removedIndex - 1, tabs.length - 1))];
  return { tabs, activeTabId: previous?.id ?? tabs.at(-1)!.id };
}

export function openSelectionSideChatPane(
  current: WorkspaceSidePaneState | null,
  options: OpenSelectionSideChatRequest & { workspaceKey: string },
): WorkspaceSidePaneState {
  const existing = current?.tabs.find(
    (tab): tab is SelectionSideChatPaneTab =>
      tab.type === "selection-side-chat" &&
      tab.workspaceKey === options.workspaceKey &&
      tab.parentSessionId === options.parentSessionId &&
      tab.childSessionId === options.childSessionId,
  );
  const ordinal =
    existing?.ordinal ??
    getNextSelectionSideChatOrdinal(
      current?.tabs ?? [],
      options.workspaceKey,
      options.parentSessionId,
    );
  const nextTab = createSelectionSideChatPaneTab({ ...options, ordinal });
  return activateSidePaneTab(current, existing ? { ...existing, ...nextTab } : nextTab);
}

function getNextSelectionSideChatOrdinal(
  tabs: readonly WorkspaceSidePaneTab[],
  workspaceKey: string,
  parentSessionId: string,
): number {
  const used = new Set(
    tabs.flatMap((tab) =>
      tab.type === "selection-side-chat" &&
      tab.workspaceKey === workspaceKey &&
      tab.parentSessionId === parentSessionId
        ? [tab.ordinal]
        : [],
    ),
  );
  let ordinal = 1;
  while (used.has(ordinal)) ordinal += 1;
  return ordinal;
}

export function getActiveSelectionSideChatTab(
  current: WorkspaceSidePaneState | null,
  scope: { workspaceKey: string; parentSessionId: string },
): SelectionSideChatPaneTab | null {
  const active = getActiveSidePaneTab(current);
  return active?.type === "selection-side-chat" &&
    active.workspaceKey === scope.workspaceKey &&
    active.parentSessionId === scope.parentSessionId
    ? active
    : null;
}

export function openPlanDetailSidePane(
  current: WorkspaceSidePaneState | null,
  options: OpenScopedPlanDetailSideTabRequest & { workspaceKey: string },
): WorkspaceSidePaneState {
  const nextTab = createPlanDetailSidePaneTab(options);
  const existing = current?.tabs.find(
    (tab): tab is PlanDetailSidePaneTab => tab.type === "plan-detail" && tab.id === nextTab.id,
  );
  // The same toolCall keeps only one tab; clicking again refreshes the fallback with the card's current body,
  // while the detail component's live body still treats the parent conversation projection as authoritative.
  return activateSidePaneTab(current, existing ? { ...existing, ...nextTab } : nextTab);
}

/**
 * Opens or reuses a workflow run detail tab.
 *
 * The reuse rule is isomorphic with plan-detail (structured id, idempotent), and deliberately also has **no GC**: the event log reads the
 * journal, while the `workflowRuns` projection keeps only the latest 8 runs, so an evicted run still has a fully readable
 * event log: that is exactly the scenario where a user keeps this tab. An absent projection degrades to the detail page's empty state, and the tab is not closed.
 */
export function openWorkflowRunSidePane(
  current: WorkspaceSidePaneState | null,
  options: OpenScopedWorkflowRunSideTabRequest & { workspaceKey: string },
): WorkspaceSidePaneState {
  const nextTab = createWorkflowRunSidePaneTab(options);
  const existing = current?.tabs.find(
    (tab): tab is WorkflowRunSidePaneTab => tab.type === "workflow-run" && tab.id === nextTab.id,
  );
  if (existing === undefined) return activateSidePaneTab(current, nextTab);
  // The landing point is recomputed every time (same rule as the script transcript tab): if the request carries phaseId it lands on it, otherwise the key is explicitly deleted;
  // `openedAt` is refreshed on every open, and the panel uses it to scroll again even when the same station is clicked once more.
  const merged: WorkflowRunSidePaneTab = { ...existing, ...nextTab };
  if (nextTab.focusPhaseId === undefined) delete merged.focusPhaseId;
  return activateSidePaneTab(current, merged);
}

/**
 * In-place replacement after "Configure" is accepted: the old run's tab is replaced by the new run's tab, with position, name and ownership unchanged; it makes the new tab active
 * only if it was the active tab. When the new run's tab is already open, the old one is closed and the existing one is focused (never two).
 * If the old tab is absent (the user already closed it) it is returned as is: replacing is not opening; likewise when the run in the result is the one being replaced (an in-place
 * revision has no successor), since this tab is already it.
 */
export function replaceWorkflowRunSidePane(
  current: WorkspaceSidePaneState | null,
  options: OpenScopedWorkflowRunSideTabRequest & { workspaceKey: string; replaceRunId: string },
): WorkspaceSidePaneState | null {
  if (current === null) return current;
  const nextTab = createWorkflowRunSidePaneTab(options);
  const replaceRunId = options.replaceRunId;
  const index = current.tabs.findIndex(
    (tab) =>
      tab.type === "workflow-run" &&
      tab.workspaceKey === nextTab.workspaceKey &&
      tab.parentSessionId === nextTab.parentSessionId &&
      tab.runId === replaceRunId,
  );
  const previous = current.tabs[index];
  if (index < 0 || previous?.type !== "workflow-run") return current;
  // An in-place revision (changing only the concurrency cap while the run is still in flight: docs/dynamic-workflow/concurrency.md) has no successor,
  // and the runId in the result is the very one being replaced. The tab's id is minted only from runId, so unless blocked here, the branch below
  // "the new tab is already open" would recognize itself and close this tab, leaving only an activeTabId that points to a tab that no longer exists.
  if (nextTab.id === previous.id) return current;
  const wasActive = current.activeTabId === previous.id;
  const existingIndex = findTabIndexById(current.tabs, nextTab.id);
  if (existingIndex >= 0) {
    const tabs = current.tabs.filter((_, tabIndex) => tabIndex !== index);
    return { tabs, activeTabId: wasActive ? nextTab.id : current.activeTabId };
  }
  const replaced: WorkflowRunSidePaneTab = {
    ...nextTab,
    ...(previous.ownerTaskId === undefined ? {} : { ownerTaskId: previous.ownerTaskId }),
    ...(nextTab.workflowName === undefined && previous.workflowName !== undefined
      ? { workflowName: previous.workflowName }
      : {}),
  };
  const tabs = [...current.tabs];
  tabs[index] = replaced;
  return { tabs, activeTabId: wasActive ? replaced.id : current.activeTabId };
}

/**
 * Opens or reuses the run directory tab of a conversation. The identity is the conversation, so repeated clicks on the footer row only focus.
 *
 * GC is likewise **none** (the same chain of reasons as workflow-run): the directory page re-reads one page of the journal on every mount,
 * so a restored old tab does not show a stale list, and there is nothing to reclaim.
 */
export function openWorkflowRunDirectorySidePane(
  current: WorkspaceSidePaneState | null,
  options: OpenScopedWorkflowRunDirectorySideTabRequest & { workspaceKey: string },
): WorkspaceSidePaneState {
  const nextTab = createWorkflowRunDirectorySidePaneTab(options);
  const existing = current?.tabs.find(
    (tab): tab is WorkflowRunDirectorySidePaneTab =>
      tab.type === "workflow-directory" && tab.id === nextTab.id,
  );
  return activateSidePaneTab(current, existing ? { ...existing, ...nextTab } : nextTab);
}

/**
 * Opens or reuses an actor transcript tab.
 *
 * The reuse rule is isomorphic with workflow-run (structured id, idempotent), and GC is likewise **none**: the actor session stays readable after the run
 * ends, which is exactly what persisting it as a real session buys. See the comment on the type.
 *
 * On merge, a key absent from the new request does not overwrite the old value: if opened first from an unstarted pill (no session id) and later from a started pill
 * (with a session id), the session is filled in; conversely, opening again with a request without a session does not erase the known session id.
 */
export function openWorkflowActorSessionSidePane(
  current: WorkspaceSidePaneState | null,
  options: OpenScopedWorkflowActorSessionSideTabRequest & { workspaceKey: string },
): WorkspaceSidePaneState {
  const nextTab = createWorkflowActorSessionSidePaneTab(options);
  const existing = current?.tabs.find(
    (tab): tab is WorkflowActorSessionSidePaneTab =>
      tab.type === "workflow-actor-session" && tab.id === nextTab.id,
  );
  return activateSidePaneTab(current, existing ? { ...existing, ...nextTab } : nextTab);
}

/**
 * Opens or reuses a run's script transcript tab.
 *
 * The landing point is **recomputed every time**: clicking a script pill again means "take me to that station", so if the request carries phaseId it lands on
 * it, and if not it does not land (the key is explicitly deleted, same as how `openWorkflowArtifactSidePane` handles version). `openedAt`
 * is refreshed on every open, and the panel uses it to scroll again even when the same station is clicked once more.
 */
export function openWorkflowWorkspaceSidePane(
  current: WorkspaceSidePaneState | null,
  options: OpenScopedWorkflowWorkspaceSideTabRequest & { workspaceKey: string },
): WorkspaceSidePaneState {
  const nextTab = createWorkflowWorkspaceSidePaneTab(options);
  const existing = current?.tabs.find(
    (tab): tab is WorkflowWorkspaceSidePaneTab =>
      tab.type === "workflow-workspace" && tab.id === nextTab.id,
  );
  if (existing === undefined) return activateSidePaneTab(current, nextTab);
  const merged: WorkflowWorkspaceSidePaneTab = { ...existing, ...nextTab };
  if (nextTab.focusPhaseId === undefined) delete merged.focusPhaseId;
  return activateSidePaneTab(current, merged);
}

/**
 * Opens or reuses the full-size tab of an artifact.
 *
 * On reuse it **does not keep the old tab's version**: clicking a chip again means "let me see this artifact",
 * and a chip never carries a version number, so an absent `version` in the merged result goes back to the latest version. Conversely, if the request explicitly carries
 * a version (for example somewhere later needs to jump to one version), that version is the landing point.
 */
export function openWorkflowArtifactSidePane(
  current: WorkspaceSidePaneState | null,
  options: OpenScopedWorkflowArtifactSideTabRequest & { workspaceKey: string },
): WorkspaceSidePaneState {
  const nextTab = createWorkflowArtifactSidePaneTab(options);
  const existing = current?.tabs.find(
    (tab): tab is WorkflowArtifactSidePaneTab =>
      tab.type === "workflow-artifact" && tab.id === nextTab.id,
  );
  if (existing === undefined) return activateSidePaneTab(current, nextTab);
  // On merge, **drop the version on the old tab**: a key absent in `...nextTab` does not overwrite the old value, and that is exactly
  // where the semantics of "a chip without a version number ⇒ back to the latest version" would be silently broken (the old tab stays at v1, and clicking again
  // still stays at v1). Delete the key explicitly, so that absent really is absent.
  const merged: WorkflowArtifactSidePaneTab = { ...existing, ...nextTab };
  if (nextTab.version === undefined) delete merged.version;
  return activateSidePaneTab(current, merged);
}

export function selectSidePaneTabsForScope(
  current: WorkspaceSidePaneState | null,
  scope: SidePaneVisibilityScope,
  preferredTabId?: string | null,
): WorkspaceSidePaneState | null {
  if (!current) return null;
  const visibleTabs = getVisibleSidePaneTabs(current.tabs, scope);
  if (visibleTabs.length === 0) {
    return current.activeTabId === "" ? current : { ...current, activeTabId: "" };
  }
  const preferred = preferredTabId
    ? visibleTabs.find((tab) => tab.id === preferredTabId)
    : undefined;
  const currentActive = visibleTabs.find((tab) => tab.id === current.activeTabId);
  const nextActive =
    currentActive ??
    preferred ??
    visibleTabs.findLast(
      (tab) =>
        tab.type === "subagent-session" ||
        tab.type === "subagent-directory" ||
        tab.type === "selection-side-chat" ||
        tab.type === "plan-detail" ||
        tab.type === "workflow-run" ||
        tab.type === "workflow-actor-session" ||
        tab.type === "workflow-workspace" ||
        tab.type === "workflow-artifact",
    ) ??
    visibleTabs.at(-1);
  return nextActive && nextActive.id !== current.activeTabId
    ? { ...current, activeTabId: nextActive.id }
    : current;
}

/** On close, handle only the already selected ids, so that after the async authority returns, a newly opened tab is not closed by mistake. */
export function closeSidePaneTabs(
  current: WorkspaceSidePaneState | null,
  tabIds: readonly string[],
  scope: SidePaneVisibilityScope,
  preferredTabId?: string | null,
): WorkspaceSidePaneState | null {
  const next = tabIds.reduce(closeSidePaneTab, current);
  return selectSidePaneTabsForScope(next, scope, preferredTabId);
}

export function closeSidePaneTabForScope(
  current: WorkspaceSidePaneState | null,
  tabId: string,
  scope: SidePaneVisibilityScope,
  preferredTabId?: string | null,
): WorkspaceSidePaneState | null {
  return closeSidePaneTabs(current, [tabId], scope, preferredTabId);
}

export function closeSidePaneTab(
  current: WorkspaceSidePaneState | null,
  tabId: string,
): WorkspaceSidePaneState | null {
  if (!current) {
    return null;
  }

  const closingIndex = findTabIndexById(current.tabs, tabId);
  if (closingIndex < 0) {
    return current;
  }

  const nextTabs = current.tabs.filter((tab) => tab.id !== tabId);
  if (nextTabs.length === 0) {
    return null;
  }

  if (current.activeTabId !== tabId) {
    return {
      tabs: nextTabs,
      activeTabId: current.activeTabId,
    };
  }

  const fallbackIndex = Math.min(closingIndex, nextTabs.length - 1);
  return {
    tabs: nextTabs,
    activeTabId: nextTabs[fallbackIndex]!.id,
  };
}

export function closeOtherSidePaneTabs(
  current: WorkspaceSidePaneState | null,
  tabId: string,
): WorkspaceSidePaneState | null {
  if (!current) {
    return null;
  }

  const targetTab = current.tabs.find((tab) => tab.id === tabId);
  if (!targetTab || current.tabs.length <= 1) {
    return current;
  }

  return {
    // Interaction note: right-click "Close other tabs" takes the tab being operated on as the one to keep,
    // and even if it was not originally the active one it must be activated in sync, so the content area does not point to an activeTabId that has been removed.
    tabs: [targetTab],
    activeTabId: targetTab.id,
  };
}

export function closeAllSidePaneTabs(): WorkspaceSidePaneState | null {
  return null;
}

export function setActiveSidePaneTab(
  current: WorkspaceSidePaneState | null,
  tabId: string,
): WorkspaceSidePaneState | null {
  if (!current || !current.tabs.some((tab) => tab.id === tabId)) {
    return current;
  }

  return {
    ...current,
    activeTabId: tabId,
  };
}

export function updateBrowserSidePaneTab(
  current: WorkspaceSidePaneState | null,
  tabId: string,
  patch: BrowserSidePaneMetadata,
): WorkspaceSidePaneState | null {
  if (!current) {
    return current;
  }

  let didUpdate = false;
  const nextTabs = current.tabs.map((tab) => {
    if (tab.id !== tabId) {
      return tab;
    }
    if (tab.type === "browser" || tab.type === "browser-use") {
      didUpdate = true;
      return { ...tab, ...patch };
    }
    return tab;
  });

  return didUpdate
    ? {
        ...current,
        tabs: nextTabs,
      }
    : current;
}

/** Match the run state completely by workspace/session/browser generation/tab, to avoid stale runs writing across. */
export function markBrowserUseSidePaneTabOperation(
  current: WorkspaceSidePaneState | null,
  options: {
    workspaceKey: string;
    sessionId: string;
    browserId: string;
    browserGeneration: number;
    tabId: string;
    operationUntil: number;
    resetsResizeBaseline?: boolean;
  },
): WorkspaceSidePaneState | null {
  if (!current) return current;
  let didUpdate = false;
  const tabs = current.tabs.map((tab) => {
    if (
      tab.type !== "browser-use" ||
      tab.workspaceKey !== options.workspaceKey ||
      tab.sessionId !== options.sessionId ||
      (tab.browserId !== undefined && tab.browserId !== options.browserId) ||
      (tab.browserGeneration !== undefined &&
        tab.browserGeneration !== options.browserGeneration) ||
      tab.tabId !== options.tabId
    ) {
      return tab;
    }
    didUpdate = true;
    return {
      ...tab,
      browserUseOperationUntil: options.operationUntil,
      ...(options.resetsResizeBaseline
        ? {
            browserUseResizeBaselineVersion: (tab.browserUseResizeBaselineVersion ?? 0) + 1,
          }
        : {}),
    };
  });
  return didUpdate ? { ...current, tabs } : current;
}

export function reorderSidePaneTab(
  current: WorkspaceSidePaneState | null,
  activeTabId: string,
  overTabId: string,
): WorkspaceSidePaneState | null {
  if (!current || activeTabId === overTabId) {
    return current;
  }

  const activeIndex = findTabIndexById(current.tabs, activeTabId);
  const overIndex = findTabIndexById(current.tabs, overTabId);
  if (activeIndex < 0 || overIndex < 0) {
    return current;
  }

  const nextTabs = [...current.tabs];
  const [movedTab] = nextTabs.splice(activeIndex, 1);
  if (!movedTab) {
    return current;
  }

  nextTabs.splice(overIndex, 0, movedTab);
  return {
    ...current,
    tabs: nextTabs,
  };
}

export function toggleBrowserSidePane(
  current: WorkspaceSidePaneState | null,
  ownerTaskId?: string | null,
  remoteSessionId?: string | null,
): WorkspaceSidePaneState | null {
  const ownerKey = sidePaneOwnerKey(ownerTaskId);
  const activeTab = getActiveSidePaneTab(current);
  if (activeTab?.type === "browser" && sidePaneOwnerKey(activeTab.ownerTaskId) === ownerKey) {
    return closeSidePaneTab(current, activeTab.id);
  }

  return activateBrowserSidePane(current, {
    ownerTaskId,
    ...(remoteSessionId ? { remoteSessionId } : {}),
  });
}

export function toggleGitSidePane(
  current: WorkspaceSidePaneState | null,
): WorkspaceSidePaneState | null {
  const activeTab = getActiveSidePaneTab(current);
  if (activeTab?.type === "git") {
    return closeSidePaneTab(current, activeTab.id);
  }

  return activateGitSidePane(current);
}

export function closeCodeViewerSidePane(
  current: WorkspaceSidePaneState | null,
): WorkspaceSidePaneState | null {
  const activeTab = getActiveSidePaneTab(current);
  return activeTab?.type === "code-viewer" ? closeSidePaneTab(current, activeTab.id) : current;
}

export function closeGitSidePane(
  current: WorkspaceSidePaneState | null,
): WorkspaceSidePaneState | null {
  return closeSidePaneTab(current, "git");
}

export function openBackgroundBashSidePane(
  current: WorkspaceSidePaneState | null,
  target: OpenBackgroundBashSideTabRequest,
): WorkspaceSidePaneState {
  const workspaceKey = target.workspaceIdentity?.trim() || target.workspacePath;
  const id =
    "bash-output:" +
    [
      workspaceKey,
      target.remoteSessionId ?? "",
      target.rootSessionId,
      target.sessionId,
      target.workId,
    ]
      .map(encodeSidePaneTabIdPart)
      .join(":");
  const existing = current?.tabs.find((tab) => tab.id === id);
  return activateSidePaneTab(
    current,
    existing ?? {
      ...target,
      id,
      type: "bash-output",
      workspaceKey,
      ownerTaskId: target.rootSessionId,
      openedAt: Date.now(),
    },
  );
}

export function activateNewTabSidePane(
  current: WorkspaceSidePaneState | null,
): WorkspaceSidePaneState {
  return activateSidePaneTab(current, { id: createUuid(), type: "new-tab", openedAt: Date.now() });
}

/** An expanded panel always has real tabs; the entry is added only for the current conversation, without changing other conversations' tabs. */
export function ensureSidePaneTab(
  current: WorkspaceSidePaneState | null,
  scope: SidePaneVisibilityScope,
): WorkspaceSidePaneState {
  if (current && getVisibleSidePaneTabs(current.tabs, scope).length > 0) return current;
  return activateSidePaneTab(current, {
    id: createUuid(),
    type: "new-tab",
    openedAt: Date.now(),
    ...scope,
  });
}
