/**
 * The preset charts' series palette and **secondary encoding**.
 *
 * Colors directly reuse the design system's existing `--color-usage-chart-1..6` (DESIGN.md "Color Usage Rules":
 * use semantic tokens, never invent one-off color values). These tokens are defined in all four themes (light / dark / zai-light / zai-dark),
 * so charts follow the theme naturally and components need no theme branching.
 *
 * **Why each series also carries a dash style**: these 6 color slots are not pairwise distinguishable under color-vision deficiency (protan / deutan)
 * - feed them to the dataviz palette validation script and the purple<->blue and orange<->red pairs fall below the DeltaE 8 threshold in all-pairs mode.
 * The only legal way out the validation script offers for this case is "add a secondary encoding": so here each series carries a fixed
 * line style besides its color, and the legend and direct labels are always present - identity is never carried by color alone (the same spirit as DESIGN.md's "Use semantic status colors
 * together with readable text, never by color alone"). The palette itself is a repo-level asset.
 */

/** Color slot count = the maximum number of series one chart draws; excess y fields are not drawn (better to draw fewer than to recycle colors). */
export const ARTIFACT_CHART_MAX_SERIES = 6;

/** The color of the series at index (a CSS variable reference, taking effect instantly on theme switch). */
export function artifactSeriesColorVar(index: number): string {
  return `var(--color-usage-chart-${(index % ARTIFACT_CHART_MAX_SERIES) + 1})`;
}

const SERIES_DASH: readonly (string | undefined)[] = [
  undefined,
  "6 3",
  "2 3",
  "9 3 2 3",
  "1 3",
  "12 4",
];

/** The line style of the series at index; the first is solid. */
export function artifactSeriesDash(index: number): string | undefined {
  return SERIES_DASH[index % SERIES_DASH.length];
}

const SERIES_SYMBOL = ["circle", "cross", "diamond", "square", "triangle", "star"] as const;

/** The scatter plot's dot shape; like line style, it is a second identity cue beyond color. */
export function artifactSeriesSymbol(index: number): (typeof SERIES_SYMBOL)[number] {
  return SERIES_SYMBOL[index % SERIES_SYMBOL.length]!;
}
