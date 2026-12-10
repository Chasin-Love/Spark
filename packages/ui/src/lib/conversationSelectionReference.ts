import {
  createUuid,
  CONVERSATION_SELECTION_MAX_TEXT_LENGTH,
  CONVERSATION_SELECTION_MAX_COUNT,
  CONVERSATION_SELECTION_MAX_TOTAL_LENGTH,
  type ConversationSelectionText,
} from "@spark/shared";

export {
  buildPromptWithConversationSelections,
  CONVERSATION_SELECTION_MAX_COMMENT_LENGTH,
  CONVERSATION_SELECTION_MAX_TEXT_LENGTH,
  CONVERSATION_SELECTION_MAX_COUNT,
  CONVERSATION_SELECTION_MAX_TOTAL_LENGTH,
  type ConversationSelectionText,
} from "@spark/shared";

export type ConversationSelectionContentType = "user" | "assistant" | "reasoning" | "tool";

/**
 * The selection's text position inside its source row, used only to locate the in-body annotation mark; it never enters the send payload.
 * regionIndex is which [data-conversation-selectable] region within the row, and start/end are character offsets (closed-open)
 * into that region's concatenated text-node string.
 */
export interface ConversationSelectionTextAnchor {
  regionIndex: number;
  start: number;
  end: number;
  /**
   * When describing, the text of Range.toString() with whitespace stripped; when restoring, validated by the same criterion.
   * Selection.toString() cannot be used for the comparison: it skips select-none nodes (such as a table toolbar),
   * so a cross-cell drag disagrees with the Range text and the mark would be silently dropped.
   */
  rangeText?: string;
}

export interface MessageSelectionReference extends ConversationSelectionText {
  id: string;
  sourceSessionId: string;
  sourceRowId: number;
  contentType: ConversationSelectionContentType;
  /** Locating info used only by the render layer; when missing (old reference, cannot locate) the body draws no mark and the chip works as usual. */
  anchor?: ConversationSelectionTextAnchor;
}

export interface MarkdownSelectionReference extends ConversationSelectionText {
  id: string;
  contentType: "markdown";
  sourceKey: string;
  sourceTitle: string;
}

export type ConversationSelectionReference = MessageSelectionReference | MarkdownSelectionReference;

export interface MarkdownSelectionTarget {
  sessionId: string | null;
  workspaceKey: string;
  draftScopeKey?: string;
}

export type ConversationSelectionDisplayReference =
  | ConversationSelectionText
  | ConversationSelectionReference;

interface ConversationSelectionAddEventDetail {
  targetSessionId: string | null;
  draftScopeKey?: string;
  workspaceKey: string;
  reference: ConversationSelectionReference;
  result?: ConversationSelectionAppendResult;
}

export type ConversationSelectionLimitReason = "count" | "single" | "total";
export type ConversationSelectionAppendResult =
  | {
      ok: true;
      references: readonly ConversationSelectionReference[];
      duplicate: boolean;
    }
  | { ok: false; reason: ConversationSelectionLimitReason };

const ADD_EVENT = "spark:conversation-selection-add";
const USER_SELECT_KEYS = new Set(["text", "path", "comment", "agent"]);
const USER_SELECT_BLOCK_PATTERN = /(?:\n\n)?# userselect:\n```userselect\n([\s\S]*?)\n```\s*$/;
const LEGACY_BLOCK_PATTERN =
  /(?:\n\n)?# Conversation selections:\n```spark-conversation-selections\n([\s\S]*?)\n```\s*$/;
const EDIT_EVENT = "spark:conversation-selection-edit";
const referencesByScope = new Map<string, readonly ConversationSelectionReference[]>();
const limitReasonByScope = new Map<string, ConversationSelectionLimitReason>();
/** Annotations already sent with a message (including anchors), used only to draw the gray "sent" marks in the body; not persisted, gone after a refresh. */
const sentReferencesByScope = new Map<string, readonly ConversationSelectionReference[]>();
const SENT_REFERENCES_MAX = 32;
const scopeListeners = new Set<() => void>();
const EMPTY_REFERENCES: readonly ConversationSelectionReference[] = [];

