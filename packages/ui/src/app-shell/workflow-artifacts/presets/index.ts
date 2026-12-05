/**
 * The public face of the preset artifact renderers.
 *
 * Four renderers + two pure-function layers:
 * - `parseArtifactPresetSpec(kind, spec)` judges the wire's `unknown` spec as "renderable / not renderable";
 * - `applyArtifactItems(kind, spec, items)` folds the `report(item, id)` entry stream into a view model;
 * - `<ArtifactChart|Table|Metrics|Board>` renders it; `compact` is the small-size form in the run side pane card.
 *
 * **This barrel's static dependencies contain no recharts**: `ArtifactChart` is a `lazy()` wrapper
 * (see `ArtifactChart.tsx`), so importing this module does not drag the chart library into the first paint.
 */

export { type ArtifactItem } from "@/app-shell/workflow-artifacts/presets/apply.js";
export {
  parseArtifactPresetSpec,
  type ArtifactPresetKind,
  type BoardSpec,
  type ChartSpec,
  type MetricsSpec,
  type TableSpec,
} from "@/app-shell/workflow-artifacts/presets/spec.js";

export { type PresetLabels } from "@/app-shell/workflow-artifacts/presets/parts.js";
export { ArtifactChart } from "@/app-shell/workflow-artifacts/presets/ArtifactChart.js";
export { ArtifactTable } from "@/app-shell/workflow-artifacts/presets/ArtifactTable.js";
export { ArtifactMetrics } from "@/app-shell/workflow-artifacts/presets/ArtifactMetrics.js";
export { ArtifactBoard } from "@/app-shell/workflow-artifacts/presets/ArtifactBoard.js";
