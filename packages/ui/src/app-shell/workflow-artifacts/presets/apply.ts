/**
 * `applyArtifactItems` - folds a series of `report(item, artifactId)` entries into a preset dashboard's view model.
 *
 * A pure function, no React: the dashboard itself **stores no data**; every point / row / card of it is a journal entry
 * with `kind = "report"` and a matching `artifact_id`. Replaying the same batch of entries twice must yield the same picture, so no
 * time, randomness or external state is allowed here; the folding rules are all decided by the spec.
 *
 * Entries only ever **append** (the journal is append-only), so all four foldings can complete in a single pass in arrival order.
 */

import { readWorkflowArtifactField } from "@spark/shared/forge-protocol-v4";
import {
  artifactFieldLabel,
  chartSeriesFields,
  type ArtifactChartScale,
  type ArtifactChartType,
  type ArtifactField,
  type ArtifactPresetKind,
  type ArtifactPresetSpec,
  type BoardSpec,
  type ChartSpec,
  type MetricsSpec,
  type TableSpec,
} from "@/app-shell/workflow-artifacts/presets/spec.js";

/**
 * One arriving entry. `sequence` is the globally incrementing event number within the run - it is both the React key
 * (the new-point reveal animation uses it to tell "this point is new") and the cursor for incremental fetching; `siteId x ordinal`
 * is the identity on the journal (the same key idiom as the Results area), used for row/card identity when there is no spec key.
 */
export type ArtifactItem = {
  sequence: number;
  siteId: string;
  ordinal: number;
  /** The whole item (old CLIs, or fetches without named fields). */
  item?: unknown;
  /**
   * When only fields are fetched: the spec-named paths -> values (the CLI extracts them in SQLite, overlong values already truncated). Paths that do not resolve
   * are not in the table. When present, the folding reads only this, not `item`.
   */
  fields?: Record<string, unknown>;
};

export type ChartSeriesModel = {
  /** recharts' dataKey; uses the ordinal instead of the field path, because a "." in a dotted path is read by recharts as nesting. */
  key: string;
  field: string;
  label: string;
  unit?: string;
  /** The palette slot (see seriesColorVar). */
  colorIndex: number;
};

export type ChartPointModel = Record<string, number | string | null> & {
  /** The stable React key: only new points play the reveal animation, old points do not replay. */
  sequence: number;
  /** The position on the x axis. For non-numeric x, it is the arrival ordinal. */
  x: number;
  /** The text shown on the x axis tick. */
  xLabel: string;
};

export type ChartModel = {
  kind: "chart";
  type: ArtifactChartType;
  scale: ArtifactChartScale;
  series: ChartSeriesModel[];
  points: ChartPointModel[];
  x: { label: string; unit?: string; numeric: boolean };
  /** Reference line: taken from the first entry carrying that field. Non-positive reference lines are likewise dropped on a log axis. */
  baseline?: { value: number; label: string; unit?: string };
  /** The domain used by the memo comparison; absent when there are no points. */
  domain?: { xMin: number; xMax: number; yMin: number; yMax: number };
};

type TableColumnModel = { field: string; label: string; unit?: string };
type TableRowModel = { id: string; sequence: number; cells: string[] };
type TableModel = {
  kind: "table";
  columns: TableColumnModel[];
  rows: TableRowModel[];
};

export type MetricTileModel = {
  field: string;
  label: string;
  unit?: string;
  /** The value in the last entry carrying that field; absent if it has never appeared. */
  value?: string;
  raw?: unknown;
  /** Which entry this value comes from - the animation key when the tile refreshes. */
  sequence?: number;
};
type MetricsModel = { kind: "metrics"; metrics: MetricTileModel[] };

export type BoardCardModel = {
  id: string;
  sequence: number;
  title: string;
  status: string;
  details: { label: string; value: string; unit?: string }[];
};
export type BoardColumnModel = {
  id: string;
  /** The "other" column has no spec-given name; the renderer fills the label with labels.otherColumn. */
  other: boolean;
  cards: BoardCardModel[];
};
type BoardModel = {
  kind: "board";
  columns: BoardColumnModel[];
  cardCount: number;
};

type ArtifactPresetModel = ChartModel | TableModel | MetricsModel | BoardModel;

/** The column id for entries landing in the trailing "other" column; if the spec's columns really contain a same-named column, it merges with it - acceptable. */
const BOARD_OTHER_COLUMN_ID = "__other__";

/**
 * Dot-path reading: "timing.after", "rounds.0.ms". The rule is a protocol-level contract
 * (`readWorkflowArtifactField`): when the CLI fetches only fields, it reads values in SQLite by the same rules; the two sides must match verbatim.
 */
export function readArtifactField(item: unknown, path: string): unknown {
  return readWorkflowArtifactField(item, path);
}

/**
 * Reads a field from one arriving entry: a fields-only entry looks up the table (the CLI already extracted by the same rule; unresolvable paths are not in the table),
 * while a whole-item entry (old CLI) reads by path on the spot. All four foldings read entries through this one gate.
 */
