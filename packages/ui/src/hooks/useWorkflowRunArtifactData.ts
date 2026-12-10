import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { WORKFLOW_ARTIFACT_LIMITS } from "@spark/shared/forge-protocol-v4";
import type { ArtifactItem } from "@/app-shell/workflow-artifacts/presets/index.js";
import { logger } from "@/logger.js";
import { useV4Conversation } from "@/v4/V4ConversationContext.js";

/**
 * Data fetching for the preset dashboard.
 *
 * Invariant: **the dashboard is a projection of the journal**. What is read here is the journal rows with `kind = "report"` and a matching `artifact_id`,
 * and the pure function `applyArtifactItems` folds them into charts / tables / tiles / the dashboard: every surface
 * (the side-panel mini card, the full-size tab, cold recovery) gets the same picture from the same rows.
 *
 * ```
 * projection artifacts[id].itemCount rises
 *        │  (refresh signal, may overcount by one, see the note in 3a)
 *        ▼
 *  workflowRunArtifactData({ afterSequence: sequence of the last one received })
 *        │
 *        ▼  while hasMore is true keep paging, until drained
 *   items[] appended  ──▶  applyArtifactItems  ──▶  the line chart gains a point
 * ```
 */

/**
 * When `itemCount` rises again in the middle of one fetch, the maximum number of extra rounds to pull before wrapping up (see `pendingRef`).
 * Each round is an incremental read that "continues from the local end", and in the normal case one round drains it.
 */
const MAX_FOLLOW_UP_ROUNDS = 8;

interface WorkflowRunArtifactDataState {
  items: readonly ArtifactItem[];
  loading: boolean;
  /** The session does not support artifact fetching (old CLI): the dashboard cannot be drawn, which is distinguished from "no data yet". */
  unavailable: boolean;
  error: string | null;
}

/**
 * The old CLI does not recognize `fields`: its strict schema rejects the whole request, and after crossing JSON-RPC only the zod
 * message (`unrecognized_keys` and the key name) is left. Recognizing it means falling back to retrying with the whole item.
 */
function isFieldsParamUnsupported(error: unknown): boolean {
  const message = error instanceof Error ? error.message : String(error);
  return message.includes("unrecognized_keys") && message.includes("fields");
}

/**
 * Sessions known not to recognize `fields` (the CLI of a remote workspace may be older than the desktop). Recorded at module level: each dashboard
 * and each fetch of the same session need not hit the rejection again. Keyed by sessionId, since one session corresponds to one CLI.
 */
const sessionsWithoutFieldReads = new Set<string>();

/** Stable key for the field path list: when the caller gives a new array on every render, it does not refetch because of that. */
const FIELD_KEY_SEPARATOR = "\u0000";

/** The criterion for a missing capability is the same as `useWorkflowRunArtifacts`: after crossing JSON-RPC only the message is reliable. */
function isWorkflowRunArtifactDataCapabilityMissing(error: unknown): boolean {
  const message = error instanceof Error ? error.message : String(error);
  return message.includes("capabilityUnsupported") || message.includes("ArtifactItems");
}

function emptyState(): WorkflowRunArtifactDataState {
  return { items: [], loading: false, unavailable: false, error: null };
}

