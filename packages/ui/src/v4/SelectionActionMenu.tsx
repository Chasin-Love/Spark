import { useLayoutEffect, useRef, type RefObject } from "react";
import { createPortal } from "react-dom";
import { MessageSquareTextIcon } from "lucide-react";
import { cn } from "@/components/lib/utils.js";
import { useSparkIntl } from "@/i18n/IntlProvider.js";

export interface SelectionAnchoredPlacement {
  /** Whether the overlay lands above or below the anchor; the arrow is drawn on the edge near the anchor. */
  side: "above" | "below";
  /** The distance from the anchor center to the overlay's left edge, already clamped inside the overlay. */
  arrowLeft: number;
}

/** Unified positioning of the selection overlay: preferably centered above the selection, flipped below if it does not fit, and clamped inside the viewport. */
export function useSelectionAnchoredPosition(
  ref: RefObject<HTMLElement | null>,
  anchor: { center: number; top: number; bottom: number },
  layoutKey: unknown,
  onPlaced?: (placement: SelectionAnchoredPlacement) => void,
  gap = 8,
) {
  const { center, top, bottom } = anchor;
  const placedRef = useRef(onPlaced);
  placedRef.current = onPlaced;
  useLayoutEffect(() => {
    const menu = ref.current;
    if (!menu) return;
    const position = () => {
      const rect = menu.getBoundingClientRect();
      const left = Math.max(
        12,
        Math.min(window.innerWidth - rect.width - 12, center - rect.width / 2),
      );
      menu.style.left = `${left}px`;
      const above = top - rect.height - gap >= 12;
      const preferredTop = above ? top - rect.height - gap : bottom + gap;
      menu.style.top = `${Math.max(12, Math.min(window.innerHeight - rect.height - 12, preferredTop))}px`;
      placedRef.current?.({
        side: above ? "above" : "below",
        arrowLeft: Math.max(14, Math.min(rect.width - 14, center - left)),
      });
    };
    position();
    const observer = typeof ResizeObserver === "undefined" ? null : new ResizeObserver(position);
    observer?.observe(menu);
    return () => observer?.disconnect();
  }, [ref, center, top, bottom, layoutKey, gap]);
}

// Cause of the problem: Markdown once copied a fixed-width vertical menu, which gradually diverged from the conversation flow.
// Both places pass only the selection position and actions, sharing the display and size measurement, to avoid style differences appearing again.
export function SelectionActionMenu({
  center,
  top,
  bottom,
  singleLimit,
  sideActionDisabled,
  sideDisabledTitle,
  onAddToCurrentTask,
  onAskInSideChat,
  onComment,
}: {
  center: number;
  top: number;
  bottom: number;
  singleLimit?: boolean;
  sideActionDisabled?: boolean;
  sideDisabledTitle?: string;
  onAddToCurrentTask: () => void;
  /** When not provided, "Ask in side conversation" and the divider before it are not shown (the side conversation's own selection has only one action left). */
  onAskInSideChat?: () => void;
  /**
   * When provided, show "Comment" and replace "Add to current task": the comment's remark is optional, and leaving it blank equals the original add-the-source-text.
   * Markdown preview and old CLIs that do not support comments do not provide it, and keep showing "Add to current task".
   */
  onComment?: () => void;
}) {
  const { intl, locale } = useSparkIntl();
  const ref = useRef<HTMLDivElement>(null);
  useSelectionAnchoredPosition(ref, { center, top, bottom }, `${String(singleLimit)}:${locale}`);
  return createPortal(
    <div
      ref={ref}
      data-conversation-selection-tooltip="true"
      style={{
        width: "max-content",
        maxWidth: Math.min(576, window.innerWidth - 24),
        left: 12,
        top: 12,
      }}
      className="fixed z-50 flex overflow-hidden rounded-lg border border-popover-border bg-menu text-ui-sm text-foreground shadow-md"
      onPointerDown={(event) => event.preventDefault()}
      onMouseDown={(event) => event.preventDefault()}
    >
      {singleLimit ? (
        <div className="px-2.5 py-1.5 text-[var(--color-warning)]">
          {intl.formatMessage({ id: "chat.selections.limit.single" })}
        </div>
      ) : (
        <>
          {onComment ? (
            <button
              type="button"
              data-conversation-selection-action="comment"
              className="flex min-w-0 items-center gap-1 px-2.5 py-1.5 hover:bg-menu-hover"
              onClick={onComment}
            >
              <MessageSquareTextIcon className="size-3.5 shrink-0 text-foreground-subtle" />
              {intl.formatMessage({ id: "chat.selections.comment" })}
            </button>
          ) : (
            <button
              type="button"
              data-conversation-selection-action="add-to-task"
              className="min-w-0 px-2.5 py-1.5 hover:bg-menu-hover"
              onClick={onAddToCurrentTask}
            >
              {intl.formatMessage({ id: "chat.selections.addToTask" })}
            </button>
          )}
          {/* A selection in the auxiliary conversation is written only into the auxiliary composer and no longer opens an auxiliary conversation; when there is no second button no divider is left either. */}
          {onAskInSideChat ? (
            <>
              <div className="w-px shrink-0 bg-border" />
              <button
                type="button"
                data-conversation-selection-action="ask-in-side-chat"
                disabled={sideActionDisabled}
                title={sideActionDisabled ? sideDisabledTitle : undefined}
                className={cn(
                  "min-w-0 px-2.5 py-1.5 hover:bg-menu-hover",
                  sideActionDisabled && "cursor-not-allowed opacity-50 hover:bg-transparent",
                )}
                onClick={() => {
                  if (!sideActionDisabled) onAskInSideChat();
                }}
              >
                {intl.formatMessage({ id: "chat.selections.askInSideChat" })}
              </button>
            </>
          ) : null}
        </>
      )}
    </div>,
    document.body,
  );
}
