/** The controller's display preference does not write the remote position; an entry that is temporarily invisible keeps its original position. */
export function reconcileProjectOrder(
  saved: readonly string[],
  current: readonly string[],
  upgradeKeys?: ReadonlyMap<string, string>,
): string[] {
  const retained = upgradeKeys?.size
    ? saved.map((key) => {
        try {
          // After the first-upgrade entry is resolved projectId/Host change; swap the key in place by entry ID, and do not append it to the end as a new project.
          const identity: unknown = JSON.parse(key);
          return Array.isArray(identity) ? (upgradeKeys.get(identity[1]) ?? key) : key;
        } catch {
          return key;
        }
      })
    : saved;
  // A receiver such as the phone has no prepend callback of the creation page; the old logic appended the new project to the end.
  // Only unrecorded projects are prepended in directory order, and recorded projects (including temporarily offline ones) keep their manual positions.
  const existing = new Set(retained);
  return [...new Set([...current.filter((key) => !existing.has(key)), ...retained])];
}
export function moveProjectOrder(
  saved: readonly string[],
  section: readonly string[],
  active: string,
  over: string,
): string[] {
  const from = section.indexOf(active),
    to = section.indexOf(over);
  if (from < 0 || to < 0 || from === to) return [...saved];
  const moved = [...section];
  moved.splice(to, 0, moved.splice(from, 1)[0]!);
  const members = new Set(section);
  let index = 0;
  return reconcileProjectOrder(saved, section).map((key) =>
    members.has(key) ? moved[index++]! : key,
  );
}