export function useWorkflowRunArtifactData(options: {
  sessionId: string;
  runId: string;
  artifactId: string;
  /**
   * Refresh signal = the `itemCount` of that id in the projection. A rise means an incremental fetch; it may **overcount by one**
   * (a deliberate tradeoff recorded in 3a), so it is used only as "maybe there is more" and never as the item count: the real count is
   * `items.length`.
   */
  itemCount?: number;
  enabled?: boolean;
  /**
   * The field paths the dashboard will read (`artifactPresetFieldPaths`). When given, the CLI fetches only these fields, so a 1 MiB
   * item does not enter the renderer whole; when omitted the whole item is fetched.
   */
  fields?: readonly string[];
}): WorkflowRunArtifactDataState {
  const { workflowRunArtifactData } = useV4Conversation();
  const [state, setState] = useState<WorkflowRunArtifactDataState>(emptyState);
  const requestVersionRef = useRef(0);
  const inFlightRef = useRef(false);
  /** A new refresh signal arrives in the middle of one fetch: an extra pull is a must before wrapping up, otherwise the last point never appears. */
  const pendingRef = useRef(false);
  /**
   * The `sequence` of the last one received: the cursor for incremental reads.
   *
   * Deliberately a ref instead of reading from the end of `state.items`: after `setState` the `state` is updated only on the next render,
   * while the extra pull happens **inside the same async function**, so reading state would get the previous round's end and append the same range of
   * sequence twice.
   */
  const cursorRef = useRef<number | undefined>(undefined);
  /**
   * The `itemCount` the last continuation was based on. `undefined` = no baseline set for this round yet (mount / just switched artifact);
   * the fetch for that frame is handled by the full refetch, and the incremental effect only records the baseline and exits: otherwise every dashboard mounted would waste
   * an incremental query that is bound to return empty.
   */
  const lastDrainedCountRef = useRef<number | undefined>(undefined);

  const { artifactId, runId, sessionId } = options;
  const fieldsKey = options.fields?.join(FIELD_KEY_SEPARATOR);
  const fields = useMemo(() => fieldsKey?.split(FIELD_KEY_SEPARATOR), [fieldsKey]);
  const enabled =
    options.enabled !== false && sessionId.length > 0 && runId.length > 0 && artifactId.length > 0;

  /**
   * Page from the cursor until drained. `replace` is a full refetch (switching artifact / switching run), and `append` is an incremental append.
   *
   * Single-flight gate (`inFlightRef`): `itemCount` rising again in the middle of one fetch is normal (the script reports once per round),
   * and reentry would make the same range of sequence be appended twice. The call that is blocked is **not dropped**, but recorded on `pendingRef`,
   * and the one currently running pulls it before wrapping up: otherwise the **last** report of a run would never be drawn
   * (no further `itemCount` change would come after it to trigger the next fetch).
   */
  const drain = useCallback(
    async (mode: "replace" | "append") => {
      if (!enabled) return;
      if (inFlightRef.current) {
        pendingRef.current = true;
        return;
      }
      inFlightRef.current = true;
      const requestVersion = ++requestVersionRef.current;
      setState((current) => ({ ...current, loading: true, error: null }));
      try {
        let round = 0;
        let currentMode = mode;
        for (;;) {
          pendingRef.current = false;
          const collected: ArtifactItem[] = [];
          let cursor = currentMode === "append" ? cursorRef.current : undefined;
          // Keep paging until the storage layer says there is no more. Before the fix this paged at most 16 pages (3,200 items): when the report cap was still
          // 256 items that was an insurance against infinite loops, and after the cap was raised to 65,536 it became a silent truncation: a run that had finished,
          // with 5,000 items tagged, would have its dashboard draw only the first 3,200 items forever, and no further itemCount change would come
          // to trigger a continuation. The infinite-loop protection is now guaranteed by "the cursor must advance": stop when a page does not make the cursor larger.
          for (;;) {
            const request = {
              sessionId,
              runId,
              artifactId,
              ...(cursor === undefined ? {} : { afterSequence: cursor }),
              limit: WORKFLOW_ARTIFACT_LIMITS.defaultItemsPerPage,
            };
            const withFields = fields !== undefined && !sessionsWithoutFieldReads.has(sessionId);
            let result;
            try {
              result = await workflowRunArtifactData(withFields ? { ...request, fields } : request);
            } catch (caught) {
              if (!withFields || !isFieldsParamUnsupported(caught)) throw caught;
              sessionsWithoutFieldReads.add(sessionId);
              logger.info("[workflow-artifacts] The CLI cannot fetch only fields, falling back to the whole entry", { sessionId });
              result = await workflowRunArtifactData(request);
            }
            if (requestVersion !== requestVersionRef.current) return;
            collected.push(...result.items);
            const lastSequence = result.items.at(-1)?.sequence;
            const advanced =
              lastSequence !== undefined && (cursor === undefined || lastSequence > cursor);
            if (lastSequence !== undefined) cursor = lastSequence;
            if (!result.hasMore || !advanced) break;
          }
          if (requestVersion !== requestVersionRef.current) return;
          cursorRef.current = cursor;
          const settledMode = currentMode;
          setState((current) => ({
            items: settledMode === "replace" ? collected : [...current.items, ...collected],
            loading: false,
            unavailable: false,
            error: null,
          }));
          round += 1;
          if (!pendingRef.current || round >= MAX_FOLLOW_UP_ROUNDS) break;
          currentMode = "append";
        }
      } catch (caught) {
        if (requestVersion !== requestVersionRef.current) return;
        if (isWorkflowRunArtifactDataCapabilityMissing(caught)) {
          setState((current) => ({
            items: mode === "replace" ? [] : current.items,
            loading: false,
            unavailable: true,
            error: null,
          }));
          return;
        }
        const message = caught instanceof Error ? caught.message : String(caught);
        logger.warn("[workflow-artifacts] Failed to read the board entry", {
          artifactId,
          error: message,
          runId,
          sessionId,
        });
        setState((current) => ({ ...current, loading: false, error: message }));
      } finally {
        inFlightRef.current = false;
        pendingRef.current = false;
      }
    },
    [artifactId, enabled, fields, runId, sessionId, workflowRunArtifactData],
  );

  // Switching artifact / switching run / going from off to on: clear first, then refetch in full. Points of another dashboard must never stay on this canvas.
  useEffect(() => {
    requestVersionRef.current += 1;
    cursorRef.current = undefined;
    lastDrainedCountRef.current = undefined;
    setState(emptyState());
    if (!enabled) return;
    void drain("replace");
  }, [drain, enabled]);

  // Incremental: a rise of `itemCount` means continue pulling.
  //
  // The gate has **no** "do not pull if nothing is local yet" rule: for a dashboard declared at the top of the script and fed by a report only each round afterwards,
  // the local state is empty at the moment of mounting, and blocking on an empty criterion would keep it from ever drawing the first point.
  // The duplicate trigger at mount is swallowed by the single-flight gate (the refetch effect runs first and already holds the gate).
  const itemCount = options.itemCount ?? 0;
  useEffect(() => {
    if (!enabled) return;
    // The first frame of this round: the full refetch is running, and only the baseline is recorded here. The effect declaration order guarantees the refetch one runs first.
    if (lastDrainedCountRef.current === undefined) {
      lastDrainedCountRef.current = itemCount;
      return;
    }
    if (itemCount === lastDrainedCountRef.current) return;
    lastDrainedCountRef.current = itemCount;
    void drain("append");
  }, [drain, enabled, itemCount]);

  return useMemo(() => state, [state]);
}