function notifyScopeListeners(): void {
  // setConversationSelectionReferenceScope is called inside React's setState updater (the render phase);
  // notifying subscribers synchronously would trigger updates in other components during their render, so it must be deferred to a microtask.
  queueMicrotask(() => {
    for (const listener of scopeListeners) listener();
  });
}

/** Subscribes to changes of any reference scope (composer deleting a chip, body mark edited/deleted, send clearing: all trigger it). */
export function subscribeConversationSelectionReferenceScopes(listener: () => void): () => void {
  scopeListeners.add(listener);
  return () => {
    scopeListeners.delete(listener);
  };
}

function referenceScopeKey(
  sessionId: string | null,
  workspaceKey: string,
  draftScopeKey?: string,
): string {
  return `${workspaceKey}\0${sessionId ?? (draftScopeKey ? `__draft__:${draftScopeKey}` : "__draft__")}`;
}

export function getConversationSelectionReferenceScope(
  sessionId: string | null,
  workspaceKey: string,
  draftScopeKey?: string,
): readonly ConversationSelectionReference[] {
  return (
    referencesByScope.get(referenceScopeKey(sessionId, workspaceKey, draftScopeKey)) ??
    EMPTY_REFERENCES
  );
}

export function setConversationSelectionReferenceScope(
  sessionId: string | null,
  workspaceKey: string,
  references: readonly ConversationSelectionReference[],
  draftScopeKey?: string,
): void {
  const key = referenceScopeKey(sessionId, workspaceKey, draftScopeKey);
  if (references.length > 0) referencesByScope.set(key, references);
  else referencesByScope.delete(key);
  limitReasonByScope.delete(key);
  notifyScopeListeners();
}

export function getConversationSelectionReferenceLimitReason(
  sessionId: string | null,
  workspaceKey: string,
  draftScopeKey?: string,
): ConversationSelectionLimitReason | null {
  return limitReasonByScope.get(referenceScopeKey(sessionId, workspaceKey, draftScopeKey)) ?? null;
}

export function clearConversationSelectionReferenceScope(
  sessionId: string,
  workspaceKey: string,
): void {
  referencesByScope.delete(referenceScopeKey(sessionId, workspaceKey));
  limitReasonByScope.delete(referenceScopeKey(sessionId, workspaceKey));
  sentReferencesByScope.delete(referenceScopeKey(sessionId, workspaceKey));
  notifyScopeListeners();
}

export function clearConversationSelectionReferenceLimitReason(
  sessionId: string | null,
  workspaceKey: string,
  draftScopeKey?: string,
): void {
  limitReasonByScope.delete(referenceScopeKey(sessionId, workspaceKey, draftScopeKey));
}

export function createConversationSelectionReference(
  input: Omit<MessageSelectionReference, "id"> | Omit<MarkdownSelectionReference, "id">,
): ConversationSelectionReference {
  return { ...input, id: createUuid() };
}

export function getConversationSelectionDedupeKey(
  reference: ConversationSelectionReference,
): string {
  if (reference.contentType === "markdown") {
    return ["markdown", reference.sourceKey, reference.text].join("\0");
  }
  return [
    reference.sourceSessionId,
    reference.sourceRowId,
    reference.contentType,
    reference.text,
  ].join("\0");
}

