/* oxlint-disable eslint(max-lines) */
/**
 * Tab Store - multi-tab state management
 *
 * Each window has its own independent tab store (not broadcast across windows).
 * Tab state is persisted through settingService (see useTabPersistence).
 */
import { create } from "zustand";
import type { FileManagerTarget } from "@/lib/workspaceSidePane.js";
import {
  createUuid,
  resolveWorkspaceKey,
  type RemoteTarget,
  type TabId,
  type TabState,
  type WorkspacePurpose,
} from "@spark/shared";
import {
  persistWorkspaceExpandedPreference,
  readWorkspaceExpansionState,
  resolveExpandedWorkspacePaths,
  type WorkspaceExpansionState,
} from "@/lib/workspaceExpansionPreference.js";
import { isSameWorkspaceTab } from "@/store/tabWorkspaceIdentity.js";

export const SETTINGS_TAB_ID = "__settings__" satisfies TabId;

export type WorkspaceAvailability = "available" | "unavailable-local-directory";

export interface SettingsTabState {
  id: typeof SETTINGS_TAB_ID;
  kind: "settings";
  label: "settings";
}

export interface WorkspaceTabState extends TabState {
  kind: "workspace";
  /** The active tab restored at startup can consume the existing pane selection; it belongs only to window navigation and is not written back to settings. */
  restorePaneSession?: boolean;
  /** One-time validation result at startup; not persisted and not rechecked at runtime. */
  availability?: WorkspaceAvailability;
  remoteSessionId?: string;
  remoteTarget?: RemoteTarget;
  remoteHistoryId?: string;
  workspaceIdentity?: string;
  /** The previous identity of a Host bind rekey; used only for one lifecycle transition decision, not persisted. */
  previousWorkspaceIdentity?: string;
  localWorkspacePath?: string;
  workspacePurpose?: WorkspacePurpose;
}

export interface WorkspaceTabOptions {
  availability?: WorkspaceAvailability;
  remoteSessionId?: string;
  remoteTarget?: RemoteTarget;
  remoteHistoryId?: string;
  workspaceIdentity?: string;
  /** The route identity before the Host stable identity changes generation, used only to atomically rekey existing tabs. */
  previousWorkspaceIdentity?: string;
  localWorkspacePath?: string;
  workspacePurpose?: WorkspacePurpose;
}

export interface RestorableWorkspaceTab {
  workspacePath: string;
  availability?: WorkspaceAvailability;
  remoteSessionId?: string;
  remoteTarget?: RemoteTarget;
  workspaceIdentity?: string;
  localWorkspacePath?: string;
  workspacePurpose?: WorkspacePurpose;
}

export type WindowTabState = WorkspaceTabState | SettingsTabState;

export function isWorkspaceTab(tab: WindowTabState): tab is WorkspaceTabState {
  return tab.kind === "workspace";
}

export function isWorkspaceTabReadOnly(tab: WindowTabState): tab is WorkspaceTabState & {
  availability: "unavailable-local-directory";
} {
  return isWorkspaceTab(tab) && tab.availability === "unavailable-local-directory";
}

export function isWorkspaceReadOnly(
  state: Pick<TabStoreState, "tabs">,
  workspacePath: string,
  workspaceIdentity?: string,
): boolean {
  const workspaceKey = workspaceIdentity?.trim() || workspacePath;
  return state.tabs.some(
    (tab) =>
      isWorkspaceTabReadOnly(tab) &&
      (tab.workspaceIdentity?.trim() || tab.workspacePath) === workspaceKey,
  );
}

export function isSettingsTab(tab: WindowTabState): tab is SettingsTabState {
  return tab.kind === "settings";
}

// ============================================================================
// State definition
// ============================================================================

