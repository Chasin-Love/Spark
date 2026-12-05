import { useCallback, useEffect, useLayoutEffect, useRef, useState, type RefObject } from "react";
import { createPortal, flushSync } from "react-dom";
import { cn } from "@/components/lib/utils.js";
import { Tooltip, TooltipContent, TooltipTrigger } from "@/components/ui/tooltip.js";
import { useSparkIntl } from "@/i18n/IntlProvider.js";
import type { ConversationSelectionTextAnchor } from "@/lib/conversationSelectionReference.js";
import {
  AnnotationNumber,
  type AnnotationNumberVariant,
} from "@/selection-comment/AnnotationNumber.js";
import {
  CODE_BLOCK_HOST_SELECTOR,
  getSelectionLineRects,
  resolveSelectionTextAnchor,
} from "@/selection-comment/textAnchor.js";

export interface AnnotationMarkItem {
  id: string;
  number: number;
  variant: AnnotationNumberVariant;
  rowId: number;
  anchor: ConversationSelectionTextAnchor;
  text: string;
  /** The comment of an already sent annotation at the time; shown when hovering the gray number. */
  comment?: string;
}

interface MarkLayout {
  id: string;
  number: number;
  variant: AnnotationNumberVariant;
  text: string;
  comment?: string;
  lines: { left: number; top: number; width: number; height: number }[];
}

/** The timeline message layer (relative, scrolls with content); marks attached here need no position recalculation on scroll events. */
const MESSAGE_LAYER_SELECTOR = '[data-v4-timeline-message-layer="true"]';
const OVERLAY_ATTRIBUTE = "data-conversation-annotation-marks";

function sameLayouts(a: readonly MarkLayout[], b: readonly MarkLayout[]): boolean {
  return JSON.stringify(a) === JSON.stringify(b);
}

/**
 * Annotation marks in the body: selection underline + a number bubble at the end.
 *
 * The Markdown render tree is not changed: the marks are an absolutely positioned overlay on the message layer, with coordinates computed from the Range restored from the text anchor.
 * This way streaming output, virtual scroll unmount/remount and theme switches need no change to the row components; when a row is not mounted or the text does not match, nothing is drawn.
 * The overlay as a whole is pointer-events: none, and only the part of the badge that sticks out above the text line is interactive, so selecting text in the body still works.
 */
