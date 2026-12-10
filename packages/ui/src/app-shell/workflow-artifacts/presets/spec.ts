/**
 * The spec type mirror + lenient parsing for preset artifacts (chart / table / metrics / board).
 *
 * `artifact` here is the **user-facing** one:
 * the dashboard a script declares via `artifact.chart(id, spec)` and the `report(item, id)` stream feeds; not the engine-internal
 * `RunSettlement.artifact`, the "top-level return value".
 *
 * **Why parse again on the UI side.** The spec's authoritative validation is in the engine (zod; an illegal shape fails the run outright),
 * what lands in the journal is canonical JSON, and by the time it reaches the renderer through the v4 projection its type has degraded to `unknown`.
 * What the renderer receives may be: a legal spec written by a new CLI, a spec with missing fields written by an old CLI, or a truncated/tampered row.
 * The renderer must not throw on these and blow up the whole side pane - so this layer makes only **structural** judgments:
 * renderable means returning the normalized spec; not renderable means returning `undefined` (the caller degrades to a "cannot render" card).
 *
 * Lenient = extra keys ignored as-is, broken optional fields dropped, and only a missing required field makes it unrenderable.
 */

/** Reads one value from a report entry: a dot path inside the entry ("timing.after"). */
export type ArtifactField = {
  field: string;
  label?: string;
  unit?: string;
};

export type ArtifactChartType = "line" | "bar" | "scatter";
export type ArtifactChartScale = "linear" | "log";

const CHART_TYPES: readonly ArtifactChartType[] = ["line", "bar", "scatter"];
const CHART_SCALES: readonly ArtifactChartScale[] = ["linear", "log"];

/** The display fields shared by all preset specs (the facade's `ArtifactOptions`). */
type ArtifactPresetOptions = {
  title?: string;
  description?: string;
};

export type ChartSpec = ArtifactPresetOptions & {
  /** Default "line". */
  type?: ArtifactChartType;
  x: ArtifactField;
  /** Multiple = multiple series. */
  y: ArtifactField | ArtifactField[];
  /** The y axis, default "linear". */
  scale?: ArtifactChartScale;
  /** Drawn as one horizontal reference line, taken from the first entry **carrying that field**. */
  baseline?: ArtifactField;
};

export type TableSpec = ArtifactPresetOptions & {
  columns: ArtifactField[];
  /** The row identity field; later entries with the same key replace that row. Absent = append only. */
  key?: string;
};

export type MetricsSpec = ArtifactPresetOptions & {
  /** Each tile shows the value in the **last entry carrying that field**. */
  metrics: ArtifactField[];
};

export type BoardSpec = ArtifactPresetOptions & {
  /** The card identity field; later entries with the same key move / update that card. */
  key: string;
  /** The field for which column a card sits in. */
  status: string;
  /** The column order. Entries whose status is not in the list land in the trailing "other" column. */
  columns: string[];
  /** The card title field (defaults to key) and the extra fields shown on the card. */
  cardTitle?: string;
  detail?: ArtifactField[];
};

export type ArtifactPresetKind = "chart" | "table" | "metrics" | "board";
export type ArtifactPresetSpec = ChartSpec | TableSpec | MetricsSpec | BoardSpec;

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

/** A non-empty string; every field path / column name in the spec must be one. */
function readNonEmptyString(value: unknown): string | undefined {
  return typeof value === "string" && value.trim().length > 0 ? value : undefined;
}

/**
 * An `ArtifactField`. It may be just a string ("latencyMs") - script authors write it that way;
 * the facade type forbids it but the journal may hold the old shape, so this catches it in passing.
 */
function parseField(value: unknown): ArtifactField | undefined {
  const shorthand = readNonEmptyString(value);
  if (shorthand) {
    return { field: shorthand };
  }
  if (!isRecord(value)) {
    return undefined;
  }
  const field = readNonEmptyString(value.field);
  if (!field) {
    return undefined;
  }
  const label = readNonEmptyString(value.label);
  const unit = readNonEmptyString(value.unit);
  return { field, ...(label ? { label } : {}), ...(unit ? { unit } : {}) };
}

/** A group of fields. Bad entries are dropped individually (lenient); only all-empty counts as unrenderable. */
function parseFieldList(value: unknown): ArtifactField[] | undefined {
  if (!Array.isArray(value)) {
    return undefined;
  }
  const fields = value
    .map(parseField)
    .filter((field): field is ArtifactField => field !== undefined);
  return fields.length > 0 ? fields : undefined;
}

function parseOptions(spec: Record<string, unknown>): ArtifactPresetOptions {
  const title = readNonEmptyString(spec.title);
  const description = readNonEmptyString(spec.description);
  return { ...(title ? { title } : {}), ...(description ? { description } : {}) };
}