export interface TabStoreState {
  /** A one-time in-window navigation request, cleared after the target Shell consumes it, not persisted. */
  pendingFileManagerTarget: FileManagerTarget | null;
  requestFileManager: (target: FileManagerTarget) => void;
  consumeFileManager: (target: FileManagerTarget) => boolean;
  /** All open tabs in the current window (ordered) */
  tabs: WindowTabState[];
  /** The currently active tab ID; null means no active tab */
  activeTabId: TabId | null;
  /** The workspace path currently or most recently active */
  activeWorkspacePath: string | null;
  /** The workspace identity currently or most recently active (isolation of remotes with the same path) */
  activeWorkspaceIdentity: string | null;
  /** The set of workspace paths expanded in the left sidebar */
  expandedWorkspacePaths: Set<string>;
  /** Add a tab, returning the new tab's ID */
  addTab: (workspacePath: string, options?: WorkspaceTabOptions) => TabId;
  /** Make sure the workspace appears in the task area data source, without stealing the current focus */
  ensureWorkspaceTab: (workspacePath: string, options?: WorkspaceTabOptions) => TabId;
  /** Close a tab */
  closeTab: (tabId: TabId, origin?: "user-close" | "restore" | "rekey") => void;
  /** The explicit close intent used by the Renderer lifecycle; not persisted business state. */
  lastClosedWorkspaceEvent: {
    sequence: number;
    workspaceKey: string;
    origin: "user-close" | "restore" | "rekey";
  } | null;
  /** Activate the specified tab */
  activateTab: (tabId: TabId) => void;
  /** Drag reorder: move the tab at fromIndex to toIndex */
  reorderTabs: (fromIndex: number, toIndex: number) => void;
  /** Reorder only by the workspace subsequence, keeping the position slots of non-workspace tabs such as the settings page */
  reorderWorkspaceTabs: (fromIndex: number, toIndex: number) => void;
  /** Open the settings tab (unique within a window) */
  openSettingsTab: () => void;
  /** Activate a tab by workspace path (for cross-window focus), returning whether it was found */
  activateTabByPath: (path: string, options?: { workspaceIdentity?: string }) => boolean;
  /** Toggle the expanded/collapsed state of a workspace */
  toggleWorkspaceExpanded: (path: string) => void;
  /** Expand all workspaces in the current task area */
  expandAllWorkspaceTabs: (paths: string[]) => void;
  /** Collapse all workspaces in the current task area */
  collapseAllWorkspaceTabs: (paths: string[]) => void;
  /** Batch restore tabs (used to restore from persisted data at startup) */
  restoreTabs: (tabs: Array<string | RestorableWorkspaceTab>, activeIndex: number) => void;
  /** Fill in the persisted tabs after the first startup frame; keep the current active identity and tabs the user added in the meantime. */
  completeTabRestore: (tabs: Array<string | RestorableWorkspaceTab>) => void;
}

// ============================================================================
// Utility functions
// ============================================================================

/** Extract the folder name from a path as the tab display name */
function labelFromPath(path: string): string {
  // Compatible with Windows backslashes and Unix forward slashes
  const segments = path.replace(/\\/g, "/").split("/").filter(Boolean);
  return segments[segments.length - 1] ?? path;
}

function createWorkspaceTab(
  workspacePath: string,
  options?: WorkspaceTabOptions,
): WorkspaceTabState {
  return {
    id: createUuid(),
    kind: "workspace",
    workspacePath,
    label: labelFromPath(workspacePath),
    availability: options?.availability,
    remoteSessionId: options?.remoteSessionId,
    remoteTarget: options?.remoteTarget,
    workspaceIdentity: options?.workspaceIdentity,
    previousWorkspaceIdentity: options?.previousWorkspaceIdentity,
    localWorkspacePath: options?.localWorkspacePath,
    workspacePurpose: options?.workspacePurpose,
  };
}

function mergeWorkspaceTabOptions(
  tab: WorkspaceTabState,
  options?: WorkspaceTabOptions,
): WorkspaceTabState {
  const merged: WorkspaceTabState = {
    ...tab,
    availability: options?.availability ?? tab.availability,
    remoteSessionId: options?.remoteSessionId ?? tab.remoteSessionId,
    remoteTarget: options?.remoteTarget ?? tab.remoteTarget,
    remoteHistoryId: options?.remoteHistoryId ?? tab.remoteHistoryId,
    workspaceIdentity: options?.workspaceIdentity ?? tab.workspaceIdentity,
    previousWorkspaceIdentity: options?.previousWorkspaceIdentity ?? tab.previousWorkspaceIdentity,
    localWorkspacePath: options?.localWorkspacePath ?? tab.localWorkspacePath,
    workspacePurpose: options?.workspacePurpose ?? tab.workspacePurpose,
  };
  // Cmd+N reuses the current tab; equal metadata should not create a new reference, which would re-render App and the whole project sidebar.
  return Object.entries(merged).every(([key, value]) =>
    Object.is(tab[key as keyof WorkspaceTabState], value),
  )
    ? tab
    : merged;
}

