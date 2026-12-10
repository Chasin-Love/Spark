import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import type {
  WorkflowRunArtifact,
  WorkflowRunArtifactKind,
  WorkflowRunArtifactSummary,
  WorkflowRunArtifactVersion,
} from "@spark/shared/zcode-protocol-v4";
import { orderArtifactsPrimaryFirst } from "@/app-shell/workflow-artifacts/artifactPresentation.js";
import { logger } from "@/logger.js";
import { useV4Conversation } from "@/v4/V4ConversationContext.js";

/**
 * ⚠ Terminology: an artifact in this module is
 * **the output a script publishes to the user via `artifact.*`**, not the same-named term for the engine's internal "script top-level return value".
 */

/**
 * The merged view of one artifact: the live projection's **fresh metadata** + the journal's **full metadata** (version history and spec).
 *
 * Neither of the two sources can be left out, so this type is their union and not a choice of one:
 * - The live projection (`workflowRuns[].artifacts`) deliberately carries only the latest version's metadata: it is a high-frequency state key,
 *   and carrying the spec and all versions would resend unchanging things on every frame;
 * - The journal query carries `versions` and `spec`, and **the preset dashboard cannot be drawn without the spec**,
 *   so even when the run is right in the live projection the journal still has to be queried once.
 */
export interface WorkflowRunArtifactView {
  id: string;
  kind: WorkflowRunArtifactKind;
  title?: string;
  description?: string;
  contentType?: string;
  /** Byte count of the latest version (content artifacts only). */
  bytes?: number;
  /** Workspace-relative original path (`file` only): "Show in workspace" locates by it. */
  sourcePath?: string;
  /** Latest version number. */
  version: number;
  /** Versions in ascending order; when the journal query is absent (old CLI / read failure) the whole key is absent, and the version stepper degrades to the latest version only. */
  versions?: readonly WorkflowRunArtifactVersion[];
  /** The spec of the preset dashboard; absent as well when the journal query is absent, so the dashboard card falls back to "details unavailable". */
  spec?: unknown;
  /** The number of reports tagged with this id: the **refresh signal** of the dashboard fetch hook. */
  itemCount: number;
  /** Deliverables of the run; counts if either source carries it. */
  primary?: true;
}

interface WorkflowRunArtifactsViewState {
  artifacts: readonly WorkflowRunArtifactView[];
  /**
   * The **primary** source of metadata. `live` = the run is still in the live projection (then the journal is used only to fill in spec / versions);
   * `journal` = cold recovery or evicted by the 8-run limit, and the whole list comes from the journal.
   *
   * It is not a flag for "whether the journal was queried" (both cases query it), but an observable
   * criterion for readers and tests: whether this list grew live with the run, or was read back afterwards from the log.
   */
  source: "live" | "journal";
  loading: boolean;
  /** The session does not support artifact queries (old CLI): content artifacts can still be listed, and the preset dashboard cannot be drawn. */
  unavailable: boolean;
  error: string | null;
  /**
   * This list is **complete**: the live projection is present (its upper bound 32 = the engine's per-run limit, so it is never truncated), or the
   * journal has already answered. The completion card uses it to decide whether `+N` shows a number or an ellipsis: the notification payload is cut at 8 items, which is a fact about the **payload**,
   * not about the list drawn here; when the capability is absent (old CLI) the list may really be incomplete, and it stays false.
   */
  complete: boolean;
}

/**
 * A missing capability (the CLI has no host query set of `listArtifacts`) must be distinguishable from "this run has no artifacts":
 * the former makes the preset card say "details unavailable", and the latter is the whole area being absent. The criterion reads the same way as `useWorkflowRunJournalSummaries`:
 * after crossing JSON-RPC only the message is reliable, so both the reasonCode and the capability name patterns are accepted.
 */
function isWorkflowRunArtifactsCapabilityMissing(error: unknown): boolean {
  const message = error instanceof Error ? error.message : String(error);
  return message.includes("capabilityUnsupported") || message.includes("ArtifactRows");
}

