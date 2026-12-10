import { memo } from "react";
import { shallow } from "zustand/shallow";
import { FolderGit2, Plug } from "lucide-react";
import type {
  IProjectService,
  IRemoteProjectService,
  ProjectRowAction,
  ProjectSidebarProps,
  VirtualProject,
} from "@/project-sidebar/contract.js";
import { buildRemoteHostWorkspaceIdentity } from "@/project-sidebar/contract.js";
import { ProjectNode } from "@/project-sidebar/ProjectNode.js";
import type { ProjectNodeProps } from "@/project-sidebar/ProjectNodeContent.js";
import { projectSourceServerId } from "@/project-sidebar/view.js";
import { useTabStoreApi } from "@/store/TabStoreProvider.js";
import { useConfirmDialog } from "@/hooks/useConfirmDialog.js";
import { useSparkIntl } from "@/i18n/IntlProvider.js";
import { setPendingSettingsSectionIntent } from "@/lib/settingsNavigation.js";
import { toast } from "@/components/ui/toast.js";
import { logger } from "@/logger.js";
import { useSparkStoreWithDefault } from "@/store/StoreProvider.js";

export function runProjectAction(body: () => Promise<void>) {
  void body().catch((cause) => {
    logger.error("[project-sidebar] Operation failed", cause);
    toast(String(cause));
  });
}

type Props = Pick<
  ProjectNodeProps,
  | "project"
  | "remoteHost"
  | "deviceLabel"
  | "diagnostics"
  | "expanded"
  | "hasUnread"
  | "availability"
  | "tasks"
  | "onSelect"
  | "refresh"
> &
  Pick<
    ProjectSidebarProps,
    "isDesktop" | "isWebRemoteControl" | "onCreateTask" | "onReconnectRemoteWorkspace"
  > & {
    service?: IProjectService;
    remoteService?: IRemoteProjectService;
    onExpandedChange(project: VirtualProject, expanded: boolean): void;
    onEdit(value: { project: VirtualProject }): void;
    onViewFiles(project: VirtualProject, rootPath: string): Promise<void>;
    remoteActions(project: VirtualProject): ProjectRowAction[];
    /** Passed only on local desktop when the Host provides the managed worktree service (docs/git/worktree.md §3.6). */
    onOpenWorktrees?(project: VirtualProject): void;
  };

// Bug root cause: task activity updates the directory every second, and the parent component then rebuilds the menus and callbacks of all projects, piercing the content-layer memo.
// Assemble in isolation per project; arrays are compared only by elements and order, other props are compared fully, and real state and callback changes still need to update.
export const ProjectSidebarNode = memo(
  function ProjectSidebarNode({
    project,
    remoteHost,
    service,
    remoteService,
    isDesktop,
    isWebRemoteControl,
    onCreateTask,
    onReconnectRemoteWorkspace,
    onExpandedChange,
    onEdit,
    onViewFiles,
    remoteActions,
    onOpenWorktrees,
    ...display
  }: Props) {
    const { intl } = useSparkIntl();
    const confirm = useConfirmDialog();
    const tabStore = useTabStoreApi();
    const msg = (id: string) => intl.formatMessage({ id: `project.${id}` });
    const sourceServerId = projectSourceServerId(project);
    // The local preference only controls the desktop in-row label, and the phone and the full identity details still keep the device name.
    const hideDeviceName = useSparkStoreWithDefault(
      (state) => Boolean(isDesktop) && state.hideProjectDeviceNames,
      false,
    );
    const { refresh, availability } = display;
    return (
      <ProjectNode
        {...display}
        project={project}
        remoteHost={remoteHost}
        hideDeviceName={hideDeviceName}
        onOpenDeviceSettings={
          isDesktop && sourceServerId
            ? () => {
                setPendingSettingsSectionIntent("remoteDevices", { sourceServerId });
                tabStore.getState().openSettingsTab();
              }
            : undefined
        }
        onManageProjects={
          isDesktop
            ? () => {
                setPendingSettingsSectionIntent("projects");
                tabStore.getState().openSettingsTab();
              }
            : undefined
        }
        additionalActions={[
          ...remoteActions(project),
          // worktree is managed only by the local Host; remote projects and phone remote control do not show the entry.
          ...(onOpenWorktrees && !remoteHost && project.hostId === "local"
            ? [
                {
                  id: "worktrees",
                  label: msg("worktrees"),
                  icon: FolderGit2,
                  run: () => onOpenWorktrees(project),
                },
              ]
            : []),
          ...(remoteHost && remoteHost.connectionStatus !== "online"
            ? [
                {
                  id: "connect",
                  label: msg("connect"),
                  icon: Plug,
                  run: () =>
                    runProjectAction(async () => {
                      // Remote connection still goes through the existing intent dispatch, keeping the missing-credential, install and upgrade flows.
                      if (isDesktop && project.roots[0]) {
                        await onReconnectRemoteWorkspace(
                          buildRemoteHostWorkspaceIdentity(
                            project.hostId,
                            project.roots[0].rootPath,
                          ),
                        );
                      } else {
                        await remoteService!.connectHost(project.hostId);
                      }
                      await refresh();
                    }),
                },
              ]
            : []),
        ]}
        onExpandedChange={(expanded) => onExpandedChange(project, expanded)}
        onRemoveEntry={() =>
          runProjectAction(async () => {
            const entryId = availability?.entryId;
            if (!entryId || !remoteService) throw new Error("remote-project.entry-not-found");
            await remoteService.removeEntry(entryId);
            await refresh();
          })
        }
        onCreate={() =>
          runProjectAction(async () => {
            onCreateTask({
              projectId: project.id,
              taskGroupId: null,
              ...(isWebRemoteControl || remoteHost ? { hostId: project.hostId } : {}),
            });
          })
        }
        onEdit={() => onEdit({ project })}
        onRename={(name) =>
          runProjectAction(async () => {
            // v127 (bug 4): same save path as the editor's name field, direct from the row menu.
            await service!.saveProject({
              id: project.id,
              hostId: project.hostId,
              name,
            });
            await refresh();
          })
        }
        onViewFiles={(rootPath) => runProjectAction(() => onViewFiles(project, rootPath))}
        onDelete={() =>
          runProjectAction(async () => {
            await service!.deleteProject(project.id, project.hostId);
            await refresh();
          })
        }
        onPin={() =>
          runProjectAction(async () => {
            await service!.saveProject({
              id: project.id,
              hostId: project.hostId,
              pinned: !project.pinned,
            });
            await refresh();
          })
        }
        onMove={(task) =>
          runProjectAction(async () => {
            if (!service) return;
            try {
              await service.moveTask({ task, projectId: project.id, hostId: project.hostId });
            } catch (cause) {
              if (
                project.hostId !== "local" ||
                !String(cause).includes("project.root-confirmation-required")
              )
                throw cause;
              if (!(await confirm({ title: msg("addFolder"), description: task.workspacePath })))
                return;
              await service.moveTask({
                task,
                projectId: project.id,
                hostId: project.hostId,
                addMissingRoot: true,
              });
            }
            await refresh();
          })
        }
      />
    );
  },
  (previous, next) => {
    const { tasks: previousTasks, ...previousProps } = previous;
    const { tasks: nextTasks, ...nextProps } = next;
    return shallow(previousProps, nextProps) && shallow(previousTasks, nextTasks);
  },
);
