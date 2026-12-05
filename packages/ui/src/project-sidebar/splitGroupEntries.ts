// Item 28: one combined sidebar entry for a split group. Pure helper: given the rows of one list and the
// workbench session index, it finds which rows belong to the same split group.
import type { ProjectTask } from "@/project-sidebar/contract.js";
import { buildWorkbenchSessionKey, type WorkbenchGroup } from "@/v4/workbenchGroupStore.js";

export interface SplitGroupEntry {
  readonly groupId: string;
  /** The rows of this list that sit in the group, in list order. The first one carries the combined entry. */
  readonly members: readonly ProjectTask[];
}

export interface SplitGroupPlan {
  /** taskId -> combined entry, only for the row that carries it (first member in list order). */
  readonly leaders: ReadonlyMap<string, SplitGroupEntry>;
  /** taskIds whose row is folded into a combined entry. */
  readonly folded: ReadonlySet<string>;
}

export function planSplitGroupEntries(
  tasks: readonly ProjectTask[],
  sessionIndex: Readonly<Record<string, string>>,
  groups: Readonly<Record<string, WorkbenchGroup>>,
): SplitGroupPlan {
  const byGroup = new Map<string, ProjectTask[]>();
  for (const task of tasks) {
    const scope = {
      workspacePath: task.workspacePath,
      ...(task.workspaceIdentity?.trim() ? { workspaceIdentity: task.workspaceIdentity } : {}),
    };
    const groupId = sessionIndex[buildWorkbenchSessionKey(scope, task.taskId)];
    if (!groupId || !groups[groupId]) {
      continue;
    }
    const list = byGroup.get(groupId) ?? [];
    list.push(task);
    byGroup.set(groupId, list);
  }
  const leaders = new Map<string, SplitGroupEntry>();
  const folded = new Set<string>();
  for (const [groupId, members] of byGroup) {
    if (members.length < 2) {
      continue;
    }
    leaders.set(members[0]!.taskId, { groupId, members });
    for (const member of members) {
      folded.add(member.taskId);
    }
  }
  return { leaders, folded };
}