/**
 * The **shape signature** of the group of summaries in the live projection: `id:kind:version` joined item by item.
 *
 * The trigger condition of a journal requery uses it and not the reference of the whole array: the projection builds a new array for every `report`
 * (`itemCount` changed), but a change in item count **does not change** any artifact's version or spec; using the reference as the dependency would make a
 * dashboard that reports every round requery the journal every round. Conversely, a new artifact appearing and a new version published under the same id both change this signature,
 * and those two things are exactly what **must** trigger a requery (a new artifact needs its spec, and a new version needs its versions).
 */
function summariesSignature(summaries: readonly WorkflowRunArtifactSummary[] | undefined): string {
  if (summaries === undefined) return "";
  return summaries.map((summary) => `${summary.id}:${summary.kind}:${summary.version}`).join("|");
}

function viewFromJournal(record: WorkflowRunArtifact): WorkflowRunArtifactView {
  return {
    id: record.id,
    kind: record.kind,
    ...(record.title === undefined ? {} : { title: record.title }),
    ...(record.description === undefined ? {} : { description: record.description }),
    ...(record.contentType === undefined ? {} : { contentType: record.contentType }),
    ...(record.sourcePath === undefined ? {} : { sourcePath: record.sourcePath }),
    ...(record.spec === undefined ? {} : { spec: record.spec }),
    // A journal element carries no bytes (bytes hang on the version), so they are taken from the latest version.
    ...(() => {
      const latest = record.versions.at(-1);
      return latest?.bytes === undefined ? {} : { bytes: latest.bytes };
    })(),
    version: record.version,
    versions: record.versions,
    itemCount: record.itemCount,
    ...(record.primary === true ? { primary: true as const } : {}),
  };
}

function viewFromSummary(summary: WorkflowRunArtifactSummary): WorkflowRunArtifactView {
  return {
    id: summary.id,
    kind: summary.kind,
    ...(summary.title === undefined ? {} : { title: summary.title }),
    ...(summary.contentType === undefined ? {} : { contentType: summary.contentType }),
    ...(summary.bytes === undefined ? {} : { bytes: summary.bytes }),
    version: summary.version,
    itemCount: summary.itemCount ?? 0,
    ...(summary.primary === true ? { primary: true as const } : {}),
  };
}

/**
 * Merges the two sources. **Order and identity are decided by the live projection** (it is the copy the run is growing), and the journal only fills in
 * the fields the live projection deliberately does not carry; ids that are in the journal but not in the live projection are appended at the end: those are artifacts that still really exist after the projection's upper bound of 32
 * refused new ones, and dropping them would make the artifacts of a full run vanish out of thin air.
 *
 * Deliverables then lead (the rest keep the first-publish order): the live projection upserts in publish order, and the journal path's port has already
 * sorted, so the two paths merge here into the same order.
 */
function mergeArtifacts(
  live: readonly WorkflowRunArtifactSummary[] | undefined,
  journal: readonly WorkflowRunArtifact[] | undefined,
): readonly WorkflowRunArtifactView[] {
  return orderArtifactsPrimaryFirst(mergeArtifactSources(live, journal));
}

function mergeArtifactSources(
  live: readonly WorkflowRunArtifactSummary[] | undefined,
  journal: readonly WorkflowRunArtifact[] | undefined,
): readonly WorkflowRunArtifactView[] {
  if (live === undefined) {
    return journal === undefined ? [] : journal.map(viewFromJournal);
  }
  const byId = new Map((journal ?? []).map((record) => [record.id, record] as const));
  const merged = live.map((summary) => {
    const record = byId.get(summary.id);
    if (record === undefined) return viewFromSummary(summary);
    byId.delete(summary.id);
    // The live projection's version number is newer (the journal query may lag one publish behind); spec / versions exist only in the journal.
    // `itemCount` is also taken from the live projection: it is the refresh signal, and being one beat behind would draw one point too few.
    return {
      ...viewFromJournal(record),
      ...viewFromSummary(summary),
      ...(record.versions.length === 0 ? {} : { versions: record.versions }),
      ...(record.spec === undefined ? {} : { spec: record.spec }),
      ...(record.sourcePath === undefined ? {} : { sourcePath: record.sourcePath }),
      ...(record.description === undefined ? {} : { description: record.description }),
    } satisfies WorkflowRunArtifactView;
  });
  return [...merged, ...[...byId.values()].map(viewFromJournal)];
}

