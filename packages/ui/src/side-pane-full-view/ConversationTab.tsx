import { MessageCircleIcon } from "lucide-react";
import { TID_SIDE_PANE_FULL_VIEW_CONVERSATION_TAB } from "@spark/shared/test-ids";
import { cn } from "@/components/lib/utils.js";
import { TabsTrigger } from "@/components/ui/tabs.js";

/** The conversation tab pinned first in the tab bar under full view; the Radix value uses a reserved value and does not enter the panel tab registry. */
export const SIDE_PANE_FULL_VIEW_CONVERSATION_TAB_VALUE = "__side-pane-full-view-conversation__";

export function SidePaneFullViewConversationTab({
  title,
  isActive,
}: {
  title: string;
  isActive: boolean;
}) {
  return (
    <TabsTrigger value={SIDE_PANE_FULL_VIEW_CONVERSATION_TAB_VALUE} asChild>
      <div
        title={title}
        data-testid={TID_SIDE_PANE_FULL_VIEW_CONVERSATION_TAB}
        data-active={isActive ? "" : undefined}
        data-state={isActive ? "active" : "inactive"}
        className={cn(
          "group relative inline-flex shrink-0 items-center gap-1.5",
          "!h-7 max-w-60 justify-start overflow-hidden rounded-lg border px-1.5 pr-2 text-ui-base font-medium whitespace-nowrap transition-all focus-visible:border-ring focus-visible:ring-[3px] focus-visible:ring-ring/50 focus-visible:outline-1 focus-visible:outline-ring",
          "!border-transparent !bg-transparent text-foreground-subtle hover:text-foreground",
          !isActive && "hover:!bg-hover",
          "data-active:!bg-selected data-active:text-foreground",
          "cursor-default",
          // Fix reason: the tab bar is a window drag region, and panel tabs are excluded by data-side-pane-tab-id; the conversation tab missed the exclusion,
          // so a real mouse click was treated by Electron as dragging the window (a CDP synthesized click bypasses the drag region, so E2E could not detect it).
          "[app-region:no-drag]",
        )}
      >
        <MessageCircleIcon className="size-4 shrink-0" aria-hidden="true" />
        <span className="min-w-0 truncate">{title}</span>
      </div>
    </TabsTrigger>
  );
}