function parseChartSpec(spec: Record<string, unknown>): ChartSpec | undefined {
  const x = parseField(spec.x);
  if (!x) {
    return undefined;
  }
  // y, whether single or an array, is normalized to an array: downstream (apply / renderers) recognizes only one shape,
  // and one fewer `Array.isArray` branch is one fewer chance of "a single-series chart not rendering".
  const single = Array.isArray(spec.y) ? undefined : parseField(spec.y);
  const y = Array.isArray(spec.y) ? parseFieldList(spec.y) : single ? [single] : undefined;
  if (!y) {
    return undefined;
  }
  const type = CHART_TYPES.find((candidate) => candidate === spec.type) ?? "line";
  const scale = CHART_SCALES.find((candidate) => candidate === spec.scale) ?? "linear";
  const baseline = parseField(spec.baseline);
  return {
    ...parseOptions(spec),
    type,
    x,
    y,
    scale,
    ...(baseline ? { baseline } : {}),
  };
}

function parseTableSpec(spec: Record<string, unknown>): TableSpec | undefined {
  const columns = parseFieldList(spec.columns);
  if (!columns) {
    return undefined;
  }
  const key = readNonEmptyString(spec.key);
  return { ...parseOptions(spec), columns, ...(key ? { key } : {}) };
}

function parseMetricsSpec(spec: Record<string, unknown>): MetricsSpec | undefined {
  const metrics = parseFieldList(spec.metrics);
  if (!metrics) {
    return undefined;
  }
  return { ...parseOptions(spec), metrics };
}

function parseBoardSpec(spec: Record<string, unknown>): BoardSpec | undefined {
  const key = readNonEmptyString(spec.key);
  const status = readNonEmptyString(spec.status);
  if (!key || !status) {
    return undefined;
  }
  if (!Array.isArray(spec.columns)) {
    return undefined;
  }
  const columns = spec.columns
    .map(readNonEmptyString)
    .filter((column): column is string => column !== undefined);
  if (columns.length === 0) {
    return undefined;
  }
  const cardTitle = readNonEmptyString(spec.cardTitle);
  const detail = parseFieldList(spec.detail);
  return {
    ...parseOptions(spec),
    key,
    status,
    columns,
    ...(cardTitle ? { cardTitle } : {}),
    ...(detail ? { detail } : {}),
  };
}

/**
 * Parses the wire's `unknown` spec into a renderable shape; `undefined` = cannot render.
 *
 * The normalized parts (so downstream needs no further fallback): `chart.y` is always an array, `chart.type` / `chart.scale`
 * always have values, and empty / whitespace-only strings always count as absent.
 */
export function parseArtifactPresetSpec(
  kind: ArtifactPresetKind,
  spec: unknown,
): ArtifactPresetSpec | undefined {
  if (!isRecord(spec)) {
    return undefined;
  }
  switch (kind) {
    case "chart":
      return parseChartSpec(spec);
    case "table":
      return parseTableSpec(spec);
    case "metrics":
      return parseMetricsSpec(spec);
    case "board":
      return parseBoardSpec(spec);
    default:
      return undefined;
  }
}

/** The read of `chart.y` after normalization; a parsed spec is guaranteed to be an array, and this only narrows the type. */
export function chartSeriesFields(spec: ChartSpec): ArtifactField[] {
  return Array.isArray(spec.y) ? spec.y : [spec.y];
}

/** The field's name in the UI: an explicit `label` wins, otherwise the dot path itself. */
export function artifactFieldLabel(field: ArtifactField): string {
  return field.label ?? field.field;
}

/**
 * All field paths one dashboard reads (deduplicated, in spec order): the dashboard fetch asks the CLI for only these fields,
 * not whole items (docs/execution-engine.md "Reading the journal"). Every path `applyArtifactItems` reads
 * must be listed here - miss one, and that column / series stays empty forever. When the spec cannot be drawn, return `undefined`
 * (the caller falls back to fetching whole items, and the render layer shows "cannot render").
 */
export function artifactPresetFieldPaths(
  kind: ArtifactPresetKind,
  rawSpec: unknown,
): string[] | undefined {
  const spec = parseArtifactPresetSpec(kind, rawSpec);
  if (spec === undefined) return undefined;
  const paths: string[] = [];
  const add = (path: string | undefined): void => {
    if (path !== undefined && !paths.includes(path)) paths.push(path);
  };
  switch (kind) {
    case "chart": {
      const chart = spec as ChartSpec;
      add(chart.x.field);
      for (const field of chartSeriesFields(chart)) add(field.field);
      add(chart.baseline?.field);
      break;
    }
    case "table": {
      const table = spec as TableSpec;
      add(table.key);
      for (const column of table.columns) add(column.field);
      break;
    }
    case "metrics":
      for (const metric of (spec as MetricsSpec).metrics) add(metric.field);
      break;
    case "board": {
      const board = spec as BoardSpec;
      add(board.key);
      add(board.status);
      add(board.cardTitle);
      for (const field of board.detail ?? []) add(field.field);
      break;
    }
  }
  return paths;
}
