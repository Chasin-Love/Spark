// ============================================================
// Dynamic Workflow Run: the merged projection of user-facing artifacts (journal rows -> the port artifacts)
// ============================================================
// dynamic-workflow-run-observation.ts hit the oxlint max-lines cap (400 lines); the whole
// artifact merge ({@link artifactsOf} and its private decoders) moved into this file. The observation face re-exports it as-is, so the four
// call sites (snapshot / getRunDetail / listArtifacts / saved-workflows hub) do not change one line.
//
// Note on terminology: here artifact is the output a script **publishes to the user** via `artifact.*` (journal
// rows with `kind = "artifact"`), not the engine-internal `RunSettlement.artifact` (the script top-level return value, called
// `output` / `result` on the port). One word, two meanings.

import type { DwfRunIntrospectionQueries } from "@spark/adapters/storage";
import type {
  DynamicWorkflowRunArtifact,
  DynamicWorkflowRunArtifactKind,
  DynamicWorkflowRunArtifactVersion,
} from "@spark/contracts";
import type { JournalStorePort } from "@spark/dynamic-workflow";

/**
 * The `artifacts` on the terminal snapshot and `getRunDetail`: **user-facing artifacts**.
 *
 * Note on terminology: here artifact is the output a script publishes to the user via `artifact.*` (journal `kind = "artifact"`
 * rows), **not** the engine-internal `RunSettlement.artifact` (the script top-level return value, called `output` /
 * `result` on the port). One word, two meanings.
 *
 * Sourcing follows the same rule as the observation face `reportsOf` - the journal is the **persistent home** of version history (the memory-only
 * `workflowRuns.artifacts` projection carries only the latest-version metadata and is empty after cold recovery), and a failed / cancelled run
 * must still hand over the artifacts it already published (a run that died at step 12 still delivered the earlier picture).
 *
 * `listArtifactRows` is not on the engine {@link JournalStorePort} (the engine never enumerates or aggregates), so it connects by
 * house-rule **capability probing**: absent means the whole field is absent, not a throw - injected test stores and implementations
 * without introspection queries must keep working.
 *
 * Merge rules:
 *   - Only `completed` rows accepted. A failed publish takes no id and no version number; counting it into version
 *     history would make "version 3" point at bytes that never existed in the UI.
 *   - Same-id rows sort ascending by `version`; the `title` / `contentType` / `sourcePath` / `spec` etc. hoisted to
 *     top level are the **latest version** values, so a reader who only cares "what is it now" need not walk versions.
 *   - `itemCount` = the number of `report` rows tagged with this id (the data volume of a preset board, also the UI refresh signal).
 *     Always 0 for content artifacts.
 *
 * When parts are missing the whole field is absent - an empty array reads like "ran but produced nothing", while absence says "this run has no concept of artifacts".
 */
export function artifactsOf(
  runId: string,
  journal: JournalStorePort,
): { artifacts?: readonly DynamicWorkflowRunArtifact[] } {
  const candidate = journal as Partial<DwfRunIntrospectionQueries>;
  if (typeof candidate.listArtifactRows !== "function") return {};
  const rows = candidate.listArtifactRows(runId);
  if (rows.length === 0) return {};

  // id -> version accumulator. Insertion order = first-appearance order, which is the `artifacts` order on the port contract.
  const byId = new Map<
    string,
    { kind: DynamicWorkflowRunArtifactKind; versions: DynamicWorkflowRunArtifactVersion[] }
  >();
  for (const row of rows) {
    if (row.status !== "completed") continue;
    const record = row.result;
    if (record === null || typeof record !== "object") continue;
    const version = artifactVersionOf(record as Record<string, unknown>);
    if (version === undefined) continue;
    const id =
      typeof row.artifactId === "string" && row.artifactId.length > 0
        ? row.artifactId
        : stringField(record as Record<string, unknown>, "id");
    const kind = artifactKindOf((record as Record<string, unknown>).kind);
    if (id === undefined || kind === undefined) continue;
    const bucket = byId.get(id);
    if (bucket === undefined) byId.set(id, { kind, versions: [version] });
    else bucket.versions.push(version);
  }
  if (byId.size === 0) return {};

  // The tag count is queried only when a **real preset board** exists: a content artifact `itemCount` is always 0. The hub shows 50 rows a page and calls this
  // function once per row; this short-circuit keeps a board-less run from even issuing that group by.
  const needsTally = [...byId.values()].some((bucket) => PRESET_ARTIFACT_KINDS.has(bucket.kind));
  const itemCounts = needsTally ? tagItemCounts(runId, journal) : undefined;
  const artifacts = [...byId].map(([id, bucket]) => {
    const versions = [...bucket.versions].sort((left, right) => left.version - right.version);
    // The latest version = the one with the largest version number. An empty bucket is impossible (at least one row at construction).
    const latest = versions[versions.length - 1]!;
    // The flag sticks by id (the engine guarantees later versions all carry it); any version carrying it counts - rows landed by an old CLI lack this key.
    const primary = versions.some((version) => version.primary === true);
    return {
      id,
      kind: bucket.kind,
      ...(latest.title === undefined ? {} : { title: latest.title }),
      ...(latest.description === undefined ? {} : { description: latest.description }),
      ...(latest.contentType === undefined ? {} : { contentType: latest.contentType }),
      ...(latest.sourcePath === undefined ? {} : { sourcePath: latest.sourcePath }),
      ...(latest.spec === undefined ? {} : { spec: latest.spec }),
      version: latest.version,
      versions,
      itemCount: itemCounts?.get(id) ?? 0,
      ...(primary ? { primary: true as const } : {}),
    } satisfies DynamicWorkflowRunArtifact;
  });
  // The deliverable leads, the rest keep first-publish order:
  // the order is fixed here once; the snapshot / GetWorkflowRun / hub / v4 queries all read from here, and no upper bound can cut into it.
  // `Array.prototype.sort` is stable since ES2019, so the relative order among non-primary entries does not move.
  artifacts.sort((left, right) => Number(right.primary === true) - Number(left.primary === true));
  return { artifacts };
}

