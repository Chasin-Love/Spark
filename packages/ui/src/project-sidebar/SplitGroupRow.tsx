import { Columns2Icon, MessageSquareIcon } from "lucide-react";
import type { ProjectTask } from "@/project-sidebar/contract.js";
import { useSparkIntl } from "@/i18n/IntlProvider.js";
import { V4_PRIMARY_PANE_ID } from "@/v4/paneLayoutTree.js";
import { useWorkbenchGroupStore, type WorkbenchGroup } from "@/v4/workbenchGroupStore.js";

function paneIdOfTask(group: WorkbenchGroup, taskId: string): string | null {
  if (group.primaryBinding.sessionId === taskId) {
    return V4_PRIMARY_PANE_ID;
  }
  for (const [paneId, binding] of Object.entries(group.panes)) {
    if (binding.sessionId === taskId) {
      return paneId;
    }
  }
  return null;
}

/**
 * Item 28: the chats of a split view as ONE rounded container. Chat A, then chat B, side by side as separate chips
 * with a gap (no overlap). Click a chip to focus that pane; click the container to reopen the split.
 */
export function SplitGroupRow({
  groupId,
  members,
}: {
  groupId: string;
  members: readonly ProjectTask[];
}) {
  const { intl } = useSparkIntl();
  const active = useWorkbenchGroupStore((state) => state.activeGroupId === groupId);
  const group = useWorkbenchGroupStore((state) => state.groups[groupId]);
  const focusedPaneId = group?.focusedPaneId ?? null;
  const focus = (paneId: string | null) => {
    const state = useWorkbenchGroupStore.getState();
    const current = state.groups[groupId];
    if (current) {
      state.focusPane(groupId, paneId ?? current.focusedPaneId);
    }
  };
  return (
    <div className="py-px">
      <div
        role="button"
        tabIndex={0}
        data-testid="sidebar-split-group"
        data-active={active ? "true" : "false"}
        title={intl.formatMessage({ id: "sidebar.splitGroupEntryTitle" })}
        onClick={() => focus(null)}
        onKeyDown={(event) => {
          if (event.key === "Enter" || event.key === " ") {
            focus(null);
          }
        }}
        className={`flex w-full cursor-pointer items-center gap-2 rounded-2xl border p-2 outline-none transition-all duration-200 ease-out animate-in fade-in-0 slide-in-from-top-1 motion-reduce:animate-none motion-reduce:transition-none ${
          // v116b item 38: colours come from the frame's own pill colours (same as the other sidebar rows), never from the popup colours.
          active
            ? "border-[color-mix(in_oklab,var(--color-foreground)_45%,transparent)] bg-[var(--spark-pill-surface,var(--color-surface-hover))] shadow-sm"
            : "border-[color-mix(in_oklab,var(--color-foreground)_28%,transparent)] bg-[var(--spark-pill-surface,transparent)] hover:bg-surface-hover"
        }`}
      >
        <Columns2Icon aria-hidden="true" className="size-3.5 shrink-0 text-foreground-subtle" />
        {members.map((task) => {
          const paneId = group ? paneIdOfTask(group, task.taskId) : null;
          const chipActive = active && paneId !== null && paneId === focusedPaneId;
          return (
            <button
              key={task.taskId}
              type="button"
              data-testid="sidebar-split-chip"
              data-chip-active={chipActive ? "true" : "false"}
              title={task.title}
              onClick={(event) => {
                event.stopPropagation();
                focus(paneId);
              }}
              className={`flex min-w-0 flex-1 items-center gap-1.5 rounded-xl border px-2 py-1.5 text-left outline-none transition-all duration-200 ease-out animate-in fade-in-0 slide-in-from-left-2 motion-reduce:animate-none motion-reduce:transition-none ${
                chipActive
                  ? "border-2 border-[var(--color-foreground)] bg-[var(--spark-pill-active,var(--color-selected))] font-semibold shadow-sm"
                  : "border-[color-mix(in_oklab,var(--color-foreground)_35%,transparent)] bg-[var(--spark-pill-hover,var(--color-surface-hover))] hover:bg-[var(--spark-pill-active,var(--color-selected))]"
              }`}
            >
              <MessageSquareIcon aria-hidden="true" className="size-3 shrink-0 text-foreground-subtle" />
              <span className="min-w-0 flex-1 truncate text-ui-base text-foreground">{task.title}</span>
            </button>
          );
        })}
      </div>
    </div>
  );
}