export function appendConversationSelectionReference(
  current: readonly ConversationSelectionReference[],
  reference: ConversationSelectionReference,
): ConversationSelectionAppendResult {
  if (reference.text.length > CONVERSATION_SELECTION_MAX_TEXT_LENGTH) {
    return { ok: false, reason: "single" };
  }
  const key = getConversationSelectionDedupeKey(reference);
  const existingIndex = current.findIndex(
    (item) => getConversationSelectionDedupeKey(item) === key,
  );
  if (existingIndex >= 0) {
    // Writing another comment on an already-annotated passage updates the original entry and must not be silently swallowed by dedupe; a repeated annotation without a comment does not overwrite an existing comment.
    const existing = current[existingIndex];
    if (!reference.comment || !existing || existing.comment === reference.comment) {
      return { ok: true, references: current, duplicate: true };
    }
    const references = current.map((item, index) =>
      index === existingIndex ? { ...item, comment: reference.comment } : item,
    );
    return { ok: true, references, duplicate: true };
  }
  if (current.length >= CONVERSATION_SELECTION_MAX_COUNT) {
    return { ok: false, reason: "count" };
  }
  const totalLength = current.reduce((sum, item) => sum + item.text.length, 0);
  if (totalLength + reference.text.length > CONVERSATION_SELECTION_MAX_TOTAL_LENGTH) {
    return { ok: false, reason: "total" };
  }
  return { ok: true, references: [...current, reference], duplicate: false };
}

export function parsePromptConversationSelections(text: string): {
  visibleContent: string;
  references: readonly ConversationSelectionDisplayReference[];
} {
  const userSelectMatch = text.match(USER_SELECT_BLOCK_PATTERN);
  if (userSelectMatch) {
    return parseConversationSelectionBlock(text, userSelectMatch, (value) => {
      if (!isConversationSelectionText(value)) return null;
      // Consistent with the send contract, history keeps the file path, the comment and the agent source, while a plain conversation still restores only the body.
      return {
        ...(value.path ? { path: value.path } : {}),
        text: value.text,
        ...(value.agent ? { agent: value.agent } : {}),
        ...(value.comment ? { comment: value.comment } : {}),
      };
    });
  }
  const legacyMatch = text.match(LEGACY_BLOCK_PATTERN);
  if (!legacyMatch) return { visibleContent: text, references: [] };
  return parseConversationSelectionBlock(text, legacyMatch, (value) =>
    isConversationSelectionReference(value) ? value : null,
  );
}

function parseConversationSelectionBlock<T extends ConversationSelectionDisplayReference>(
  text: string,
  match: RegExpMatchArray,
  parseItem: (value: unknown) => T | null,
): { visibleContent: string; references: readonly T[] } {
  try {
    const parsed = JSON.parse(match[1] ?? "[]");
    if (!Array.isArray(parsed)) throw new Error("selection block is not an array");
    const references: T[] = [];
    for (const value of parsed) {
      const reference = parseItem(value);
      if (!reference) throw new Error("invalid selection reference");
      references.push(reference);
    }
    return {
      visibleContent: text.slice(0, match.index).trimEnd(),
      references,
    };
  } catch {
    return { visibleContent: text, references: [] };
  }
}

export function dispatchConversationSelectionAdd(
  detail: Omit<ConversationSelectionAddEventDetail, "result">,
): ConversationSelectionAppendResult {
  const current = getConversationSelectionReferenceScope(
    detail.targetSessionId,
    detail.workspaceKey,
    detail.draftScopeKey,
  );
  const result = appendConversationSelectionReference(current, detail.reference);
  if (result.ok) {
    setConversationSelectionReferenceScope(
      detail.targetSessionId,
      detail.workspaceKey,
      result.references,
      detail.draftScopeKey,
    );
  } else {
    limitReasonByScope.set(
      referenceScopeKey(detail.targetSessionId, detail.workspaceKey, detail.draftScopeKey),
      result.reason,
    );
  }
  window.dispatchEvent(new CustomEvent(ADD_EVENT, { detail: { ...detail, result } }));
  return result;
}

export function isConversationSelectionAddEvent(
  event: Event,
): event is CustomEvent<ConversationSelectionAddEventDetail> {
  return event.type === ADD_EVENT && event instanceof CustomEvent;
}

export function getConversationSelectionAddEventName(): string {
  return ADD_EVENT;
}

