import { useBottomFollowingScroll } from "@/mentions/components/scrollMask.js";
import { useContext, useId, useState, type KeyboardEvent, type ReactNode } from "react";
import { BrainIcon, ChevronRightIcon } from "lucide-react";
import { testId, TID_TOOL_SUMMARY_TRIGGER } from "@spark/shared/test-ids";
import { cn } from "@/components/lib/utils.js";
import {
  Collapsible,
  CollapsibleContent,
  CollapsibleTrigger,
} from "@/components/ui/collapsible.js";
import { QueuedSummaryContent } from "@/ToolCallBlocks/QueuedSummaryContent.js";

import {
  SummaryIconOnlyContext,
  SummaryPreviewContext,
  SummaryGroupBoundaryContext,
} from "@/v4/conversationRowContext.js";

export interface ToolSummaryAction {
  ariaLabel: string;
  onActivate: () => void;
  testId?: string;
}

export function handleToolSummaryActionKeyDown(
  event: Pick<KeyboardEvent<HTMLDivElement>, "key" | "preventDefault">,
  onActivate: () => void,
): boolean {
  if (event.key !== "Enter" && event.key !== " ") {
    return false;
  }

  event.preventDefault();
  onActivate();
  return true;
}

interface ToolSummaryRowProps {
  action?: ToolSummaryAction;
  animateContent: boolean;
  canToggle: boolean;
  contentKey: string;
  contentRefreshVersion?: string;
  diffCount?: ReactNode;
  disableContentAnimation: boolean;
  forceOpen: boolean;
  icon: ReactNode;
  isExpanded: boolean;
  kindDetail?: ReactNode;
  kindLabel: ReactNode;
  kindLabelClassName: string;
  primaryText: ReactNode;
  prioritizePrimaryText?: boolean;
  secondaryText?: ReactNode;
  showIcon: boolean;
  sourceLabel?: ReactNode;
  statusNode?: ReactNode;
  title?: string;
  toggleAriaLabel: string;
  toolId: string;
}

function SummaryLeadingContent({
  icon,
  kindDetail,
  kindLabel,
  kindLabelClassName,
  showIcon,
  sourceLabel,
  prioritizePrimaryText,
}: Pick<
  ToolSummaryRowProps,
  | "icon"
  | "kindDetail"
  | "kindLabel"
  | "kindLabelClassName"
  | "prioritizePrimaryText"
  | "showIcon"
  | "sourceLabel"
>) {
  // A collapsed unclosed group header reuses the completed tool summary; the shimmer expresses the group still continuing, without rewriting tool state.
  const preview = useContext(SummaryPreviewContext);
  return (
    <>
      {/* The icon slot owns the hover color directly, to avoid the global SVG selector and the icon's own fixed color class overriding each other. */}
      {showIcon ? (
        <span
          data-summary-leading-icon
          className="shrink-0 text-foreground-subtle [&_svg]:text-foreground-subtle group-hover/tool-summary:text-foreground group-hover/tool-summary:[&_svg]:text-foreground"
        >
          {icon}
        </span>
      ) : null}
      {kindLabel != null && kindLabel !== false && kindLabel !== "" ? (
        <span
          className={cn(
            "tool-summary-kind-label",
            kindLabelClassName,
            preview && "animated-gradient-text animated-gradient-text-foreground",
            prioritizePrimaryText && "@max-[360px]/conversation:hidden",
          )}
        >
          {kindLabel}
        </span>
      ) : null}
      {kindDetail ? <span className="min-w-0 shrink-0">{kindDetail}</span> : null}
      {sourceLabel ? (
        <span
          className={cn(
            "shrink-0 rounded border border-border bg-background-alt px-1.5 py-0.5 text-ui-xs leading-none text-foreground-subtlest",
            prioritizePrimaryText && "@max-[360px]/conversation:hidden",
          )}
        >
          {sourceLabel}
        </span>
      ) : null}
    </>
  );
}

