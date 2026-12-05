import { useSourceServerDisplayNames } from "@/hooks/useSourceServerDisplayNames.js";
import { createContext, useContext, useEffect, useMemo, type ReactNode } from "react";
import { useOptionalPlatform } from "@/hooks/usePlatform.js";
import {
  countUnreadTasksSinceBaseline,
  mergeBaselineForHosts,
  type UnreadAtBaseline,
} from "@/project-sidebar/view.js";
import { useProjectTree } from "@/project-sidebar/useProjectTree.js";
import { useProjectSidebarPreferences } from "@/project-sidebar/useProjectSidebarPreferences.js";
import { useSparkStoreWithDefault } from "@/store/StoreProvider.js";
import { useTaskGroups } from "@/project-sidebar/useTaskGroups.js";
import { selectSortedProjects } from "@/project-sidebar/view.js";
import { useProjectDisplayOrderSync } from "@/project-sidebar/useProjectDisplayOrderSync.js";

// The badge baseline is anchored to the renderer process lifecycle rather than the component lifecycle: the owner may be remounted because services switch
// (the three mount points Root/RootWorkspaceContent/WorkspaceShellLayout dedupe via context, and at any
// moment there is only one instance); a ref rebuilt on remount would absorb the new unreads already lit in this run into a new baseline and the badge
// would drop to zero; a module-level Map is unaffected by remounting, matching the "this app run" semantics. Multiple windows are multiple renderer
// processes, each with an independent baseline that does not affect the others.
const unreadBaseline: UnreadAtBaseline = new Map();

function useDirectoryState(isDesktop: boolean) {
  const result = useProjectTree(isDesktop);
  // A phone having the project directory does not mean it has Source management permission; the name registry is subscribed on desktop only, and the phone keeps using the Host directory label.
  const deviceNames = useSourceServerDisplayNames(isDesktop);
  const groups = useTaskGroups(result.factTree);
  const sortedProjects = useMemo(
    () => selectSortedProjects(result.factTree),
    [result.factTree.projects],
  );
  const preferences = useProjectSidebarPreferences(
    sortedProjects,
    result.loading,
    result.availability,
  );
  const projects = useMemo(() => {
    const sorted = preferences.sort(sortedProjects);
    return [...sorted.filter((p) => p.pinned), ...sorted.filter((p) => !p.pinned)];
  }, [sortedProjects, preferences.order]);
  // Before the first read completes, projects is just an empty directory, and reporting it would briefly send the phone back to position order.
  useProjectDisplayOrderSync(projects, isDesktop && !result.loading);
  // Context is not protected by the consumer's memo; when the parent updates children, an equivalent directory must not broadcast again.
  return useMemo(
    () => ({ ...result, preferences, projects, groups, deviceNames }),
    [result, preferences, projects, groups, deviceNames],
  );
}
type DirectoryState = ReturnType<typeof useDirectoryState>;
const Context = createContext<DirectoryState | null>(null);
type DirectoryActions = {
  commitCreatedTask: DirectoryState["commitCreatedTask"];
  refreshTaskGroups: DirectoryState["groups"]["refresh"];
};
const ActionsContext = createContext<DirectoryActions | null>(null);
type ProjectSelection = Pick<
  DirectoryState,
  | "projects"
  | "availability"
  | "directory"
  | "deviceNames"
  | "error"
  | "service"
  | "remoteService"
  | "refresh"