function isConversationSelectionText(value: unknown): value is ConversationSelectionText {
  if (!value || typeof value !== "object" || Array.isArray(value)) return false;
  const candidate = value as Partial<ConversationSelectionText>;
  return (
    typeof candidate.text === "string" &&
    (!("path" in value) ||
      (typeof candidate.path === "string" && candidate.path.trim().length > 0)) &&
    (!("comment" in value) || typeof candidate.comment === "string") &&
    (!("agent" in value) || typeof candidate.agent === "string") &&
    Object.keys(value).every((key) => USER_SELECT_KEYS.has(key))
  );
}

export function isConversationSelectionReference(
  value: unknown,
): value is ConversationSelectionReference {
  if (!value || typeof value !== "object") return false;
  const candidate = value as Partial<ConversationSelectionReference>;
  if (candidate.contentType === "markdown") {
    return (
      typeof candidate.id === "string" &&
      typeof candidate.text === "string" &&
      typeof candidate.sourceKey === "string" &&
      typeof candidate.sourceTitle === "string"
    );
  }
  return (
    typeof candidate.id === "string" &&
    "sourceSessionId" in candidate &&
    typeof candidate.sourceSessionId === "string" &&
    "sourceRowId" in candidate &&
    typeof candidate.sourceRowId === "number" &&
    typeof candidate.text === "string" &&
    ["user", "assistant", "reasoning", "tool"].includes(candidate.contentType ?? "")
  );
}

/**
 * When a rewind (edit/retry/rollback) deletes a source row, an annotated comment loses the answer it points to and must be deleted with it.
 * rowId is monotonic within a session and never reused, so a source row missing inside the loaded window is a deleted row;
 * history before the window that has not been paged in yet must not count as deleted. Annotations without a comment are frozen text and keep the original no-delete behavior.
 */
export function retainSelectionCommentsWithLiveSource(
  references: readonly ConversationSelectionReference[],
  sourceSessionId: string,
  rows: { window: readonly { rowId: number }[]; firstRowId: number | null },
): readonly ConversationSelectionReference[] {
  const liveRowIds = new Set(rows.window.map((row) => row.rowId));
  const windowStart = rows.window.reduce<number | null>(
    (min, row) => (min === null ? row.rowId : Math.min(min, row.rowId)),
    null,
  );
  // When the whole active branch is rolled back, the window is empty and firstRowId resets to zero; an empty window that still has a firstRowId cannot be judged, so conservatively keep it.
  if (windowStart === null && rows.firstRowId !== null) return references;
  const next = references.filter(
    (reference) =>
      reference.contentType === "markdown" ||
      !reference.comment?.trim() ||
      reference.sourceSessionId !== sourceSessionId ||
      (windowStart !== null && reference.sourceRowId < windowStart) ||
      liveRowIds.has(reference.sourceRowId),
  );
  return next.length === references.length ? references : next;
}

/** Modifies the comment of one annotation in the scope; an empty comment means back to "keep only the original text" and does not delete the annotation. */
export function updateConversationSelectionCommentInScope(
  sessionId: string | null,
  workspaceKey: string,
  id: string,
  comment: string,
  draftScopeKey?: string,
): void {
  const current = getConversationSelectionReferenceScope(sessionId, workspaceKey, draftScopeKey);
  const trimmed = comment.trim();
  let changed = false;
  const next = current.map((reference) => {
    if (reference.id !== id || (reference.comment ?? "") === trimmed) return reference;
    changed = true;
    const { comment: _previous, ...rest } = reference;
    return (trimmed ? { ...rest, comment: trimmed } : rest) as ConversationSelectionReference;
  });
  if (changed) setConversationSelectionReferenceScope(sessionId, workspaceKey, next, draftScopeKey);
}

export interface RemovedConversationSelectionReference {
  reference: ConversationSelectionReference;
  index: number;
}

/** Deletes one annotation from the scope and returns its original position for undo; the composer chip and the body mark share it, so both sides hold the same data. */
export function removeConversationSelectionReferenceFromScope(
  sessionId: string | null,
  workspaceKey: string,
  id: string,
  draftScopeKey?: string,
): RemovedConversationSelectionReference | null {
  const current = getConversationSelectionReferenceScope(sessionId, workspaceKey, draftScopeKey);
  const index = current.findIndex((reference) => reference.id === id);
  const reference = current[index];
  if (index < 0 || !reference) return null;
  setConversationSelectionReferenceScope(
    sessionId,
    workspaceKey,
    current.filter((item) => item.id !== id),
    draftScopeKey,
  );
  return { reference, index };
}

