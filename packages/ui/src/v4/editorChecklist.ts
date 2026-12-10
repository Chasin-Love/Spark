// Idea 3 (v123): editor checklist - after a plan is approved, the v4 UI pins the plan's
// top-level items above the input box and the user ticks them off as the editor works
// through them. Own code (line heuristics, same family as the repo map scanner). Warn,
// never block: any odd plan shape degrades to one item or no card, never an error.

export const EDITOR_CHECKLIST_MAX_ITEMS = 20;
export const EDITOR_CHECKLIST_ITEM_MAX_LENGTH = 140;

const TOP_LEVEL_NUMBERED = /^(\d+)[.)]\s+(.+)$/;
const TOP_LEVEL_BULLET = /^[-*]\s+(.+)$/;
const HEADING = /^#{1,6}\s+(.+)$/;

function trimItemText(raw: string): string {
  const cleaned = raw.replace(/\s+/g, " ").trim();
  if (cleaned.length <= EDITOR_CHECKLIST_ITEM_MAX_LENGTH) return cleaned;
  return `${cleaned.slice(0, EDITOR_CHECKLIST_ITEM_MAX_LENGTH - 1).trimEnd()}…`;
}

/**
 * Splits an approved plan into its top-level action items: top-level numbered
 * ("1. ", "1) ") or bullet ("- ", "* ") lines. Indented sub-points stay with
 * their parent and are not separate items. Falls back to the first heading or
 * first non-empty line so an unstructured plan still yields one item.
 */
export function parsePlanChecklistItems(markdown: string): string[] {
  const items: string[] = [];
  const lines = markdown.split("\n");
  let fallback: string | undefined;
  for (const line of lines) {
    if (line.trim().length === 0) continue;
    if (/^\s/.test(line)) continue; // indented: a sub-point, not a top-level item
    const numbered = TOP_LEVEL_NUMBERED.exec(line.trim());
    const bullet = numbered ? null : TOP_LEVEL_BULLET.exec(line.trim());
    const text = numbered?.[2] ?? bullet?.[1];
    if (text !== undefined) {
      const cleaned = trimItemText(text);
      if (cleaned.length > 0) items.push(cleaned);
      if (items.length >= EDITOR_CHECKLIST_MAX_ITEMS) break;
      continue;
    }
    if (fallback === undefined) {
      const heading = HEADING.exec(line.trim());
      fallback = trimItemText(heading?.[1] ?? line.trim());
    }
  }
  if (items.length > 0) return items;
  return fallback ? [fallback] : [];
}

/** Minimal tool-call shape this module reads; the v4 sessionPlans rows fit it directly. */
export interface EditorChecklistToolCall {
  toolName?: string | null;
  status?: string;
  input?: unknown;
  inputText?: string;
  output?: unknown;
}

function readPlanMarkdownFrom(source: unknown): string | undefined {
  if (typeof source === "string" && source.trim().length > 0) return source.trim();
  if (typeof source !== "object" || source === null || Array.isArray(source)) return undefined;
  for (const key of ["plan", "text", "content"] as const) {
    const candidate = (source as Record<string, unknown>)[key];
    if (typeof candidate === "string" && candidate.trim().length > 0) return candidate.trim();
  }
  return undefined;
}

/**
 * The latest ExitPlanMode call whose OUTPUT carries a plan: the contracts say the
 * output plan is null when the plan was rejected and the approved text when it was
 * approved, so a non-empty output plan is the approval signal. Only successful
 * terminal calls count; pending approval and rejected ones are skipped. The input
 * fallback mirrors the existing plan side pane (old snapshots keep the plan only
 * in the input).
 */
export function findLatestApprovedPlan(
  toolCalls: readonly EditorChecklistToolCall[],
): { markdown: string; items: string[] } | undefined {
  for (let index = toolCalls.length - 1; index >= 0; index--) {
    const call = toolCalls[index]!;
    if (call.toolName !== "ExitPlanMode") continue;
    if (call.status !== undefined && call.status !== "success") continue;
    let markdown = readPlanMarkdownFrom(call.output);
    if (!markdown) markdown = readPlanMarkdownFrom(call.input);
    if (!markdown && typeof call.inputText === "string" && call.inputText.trim().length > 0) {
      try {
        markdown = readPlanMarkdownFrom(JSON.parse(call.inputText));
      } catch {
        // Streaming inputText may be half-finished JSON; treat as no plan.
      }
    }
    if (!markdown) continue;
    const items = parsePlanChecklistItems(markdown);
    if (items.length > 0) return { markdown, items };
  }
  return undefined;
}

export interface EditorChecklistState {
  planHash: string;
  ticks: boolean[];
  dismissed: boolean;
}

/** Small stable string hash (FNV-1a), only for telling two plans apart. */
export function hashPlanMarkdown(markdown: string): string {
  let hash = 0x811c9dc5;
  for (let index = 0; index < markdown.length; index++) {
    hash ^= markdown.charCodeAt(index);
    hash = Math.imul(hash, 0x01000193) >>> 0;
  }
  return hash.toString(36);
}

export interface EditorChecklistStorage {
  getItem(key: string): string | null;
  setItem(key: string, value: string): void;
}

function defaultStorage(): EditorChecklistStorage | undefined {
  try {
    return globalThis.localStorage ?? undefined;
  } catch {
    return undefined;
  }
}

export function loadEditorChecklistState(
  sessionId: string,
  planHash: string,
  itemCount: number,
  storage: EditorChecklistStorage | undefined = defaultStorage(),
): EditorChecklistState {
  const fresh: EditorChecklistState = {
    planHash,
    ticks: Array.from({ length: itemCount }, () => false),
    dismissed: false,
  };
  if (!storage) return fresh;
  try {
    const raw = storage.getItem(`spark.editorChecklist.v1.${sessionId}`);
    if (!raw) return fresh;
    const parsed = JSON.parse(raw) as Partial<EditorChecklistState>;
    if (parsed.planHash !== planHash || !Array.isArray(parsed.ticks)) return fresh;
    return {
      planHash,
      ticks: fresh.ticks.map((_, index) => parsed.ticks![index] === true),
      dismissed: parsed.dismissed === true,
    };
  } catch {
    return fresh;
  }
}

export function saveEditorChecklistState(
  sessionId: string,
  state: EditorChecklistState,
  storage: EditorChecklistStorage | undefined = defaultStorage(),
): void {
  if (!storage) return;
  try {
    storage.setItem(`spark.editorChecklist.v1.${sessionId}`, JSON.stringify(state));
  } catch {
    // Warn, never block: a full or blocked storage just means ticks are not remembered.
  }
}
