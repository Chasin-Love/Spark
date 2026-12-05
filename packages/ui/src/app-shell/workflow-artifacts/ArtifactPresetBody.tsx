import {
  ArtifactBoard,
  ArtifactChart,
  ArtifactMetrics,
  ArtifactTable,
  parseArtifactPresetSpec,
  type ArtifactItem,
  type BoardSpec,
  type ChartSpec,
  type MetricsSpec,
  type TableSpec,
} from "@/app-shell/workflow-artifacts/presets/index.js";
import { isArtifactPresetKind } from "@/app-shell/workflow-artifacts/artifactPresentation.js";
import type { PresetLabels } from "@/app-shell/workflow-artifacts/presets/index.js";
import type { WorkflowRunArtifactView } from "@/hooks/useWorkflowRunArtifacts.js";

/**
 * The preset dashboard's body.
 *
 * ⚠ Terminology: artifact = the output a script publishes to the user via `artifact.*`, not the same-named
 * concept of "the script's top-level return value" inside the engine.
 *
 * It used to share a file with the side pane's artifact card; after the card became the artifact pill,
 * only this one dispatch remains here, shared by the side pane's small preview and the full-size tab.
 */
/**
 * Hands the spec + entries to one of the four renderers by kind. The side pane's small card (`compact`) and the full-size tab share it -
 * if each place wrote its own switch, a skew like "the small card drew a chart, the big one drew nothing" would sooner or later happen in just one place.
 */
export function ArtifactPresetBody({
  artifact,
  items,
  labels,
  compact,
  invalidLabel,
  missingLabel,
  className,
}: {
  artifact: Pick<WorkflowRunArtifactView, "kind" | "spec">;
  items: readonly ArtifactItem[];
  labels: PresetLabels;
  compact?: boolean;
  /** The fallback copy for when a spec is present but **cannot be parsed**; absent means the whole block is not rendered. */
  invalidLabel?: string;
  /** The copy for when the spec is **entirely absent**; absent means the whole block is not rendered (see the loading comment below). */
  missingLabel?: string;
  className?: string;
}) {
  if (!isArtifactPresetKind(artifact.kind)) return null;
  // "Spec absent" and "spec broken" must be said separately.
  //
  // The spec comes back only from the journal query (the live projection deliberately omits it), so **in the first frames of every panel open**
  // the spec is still undefined. Merging the two into one "cannot render" result makes every dashboard
  // flash an error message once during loading. So: absent ⇒ let the caller decide (the side pane small card passes undefined and stays quiet;
  // the full-size tab passes missingLabel only after the metadata has **finished loading**).
  if (artifact.spec === undefined) {
    return missingLabel === undefined ? null : (
      <p
        className="text-ui-sm text-foreground-subtlest"
        data-testid="workflow-run-artifact-preset-missing"
      >
        {missingLabel}
      </p>
    );
  }
  const spec = parseArtifactPresetSpec(artifact.kind, artifact.spec);
  if (spec === undefined) {
    return invalidLabel === undefined ? null : (
      <p
        className="text-ui-sm text-foreground-subtlest"
        data-testid="workflow-run-artifact-preset-invalid"
      >
        {invalidLabel}
      </p>
    );
  }
  // All four `as` casts are guaranteed by **the same kind**: `parseArtifactPresetSpec(kind, ...)` validates per kind,
  // and the shape it accepts is that kind's spec. 4b's function has no per-kind overloads (only
  // `applyArtifactItems` has them), so this narrowing can only happen at the call site.
  const shared = { compact, items, labels, className };
  switch (artifact.kind) {
    case "chart":
      return <ArtifactChart spec={spec as ChartSpec} {...shared} />;
    case "table":
      return <ArtifactTable spec={spec as TableSpec} {...shared} />;
    case "metrics":
      return <ArtifactMetrics spec={spec as MetricsSpec} {...shared} />;
    default:
      return <ArtifactBoard spec={spec as BoardSpec} {...shared} />;
  }
}
