import { type ReactNode } from "react";
import { ChevronRightIcon } from "lucide-react";
import { cn } from "@/components/lib/utils.js";

/**
 * The header bar of a collapsible section on the workflow run details page.
 *
 * The pending-questions section and the artifacts section share this one bar: their collapse semantics are identical, and writing it twice would eventually drift apart
 * in rounding, hover color or chevron angle. The prototype was the old Script section's toggle (extracted verbatim), so this bar
 * **contains no new visual vocabulary**. The Results / event log / Script sections have been removed;
 * the two remaining callers have opposite default states (questions collapsed, artifacts expanded), and that is each section's own business, not this component's.
 *
 * The header owns only "the opening and closing itself": body data fetching, gating and layout stay with each section.
 *
 * **Deliberately not memoized**: its callers are themselves memo components that re-render only when their own state or projection changes -
 * and exactly then this bar's `expanded`/`label`/`trailing` change too. Wrapping it in memo would only force `onToggle` and
 * `trailing` into `useCallback`/`useMemo` (the reactStableReferences guard would demand it),
 * in exchange for a comparison layer that never hits.
 */
export function WorkflowRunSectionToggle({
  expanded,
  label,
  onToggle,
  testId,
  title,
  trailing,
}: {
  expanded: boolean;
  /** aria-label: "expand X" / "collapse X" per current state; the title itself is carried by `title`. */
  label: string;
  onToggle: () => void;
  testId: string;
  title: string;
  /**
   * Auxiliary info on the header's right (counts, loading hints, etc.). Present when collapsed too - collapsing must not make
   * "whether this section contains anything" invisible.
   */
  trailing?: ReactNode;
}) {
  return (
    <button
      aria-expanded={expanded}
      aria-label={label}
      className="flex w-full items-center gap-1.5 px-4 py-2 text-left outline-none transition-colors hover:bg-hover focus-visible:ring-2 focus-visible:ring-ring/40"
      data-testid={testId}
      onClick={onToggle}
      type="button"
    >
      <ChevronRightIcon
        className={cn(
          "size-3.5 shrink-0 text-foreground-subtlest transition-transform",
          expanded ? "rotate-90" : undefined,
        )}
      />
      <span className="min-w-0 flex-1 truncate text-ui-xs font-medium text-foreground-subtle">
        {title}
      </span>
      {trailing}
    </button>
  );
}
