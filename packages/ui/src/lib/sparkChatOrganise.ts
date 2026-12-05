// v38: favourites and folders for the chat list. Own code, kept per project in localStorage (no server change).
export interface ChatFolder {
  id: string;
  name: string;
  open: boolean;
}
export interface ChatOrganise {
  folders: ChatFolder[];
  /** taskId -> folder id */
  assign: Record<string, string>;
  /** taskIds, in the order they were added */
  favourites: string[];
}
export type OrganiseStore = Record<string, ChatOrganise>;

export const ORGANISE_STORAGE_KEY = "spark:chat-organise:v1";
const CHANGE_EVENT = "spark:chat-organise-changed";
export const EMPTY_ORGANISE: ChatOrganise = Object.freeze({ folders: [], assign: {}, favourites: [] }) as ChatOrganise;

export function parseOrganiseStore(raw: string | null | undefined): OrganiseStore {
  if (!raw) return {};
  try {
    const parsed = JSON.parse(raw) as unknown;
    if (!parsed || typeof parsed !== "object") return {};
    const out: OrganiseStore = {};
    for (const [project, value] of Object.entries(parsed as Record<string, unknown>)) {
      const v = value as Partial<ChatOrganise> | null;
      if (!v || typeof v !== "object") continue;
      const folders = (Array.isArray(v.folders) ? v.folders : [])
        .filter((f): f is ChatFolder => !!f && typeof f.id === "string" && typeof f.name === "string")
        .map((f) => ({ id: f.id, name: f.name, open: f.open !== false }));
      const ids = new Set(folders.map((f) => f.id));
      const assign: Record<string, string> = {};
      if (v.assign && typeof v.assign === "object") {
        for (const [t, fid] of Object.entries(v.assign)) if (typeof fid === "string" && ids.has(fid)) assign[t] = fid;
      }
      const favourites = (Array.isArray(v.favourites) ? v.favourites : []).filter((x): x is string => typeof x === "string");
      out[project] = { folders, assign, favourites };
    }
    return out;
  } catch {
    return {};
  }
}

export function newFolderId(existing: ChatFolder[]): string {
  let n = existing.length + 1;
  while (existing.some((f) => f.id === `f${n}`)) n += 1;
  return `f${n}`;
}

// Pure updaters: each returns a new ChatOrganise.
export function addFolder(o: ChatOrganise, name: string): { next: ChatOrganise; id: string } {
  const id = newFolderId(o.folders);
  const clean = name.trim() || "New folder";
  return { next: { ...o, folders: [...o.folders, { id, name: clean, open: true }] }, id };
}
export function renameFolder(o: ChatOrganise, id: string, name: string): ChatOrganise {
  const clean = name.trim();
  if (!clean) return o;
  return { ...o, folders: o.folders.map((f) => (f.id === id ? { ...f, name: clean } : f)) };
}
export function toggleFolder(o: ChatOrganise, id: string): ChatOrganise {
  return { ...o, folders: o.folders.map((f) => (f.id === id ? { ...f, open: !f.open } : f)) };
}
/** Deleting a folder never deletes chats: they go back to the plain list. */
export function deleteFolder(o: ChatOrganise, id: string): ChatOrganise {
  const assign: Record<string, string> = {};
  for (const [t, fid] of Object.entries(o.assign)) if (fid !== id) assign[t] = fid;
  return { ...o, folders: o.folders.filter((f) => f.id !== id), assign };
}
export function moveToFolder(o: ChatOrganise, taskId: string, folderId: string | null): ChatOrganise {
  const assign = { ...o.assign };
  if (folderId && o.folders.some((f) => f.id === folderId)) {
    assign[taskId] = folderId;
    return {
      ...o,
      assign,
      folders: o.folders.map((f) => (f.id === folderId ? { ...f, open: true } : f)),
    };
  }
  delete assign[taskId];
  return { ...o, assign };
}
export function toggleFavourite(o: ChatOrganise, taskId: string): ChatOrganise {
  return o.favourites.includes(taskId)
    ? { ...o, favourites: o.favourites.filter((t) => t !== taskId) }
    : { ...o, favourites: [...o.favourites, taskId] };
}
export const MAX_FAVOURITES = 16;
/** Favourites are kept under this key so they work across all projects. */
export const FAVOURITES_KEY = "*favourites";

/** Splits tasks into favourites, per-folder lists and the plain rest. Order of `tasks` is kept. */
export function groupTasks<T extends { taskId: string }>(
  tasks: readonly T[],
  o: ChatOrganise,
): { favourites: T[]; byFolder: Record<string, T[]>; loose: T[] } {
  const byFolder: Record<string, T[]> = {};
  const loose: T[] = [];
  for (const f of o.folders) byFolder[f.id] = [];
  for (const t of tasks) {
    const fid = o.assign[t.taskId];
    if (fid && byFolder[fid]) byFolder[fid].push(t);
    else loose.push(t);
  }
  const favSet = new Set(o.favourites);
  const favourites = o.favourites
    .map((id) => tasks.find((t) => t.taskId === id))
    .filter((t): t is T => !!t && favSet.has(t.taskId))
    .slice(0, MAX_FAVOURITES);
  return { favourites, byFolder, loose };
}

// v56: if the storage write fails, keep the latest store in memory so changes still apply until restart.
let memoryOrganise: OrganiseStore | null = null;
export function readOrganise(project: string): ChatOrganise {
  if (typeof window === "undefined") return EMPTY_ORGANISE;
  const store = memoryOrganise ?? parseOrganiseStore(window.localStorage.getItem(ORGANISE_STORAGE_KEY));
  return store[project] ?? EMPTY_ORGANISE;
}
export function updateOrganise(project: string, fn: (o: ChatOrganise) => ChatOrganise): void {
  if (typeof window === "undefined") return;
  const store = memoryOrganise ?? parseOrganiseStore(window.localStorage.getItem(ORGANISE_STORAGE_KEY));
  store[project] = fn(store[project] ?? EMPTY_ORGANISE);
  try {
    window.localStorage.setItem(ORGANISE_STORAGE_KEY, JSON.stringify(store));
    memoryOrganise = null;
  } catch {
    memoryOrganise = store;
  }
  window.dispatchEvent(new CustomEvent(CHANGE_EVENT));
}
export function subscribeOrganise(listener: () => void): () => void {
  window.addEventListener(CHANGE_EVENT, listener);
  window.addEventListener("storage", listener);
  return () => {
    window.removeEventListener(CHANGE_EVENT, listener);
    window.removeEventListener("storage", listener);
  };
}

/** v55: a chat that is archived or deleted must not keep using a favourite slot (the 8-slot limit counted stale ids). */
export function dropFavourite(taskId: string): void {
  updateOrganise(FAVOURITES_KEY, (o) => (o.favourites.includes(taskId) ? { ...o, favourites: o.favourites.filter((t) => t !== taskId) } : o));
}
