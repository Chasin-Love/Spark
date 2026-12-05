/**
 * The **entry** of the `chart` preset renderer: lazy loading + local fault isolation; this module never touches recharts itself.
 *
 * Why it must be lazy: recharts triggers decimal.js-light's LN10 check during module initialization, which in an Electron
 * Linux container blocks the entire renderer from starting (the fix recorded in `AppUsagePanel.tsx`; the spec's
 * "preset renderer" row also makes `lazy()` a hard requirement). So:
 * - the drawing body lives in `ArtifactChartView.tsx`, reachable only via `lazy()`'s dynamic import;
 * - this file's and `index.ts`'s static dependencies contain no recharts, so importing them never packs the chart into the first paint.
 *
 * A caller can also bypass this layer, doing its own `lazy(() => import(".../ArtifactChartView.js"))` and taking over
 * Suspense / the error boundary - this file is only the default packaging of that wiring.
 */

import { lazy, Suspense } from "react";
import type { ArtifactItem } from "@/app-shell/workflow-artifacts/presets/apply.js";
import type { PresetLabels } from "@/app-shell/workflow-artifacts/presets/parts.js";
import type { ChartSpec } from "@/app-shell/workflow-artifacts/presets/spec.js";
import { cn } from "@/components/lib/utils.js";
import { ScopedErrorBoundary } from "@/ErrorBoundary.js";

const ArtifactChartView = lazy(
  () => import("@/app-shell/workflow-artifacts/presets/ArtifactChartView.js"),
);

/** The loading placeholder: only a placeholder, no words - a "loading" line would just flash once within a 200ms lazy load. */
function ChartSkeleton({ compact }: { compact: boolean }) {
  return (
    <div
      aria-hidden="true"
      className={cn(
        "w-full animate-pulse rounded-lg bg-surface motion-reduce:animate-none",
        compact ? "h-14" : "h-56",
      )}
      data-testid="artifact-chart-skeleton"
    />
  );
}

export function ArtifactChart({
  spec,
  items,
  compact = false,
  labels,
  className,
}: {
  spec: ChartSpec;
  items: readonly ArtifactItem[];
  compact?: boolean;
  labels: PresetLabels;
  className?: string;
}) {
  return (
    // If the chart crashes, only this block collapses; the rest of the run side pane works as usual - the artifact area is a delivery surface and must not be a single point of failure.
    <ScopedErrorBoundary
      resetKeys={[spec, compact]}
      scope="workflow-artifact-chart"
      variant={compact ? "compact" : "inline"}
    >
      <Suspense fallback={<ChartSkeleton compact={compact} />}>
        <ArtifactChartView
          className={className}
          compact={compact}
          items={items}
          labels={labels}
          spec={spec}
        />
      </Suspense>
    </ScopedErrorBoundary>
  );
}