/**
 * The artifact list of a workflow run.
 *
 * ```
 * live projection workflowRuns[].artifacts ─┐
 *   (fresh, no spec, upper bound 32)         ├─▶ merge ─▶ artifacts[]
 * journal workflowRunArtifacts ─────────────┘
 *   (complete, with versions + spec)
 * ```
 *
 * The journal query is sent in **both cases**: when the live projection is present it fills in spec / versions (a dashboard cannot be drawn without a spec),
 * and when the live projection is absent it is the only source (cold recovery / evicted by the 8-run limit). A requery is triggered by a change in the summaries'
 * **shape signature**, not the array reference: see `summariesSignature`.
 */
export function useWorkflowRunArtifacts(options: {
  sessionId: string;
  runId: string;
  /**
   * The artifact summaries of this run in the live projection. `undefined` = the run is not in the live projection (then `source` is journal);
   * an empty array = the run is present with zero artifacts. The two mean different things, and callers should not collapse the former into the latter.
   */
  live?: readonly WorkflowRunArtifactSummary[];
  enabled?: boolean;
}): WorkflowRunArtifactsViewState {
  const { workflowRunArtifacts } = useV4Conversation();
  const [journal, setJournal] = useState<readonly WorkflowRunArtifact[] | undefined>(undefined);
  const [loading, setLoading] = useState(false);
  const [unavailable, setUnavailable] = useState(false);
  const [error, setError] = useState<string | null>(null);
  // Request version number: a late response after switching run / switching session must be dropped and must not pollute the new run's list.
  const requestVersionRef = useRef(0);

  const enabled =
    options.enabled !== false && options.sessionId.length > 0 && options.runId.length > 0;
  const signature = summariesSignature(options.live);
  const { sessionId, runId } = options;

  const fetchArtifacts = useCallback(async () => {
    const requestVersion = ++requestVersionRef.current;
    setLoading(true);
    setError(null);
    try {
      const result = await workflowRunArtifacts({ sessionId, runId });
      if (requestVersion !== requestVersionRef.current) return;
      setJournal(result.artifacts);
      setUnavailable(false);
      setLoading(false);
    } catch (caught) {
      if (requestVersion !== requestVersionRef.current) return;
      setLoading(false);
      if (isWorkflowRunArtifactsCapabilityMissing(caught)) {
        // A missing capability is not an error: cards of content artifacts can still be drawn from the live projection, and only the dashboard cannot.
        setJournal(undefined);
        setUnavailable(true);
        return;
      }
      const message = caught instanceof Error ? caught.message : String(caught);
      logger.warn("[workflow-artifacts] Failed to read the artifact list", { error: message, runId, sessionId });
      setError(message);
    }
  }, [runId, sessionId, workflowRunArtifacts]);

  useEffect(() => {
    // Switching run / switching session: drop the old run's list first and then requery. An old artifact left on screen is far more dangerous than a blank.
    requestVersionRef.current += 1;
    setJournal(undefined);
    setUnavailable(false);
    setError(null);
    if (!enabled) {
      setLoading(false);
      return;
    }
    void fetchArtifacts();
    // signature is a deliberate dependency: a new artifact appearing / a new version under the same id must both re-query, while a change in `itemCount` does not.
  }, [enabled, fetchArtifacts, signature]);

  return useMemo(
    () => ({
      artifacts: mergeArtifacts(options.live, journal),
      source: options.live === undefined ? "journal" : "live",
      loading,
      unavailable,
      error,
      complete: options.live !== undefined || journal !== undefined,
    }),
    [error, journal, loading, options.live, unavailable],
  );
}
