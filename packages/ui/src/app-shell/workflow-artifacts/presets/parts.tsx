/**
 * The small parts shared by the four preset renderers: the labels contract, the empty state, field labels, and the reveal animation's class names.
 *
 * These components **never touch i18n**: the run side pane and the `workflow-artifact` tab each hold intl
 * and pass the already-translated copy in via `labels`. The reason is the renderers must be reusable by the side pane, the tab and (eventually) the hub details page,
 * and the caller decides what things are called in which context; a component looking up message ids itself would weld these three places shut.
 */

import type { ReactNode } from "react";
import { cn } from "@/components/lib/utils.js";

/** The three translated strings the caller must provide (all other copy comes from the author-written label / title in the spec). */
export type PresetLabels = {
  /** The name of the column in the board that takes "statuses not listed in columns". */
  otherColumn: string;
  /** The hint shown when not a single entry has arrived yet. */
  empty: string;
  /** "N entries" - table row count, board card count. */
  itemsCount: (count: number) => string;
};

/**
 * The reveal animation for new elements. Stable React key + played only once **on mount**, so old points do not replay as new ones arrive;
 * under `motion-reduce` the whole thing is turned off.
 */
export const REVEAL_ANIMATION_CLASS =
  "animate-in fade-in duration-300 ease-out motion-reduce:animate-none";

/** The placeholder when there is no data at all. Kept to the lowest possible presence: a dashboard is expected to start out empty at runtime anyway. */
export function PresetEmpty({ label, compact }: { label: string; compact?: boolean }) {
  return (
    <div
      className={cn(
        "flex items-center justify-center rounded-lg border border-dashed border-border text-foreground-subtlest",
        compact ? "px-2 py-3 text-ui-xs" : "px-4 py-8 text-ui-sm",
      )}
      data-testid="artifact-preset-empty"
    >
      {label}
    </div>
  );
}

/** The uniform format of field name + unit: the unit follows the label in parentheses, not repeated on every value (dataviz convention). */
export function fieldHeading(label: string, unit?: string): string {
  return unit ? `${label} (${unit})` : label;
}

/**
 * The full-size form's title bar: the spec's title / description are written by the author in the user's language and presented verbatim here.
 * When all three are absent the whole block is **absent** (its outer margin disappears along with it) - so the margin is carried here, not by the caller wrapping a div.
 */
export function PresetHeading({
  title,
  description,
  trailing,
  className,
}: {
  title?: string;
  description?: string;
  trailing?: ReactNode;
  className?: string;
}) {
  if (!title && !description && !trailing) {
    return null;
  }
  return (
    <div className={cn("flex items-start justify-between gap-3", className)}>
      <div className="min-w-0">
        {title ? (
          <div className="truncate text-ui-base font-medium text-foreground">{title}</div>
        ) : null}
        {description ? (
          <div className="mt-0.5 text-ui-sm text-foreground-subtle">{description}</div>
        ) : null}
      </div>
      {trailing ? <div className="shrink-0">{trailing}</div> : null}
    </div>
  );
}
