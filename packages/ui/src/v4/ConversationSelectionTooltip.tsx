import { SelectionActionMenu } from "@/v4/SelectionActionMenu.js";
import {
  ConversationAnnotationMarks,
  SelectionCommentEditor,
  annotationVariant,
  deleteConversationAnnotationWithUndo,
  describeSelectionTextAnchor,
  readSelectionText,
  selectionCodeSignature,
  useConversationAnnotationScope,
  type AnnotationMarkItem,
} from "@/selection-comment/index.js";
import { useTextSelection } from "@/hooks/useTextSelection.js";
import {
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
  type ReactNode,
  type RefObject,
} from "react";
import type { ConversationRow } from "@spark/shared/zcode-protocol-v4";
import { useSparkIntl } from "@/i18n/IntlProvider.js";
import {
  createConversationSelectionReference,
  setHoveredConversationAnnotation,
  subscribeConversationSelectionEdit,
  subscribeHoveredConversationAnnotation,
  updateConversationSelectionCommentInScope,
  type ConversationSelectionAppendResult,
  type ConversationSelectionContentType,
  type ConversationSelectionReference,
} from "@/lib/conversationSelectionReference.js";
import {
  guardConversationSelectionCandidate,
  hasExcludedConversationSelectionEndpoint,
} from "@/lib/conversationSelectionGuard.js";

interface TooltipState {
  center: number;
  bottom: number;
  top: number;
  reference?: ConversationSelectionReference;
  error?: "single";
}

const SELECTABLE_SELECTOR = "[data-conversation-selectable]";

interface AnchorPoint {
  center: number;
  top: number;
  bottom: number;
}

type CommentDraft =
  | { mode: "add"; anchor: AnchorPoint; reference: ConversationSelectionReference }
  | { mode: "edit"; anchor: AnchorPoint; id: string; showQuote: boolean };

function pointOfRect(rect: DOMRect): AnchorPoint {
  return { center: rect.left + rect.width / 2, top: rect.top, bottom: rect.bottom };
}

function contentTypeForRow(row: ConversationRow): ConversationSelectionContentType | null {
  if (row.kind === "userInput") return "user";
  if (row.kind === "assistantText") return "assistant";
  if (row.kind === "reasoning") return "reasoning";
  if (row.kind === "toolCall") return "tool";
  return null;
}

const SUBAGENT_TOOL_NAMES = new Set(["Agent", "Task", "subagent"]);

/** An Agent tool row shows the sub-agent's output; the quote carries the agent type so the model can tell the source. */
function subagentTypeForRow(
  row: ConversationRow,
  rows: readonly ConversationRow[],
): string | undefined {
  if (row.kind !== "toolCall" || !SUBAGENT_TOOL_NAMES.has(row.toolName)) return undefined;
  const subagent = rows.find(
    (candidate) =>
      candidate.kind === "subagent" &&
      candidate.turnId === row.turnId &&
      candidate.parentToolCallId === row.toolCallId,
  );
  if (subagent?.kind === "subagent" && subagent.subagentType) return subagent.subagentType;
  const input = row.input as { subagent_type?: unknown } | undefined;
  return typeof input?.subagent_type === "string" && input.subagent_type
    ? input.subagent_type
    : undefined;
}

function closestRowElement(node: Node | null): HTMLElement | null {
  const element = node instanceof Element ? node : node?.parentElement;
  return element?.closest<HTMLElement>("[data-row-id]") ?? null;
}