function readEntryField(entry: ArtifactItem, path: string): unknown {
  if (entry.fields !== undefined) {
    return Object.hasOwn(entry.fields, path) ? entry.fields[path] : undefined;
  }
  return readArtifactField(entry.item, path);
}

/**
 * "Does this entry carry this field?" Both `undefined` and `null` count as not carrying it:
 * if metrics' "last entry carrying that field" counted an explicit null, one clearing would nail the tile to an empty value.
 */
function hasValue(value: unknown): boolean {
  return value !== undefined && value !== null;
}

/** Numeric coercion: real numbers used directly; numeric strings also accepted (values a script scrapes out of command output are often strings). */
function toFiniteNumber(value: unknown): number | undefined {
  if (typeof value === "number") {
    return Number.isFinite(value) ? value : undefined;
  }
  if (typeof value === "string" && value.trim().length > 0) {
    const parsed = Number(value);
    return Number.isFinite(parsed) ? parsed : undefined;
  }
  return undefined;
}

/** The display text for a cell / card detail. Objects go through compact JSON - far more useful than "[object Object]". */
export function formatArtifactValue(value: unknown): string {
  if (value === undefined || value === null) {
    return "";
  }
  if (typeof value === "string") {
    return value;
  }
  if (typeof value === "number" || typeof value === "boolean" || typeof value === "bigint") {
    return String(value);
  }
  try {
    return JSON.stringify(value) ?? "";
  } catch {
    // Circular references and the like: better to show a placeholder line than let the whole table throw.
    return String(value);
  }
}

function seriesKey(index: number): string {
  return `y${index}`;
}

function applyChart(spec: ChartSpec, items: readonly ArtifactItem[]): ChartModel {
  const fields = chartSeriesFields(spec);
  const series: ChartSeriesModel[] = fields.map((field, index) => ({
    key: seriesKey(index),
    field: field.field,
    label: artifactFieldLabel(field),
    ...(field.unit ? { unit: field.unit } : {}),
    colorIndex: index,
  }));

  type Raw = { sequence: number; x: unknown; values: (number | undefined)[] };
  const raws: Raw[] = [];
  let baseline: ChartModel["baseline"];

  for (const entry of items) {
    const rawX = readEntryField(entry, spec.x.field);
    if (!hasValue(rawX)) {
      // An entry with no x has nowhere to go on the chart; skip it silently (it stays visible in the Results area).
      continue;
    }
    const values = fields.map((field) => {
      const value = toFiniteNumber(readEntryField(entry, field.field));
      if (value === undefined) {
        return undefined;
      }
      // A non-positive number has no position on a log axis - drop that one dimension of the point, not the whole series or the whole chart.
      return spec.scale === "log" && value <= 0 ? undefined : value;
    });
    raws.push({ sequence: entry.sequence, x: rawX, values });

    if (spec.baseline && !baseline) {
      const raw = readEntryField(entry, spec.baseline.field);
      const value = toFiniteNumber(raw);
      if (value !== undefined && !(spec.scale === "log" && value <= 0)) {
        baseline = {
          value,
          label: artifactFieldLabel(spec.baseline),
          ...(spec.baseline.unit ? { unit: spec.baseline.unit } : {}),
        };
      }
    }
  }

  // Only numeric x gets sorted. One non-numeric value mixed in degrades the whole axis to "arrival order" - a half-sorted x axis is more deceptive than an unsorted one.
  const numericX = raws.length > 0 && raws.every((raw) => toFiniteNumber(raw.x) !== undefined);
  const ordered = numericX
    ? [...raws].sort((left, right) => {
        const delta = toFiniteNumber(left.x)! - toFiniteNumber(right.x)!;
        // Equal x falls back to arrival order, guaranteeing the same batch of entries folds to the same order every time.
        return delta !== 0 ? delta : left.sequence - right.sequence;
      })
    : raws;

  const points: ChartPointModel[] = ordered.map((raw, index) => {
    const x = numericX ? toFiniteNumber(raw.x)! : index;
    const point: ChartPointModel = {
      sequence: raw.sequence,
      x,
      xLabel: formatArtifactValue(raw.x),
    };
    raw.values.forEach((value, seriesIndex) => {
      point[seriesKey(seriesIndex)] = value ?? null;
    });
    return point;
  });

  const yValues = ordered.flatMap((raw) =>
    raw.values.filter((value): value is number => value !== undefined),
  );
  const domain =
    points.length > 0 && yValues.length > 0
      ? {
          xMin: Math.min(...points.map((point) => point.x)),
          xMax: Math.max(...points.map((point) => point.x)),
          yMin: Math.min(...yValues),
          yMax: Math.max(...yValues),
        }
      : undefined;

  return {
    kind: "chart",
    type: spec.type ?? "line",
    scale: spec.scale ?? "linear",
    series,
    points,
    x: {
      label: artifactFieldLabel(spec.x),
      ...(spec.x.unit ? { unit: spec.x.unit } : {}),
      numeric: numericX,
    },
    ...(baseline ? { baseline } : {}),
    ...(domain ? { domain } : {}),
  };
}

