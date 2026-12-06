import { CRON_DEFAULT_GROUP_ID, OFF_PEAK_DEFAULT_GROUP_ID } from "@spark/shared";

/** v133: ids of the user's groups that hold no chats. System groups (scheduled / off-peak) are never listed. */
export function emptyUserGroupIds(view: {
  nodes: ReadonlyArray<{ type: string; group?: { id: string }; tasks?: readonly unknown[] }>;
}): string[] {
  const out: string[] = [];
  for (const node of view.nodes) {
    if (node.type !== "group" || !node.group) continue;
    if (node.group.id === CRON_DEFAULT_GROUP_ID || node.group.id === OFF_PEAK_DEFAULT_GROUP_ID) continue;
    if ((node.tasks?.length ?? 0) === 0) out.push(node.group.id);
  }
  return out;
}