function SummaryContent({
  animateContent,
  contentKey,
  contentRefreshVersion,
  diffCount,
  disableContentAnimation,
  isExpanded,
  primaryText,
  prioritizePrimaryText,
  secondaryText,
  statusNode,
}: Pick<
  ToolSummaryRowProps,
  | "animateContent"
  | "contentKey"
  | "contentRefreshVersion"
  | "diffCount"
  | "disableContentAnimation"
  | "isExpanded"
  | "primaryText"
  | "prioritizePrimaryText"
  | "secondaryText"
  | "statusNode"
>) {
  const hasSummaryContent = [primaryText, secondaryText, diffCount, statusNode].some(
    (node) => node != null && node !== false && node !== "",
  );

  // The expanded state may actively clear the summary, but rendering an empty flex container would compute the title row's gap
  // twice between "category - empty container - arrow", visually forming an abnormally large blank.
  if (!hasSummaryContent) {
    return null;
  }

  // Summary fields are uniformly separated by gap - no decorative punctuation inserted, and neither tool nor user copy is rewritten.
  return (
    <div
      className={cn(
        "tool-summary-content min-w-0 flex max-w-full items-center gap-2 font-normal text-foreground-subtle",
        prioritizePrimaryText && "flex-1 overflow-hidden",
      )}
    >
      <QueuedSummaryContent
        contentKey={contentKey}
        contentRefreshVersion={contentRefreshVersion}
        primaryText={primaryText}
        secondaryText={secondaryText}
        trailingText={diffCount}
        enabled={animateContent && !isExpanded}
        disableAnimation={disableContentAnimation}
      />
      {statusNode}
    </div>
  );
}

export function ToolSummaryRow(props: ToolSummaryRowProps) {
  const preview = useContext(SummaryPreviewContext);
  const { action, canToggle, forceOpen, isExpanded, title, toggleAriaLabel, toolId } = props;
  const sharedContent = (
    <>
      <SummaryLeadingContent {...props} />
      <SummaryContent {...props} />
    </>
  );

  if (preview) {
    return (
      <div className="summary-hover-text group/tool-summary flex min-w-0 max-w-full items-center gap-2 text-ui-base">
        {sharedContent}
      </div>
    );
  }

  if (action) {
    return (
      <div
        data-testid={action.testId ?? testId(TID_TOOL_SUMMARY_TRIGGER, toolId)}
        role="button"
        tabIndex={0}
        aria-label={action.ariaLabel}
        onClick={action.onActivate}
        onKeyDown={(event) => handleToolSummaryActionKeyDown(event, action.onActivate)}
        className="summary-hover-text group/tool-summary inline-flex max-w-full cursor-pointer items-center gap-2 self-start text-left text-ui-base transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-input-border-focused"
        title={title}
      >
        {sharedContent}
      </div>
    );
  }

  if (canToggle) {
    return (
      <CollapsibleTrigger asChild>
        <div
          data-testid={testId(TID_TOOL_SUMMARY_TRIGGER, toolId)}
          role="button"
          tabIndex={0}
          aria-expanded={isExpanded}
          aria-label={toggleAriaLabel}
          onKeyDown={(event) => {
            if (event.key !== "Enter" && event.key !== " ") {
              return;
            }

            // The summary may contain file preview buttons, so a full-width button cannot wrap the whole row.
            // Keep the div trigger, with Enter/Space expand capability filled in here.
            event.preventDefault();
            event.currentTarget.click();
          }}
          className="summary-hover-text group/tool-summary inline-flex max-w-full cursor-pointer items-center gap-2 self-start text-left text-ui-base transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-input-border-focused"
          title={title}
        >
          {sharedContent}
          <ChevronRightIcon
            data-summary-chevron
            aria-hidden
            className={cn(
              "size-4 text-foreground-subtlest opacity-0 transition-transform transition-opacity duration-200 ease-out will-change-transform group-hover/tool-summary:opacity-100 shrink-0",
              isExpanded ? "rotate-90 opacity-100" : "rotate-0",
              forceOpen && "opacity-100",
            )}
          />
        </div>
      </CollapsibleTrigger>
    );
  }

  return (
    <div
      data-testid={testId(TID_TOOL_SUMMARY_TRIGGER, toolId)}
      className="summary-hover-text group/tool-summary cursor-default flex w-full items-center gap-2 text-left text-ui-base transition-colors focus-visible:outline-none"
      title={title}
    >
      {sharedContent}
    </div>
  );
}