function applyTable(spec: TableSpec, items: readonly ArtifactItem[]): TableModel {
  const columns: TableColumnModel[] = spec.columns.map((column) => ({
    field: column.field,
    label: artifactFieldLabel(column),
    ...(column.unit ? { unit: column.unit } : {}),
  }));

  // key present = upsert: a later entry replaces the whole row, but **the row keeps its first-seen position** -
  // a table whose order jumps around is unreadable at runtime.
  const byId = new Map<string, TableRowModel>();
  for (const entry of items) {
    const keyValue = spec.key ? readEntryField(entry, spec.key) : undefined;
    // With key absent (or a key declared but this entry lacks it), the journal identity is the fallback: `siteId@ordinal` is unique per entry,
    // so upsert naturally degenerates to append - no need to write a separate path for each mode.
    const id = hasValue(keyValue)
      ? formatArtifactValue(keyValue)
      : `${entry.siteId}@${entry.ordinal}`;
    byId.set(id, {
      id,
      sequence: entry.sequence,
      cells: columns.map((column) => formatArtifactValue(readEntryField(entry, column.field))),
    });
  }

  return { kind: "table", columns, rows: [...byId.values()] };
}

function applyMetrics(spec: MetricsSpec, items: readonly ArtifactItem[]): MetricsModel {
  const metrics: MetricTileModel[] = spec.metrics.map((metric) => ({
    field: metric.field,
    label: artifactFieldLabel(metric),
    ...(metric.unit ? { unit: metric.unit } : {}),
  }));

  // Each tile finds its own "last entry carrying that field" - not "the last entry".
  // A heartbeat entry that only reports stage must not blank out the previous round's p99.
  for (const entry of items) {
    metrics.forEach((tile, index) => {
      const raw = readEntryField(entry, tile.field);
      if (!hasValue(raw)) {
        return;
      }
      metrics[index] = {
        ...tile,
        value: formatArtifactValue(raw),
        raw,
        sequence: entry.sequence,
      };
    });
  }

  return { kind: "metrics", metrics };
}

function applyBoard(spec: BoardSpec, items: readonly ArtifactItem[]): BoardModel {
  const detail: ArtifactField[] = spec.detail ?? [];
  // The Map's insertion order = the order cards first appeared; a status-changed card keeps this order within its new column too.
  const byId = new Map<string, BoardCardModel>();

  for (const entry of items) {
    const keyValue = readEntryField(entry, spec.key);
    if (!hasValue(keyValue)) {
      // An entry without identity has nowhere to go on the board (the board's whole semantics is "upsert by key").
      continue;
    }
    const id = formatArtifactValue(keyValue);
    const status = formatArtifactValue(readEntryField(entry, spec.status));
    const titleRaw = spec.cardTitle ? readEntryField(entry, spec.cardTitle) : undefined;
    byId.set(id, {
      id,
      sequence: entry.sequence,
      title: hasValue(titleRaw) ? formatArtifactValue(titleRaw) : id,
      status,
      details: detail.map((field) => ({
        label: artifactFieldLabel(field),
        value: formatArtifactValue(readEntryField(entry, field.field)),
        ...(field.unit ? { unit: field.unit } : {}),
      })),
    });
  }

  const columns: BoardColumnModel[] = spec.columns.map((column) => ({
    id: column,
    other: false,
    cards: [],
  }));
  const listed = new Map(columns.map((column) => [column.id, column]));
  const other: BoardColumnModel = { id: BOARD_OTHER_COLUMN_ID, other: true, cards: [] };

  for (const card of byId.values()) {
    (listed.get(card.status) ?? other).cards.push(card);
  }

  return {
    kind: "board",
    // "Other" is always last and appears only when it truly holds cards - an empty column would crowd the already narrow side pane further.
    columns: other.cards.length > 0 ? [...columns, other] : columns,
    cardCount: byId.size,
  };
}

export function applyArtifactItems(
  kind: "chart",
  spec: ChartSpec,
  items: readonly ArtifactItem[],
): ChartModel;
export function applyArtifactItems(
  kind: "table",
  spec: TableSpec,
  items: readonly ArtifactItem[],
): TableModel;
export function applyArtifactItems(
  kind: "metrics",
  spec: MetricsSpec,
  items: readonly ArtifactItem[],
): MetricsModel;
export function applyArtifactItems(
  kind: "board",
  spec: BoardSpec,
  items: readonly ArtifactItem[],
): BoardModel;
export function applyArtifactItems(
  kind: ArtifactPresetKind,
  spec: ArtifactPresetSpec,
  items: readonly ArtifactItem[],
): ArtifactPresetModel;
export function applyArtifactItems(
  kind: ArtifactPresetKind,
  spec: ArtifactPresetSpec,
  items: readonly ArtifactItem[],
): ArtifactPresetModel {
  switch (kind) {
    case "chart":
      return applyChart(spec as ChartSpec, items);
    case "table":
      return applyTable(spec as TableSpec, items);
    case "metrics":
      return applyMetrics(spec as MetricsSpec, items);
    case "board":
      return applyBoard(spec as BoardSpec, items);
  }
}
