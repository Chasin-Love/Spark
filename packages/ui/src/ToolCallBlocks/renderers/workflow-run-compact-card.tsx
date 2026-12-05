import type { KeyboardEvent, MouseEvent, ReactNode } from "react";
import { cn } from "@/components/lib/utils.js";
import {
  RUN_STATUS_DOT,
  RUN_STATUS_TEXT,
} from "@/components/workflow-graph/run-status-presentation.js";
import type { WorkflowRunCardSummary } from "@/ToolCallBlocks/shared.js";

function isInteractiveDescendant(target: EventTarget | null, card: HTMLElement): boolean {
  if (!(target instanceof Element)) return false;
  const interactive = target.closest("button, a, input, textarea, select, [role='button']");
  // The card itself carries role=button; closest would let any spot on the card match itself, and then "click the card to open details"
  // would never fire (the plan card's original bug). Here only real child controls are intercepted.
  return interactive !== null && interactive !== card;
}

/**
 * The compact clickable card for a workflow run - the "third run state" shared by the CreateWorkflow and ResumeWorkflowRun tool cards.
 *
 * The whole card is the entry (DESIGN.md semantic colors + the existing run-status wordlist): the measured discoverability failure happened
 * precisely because the entry used to be buried in the expanded card body. The two callers swap only labelText and primaryText (create uses
 * the workflow name, resume uses the runId); the status dot word and step count are both driven live by the joined summary.
 *
 * `onOpen` absent means pure display state: no role/tabIndex/hover - the host injects the
 * callback only when there truly is an openable run (the gating semantics of `ToolCallBlockRenderContext.onOpenWorkflowRun`).
 */
export function WorkflowRunCompactCard({
  ariaLabel,
  icon,
  labelText,
  primaryText,
  primaryTitle,
  workflowRun,
  statusLabel,
  stepsLabel,
  onOpen,
  showIcon,
  children,
}: {
  ariaLabel: string;
  icon: ReactNode;
  labelText: string;
  primaryText: string;
  primaryTitle?: string;
  workflowRun: WorkflowRunCardSummary;
  statusLabel: string;
  stepsLabel: string;
  onOpen: (() => void) | undefined;
  showIcon: boolean;
  /** Extra content below the card (e.g. ToolSnapshotFieldNotice), rendered with the card. */
  children?: ReactNode;
}) {
  // Whole-card click / Enter / Space - the plan-card idiom copied verbatim from switch-mode.tsx, including the reasons for the two guards:
  // the card itself carries role=button, so the check must exclude the card itself or "click the card to open details" never fires;
  // and a child control's keydown keeps bubbling to the whole card, so one keyboard operation would open the details page twice.
  const handleCardClick = (event: MouseEvent<HTMLElement>) => {
    if (!onOpen) return;
    if (!isInteractiveDescendant(event.target, event.currentTarget)) onOpen();
  };
  const handleCardKeyDown = (event: KeyboardEvent<HTMLElement>) => {
    if (!onOpen) return;
    if (event.key !== "Enter" && event.key !== " ") return;
    if (isInteractiveDescendant(event.target, event.currentTarget)) return;
    event.preventDefault();
    onOpen();
  };

  return (
    <>
      <section
        aria-label={ariaLabel}
        className={cn(
          "flex w-full min-w-0 items-center gap-2 overflow-hidden rounded-xl border border-card-border bg-card px-3 py-2.5 text-foreground shadow-xs outline-none transition-colors",
          onOpen
            ? "hover:border-border-hover focus-visible:border-input-border-focused focus-visible:ring-2 focus-visible:ring-ring/40"
            : undefined,
        )}
        data-testid="workflow-run-card"
        data-workflow-run-id={workflowRun.runId}
        data-workflow-run-status={workflowRun.status}
        onClick={handleCardClick}
        onKeyDown={handleCardKeyDown}
        role={onOpen ? "button" : undefined}
        tabIndex={onOpen ? 0 : undefined}
      >
        {showIcon ? icon : null}
        <span className="shrink-0 text-ui-base font-medium text-foreground-subtle">
          {labelText}
        </span>
        {/* The workflow name is a UI title and uses the default font, to avoid being shown in a monospace font as if it were code. */}
        <span
          className="min-w-0 flex-1 truncate text-ui-base text-foreground-subtlest"
          title={primaryTitle ?? primaryText}
        >
          {primaryText}
        </span>
        <span className="flex shrink-0 items-center gap-1.5">
          {/* The status word is always next to the dot: status is never expressed by color or animation alone. */}
          <span
            aria-hidden="true"
            className={cn("size-1.5 shrink-0 rounded-full", RUN_STATUS_DOT[workflowRun.status])}
          />
          <span className={cn("text-ui-sm", RUN_STATUS_TEXT[workflowRun.status])}>
            {statusLabel}
          </span>
        </span>
        {/* The step count is "how many of the scheduled ones have settled", not an overall percentage - a dynamic workflow has no static total. */}
        <span className="shrink-0 font-mono text-ui-xs tabular-nums text-foreground-subtlest">
          {stepsLabel}
        </span>
      </section>
      {children}
    </>
  );
}
