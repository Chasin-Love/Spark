// ============================================================
// The user-facing artifact part of the workflowRuns reduction
// ============================================================
// Split out of workflow-runs-reducer.ts (the max-lines gate), following the same precedent as workflow-runs-concurrency.ts:
// the main reduction keeps only the switch dispatch, and the three rules for artifacts live here. The same discipline: pure functions, no clock, no I/O.
//
// Note on terms: the artifact in this module is output the script publishes for the **user** to see through
// `artifact.*`. The artifact in `serializeWorkflowArtifact` (workflow-artifact.ts, singular) called by `resultPreview` in the main reduction
// has **a different meaning**:
// the engine's internal name for the "script's top-level return value", shown to the model. The two are unrelated.
//
// The three rules each have their own key, which is the most important sentence of this module:
//   artifact-published => upsert by **artifact id**. Publishing the same id again is a new version, and must overwrite the same card;
//                        and two versions of the same id come from two different **site instances**, so the
//                        (siteId, ordinal) key of nodes/actors/reports cannot be used here.
//   artifact-failed    => leaves state alone (in the main reduction, just one return line). A failed row does not claim an id / kind /
//                        version, and there is nothing to upsert.
//   report(artifactId) => adds one to the itemCount of that id. The dedupe key goes back to (siteId, ordinal): it is a
//                        report, and its identity is still a report's identity.

import {
  WORKFLOW_ARTIFACT_LIMITS,
  type WorkflowRunArtifactKind,
  type WorkflowRunArtifactSummary,
} from "./workflow-artifacts.js";

/** The six member kinds of an artifact. The reduction does not validate the schema, so it brings its own closed table to judge. */
const ARTIFACT_KINDS: ReadonlySet<string> = new Set<WorkflowRunArtifactKind>([
  "file",
  "markdown",
  "chart",
  "table",
  "metrics",
  "board",
]);

/**
 * The `ArtifactVersionRecord` in an `artifact-published` payload -> the **latest version metadata** in the snapshot.
 *
 * It trims away `versions` / `spec` / `description` / `uri` / `sourcePath` / `publishedAt`: the snapshot is a
 * high-frequency state key, and its readers need only "which artifacts exist, which version now, did it change". Full metadata goes through the
 * `workflowRunArtifacts` query, and bytes go through `workflowRunArtifactRead`: the authority is always in the journal.
 *
 * If any of `id` / `kind` / `version` is missing there is nothing to show (returns undefined, only raising the watermark): a card whose kind cannot be recognized
 * can neither pick an icon nor dispatch a renderer. Other fields are carried when present, and the whole key is absent when not.
 */
export function workflowArtifactSummary(value: unknown): WorkflowRunArtifactSummary | undefined {
  if (!isPlainRecord(value)) return undefined;
  const id = nonEmptyString(value.id);
  const kind = nonEmptyString(value.kind);
  const version = value.version;
  if (id === undefined || kind === undefined || !ARTIFACT_KINDS.has(kind)) return undefined;
  if (typeof version !== "number" || !Number.isInteger(version) || version < 1) return undefined;
  const title = nonEmptyString(value.title);
  const contentType = nonEmptyString(value.contentType);
  const bytes = value.bytes;
  return {
    id: id.slice(0, WORKFLOW_ARTIFACT_LIMITS.maxIdLength),
    kind: kind as WorkflowRunArtifactKind,
    ...(title === undefined
      ? {}
      : { title: title.slice(0, WORKFLOW_ARTIFACT_LIMITS.maxTitleLength) }),
    version: Math.min(version, WORKFLOW_ARTIFACT_LIMITS.maxVersions),
    ...(contentType === undefined ? {} : { contentType: contentType.slice(0, 128) }),
    ...(typeof bytes === "number" && Number.isInteger(bytes) && bytes >= 0 ? { bytes } : {}),
    ...(value.primary === true ? { primary: true as const } : {}),
  };
}

/**
 * Upserts into the bounded artifact table by **artifact id**, and **keeps the existing entry's `itemCount`**.
 *
 * Keeping the count is the one substantive difference between this function and `upsertBoundedByInstance`, and the reason it exists: the record of the new version
 * has no `itemCount` (that is counted by tagged reports, not a fact of the publish moment), and replacing the whole entry would reset the count of
 * a dashboard being fed data to zero: the refresh signal drops to zero, and the dashboard never fetches data incrementally again.
 *
 * The semantics on hitting the bound are of the same family as the other three tables: reject new entries, and existing entries update as usual.
 */
export function upsertBoundedByArtifactId(
  list: readonly WorkflowRunArtifactSummary[],
  entry: WorkflowRunArtifactSummary,
  limit: number,
): { list: WorkflowRunArtifactSummary[]; truncated: boolean } {
  const index = list.findIndex((item) => item.id === entry.id);
  if (index >= 0) {
    const previous = list[index]!;
    const next = [...list];
    next[index] = {
      ...entry,
      ...(previous.itemCount === undefined ? {} : { itemCount: previous.itemCount }),
    };
    return { list: next, truncated: false };
  }
  if (list.length >= limit) return { list: [...list], truncated: true };
  return { list: [...list, entry], truncated: false };
}

/**
 * A tagged `report` lands on some artifact: adds one to the `itemCount` of that id.
 *
 * When the table has no such id the **count is ignored** (returns the original table, and the entry still enters `reports` as usual). At runtime this is impossible:
 * the tag of `report(item, tag)` must first be declared as a preset artifact, otherwise the engine failRun; so this is purely
 * defensive: when events arrive out of order or a payload is incomplete, better to undercount by one than to conjure from nothing a card with no spec that cannot be rendered.
 *
 * **The direction of the count's inaccuracy is intentional.** The dedupe key (siteId, ordinal) comes from the `reports` table, and that table rejects new entries after 64
 * entries: beyond the bound a replayed tagged report cannot recognize itself as a replay, and is counted one extra time. This direction is chosen
 * because the job of `itemCount` is only a **refresh signal**: counting one extra makes the dashboard send one more incremental query with `afterSequence`
 * and get back zero rows, which is harmless; counting one fewer (for example by changing to "stop counting once over the bound") would freeze the line chart at the 64th point
 * forever, and that is exactly why this feature exists. When the bound is hit `truncated` is already set, and readers know from it that both `reports`
 * and `itemCount` are approximate; the **authoritative** count of entries is in the journal, obtained by paging through `workflowRunArtifactData`.
 */
export function countTaggedReport(
  list: readonly WorkflowRunArtifactSummary[] | undefined,
  artifactId: string,
): WorkflowRunArtifactSummary[] | undefined {
  if (list === undefined) return undefined;
  const index = list.findIndex((item) => item.id === artifactId);
  // Returning undefined = **this key need not move**: the caller writes no artifacts at all, so an idempotent replay gets
  // a byte-for-byte identical run object, and the top-level JSON comparison then returns null.
  if (index < 0) return undefined;
  const previous = list[index]!;
  const next = [...list];
  next[index] = { ...previous, itemCount: (previous.itemCount ?? 0) + 1 };
  return next;
}

function isPlainRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function nonEmptyString(value: unknown): string | undefined {
  return typeof value === "string" && value.length > 0 ? value : undefined;
}