/**
 * The per-id count of tag `report` rows (`kind = "report" AND artifact_id = ?` - the data volume of a board).
 *
 * The SQLite implementation carries `countTaggedReports` (a `group by` pushdown, not one row read); a store without it (the engine memory
 * implementation, test doubles) falls back to reading report-row **metadata** (without items) and counting in memory - both paths give the same number. Fix
 * reason: before, this read the whole node table with every report item into memory and counted (docs/execution-engine.md
 * 「Reading the journal」）。
 */
function tagItemCounts(runId: string, journal: JournalStorePort): ReadonlyMap<string, number> {
  const candidate = journal as Partial<DwfRunIntrospectionQueries>;
  if (typeof candidate.countTaggedReports === "function")
    return candidate.countTaggedReports(runId);
  const counts = new Map<string, number>();
  for (const node of journal.listNodes(runId, { kinds: ["report"], withResult: false })) {
    if (node.artifactId === undefined) continue;
    counts.set(node.artifactId, (counts.get(node.artifactId) ?? 0) + 1);
  }
  return counts;
}

const ARTIFACT_KINDS: ReadonlySet<string> = new Set<DynamicWorkflowRunArtifactKind>([
  "file",
  "markdown",
  "chart",
  "table",
  "metrics",
  "board",
]);

/** The four members of a preset board: only they are fed data by tag `report`; a content artifact `itemCount` is always 0. */
const PRESET_ARTIFACT_KINDS: ReadonlySet<string> = new Set<DynamicWorkflowRunArtifactKind>([
  "chart",
  "table",
  "metrics",
  "board",
]);

function artifactKindOf(value: unknown): DynamicWorkflowRunArtifactKind | undefined {
  return typeof value === "string" && ARTIFACT_KINDS.has(value)
    ? (value as DynamicWorkflowRunArtifactKind)
    : undefined;
}

/**
 * `ArtifactVersionRecord` on `dwf_node.result_json` -> a port version entry. The row shape comes from the engine and
 * the driver, but after a JSON round trip it may come from an older CLI, so every field narrows defensively: a `version`
 * that is not a positive integer drops the whole row (a version without a version number cannot be located in the UI, nor its bytes read).
 */
function artifactVersionOf(
  record: Record<string, unknown>,
): DynamicWorkflowRunArtifactVersion | undefined {
  const version = record.version;
  if (typeof version !== "number" || !Number.isInteger(version) || version < 1) return undefined;
  const bytes = record.bytes;
  // The driver always writes `publishedAt`; only on the engine type is it optional. When absent, give 0 instead of dropping the row:
  // an artifact without a timestamp is still viewable, while dropping it would leave holes in the UI version numbers.
  const publishedAt = typeof record.publishedAt === "number" ? record.publishedAt : 0;
  const title = stringField(record, "title");
  const description = stringField(record, "description");
  const contentType = stringField(record, "contentType");
  const uri = stringField(record, "uri");
  const sourcePath = stringField(record, "sourcePath");
  return {
    version,
    ...(title === undefined ? {} : { title }),
    ...(description === undefined ? {} : { description }),
    ...(contentType === undefined ? {} : { contentType }),
    ...(typeof bytes === "number" && Number.isFinite(bytes) ? { bytes } : {}),
    ...(uri === undefined ? {} : { uri }),
    ...(sourcePath === undefined ? {} : { sourcePath }),
    ...(record.spec === undefined ? {} : { spec: record.spec }),
    publishedAt,
    ...(record.primary === true ? { primary: true as const } : {}),
  };
}

function stringField(record: Record<string, unknown>, key: string): string | undefined {
  const value = record[key];
  return typeof value === "string" ? value : undefined;
}