/**
 * Undo a deletion: put it back at the original position, and the other numbering restores with it. Inside the undo window the user may have added more annotations,
 * so the count and total length are still validated by the append rules; over the limit, the undo is abandoned rather than squeezing out another annotation.
 */
export function restoreConversationSelectionReferenceInScope(
  sessionId: string | null,
  workspaceKey: string,
  removed: RemovedConversationSelectionReference,
  draftScopeKey?: string,
): boolean {
  const current = getConversationSelectionReferenceScope(sessionId, workspaceKey, draftScopeKey);
  const appended = appendConversationSelectionReference(current, removed.reference);
  if (!appended.ok) return false;
  if (appended.duplicate) return true;
  const next = [...current];
  next.splice(Math.min(removed.index, next.length), 0, removed.reference);
  setConversationSelectionReferenceScope(sessionId, workspaceKey, next, draftScopeKey);
  return true;
}

/** After the message is sent, record this batch of annotations, and the body redraws neutral-gray "sent" marks. */
export function recordSentConversationSelections(
  sessionId: string,
  workspaceKey: string,
  references: readonly ConversationSelectionReference[],
): void {
  const anchored = references.filter(
    (reference) => reference.contentType !== "markdown" && reference.anchor,
  );
  if (anchored.length === 0) return;
  const key = referenceScopeKey(sessionId, workspaceKey);
  const sentIds = new Set(anchored.map((reference) => reference.id));
  const previous = (sentReferencesByScope.get(key) ?? []).filter(
    (reference) => !sentIds.has(reference.id),
  );
  sentReferencesByScope.set(key, [...previous, ...anchored].slice(-SENT_REFERENCES_MAX));
  notifyScopeListeners();
}

export function getSentConversationSelections(
  sessionId: string,
  workspaceKey: string,
): readonly ConversationSelectionReference[] {
  return sentReferencesByScope.get(referenceScopeKey(sessionId, workspaceKey)) ?? EMPTY_REFERENCES;
}

interface ConversationSelectionEditEventDetail {
  /** With the same session split, multiple timelines are listening; the first to open the popover sets true and the rest skip. */
  handled?: boolean;
  sessionId: string;
  workspaceKey: string;
  id: string;
  /** When the body mark is not visible (row unmounted, anchor invalid), the edit popover falls back to pointing at this position. */
  fallback: { center: number; top: number; bottom: number };
}

/** The composer annotation list's pencil / "add comment": asks the timeline to open the edit popover at the numbered spot in the body. */
export function dispatchConversationSelectionEdit(
  detail: ConversationSelectionEditEventDetail,
): void {
  window.dispatchEvent(new CustomEvent(EDIT_EVENT, { detail }));
}

export function subscribeConversationSelectionEdit(
  listener: (detail: ConversationSelectionEditEventDetail) => void,
): () => void {
  const handle = (event: Event) => {
    if (event instanceof CustomEvent)
      listener(event.detail as ConversationSelectionEditEventDetail);
  };
  window.addEventListener(EDIT_EVENT, handle);
  return () => window.removeEventListener(EDIT_EVENT, handle);
}

let hoveredAnnotationId: string | null = null;
const hoverListeners = new Set<(id: string | null) => void>();

/** The list row and the body bubble highlight each other: a hover on either side writes the same id. */
export function setHoveredConversationAnnotation(id: string | null): void {
  if (hoveredAnnotationId === id) return;
  hoveredAnnotationId = id;
  for (const listener of hoverListeners) listener(id);
}

export function subscribeHoveredConversationAnnotation(
  listener: (id: string | null) => void,
): () => void {
  hoverListeners.add(listener);
  listener(hoveredAnnotationId);
  return () => {
    hoverListeners.delete(listener);
  };
}
