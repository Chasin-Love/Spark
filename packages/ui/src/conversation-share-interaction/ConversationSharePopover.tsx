import type { ConversationSharePopoverProps } from "@/conversation-share-interaction/contract.js";
import { useMemo } from "react";
import { Popover, PopoverAnchor, PopoverContent } from "@/components/ui/popover.js";
import { useSparkIntl } from "@/i18n/IntlProvider.js";

/** Settings are still provided by SessionPane, and the anchor reuses the workspace top bar entry, avoiding passing a second copy of share state across layers. */
export function ConversationSharePopover({
  sessionId,
  open,
  publishing,
  selecting,
  onClose,
  onCancelSelection,
  children,
}: ConversationSharePopoverProps) {
  const { intl } = useSparkIntl();
  const anchor = useMemo(
    () => ({
      current: {
        getBoundingClientRect: () =>
          [...document.querySelectorAll<HTMLElement>("[data-share-session]")]
            .find((element) => element.dataset.shareSession === sessionId)
            ?.getBoundingClientRect() ?? new DOMRect(),
      },
    }),
    [sessionId],
  );
  return (
    <Popover
      open={open}
      onOpenChange={(value) => {
        if (!value && !publishing && !selecting) onClose();
      }}
    >
      <PopoverAnchor virtualRef={anchor} />
      <PopoverContent
        align="end"
        side="bottom"
        collisionPadding={8}
        data-testid="conversation-share-popover"
        data-conversation-share-keep-open="settings"
        aria-label={intl.formatMessage({ id: "conversationShare.trigger" })}
        className="w-[22.5rem] max-w-[calc(100vw-1rem)] max-h-(--radix-popover-content-available-height) gap-0 p-0 [&>section]:min-h-0"
        style={
          selecting
            ? { maxHeight: "min(45dvh, var(--radix-popover-content-available-height))" }
            : undefined
        }
        onOpenAutoFocus={(event) => {
          event.preventDefault();
          // On first open keep a neutral focus, so a title select-all highlight does not steal attention from the share scope.
          if (event.target instanceof HTMLElement) event.target.focus();
        }}
        onCloseAutoFocus={(event) => event.preventDefault()}
        onEscapeKeyDown={(event) => {
          event.preventDefault();
          if (publishing) return;
          if (selecting) onCancelSelection();
          else onClose();
        }}
        onFocusOutside={(event) => event.preventDefault()}
        onPointerDownOutside={(event) => {
          const target = event.target;
          const inside =
            target instanceof Element &&
            target.closest(
              '[data-share-session], [data-conversation-share-left-navigation], [data-conversation-share-keep-open], [data-slot="popover-content"], [data-slot="select-content"]',
            );
          if (publishing || inside) {
            event.preventDefault();
            return;
          }
          if (selecting) {
            // The same click also produces focusOutside; it must end only the scope transaction and must not go on to close the settings.
            event.preventDefault();
            onCancelSelection();
          }
        }}
      >
        {children}
      </PopoverContent>
    </Popover>
  );
}