function normalizeRestorableWorkspaceTab(
  tab: string | RestorableWorkspaceTab,
): RestorableWorkspaceTab {
  if (typeof tab === "string") {
    return {
      workspacePath: tab,
    };
  }

  return tab;
}

function createSettingsTab(): SettingsTabState {
  return {
    id: SETTINGS_TAB_ID,
    kind: "settings",
    label: "settings",
  };
}

function moveItem<T>(items: readonly T[], fromIndex: number, toIndex: number): T[] {
  const nextItems = [...items];
  const [movedItem] = nextItems.splice(fromIndex, 1);
  if (!movedItem) {
    return nextItems;
  }

  nextItems.splice(toIndex, 0, movedItem);
  return nextItems;
}

function ensureWorkspaceExpanded(
  expandedWorkspacePaths: Set<string>,
  workspacePath: string,
): Set<string> {
  if (expandedWorkspacePaths.has(workspacePath)) {
    return expandedWorkspacePaths;
  }

  const next = new Set(expandedWorkspacePaths);
  next.add(workspacePath);
  return next;
}

function pruneExpandedWorkspace(
  expandedWorkspacePaths: Set<string>,
  workspacePath: string,
): Set<string> {
  if (!expandedWorkspacePaths.has(workspacePath)) {
    return expandedWorkspacePaths;
  }

  const next = new Set(expandedWorkspacePaths);
  next.delete(workspacePath);
  return next;
}

// ============================================================================
// Store creation
// ============================================================================

interface StorageLike {
  getItem(key: string): string | null;
  setItem(key: string, value: string): void;
}

