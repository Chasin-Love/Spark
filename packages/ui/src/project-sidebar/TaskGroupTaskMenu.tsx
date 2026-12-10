import {
  ContextMenuSub,
  ContextMenuSubTrigger,
  ContextMenuSubContent,
  ContextMenuItem,
  ContextMenuSeparator,
} from "@/components/ui/context-menu.js";
import { useProjectDirectory } from "@/project-sidebar/ProjectDirectoryProvider.js";
import {
  taskGroupTitleMessageId,
  groupTaskRef,
  taskGroupKey,
} from "@/project-sidebar/grouped-view.js";
import type { ProjectTask } from "@/project-sidebar/contract.js";
import { CRON_DEFAULT_GROUP_ID, OFF_PEAK_DEFAULT_GROUP_ID } from "@spark/shared";
import { useSparkIntl } from "@/i18n/IntlProvider.js";
import { logger } from "@/logger.js";
import { toast } from "@/components/ui/toast.js";
export function TaskGroupTaskMenu({ task }: { task: ProjectTask }) {
  const { groups } = useProjectDirectory();
  const { intl } = useSparkIntl();
  if (!groups.available || task.archived) return null;
  const parent = groups.parents.get(taskGroupKey(task)) ?? null;
  const isSystem = parent === CRON_DEFAULT_GROUP_ID || parent === OFF_PEAK_DEFAULT_GROUP_ID;
  const move = (groupId: string | null) => {
    void groups
      .move({ node: { type: "task", task: groupTaskRef(task) }, sourceGroupId: parent, groupId })
      .catch((cause) => {
        logger.error("[task-groups] Move failed", cause);
        toast(intl.formatMessage({ id: "taskGroup.failed" }));
        void groups.refresh();
      });
  };
  return (
    <>
      <ContextMenuSub>
        <ContextMenuSubTrigger data-testid="task-group-move-menu">
          {intl.formatMessage({ id: "taskGroup.move" })}
        </ContextMenuSubTrigger>
        <ContextMenuSubContent>
          {groups.structure.groups.map((group) => {
            const titleMessageId = taskGroupTitleMessageId(group);
            return (
              <ContextMenuItem
                key={group.id}
                disabled={parent === group.id}
                data-task-group-target={group.id}
                onSelect={() => move(group.id)}
              >
                {titleMessageId ? intl.formatMessage({ id: titleMessageId }) : group.title}
              </ContextMenuItem>
            );
          })}
          {!groups.structure.groups.length ? (
            <ContextMenuItem disabled>
              {intl.formatMessage({ id: "taskGroup.noGroups" })}
            </ContextMenuItem>
          ) : null}
          {/* v114 (item 24): groups could only be created from the "By group" view; make it one click here. */}
          <ContextMenuSeparator />
          <ContextMenuItem
            data-testid="task-group-new-from-menu"
            onSelect={() => {
              void groups
                .save({ title: intl.formatMessage({ id: "taskGroup.defaultTitle" }) })
                .then((group) => move(group.id))
                .catch((cause) => {
                  logger.error("[task-groups] Create from menu failed", cause);
                  toast(intl.formatMessage({ id: "taskGroup.createFailed" }));
                  void groups.refresh();
                });
            }}
          >
            {intl.formatMessage({ id: "taskGroup.newGroup" })}
          </ContextMenuItem>
        </ContextMenuSubContent>
      </ContextMenuSub>
      {parent ? (
        <ContextMenuItem data-testid="task-group-remove" onSelect={() => move(null)}>
          {intl.formatMessage({ id: "taskGroup.remove" })}
        </ContextMenuItem>
      ) : null}
      {/* v129: rename from the chat row menu too, not only the group tag right-click (Chasin could not find it). */}
      {parent && !isSystem ? (
        <ContextMenuItem
          data-testid="task-group-rename-from-menu"
          onSelect={() => {
            window.dispatchEvent(new CustomEvent("spark:rename-group-requested", { detail: { groupId: parent } }));
          }}
        >
          {intl.formatMessage({ id: "taskGroup.renameGroup" })}
        </ContextMenuItem>
      ) : null}
      <ContextMenuSeparator />
    </>
  );
}