/** A group holds only expand state; the full summary keeps coming from the original row renderer, avoiding copied tool copy and state rules. */
export function ConsecutiveSummaryGroup({
  summary,
  children,
  contentKey,
  refreshVersion,
  statistics,
  statisticsIcon,
  collapsedStatistics,
  lastRowId,
  hasActiveItem,
}: {
  summary: ReactNode;
  children: ReactNode;
  contentKey: string;
  refreshVersion: unknown;
  statistics: string;
  statisticsIcon?: ReactNode;
  collapsedStatistics?: ReactNode;
  lastRowId: number;
  hasActiveItem: boolean;
}) {
  const [open, setOpen] = useState(false);
  const contentId = useId();
  const scroll = useBottomFollowingScroll(open, children);
  const boundary = useContext(SummaryGroupBoundaryContext);
  // All tools momentarily ending does not mean the structure closed; only the whole turn's tail group may keep rolling, and a later boundary seals the previous group immediately.
  const groupRunning = boundary.taskRunning && boundary.tailRowId === lastRowId;
  return (
    <Collapsible
      open={open}
      onOpenChange={setOpen}
      className="min-w-0"
      data-consecutive-summary-group
      data-group-running={groupRunning}
    >
      {/* Block-level flex is used, to avoid the baseline gap of inline-flex raising the stats group header. */}
      <CollapsibleTrigger asChild>
        <div
          role="button"
          tabIndex={0}
          aria-expanded={open}
          aria-controls={contentId}
          data-summary-group-trigger
          aria-label={statistics}
          onKeyDown={(event) =>
            handleToolSummaryActionKeyDown(event, () => setOpen((value) => !value))
          }
          className="summary-hover-text group/tool-summary flex w-fit max-w-full min-w-0 cursor-pointer items-center gap-2 text-ui-base focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-input-border-focused"
        >
          {/* No active item is only a gap between tools; when collapsed the last summary is kept, and the stats switch only after the structure is closed. */}
          {open || !groupRunning ? (
            <>
              <span
                data-summary-group-icon
                className="flex size-4 shrink-0 items-center justify-center text-foreground-subtle group-hover/tool-summary:text-foreground [&_svg]:size-4 [&_svg]:text-current"
              >
                <SummaryPreviewContext.Provider value={true}>
                  <SummaryIconOnlyContext.Provider value={true}>
                    {statisticsIcon ?? <BrainIcon className="size-4" />}
                  </SummaryIconOnlyContext.Provider>
                </SummaryPreviewContext.Provider>
              </span>
              <span
                // The stats text may shrink but not wrap, avoiding narrow screens growing the group header's height and jostling the icon and arrow.
                className={cn(
                  "min-w-0 truncate text-foreground-subtle",
                  groupRunning &&
                    !hasActiveItem &&
                    "animated-gradient-text animated-gradient-text-foreground",
                )}
                data-summary-group-statistics
                title={statistics}
              >
                {open ? statistics : (collapsedStatistics ?? statistics)}
              </span>
            </>
          ) : (
            <div
              className="pointer-events-none flex min-w-0 items-center [&_button]:pointer-events-none"
              inert
            >
              {/* The flip component is inline-flex, and the inline baseline of a block container leaves an extra gap, causing up-and-down jitter when switching stats. */}
              <SummaryPreviewContext.Provider value={true}>
                <QueuedSummaryContent
                  contentKey={contentKey}
                  contentRefreshVersion={refreshVersion}
                  primaryText={summary}
                  enabled={groupRunning}
                />
              </SummaryPreviewContext.Provider>
            </div>
          )}
          <ChevronRightIcon
            data-summary-chevron
            aria-hidden
            className={cn(
              "size-4 shrink-0 text-foreground-subtlest opacity-0 transition-transform transition-opacity group-hover/tool-summary:opacity-100 group-focus-visible/tool-summary:opacity-100",
              open && "rotate-90",
            )}
          />
        </div>
      </CollapsibleTrigger>
      {/* Conditional unmounting would skip the collapse animation, so the lifecycle is left to the Presence of the shared Collapsible. */}
      <CollapsibleContent id={contentId}>
        <div
          ref={scroll.scrollRef}
          data-summary-group-scroll
          data-scroll-mask={scroll.maskData}
          onScroll={scroll.onScroll}
          style={scroll.maskStyle}
          // contain would truncate the scroll chain at the edges of short and long content; keep native passthrough, letting the outer layer scroll when the group has no scrollable space.
          className="mt-2 max-h-[calc(16lh+30*var(--spacing))] overflow-y-auto text-ui-base"
        >
          <div
            ref={scroll.contentRef}
            // A solid border plus 14px padding is only 23px, and child text would sit left; the guide line takes no layout, and 8px + 16px aligns exactly with the group header text.
            // In-group thinking's original guide line and indent would stack a second boundary layer; the group uniformly provides the guide line, body aligns with the title, and title-to-body spacing tightens.
            className="relative ml-2 flex flex-col gap-2 pl-4 before:absolute before:inset-y-0 before:left-0 before:border-l before:border-border [&_[data-summary-leading-icon]]:hidden [&_[data-reasoning-content]>div>div]:pt-1 [&_[data-reasoning-scroll-mask]]:ml-0 [&_[data-reasoning-scroll-mask]]:border-l-0 [&_[data-reasoning-scroll-mask]]:pl-0"
            data-conversation-work-items="group"
          >
            {children}
          </div>
        </div>
      </CollapsibleContent>
    </Collapsible>
  );
}