> & { allProjects: DirectoryState["tree"]["projects"] };
const ProjectSelectionContext = createContext<ProjectSelection | null>(null);
/** The sidebar and composer share reads and preferences, avoiding two copies of the project directory after each subscribes on its own. */
export function ProjectDirectoryProvider({
  children,
  isDesktop = false,
}: {
  children: ReactNode;
  isDesktop?: boolean;
}) {
  const existing = useContext(Context);
  return existing ? children : <DirectoryOwner isDesktop={isDesktop}>{children}</DirectoryOwner>;
}
function DirectoryOwner({ children, isDesktop }: { children: ReactNode; isDesktop: boolean }) {
  const directory = useDirectoryState(isDesktop);
  // A full-directory Context would let task activity pierce memo; split the broadcast by consumer responsibility on the same owner.
  const {
    commitCreatedTask,
    groups,
    projects,
    availability,
    directory: remoteDirectory,
    deviceNames,
    error,
    service,
    remoteService,
    refresh,
    tree,
  } = directory;
  const actions = useMemo(
    () => ({ commitCreatedTask, refreshTaskGroups: groups.refresh }),
    [commitCreatedTask, groups.refresh],
  );
  const projectSelection = useMemo(
    () => ({
      projects,
      allProjects: tree.projects,
      availability,
      directory: remoteDirectory,
      deviceNames,
      error,
      service,
      remoteService,
      refresh,
    }),
    [
      projects,
      tree.projects,
      availability,
      remoteDirectory,
      deviceNames,
      error,
      service,
      remoteService,
      refresh,
    ],
  );
  // The taskbar/tray badge and the sidebar blue dot share a source (both count unread in the authoritative tree), but the counting semantics diverge: blue dot = all unread,
  // badge = unread newly added in this run (a baseline boundary, see below). It is mounted on the Provider owner (the top level of Root, resident
  // and never unmounted) rather than ProjectSidebar: unread changes completed in the background while the sidebar is unmounted must also sync to the taskbar/tray.
  // Skipped when an embedded pane / test environment has no Provider.
  const platform = useOptionalPlatform();
  // The task notification switch also gates the taskbar/tray badge: turning off notifications = turning off the resident reminder as well
  // (sync 0 clears the badge), while the sidebar blue dot, as in-app state, is unaffected.
  const notificationEnabled = useSparkStoreWithDefault((state) => state.notificationEnabled, true);
  // Badge baseline (per-host; for the mechanism see the view.ts comment and docs/desktop/windows-taskbar-unread-badge.md):
  // when a host is first read successfully (onlineHostIds is returned explicitly by the read layer, including empty-tree hosts), snapshot its
  // unread; after that the badge counts only new unread outside the baseline. When the user boots with historical unread the badge is 0, and only new completions in
  // this run light it up. merge runs on every tree refresh / successful-set change and is idempotent: a host whose baseline is already built
  // is not overwritten, and only newly successful hosts are absorbed (when a remote Source Server comes online late, its historical unread is absorbed with
  // the baseline and is not lit by mistake; an empty host builds an empty baseline first, and the first new unread during the run lights up from the first frame).
  useEffect(() => {
    mergeBaselineForHosts(directory.onlineHostIds, directory.tree, unreadBaseline);
  }, [directory.onlineHostIds, directory.tree]);
  const unreadTaskCount = useMemo(
    () => countUnreadTasksSinceBaseline(directory.tree, unreadBaseline),
    [directory.tree],
  );
  useEffect(() => {
    platform?.syncWindowUnreadCount(notificationEnabled ? unreadTaskCount : 0);
  }, [platform, notificationEnabled, unreadTaskCount]);
  return (
    <Context.Provider value={directory}>
      <ActionsContext.Provider value={actions}>
        <ProjectSelectionContext.Provider value={projectSelection}>
          {children}
        </ProjectSelectionContext.Provider>
      </ActionsContext.Provider>
    </Context.Provider>
  );
}
export function useProjectDirectory() {
  const directory = useContext(Context);
  if (!directory) throw new Error("project.directory-provider-required");
  return directory;
}

/** An embedded pane may have no sidebar; the full Shell must use the same directory owner. */
export function useOptionalProjectDirectory() {
  return useContext(Context);
}

/** Sends only directory commands and does not subscribe to task activity. An embedded pane is allowed to have no directory owner. */
export function useOptionalProjectDirectoryActions() {
  return useContext(ActionsContext);
}
/** The workspace selector reads only project and device info; task status is not part of its display input. */
export function useProjectSelectionDirectory() {
  const selection = useOptionalProjectSelectionDirectory();
  if (!selection) throw new Error("project.directory-provider-required");
  return selection;
}

/** The title reads only project/device info; the expansion preference of the full directory used to re-render unrelated session titles. */
export function useOptionalProjectSelectionDirectory() {
  return useContext(ProjectSelectionContext);
}