export function ConversationSelectionTooltip({
  rootRef,
  rows,
  sourceSessionId,
  enabled,
  sideActionDisabled,
  commentEnabled = false,
  annotationWorkspaceKey,
  onAddToCurrentTask,
  onAskInSideChat,
}: {
  rootRef: RefObject<HTMLDivElement | null>;
  rows: readonly ConversationRow[];
  sourceSessionId: string;
  enabled: boolean;
  sideActionDisabled?: boolean;
  /** "Comment" is offered only when the current session's CLI declares conversationQuoteComment; an old CLI would strip the comment. */
  commentEnabled?: boolean;
  /** The workspaceKey of the main composer's quote scope; when provided, the body draws comment markers and the number can be clicked to edit. */
  annotationWorkspaceKey?: string;
  onAddToCurrentTask: (
    reference: ConversationSelectionReference,
  ) => ConversationSelectionAppendResult | undefined;
  /** When not provided, "Ask in side conversation" is not shown: the side conversation's own timeline cannot open another side conversation. */
  onAskInSideChat?: (reference: ConversationSelectionReference) => void;
}) {
  const { intl } = useSparkIntl();
  const selectionTextCacheRef = useRef<{
    rawText: string;
    codeSignature: string;
    startContainer: Node;
    startOffset: number;
    endContainer: Node;
    endOffset: number;
    text: string;
  } | null>(null);
  const rowsRef = useRef(rows);
  rowsRef.current = rows;
  const inspectSelection = useCallback((): TooltipState | null => {
    if (!enabled) return null;
    const root = rootRef.current;
    const selection = window.getSelection();
    if (!root || !selection || selection.isCollapsed || selection.rangeCount !== 1) {
      return null;
    }
    const range = selection.getRangeAt(0);
    const startRow = closestRowElement(range.startContainer);
    const endRow = closestRowElement(range.endContainer);
    if (!startRow || !endRow) return null;
    const startElement =
      range.startContainer instanceof Element
        ? range.startContainer
        : range.startContainer.parentElement;
    const endElement =
      range.endContainer instanceof Element ? range.endContainer : range.endContainer.parentElement;
    // When ordinary Markdown is selected across table cells, Range.cloneContents() also clones the
    // select-none table toolbar buttons sandwiched in DOM order; judging by that would misjudge legitimate body text as a control selection. The control gate looks only at
    // the two Selection endpoints; crossing rows / selectable regions is still rejected by the independent guard below.
    const excluded = hasExcludedConversationSelectionEndpoint(startElement, endElement);
    const startContent = startElement?.closest(SELECTABLE_SELECTOR);
    const endContent = endElement?.closest(SELECTABLE_SELECTOR);
    const rowId = Number(startRow.dataset.rowId);
    const row = rowsRef.current.find((candidate) => candidate.rowId === rowId);
    const contentType = row ? contentTypeForRow(row) : null;
    // While an answer is outputting, the selection is re-checked on every scroll. If the selection is unchanged, reuse the source text computed last time, and do not re-
    // traverse nodes and read styles on every frame; go by the endpoints and the selection text given by the browser, and recompute if any one changes.
    // The body of a crossed code block is in the Shadow DOM and is not reflected in the selection text and endpoints, so a separate digest is kept.
    const rawText = selection.toString();
    const codeSignature = selectionCodeSignature(range);
    const cached = selectionTextCacheRef.current;
    const text =
      cached &&
      cached.rawText === rawText &&
      cached.codeSignature === codeSignature &&
      cached.startContainer === range.startContainer &&
      cached.startOffset === range.startOffset &&
      cached.endContainer === range.endContainer &&
      cached.endOffset === range.endOffset
        ? cached.text
        : readSelectionText(selection, range).trim();
    selectionTextCacheRef.current = {
      rawText,
      codeSignature,
      startContainer: range.startContainer,
      startOffset: range.startOffset,
      endContainer: range.endContainer,
      endOffset: range.endOffset,
      text,
    };
    const rect = range.getBoundingClientRect();
    const guardResult = guardConversationSelectionCandidate({
      enabled,
      sameRow: startRow === endRow,
      insideTimeline: root.contains(startRow),
      excluded,
      sameSelectableRegion: Boolean(
        startContent && startContent === endContent && startRow.contains(startContent),
      ),
      supportedContent: contentType !== null,
      text,
      hasLayout: rect.width > 0 || rect.height > 0,
    });
    if (guardResult === "ineligible" || !contentType) return null;
    // When the selection as a whole scrolls out of the timeline's visible range, show no overlay (otherwise it would be clamped to the window edge, pointing at unseen text);
    // the selection still exists, and after scrolling back the next scroll re-checks and shows it.
    const viewport = root.getBoundingClientRect();
    if (rect.bottom <= viewport.top || rect.top >= viewport.bottom) return null;
    const position = {
      center: rect.left + rect.width / 2,
      top: rect.top,
      bottom: rect.bottom,
    };
    if (guardResult === "single-limit") {
      return { ...position, error: "single" };
    }
    const agent = row ? subagentTypeForRow(row, rowsRef.current) : undefined;
    // Record the selection's offset in the source row, so the body can draw the comment marker at the same place; when the same sentence appears several times, the position is not drawn wrong.
    const anchor = describeSelectionTextAnchor(range, startRow);
    return {
      ...position,
      reference: createConversationSelectionReference({
        sourceSessionId,
        sourceRowId: rowId,
        contentType,
        text,
        ...(agent ? { agent } : {}),
        ...(anchor ? { anchor } : {}),
      }),
    };
  }, [enabled, rootRef, sourceSessionId]);
  const { state, close } = useTextSelection({
    rootRef,
    enabled,
    inspect: inspectSelection,
    scopeKey: sourceSessionId,
    // Cause of the problem: the overlay used to listen to all timeline scrolls and close directly. While an answer outputs, the timeline auto-follows to the bottom,
    // every increment dispatches a scroll (even when scrollTop is unchanged), and the overlay was closed about 100ms after appearing,
    // leaving the user no time to click "Comment". Changed to reposition by the current selection after scrolling; while the selection exists, the overlay stays.
    repositionOnScroll: true,
  });

  const [commentDraft, setCommentDraft] = useState<CommentDraft | null>(null);
  const [commentLimit, setCommentLimit] = useState<string | null>(null);
  // On session switch, entering a blocked state, share mode, or losing comment capability, unsaved input must not be routed to the new scope.
  useEffect(() => {
    setCommentDraft(null);
    setCommentLimit(null);
  }, [enabled, sourceSessionId, commentEnabled]);

  const scopeKey = annotationWorkspaceKey ?? "";
  const { references, sent } = useConversationAnnotationScope(sourceSessionId, scopeKey);
  const annotationsVisible = Boolean(annotationWorkspaceKey);
  const [hoveredId, setHoveredId] = useState<string | null>(null);
  useEffect(() => subscribeHoveredConversationAnnotation(setHoveredId), []);

  // Number = position in the composer list (each comment counts once, numbered with or without a remark), matching the chip list one to one.
  const markItems = useMemo((): AnnotationMarkItem[] => {
    if (!annotationsVisible) return [];
    const markKey = (item: Pick<AnnotationMarkItem, "rowId" | "anchor">) =>
      `${item.rowId}:${item.anchor.regionIndex}:${item.anchor.start}`;
    // Sent marker: when the same source text is commented and sent several times, keep only the latest one, to avoid two bubbles stacked in the same place;
    // the numbers are re-ordered by the kept order, used only to tell the order between gray markers.
    const latestSent = new Map<string, AnnotationMarkItem>();
    for (const reference of sent) {
      if (reference.contentType === "markdown" || !reference.anchor) continue;
      if (reference.sourceSessionId !== sourceSessionId) continue;
      const item: AnnotationMarkItem = {
        id: `sent:${reference.id}`,
        number: 0,
        variant: annotationVariant(reference.comment, true),
        rowId: reference.sourceRowId,
        anchor: reference.anchor,
        text: reference.text,
        ...(reference.comment ? { comment: reference.comment } : {}),
      };
      latestSent.delete(markKey(item));
      latestSent.set(markKey(item), item);
    }
    const dedupedSent = [...latestSent.values()].map((item, index) => ({
      ...item,
      number: index + 1,
    }));
    const current: AnnotationMarkItem[] = [];
    references.forEach((reference, index) => {
      if (reference.contentType === "markdown" || !reference.anchor) return;
      if (reference.sourceSessionId !== sourceSessionId) return;
      current.push({
        id: reference.id,
        number: index + 1,
        variant: annotationVariant(reference.comment),
        rowId: reference.sourceRowId,
        anchor: reference.anchor,
        text: reference.text,
      });
    });
    if (commentDraft?.mode === "add") {
      const reference = commentDraft.reference;
      if (reference.contentType !== "markdown" && reference.anchor) {
        current.push({
          id: "__pending__",
          number: references.length + 1,
          variant: "pending",
          rowId: reference.sourceRowId,
          anchor: reference.anchor,
          text: reference.text,
        });
      }
    }
    // The current comment covers the sent marker at the same place: when the same passage is commented again, only the current one is shown.
    const currentKeys = new Set(current.map(markKey));
    return [...dedupedSent.filter((item) => !currentKeys.has(markKey(item))), ...current];
  }, [annotationsVisible, commentDraft, references, sent, sourceSessionId]);

  const openEditor = useCallback(
    (id: string, anchor: AnchorPoint, showQuote = false) => {
      if (!commentEnabled) return;
      setCommentLimit(null);
      setCommentDraft({ mode: "edit", id, anchor, showQuote });
      window.getSelection()?.removeAllRanges();
    },
    [commentEnabled],
  );

  // Clicking the pencil / "Add comment" in the composer comment list: scroll to the body number and open the edit overlay; when the number is not visible, point to the list row.
  useEffect(() => {
    // Do not gate on enabled (focused / not blocked): the pencil in the composer does not know whether the timeline is focused, and the gate would make clicking the pencil do nothing.
    // When the same session is split-screen, both timelines listen; the first responder sets handled, to avoid popping up two overlays.
    if (!annotationWorkspaceKey || !commentEnabled) return;
    return subscribeConversationSelectionEdit((detail) => {
      if (
        detail.handled ||
        detail.sessionId !== sourceSessionId ||
        detail.workspaceKey !== annotationWorkspaceKey
      ) {
        return;
      }
      detail.handled = true;
      const mark = rootRef.current?.querySelector<HTMLElement>(
        `[data-annotation-mark-id="${CSS.escape(detail.id)}"]`,
      );
      if (mark) {
        mark.scrollIntoView({ block: "center", behavior: "instant" });
        openEditor(detail.id, pointOfRect(mark.getBoundingClientRect()));
      } else {
        // Only when the underline of this comment is not visible in the body (the source row is not mounted) does the card carry the source text.
        openEditor(detail.id, detail.fallback, true);
      }
    });
  }, [annotationWorkspaceKey, commentEnabled, openEditor, rootRef, sourceSessionId]);

  // The input card follows the marker in the body.
  // Cause of the problem: the card is fixed-positioned, and its position is recorded at the moment "Comment" is clicked and never updated. While an answer outputs, the timeline
  // follows the scroll, the commented text moves up, but the card stays in place, with its arrow pointing at other content.
  // After the timeline scrolls or the container size changes, update the card anchor by the marker's current position; when the marker is not on the page, keep the original position.
  const draftMarkSelector =
    commentDraft?.mode === "add"
      ? '[data-annotation-mark="__pending__"] > div'
      : commentDraft?.mode === "edit"
        ? `[data-annotation-mark-id="${CSS.escape(commentDraft.id)}"]`
        : null;
  useEffect(() => {
    const root = rootRef.current;
    if (!root || !draftMarkSelector) return;
    let frame = 0;
    const sync = () => {
      cancelAnimationFrame(frame);
      frame = requestAnimationFrame(() => {
        const rects = Array.from(root.querySelectorAll(draftMarkSelector), (element) =>
          element.getBoundingClientRect(),
        );
        if (rects.length === 0) return;
        const left = Math.min(...rects.map((rect) => rect.left));
        const right = Math.max(...rects.map((rect) => rect.right));
        const anchor: AnchorPoint = {
          center: (left + right) / 2,
          top: Math.min(...rects.map((rect) => rect.top)),
          bottom: Math.max(...rects.map((rect) => rect.bottom)),
        };
        setCommentDraft((current) =>
          current &&
          (Math.abs(current.anchor.center - anchor.center) > 0.5 ||
            Math.abs(current.anchor.top - anchor.top) > 0.5 ||
            Math.abs(current.anchor.bottom - anchor.bottom) > 0.5)
            ? { ...current, anchor }
            : current,
        );
      });
    };
    root.addEventListener("scroll", sync, { passive: true, capture: true });
    const resize = typeof ResizeObserver === "undefined" ? null : new ResizeObserver(sync);
    resize?.observe(root);
    return () => {
      cancelAnimationFrame(frame);
      root.removeEventListener("scroll", sync, true);
      resize?.disconnect();
    };
  }, [draftMarkSelector, rootRef]);

  const closeDraft = () => {
    setCommentDraft(null);
    setCommentLimit(null);
  };
  const editing =
    commentDraft?.mode === "edit"
      ? references.find((reference) => reference.id === commentDraft.id)
      : undefined;
  // When the comment being edited is deleted elsewhere (list trash can, send clearing), close the overlay, so a save is not written to a non-existent entry.
  useEffect(() => {
    if (commentDraft?.mode === "edit" && !editing) setCommentDraft(null);
  }, [commentDraft, editing]);

  const marks = annotationsVisible ? (
    <ConversationAnnotationMarks
      rootRef={rootRef}
      items={markItems}
      hoveredId={hoveredId}
      onHover={setHoveredConversationAnnotation}
      onActivate={(id, rect) => openEditor(id, pointOfRect(rect))}
    />
  ) : null;

  let overlay: ReactNode = null;
  if (commentDraft?.mode === "add") {
    overlay = (
      <SelectionCommentEditor
        mode="add"
        number={references.length + 1}
        center={commentDraft.anchor.center}
        top={commentDraft.anchor.top}
        bottom={commentDraft.anchor.bottom}
        error={commentLimit}
        onCancel={closeDraft}
        onSave={(comment) => {
          const result = onAddToCurrentTask(
            comment ? { ...commentDraft.reference, comment } : commentDraft.reference,
          );
          if (result && !result.ok) {
            // When the comment count or total length is full, an append is rejected atomically; keep the overlay and input, so the user can delete an old comment before saving.
            setCommentLimit(intl.formatMessage({ id: `chat.selections.limit.${result.reason}` }));
            return false;
          }
          closeDraft();
          window.getSelection()?.removeAllRanges();
          return true;
        }}
      />
    );
  } else if (commentDraft?.mode === "edit" && editing && annotationWorkspaceKey) {
    overlay = (
      <SelectionCommentEditor
        key={editing.id}
        mode="edit"
        number={references.indexOf(editing) + 1}
        numberVariant={annotationVariant(editing.comment)}
        center={commentDraft.anchor.center}
        top={commentDraft.anchor.top}
        bottom={commentDraft.anchor.bottom}
        quote={commentDraft.showQuote ? editing.text : undefined}
        initialComment={editing.comment ?? ""}
        onCancel={closeDraft}
        onDelete={() => {
          closeDraft();
          deleteConversationAnnotationWithUndo({
            sessionId: sourceSessionId,
            workspaceKey: annotationWorkspaceKey,
            id: editing.id,
            formatMessage: (id) => intl.formatMessage({ id }),
          });
        }}
        onSave={(comment) => {
          updateConversationSelectionCommentInScope(
            sourceSessionId,
            annotationWorkspaceKey,
            editing.id,
            comment,
          );
          closeDraft();
          return true;
        }}
      />
    );
  } else if (state) {
    overlay = (
      <SelectionActionMenu
        center={state.center}
        top={state.top}
        bottom={state.bottom}
        singleLimit={Boolean(state.error)}
        sideActionDisabled={sideActionDisabled}
        sideDisabledTitle={intl.formatMessage({ id: "chat.selections.sideBlocked" })}
        onAddToCurrentTask={() => {
          if (state.reference) onAddToCurrentTask(state.reference);
          close();
        }}
        onAskInSideChat={
          onAskInSideChat
            ? () => {
                if (state.reference) onAskInSideChat(state.reference);
                close();
              }
            : undefined
        }
        onComment={
          commentEnabled
            ? () => {
                const reference = state.reference;
                if (reference) {
                  setCommentLimit(null);
                  setCommentDraft({ mode: "add", anchor: state, reference });
                }
                close();
              }
            : undefined
        }
      />
    );
  }
  return (
    <>
      {marks}
      {overlay}
    </>
  );
}
