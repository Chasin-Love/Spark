// v44: project strip (Zen "workspace switcher" idea, own code). One dot per project, newest activity first.
export interface StripTask {
  taskId: string;
  workspacePath: string;
  workspaceIdentity?: string;
  updatedAt?: number | string | null;
  archived?: boolean;
}
export interface StripEntry<T extends StripTask> {
  key: string;
  label: string;
  newest: T;
}
export const MAX_STRIP = 8;
export function projectKeyOf(t: { workspacePath: string; workspaceIdentity?: string }): string {
  return t.workspaceIdentity?.trim() || t.workspacePath;
}
function stamp(v: unknown): number {
  if (typeof v === "number") return v;
  if (typeof v === "string") {
    const n = Date.parse(v);
    return Number.isNaN(n) ? 0 : n;
  }
  return 0;
}
export function labelOf(path: string): string {
  const parts = path.replace(/[\\/]+$/, "").split(/[\\/]/);
  return parts[parts.length - 1] || path;
}
export function buildStrip<T extends StripTask>(tasks: readonly T[]): StripEntry<T>[] {
  const best = new Map<string, T>();
  for (const t of tasks) {
    if (t.archived) continue;
    const k = projectKeyOf(t);
    const cur = best.get(k);
    if (!cur || stamp(t.updatedAt) > stamp(cur.updatedAt)) best.set(k, t);
  }
  return [...best.entries()]
    .sort((a, b) => stamp(b[1].updatedAt) - stamp(a[1].updatedAt))
    .slice(0, MAX_STRIP)
    .map(([key, newest]) => ({ key, label: labelOf(newest.workspacePath), newest }));
}
/** Alt+1..8 -> index, or null. */
export function stripShortcutIndex(e: { altKey: boolean; ctrlKey: boolean; metaKey: boolean; shiftKey: boolean; key: string }): number | null {
  if (!e.altKey || e.ctrlKey || e.metaKey || e.shiftKey) return null;
  if (!/^[1-8]$/.test(e.key)) return null;
  return Number(e.key) - 1;
}