export function createTabStore(storage: StorageLike | null | undefined = undefined) {
  return create<TabStoreState>()((set, get) => ({
    tabs: [],
    pendingFileManagerTarget: null,
    requestFileManager: (target) => {
      // Record the target first and then activate the workspace; create the tab only after the target Shell finishes switching, to avoid borrowing the old task ownership.
      set({ pendingFileManagerTarget: target });
      get().addTab(target.workspacePath, {
        workspaceIdentity: target.workspaceIdentity,
        remoteSessionId: target.workspaceRemoteSessionId,
      });
    },
    consumeFileManager: (target) => {
      if (get().pendingFileManagerTarget !== target) return false;
      set({ pendingFileManagerTarget: null });
      return true;
    },
    activeTabId: null,
    activeWorkspacePath: null,
    activeWorkspaceIdentity: null,
    expandedWorkspacePaths: new Set<string>(),

    addTab: (workspacePath: string, options) => {
      // Before, reusing a tab was judged only by workspacePath + history/session fragments,
      // and different remotes with the same path (such as 10.0.0.1:/home/dev and 10.0.0.2:/home/dev) would be treated as one tab.
      // Here it matches by workspaceIdentity (authority + canonicalPath) first, with the path only as the last fallback.
      const existing = get().tabs.find(
        (tab): tab is WorkspaceTabState =>
          isWorkspaceTab(tab) && isSameWorkspaceTab(tab, workspacePath, options),
      );
      if (existing) {
        const merged = mergeWorkspaceTabOptions(existing, options);
        persistWorkspaceExpandedPreference(
          resolveWorkspaceKey({
            ...existing,
            workspaceIdentity: options?.workspaceIdentity ?? existing.workspaceIdentity,
          }),
          true,
          storage,
        );
        set((state) => ({
          // After a remote workspace manual reconnect succeeds, addTab is called again,
          // but before, a hit on an existing tab only activated it, without writing metadata such as the new remoteSessionId back into the old tab.
          // As a result the UI still read the old state of "remoteSessionId not yet updated",
          // and the reconnect button kept showing, as if not yet connected. Here, when reusing a tab, the remote session fields are overwritten in sync.
          tabs:
            merged === existing
              ? state.tabs
              : state.tabs.map((tab) => (tab.id === existing.id ? merged : tab)),
          activeTabId: existing.id,
          activeWorkspacePath: existing.workspacePath,
          // The plugin management in the Settings page needs to keep hitting the same remote by the identity of the "most recently active workspace".
          // Before, only the path was saved here, and after switching to the settings tab the identity was lost, so same-path remote isolation failed.
          activeWorkspaceIdentity: options?.workspaceIdentity ?? existing.workspaceIdentity ?? null,
          expandedWorkspacePaths: ensureWorkspaceExpanded(
            state.expandedWorkspacePaths,
            resolveWorkspaceKey({
              ...existing,
              workspaceIdentity: options?.workspaceIdentity ?? existing.workspaceIdentity,
            }),
          ),
        }));
        return existing.id;
      }

      const tab = createWorkspaceTab(workspacePath, options);
      persistWorkspaceExpandedPreference(resolveWorkspaceKey(tab), true, storage);
      set((state) => ({
        // The left workspace list now supports manual sorting, but a newly opened project was still appended to the bottom by default,
        // and when opening new projects in a row the latest workspace always had to be scrolled down to find, inconsistent with the sidebar's "latest context first" browsing.
        // This is changed to insert the new workspace at the very front, so the newly opened project appears directly at the top of the list.
        tabs: [tab, ...state.tabs],
        activeTabId: tab.id,
        activeWorkspacePath: workspacePath,
        activeWorkspaceIdentity: tab.workspaceIdentity ?? null,
        expandedWorkspacePaths: ensureWorkspaceExpanded(
          state.expandedWorkspacePaths,
          resolveWorkspaceKey(tab),
        ),
      }));
      return tab.id;
    },

    ensureWorkspaceTab: (workspacePath: string, options) => {
      const existing = get().tabs.find(
        (tab): tab is WorkspaceTabState =>
          isWorkspaceTab(tab) && isSameWorkspaceTab(tab, workspacePath, options),
      );
      if (existing) {
        persistWorkspaceExpandedPreference(
          resolveWorkspaceKey({
            ...existing,
            workspaceIdentity: options?.workspaceIdentity ?? existing.workspaceIdentity,
          }),
          true,
          storage,
        );
        set((state) => {
          const rekeysActiveWorkspace =
            state.activeTabId === existing.id ||
            (state.activeWorkspacePath === existing.workspacePath &&
              state.activeWorkspaceIdentity === existing.workspaceIdentity);
          return {
            tabs: state.tabs.map((tab) =>
              tab.id !== existing.id || !isWorkspaceTab(tab)
                ? tab
                : mergeWorkspaceTabOptions(tab, options),
            ),
            // Bug reason: an in-place rekey of the stable identity only updated the tab, and activeWorkspaceIdentity
            // The legacy route key is still kept, and the current or most recent focus continues to query tasks and services by the old scope.
            // ensure does not change focus, but must keep the active workspace identity and the tab itself atomically consistent.
            activeWorkspaceIdentity: rekeysActiveWorkspace
              ? (options?.workspaceIdentity ?? existing.workspaceIdentity ?? null)
              : state.activeWorkspaceIdentity,
            expandedWorkspacePaths: ensureWorkspaceExpanded(
              state.expandedWorkspacePaths,
              resolveWorkspaceKey({
                ...existing,
                workspaceIdentity: options?.workspaceIdentity ?? existing.workspaceIdentity,
              }),
            ),
          };
        });
        return existing.id;
      }

      const tab = createWorkspaceTab(workspacePath, options);
      persistWorkspaceExpandedPreference(resolveWorkspaceKey(tab), true, storage);
      set((state) => ({
        // Bugfix: a Claude history import may write tasks into a workspace that "the current window has never opened".
        // The project tree's row set comes from Host readProjects and does not depend on tabs; but if the imported directory has no tab, this window has no
        // entry to navigate to it. Here an entry is added that only ensures visibility, without interrupting the tab / settings context the user is currently viewing.
        tabs: [tab, ...state.tabs],
        expandedWorkspacePaths: ensureWorkspaceExpanded(
          state.expandedWorkspacePaths,
          resolveWorkspaceKey(tab),
        ),
      }));
      return tab.id;
    },

    lastClosedWorkspaceEvent: null,

    closeTab: (tabId: TabId, origin = "user-close") => {
      const stateBefore = get();
      const { tabs, activeTabId } = stateBefore;
      const index = tabs.findIndex((t) => t.id === tabId);
      if (index === -1) {
        return;
      }

      const closingTab = tabs[index] ?? null;
      const newTabs = tabs.filter((t) => t.id !== tabId);
      const closedWorkspaceKey =
        closingTab && isWorkspaceTab(closingTab)
          ? closingTab.workspaceIdentity?.trim() ||
            (closingTab.remoteSessionId || closingTab.remoteTarget
              ? closingTab.workspacePath
              : null)
          : null;

      // If the closed tab is the currently active one, switch to an adjacent tab
      let newActiveTabId = activeTabId;
      if (activeTabId === tabId) {
        if (newTabs.length === 0) {
          newActiveTabId = null;
        } else {
          // Prefer activating the right tab; if it is the last one, activate the left
          const newIndex = Math.min(index, newTabs.length - 1);
          newActiveTabId = newTabs[newIndex]!.id;
        }
      }

      const nextWorkspaceTab = newTabs.find((tab) => tab.id === newActiveTabId);
      const fallbackWorkspacePath = (() => {
        if (nextWorkspaceTab && isWorkspaceTab(nextWorkspaceTab)) {
          return nextWorkspaceTab.workspacePath;
        }

        if (closingTab && isWorkspaceTab(closingTab)) {
          const replacementWorkspace = newTabs.find(isWorkspaceTab);
          return replacementWorkspace?.workspacePath ?? null;
        }

        return stateBefore.activeWorkspacePath;
      })();
      const fallbackWorkspaceIdentity = (() => {
        if (nextWorkspaceTab && isWorkspaceTab(nextWorkspaceTab)) {
          return nextWorkspaceTab.workspaceIdentity ?? null;
        }

        if (closingTab && isWorkspaceTab(closingTab)) {
          const replacementWorkspace = newTabs.find(isWorkspaceTab);
          return replacementWorkspace?.workspaceIdentity ?? null;
        }

        return stateBefore.activeWorkspaceIdentity;
      })();

      const nextState = {
        tabs: newTabs,
        activeTabId: newActiveTabId,
        activeWorkspacePath: fallbackWorkspacePath,
        activeWorkspaceIdentity: fallbackWorkspaceIdentity,
        expandedWorkspacePaths: (() => {
          const prunedExpandedWorkspacePaths =
            closingTab && isWorkspaceTab(closingTab)
              ? pruneExpandedWorkspace(
                  stateBefore.expandedWorkspacePaths,
                  resolveWorkspaceKey(closingTab),
                )
              : stateBefore.expandedWorkspacePaths;

          // After closing the current workspace, the main content automatically switches to the adjacent tab.
          // Before, when the sidebar kept the expanded state in component-local state, it would expand the successor item as a side effect after workspacePath changed;
          // now that the store hosts it, this fallback must be moved over too, otherwise "close current tab" would leave behind an activated but collapsed workspace.
          return fallbackWorkspacePath
            ? ensureWorkspaceExpanded(
                prunedExpandedWorkspacePaths,
                fallbackWorkspaceIdentity?.trim() || fallbackWorkspacePath,
              )
            : prunedExpandedWorkspacePaths;
        })(),
      };

      if (fallbackWorkspacePath) {
        persistWorkspaceExpandedPreference(
          fallbackWorkspaceIdentity?.trim() || fallbackWorkspacePath,
          true,
          storage,
        );
      }

      set(nextState);
      if (closedWorkspaceKey) {
        set((state) => ({
          lastClosedWorkspaceEvent: {
            sequence: (state.lastClosedWorkspaceEvent?.sequence ?? 0) + 1,
            workspaceKey: closedWorkspaceKey,
            origin,
          },
        }));
      }
    },

    activateTab: (tabId: TabId) => {
      const stateBefore = get();
      const tab = stateBefore.tabs.find((t) => t.id === tabId);
      if (!tab) {
        return;
      }

      const nextState = {
        activeTabId: tabId,
        activeWorkspacePath: isWorkspaceTab(tab)
          ? tab.workspacePath
          : stateBefore.activeWorkspacePath,
        activeWorkspaceIdentity: isWorkspaceTab(tab)
          ? (tab.workspaceIdentity ?? null)
          : stateBefore.activeWorkspaceIdentity,
        expandedWorkspacePaths: isWorkspaceTab(tab)
          ? ensureWorkspaceExpanded(stateBefore.expandedWorkspacePaths, resolveWorkspaceKey(tab))
          : stateBefore.expandedWorkspacePaths,
      };

      if (isWorkspaceTab(tab)) {
        persistWorkspaceExpandedPreference(resolveWorkspaceKey(tab), true, storage);
      }

      set(nextState);
    },

    reorderTabs: (fromIndex: number, toIndex: number) => {
      set((state) => {
        if (
          fromIndex < 0 ||
          toIndex < 0 ||
          fromIndex >= state.tabs.length ||
          toIndex >= state.tabs.length ||
          fromIndex === toIndex
        ) {
          return state;
        }

        const newTabs = moveItem(state.tabs, fromIndex, toIndex);
        return { tabs: newTabs };
      });
    },

    reorderWorkspaceTabs: (fromIndex: number, toIndex: number) => {
      set((state) => {
        const workspaceTabs = state.tabs.filter(isWorkspaceTab);
        if (
          fromIndex < 0 ||
          toIndex < 0 ||
          fromIndex >= workspaceTabs.length ||
          toIndex >= workspaceTabs.length ||
          fromIndex === toIndex
        ) {
          return state;
        }

        const reorderedWorkspaceTabs = moveItem(workspaceTabs, fromIndex, toIndex);
        let workspaceIndex = 0;
        const newTabs = state.tabs.map((tab) => {
          if (!isWorkspaceTab(tab)) {
            return tab;
          }

          return reorderedWorkspaceTabs[workspaceIndex++] ?? tab;
        });

        return { tabs: newTabs };
      });
    },

    openSettingsTab: () => {
      const existing = get().tabs.find(isSettingsTab);
      if (existing) {
        set({ activeTabId: existing.id });
        return;
      }

      const settingsTab = createSettingsTab();
      set((state) => ({
        tabs: [...state.tabs, settingsTab],
        activeTabId: settingsTab.id,
      }));
    },

    toggleWorkspaceExpanded: (path: string) => {
      set((state) => {
        const expandedWorkspacePaths = new Set(state.expandedWorkspacePaths);
        const nextExpanded = !expandedWorkspacePaths.has(path);
        if (expandedWorkspacePaths.has(path)) {
          expandedWorkspacePaths.delete(path);
        } else {
          expandedWorkspacePaths.add(path);
        }

        persistWorkspaceExpandedPreference(path, nextExpanded, storage);

        return { expandedWorkspacePaths };
      });
    },

    expandAllWorkspaceTabs: (paths: string[]) => {
      set((state) => {
        const expandedWorkspacePaths = new Set(state.expandedWorkspacePaths);
        for (const path of paths) {
          expandedWorkspacePaths.add(path);
          persistWorkspaceExpandedPreference(path, true, storage);
        }
        return { expandedWorkspacePaths };
      });
    },

    collapseAllWorkspaceTabs: (paths: string[]) => {
      set((state) => {
        const expandedWorkspacePaths = new Set(state.expandedWorkspacePaths);
        for (const path of paths) {
          expandedWorkspacePaths.delete(path);
          persistWorkspaceExpandedPreference(path, false, storage);
        }
        return { expandedWorkspacePaths };
      });
    },

    activateTabByPath: (path: string, options) => {
      const stateBefore = get();
      // Bug reason: when identity is not passed, this took the first tab by path only; when a local project and a remote project share the same path and the remote tab
      // comes first, clicking a local task would activate the remote tab, and the main area kept showing the remote task. Share the matching rule with addTab:
      // not passing identity hits only local tabs.
      const tab = stateBefore.tabs.find(
        (currentTab): currentTab is WorkspaceTabState =>
          isWorkspaceTab(currentTab) && isSameWorkspaceTab(currentTab, path, options),
      );
      if (!tab) {
        return false;
      }

      const nextState = {
        activeTabId: tab.id,
        activeWorkspacePath: path,
        activeWorkspaceIdentity: tab.workspaceIdentity ?? null,
        expandedWorkspacePaths: ensureWorkspaceExpanded(
          stateBefore.expandedWorkspacePaths,
          resolveWorkspaceKey(tab),
        ),
      };

      persistWorkspaceExpandedPreference(resolveWorkspaceKey(tab), true, storage);

      set(nextState);
      return true;
    },

    restoreTabs: (tabsInput, activeIndex: number) => {
      if (tabsInput.length === 0) return;
      const tabs = tabsInput.map((tab) => {
        const normalized = normalizeRestorableWorkspaceTab(tab);
        return createWorkspaceTab(normalized.workspacePath, {
          remoteSessionId: normalized.remoteSessionId,
          remoteTarget: normalized.remoteTarget,
          workspaceIdentity: normalized.workspaceIdentity,
          workspacePurpose: normalized.workspacePurpose,
          availability: normalized.availability,
        });
      });
      const safeIndex = Math.min(Math.max(activeIndex, 0), tabs.length - 1);
      const activeWorkspaceTab = tabs[safeIndex];
      if (!activeWorkspaceTab || !isWorkspaceTab(activeWorkspaceTab)) {
        return;
      }
      activeWorkspaceTab.restorePaneSession = true;
      const expansionState: WorkspaceExpansionState = readWorkspaceExpansionState(storage);
      set({
        tabs,
        activeTabId: activeWorkspaceTab.id,
        activeWorkspacePath: activeWorkspaceTab.workspacePath,
        activeWorkspaceIdentity: activeWorkspaceTab.workspaceIdentity ?? null,
        expandedWorkspacePaths: resolveExpandedWorkspacePaths(
          tabs.map(resolveWorkspaceKey),
          expansionState,
        ),
      });
    },

    completeTabRestore: (tabsInput) => {
      if (tabsInput.length === 0) return;
      set((state) => {
        const consumedTabIds = new Set<TabId>();
        const completedTabs = tabsInput.map((tabInput) => {
          const normalized = normalizeRestorableWorkspaceTab(tabInput);
          const options: WorkspaceTabOptions = {
            remoteSessionId: normalized.remoteSessionId,
            remoteTarget: normalized.remoteTarget,
            workspaceIdentity: normalized.workspaceIdentity,
            localWorkspacePath: normalized.localWorkspacePath,
            workspacePurpose: normalized.workspacePurpose,
            availability: normalized.availability,
          };
          const existing = state.tabs.find(
            (tab): tab is WorkspaceTabState =>
              isWorkspaceTab(tab) &&
              !consumedTabIds.has(tab.id) &&
              isSameWorkspaceTab(tab, normalized.workspacePath, options),
          );
          if (existing) {
            consumedTabIds.add(existing.id);
            return mergeWorkspaceTabOptions(existing, options);
          }
          return createWorkspaceTab(normalized.workspacePath, options);
        });
        const extraWorkspaceTabs = state.tabs.filter(
          (tab): tab is WorkspaceTabState => isWorkspaceTab(tab) && !consumedTabIds.has(tab.id),
        );
        const nonWorkspaceTabs = state.tabs.filter((tab) => !isWorkspaceTab(tab));
        const tabs = [...extraWorkspaceTabs, ...completedTabs, ...nonWorkspaceTabs];
        const expansionState = readWorkspaceExpansionState(storage);

        // If the second phase of active-first called restoreTabs again, it would rebuild the active tab id,
        // making an already mounted session view lose its identity; tabs the user newly opened after the first frame would also be overwritten.
        // The fill-in phase merges only missing tabs, and explicitly keeps the current focus and the active workspace projection.
        return {
          tabs,
          activeTabId: state.activeTabId,
          activeWorkspacePath: state.activeWorkspacePath,
          activeWorkspaceIdentity: state.activeWorkspaceIdentity,
          expandedWorkspacePaths: resolveExpandedWorkspacePaths(
            tabs.filter(isWorkspaceTab).map(resolveWorkspaceKey),
            expansionState,
          ),
        };
      });
    },
  }));
}

export type TabStore = ReturnType<typeof createTabStore>;