export function ConversationAnnotationMarks({
  rootRef,
  items,
  hoveredId,
  onHover,
  onActivate,
}: {
  rootRef: RefObject<HTMLElement | null>;
  items: readonly AnnotationMarkItem[];
  hoveredId: string | null;
  onHover: (id: string | null) => void;
  /** Click a number bubble: open the edit popover; rect is the bubble's position in the viewport. */
  onActivate: (id: string, rect: DOMRect) => void;
}) {
  const { intl } = useSparkIntl();
  const [host, setHost] = useState<HTMLElement | null>(null);
  const [layouts, setLayouts] = useState<readonly MarkLayout[]>([]);
  const itemsRef = useRef(items);
  itemsRef.current = items;
  const frameRef = useRef<number | null>(null);

  const measure = useCallback(() => {
    frameRef.current = null;
    const root = rootRef.current;
    const nextHost = root?.querySelector<HTMLElement>(MESSAGE_LAYER_SELECTOR) ?? null;
    setHost((current) => (current === nextHost ? current : nextHost));
    if (!root || !nextHost) {
      setLayouts((current) => (current.length === 0 ? current : []));
      return;
    }
    const hostRect = nextHost.getBoundingClientRect();
    const next: MarkLayout[] = [];
    for (const item of itemsRef.current) {
      const row = root.querySelector<HTMLElement>(`[data-row-id="${item.rowId}"]`);
      const range = row ? resolveSelectionTextAnchor(row, item.anchor, item.text) : null;
      const lines = range ? getSelectionLineRects(range) : [];
      if (lines.length === 0) continue;
      next.push({
        id: item.id,
        number: item.number,
        variant: item.variant,
        text: item.text,
        ...(item.comment ? { comment: item.comment } : {}),
        lines: lines.map((line) => ({
          left: line.left - hostRect.left,
          top: line.top - hostRect.top,
          width: line.right - line.left,
          height: line.bottom - line.top,
        })),
      });
    }
    setLayouts((current) => (sameLayouts(current, next) ? current : next));
  }, [rootRef]);

  const schedule = useCallback(() => {
    if (frameRef.current !== null) return;
    // Cause: rAF only called setState, and React commits only in a later task, so this frame still drew the old position,
    // and the body had already reflowed while the underline lagged a beat (most obvious when switching back to a conversation or when virtual rows remount). rAF runs before paint,
    // and flushSync puts the new position and the body on screen in the same frame.
    frameRef.current = requestAnimationFrame(() => flushSync(measure));
  }, [measure]);

  useLayoutEffect(() => {
    measure();
  }, [items, measure]);

  const active = items.length > 0;
  useEffect(() => {
    const root = rootRef.current;
    if (!active || !root) return;
    // Streaming deltas, virtual row mount/shift and table expansion all change text positions; merge them into one recalculation on the next frame.
    // The overlay's own updates are also inside the root subtree and must be filtered out, otherwise they would trigger themselves in an infinite loop.
    // Cause: the horizontal scroll container of a code block is inside a Shadow DOM, so scroll events do not propagate outside, and no
    // mutation is produced either. The underline of a code line is clipped by its scrolled position, and without recalculation after horizontal scrolling it would stay at the old position.
    // Here listeners are attached directly on each code block's shadow root; code blocks mount and unmount with virtual rows, so after every DOM change
    // sync once: newly mounted ones get a listener, and ones that have left the timeline have the listener removed and are dropped from the set, otherwise when scrolling back and forth in a long conversation
    // the set would keep holding unmounted code blocks.
    const codeRoots = new Set<ShadowRoot>();
    const watchCodeBlocks = () => {
      for (const shadow of codeRoots) {
        if (root.contains(shadow.host)) continue;
        shadow.removeEventListener("scroll", schedule, { capture: true });
        codeRoots.delete(shadow);
      }
      for (const host of root.querySelectorAll(CODE_BLOCK_HOST_SELECTOR)) {
        const shadow = host.shadowRoot;
        if (!shadow || codeRoots.has(shadow)) continue;
        codeRoots.add(shadow);
        shadow.addEventListener("scroll", schedule, { capture: true, passive: true });
      }
    };
    watchCodeBlocks();
    const mutations = new MutationObserver((records) => {
      if (records.some((record) => record.type === "childList")) watchCodeBlocks();
      if (
        records.some(
          (record) =>
            !(
              record.target instanceof Element ? record.target : record.target.parentElement
            )?.closest(`[${OVERLAY_ATTRIBUTE}]`),
        )
      ) {
        schedule();
      }
    });
    mutations.observe(root, {
      childList: true,
      subtree: true,
      characterData: true,
      attributes: true,
      attributeFilter: ["style", "class", "open", "data-state"],
    });
    const resize = typeof ResizeObserver === "undefined" ? null : new ResizeObserver(schedule);
    resize?.observe(root);
    const layer = root.querySelector(MESSAGE_LAYER_SELECTOR);
    if (layer) resize?.observe(layer);
    window.addEventListener("resize", schedule);
    return () => {
      mutations.disconnect();
      resize?.disconnect();
      for (const shadow of codeRoots) {
        shadow.removeEventListener("scroll", schedule, { capture: true });
      }
      codeRoots.clear();
      window.removeEventListener("resize", schedule);
      if (frameRef.current !== null) cancelAnimationFrame(frameRef.current);
      frameRef.current = null;
    };
  }, [active, rootRef, schedule]);

  if (!host || layouts.length === 0) return null;
  return createPortal(
    <div
      {...{ [OVERLAY_ATTRIBUTE]: "true" }}
      aria-hidden="false"
      className="pointer-events-none absolute inset-0 select-none"
    >
      {layouts.map((layout) => {
        const sent = layout.variant === "sent-comment" || layout.variant === "sent-quote";
        const pending = layout.variant === "pending";
        const solid = layout.variant === "comment" || layout.variant === "sent-comment";
        const highlighted = hoveredId === layout.id && !sent;
        const last = layout.lines[layout.lines.length - 1];
        if (!last) return null;
        // The badge is an 18px bubble with the bottom-left corner pointed, attached to the upper right of the end of the selection: its bottom edge reaches only about 4px into the text line,
        // and the rest sits in the gap between lines and the lower edge of the previous line. Too small and the number is hard to read, too low and it covers the following text.
        const numberStyle = { left: last.left + last.width - 3, top: last.top - 14 };
        const numberClassName = "absolute flex rounded-full rounded-bl-sm";
        const numberHitClassName = "pointer-events-auto absolute inset-x-0 top-0 h-3.5";
        return (
          <div key={layout.id} data-annotation-mark={layout.id}>
            {layout.lines.map((line, index) => (
              <div
                key={index}
                className={cn(
                  "absolute",
                  // When adding, the input box taking focus collapses the browser selection; the same-color background keeps the highlight of "which passage is being annotated".
                  (pending || highlighted) && "rounded-[2px] bg-icon-blue/15",
                )}
                style={{ left: line.left, top: line.top, width: line.width, height: line.height }}
              >
                <div
                  className={cn(
                    "absolute inset-x-0 bottom-0 border-b-[1.5px]",
                    solid ? "border-solid" : "border-dotted",
                    sent ? "border-foreground-subtlest" : "border-icon-blue",
                  )}
                />
              </div>
            ))}
            {/* The badge itself does not receive the mouse; only the part exposed above the text line (14px) can be hovered or clicked.
                Cause of the problem: the badge's bottom edge reaches about 4px into the text line, and when the whole badge was interactive it blocked the top edge of the few characters under it,
                so pressing the mouse there to select text would land on the badge. Sent marks stay in the body, so the effect is more obvious. */}
            <span className={numberClassName} style={numberStyle}>
              <AnnotationNumber
                value={layout.number}
                variant={layout.variant}
                highlighted={highlighted}
                size="mark"
              />
              {pending ? null : sent ? (
                // Sent marks stay in the body for easy review; hovering the number shows the original text and comment sent at that time.
                <Tooltip>
                  <TooltipTrigger asChild>
                    <span
                      data-annotation-sent-mark={layout.number}
                      className={cn(numberHitClassName, "cursor-default")}
                    />
                  </TooltipTrigger>
                  <TooltipContent
                    side="top"
                    sideOffset={4}
                    data-annotation-sent-detail="true"
                    className="max-w-sm flex-col items-start gap-1"
                  >
                    <span className="text-foreground-subtle">
                      {intl.formatMessage({ id: "chat.selections.sentTitle" })}
                    </span>
                    <span className="line-clamp-3 border-l-2 border-border pl-2 text-foreground-subtle">
                      {layout.text}
                    </span>
                    {layout.comment ? <span className="line-clamp-6">{layout.comment}</span> : null}
                  </TooltipContent>
                </Tooltip>
              ) : (
                <button
                  type="button"
                  data-annotation-mark-id={layout.id}
                  data-annotation-mark-number={layout.number}
                  aria-label={String(layout.number)}
                  className={cn(
                    numberHitClassName,
                    "rounded-full outline-none focus-visible:ring-2 focus-visible:ring-input-border-focused",
                  )}
                  onPointerDown={(event) => event.preventDefault()}
                  onMouseEnter={() => onHover(layout.id)}
                  onMouseLeave={() => onHover(null)}
                  onClick={(event) =>
                    onActivate(layout.id, event.currentTarget.getBoundingClientRect())
                  }
                />
              )}
            </span>
          </div>
        );
      })}
    </div>,
    host,
  );
}
