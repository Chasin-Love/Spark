// v44: lets the "Clear" button archive many chats and bring them back (Undo). Each chat row registers a function
// that sets its archived flag; the entry stays after the row goes away, so Undo still works. Own code.
type Archiver = (archived: boolean) => Promise<void>;
const archivers = new Map<string, Archiver>();
export function registerTaskArchiver(taskId: string, fn: Archiver): void {
  archivers.set(taskId, fn);
}
export function getTaskArchiver(taskId: string): Archiver | undefined {
  return archivers.get(taskId);
}
/** Chats the Clear button may archive: not archived, not pinned, not a favourite, not in a folder. */
export function selectClearable<T extends { taskId: string; archived?: boolean; pinned?: boolean }>(
  loose: readonly T[],
  favourites: readonly string[],
): T[] {
  const fav = new Set(favourites);
  return loose.filter((t) => !t.archived && !t.pinned && !fav.has(t.taskId));
}
