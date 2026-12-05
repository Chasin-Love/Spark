// The read cache of "which saved workflow this run corresponds to" (docs/dynamic-workflow/transcript-and-notifications.md
// 「Which workflow a run is saved as」）。
//
// The decision lives in the agent (`workflows/forRun`): both facts - the run's journal record and the definition on disk - are over there,
// and the card records nothing. This is just a cache: the completion card hangs in a virtual list and remounts on every scroll, so it must not
// send an RPC on every remount. The same discipline as the hub's read cache (savedWorkflowStore): disk is still the only authority, and invalidate after every change.
import { create } from "zustand";
import type {
  SparkSavedWorkflowEntry,
  SparkWorkflowsForRunCandidate,
  SparkWorkflowsForRunResult,
} from "@spark/shared";
import { logger } from "@/logger.js";

/**
 * `unsupported` is a **capability** and not an error: an old agent simply does not have this method (JSON-RPC -32601),
 * and on this basis the card keeps only the "Let Spark help me distill and save" path. All other failures are handled as `error` - failing to find out does not mean it was not saved,
 * so the card then draws neither the chip nor "Run again", but "Save" remains clickable as usual.
 */
export type WorkflowRunSavedStatus = "loading" | "ready" | "unsupported" | "error";

export interface WorkflowRunSavedState {
  status: WorkflowRunSavedStatus;
  /** The matched definition; absence means this run has no corresponding saved workflow yet. */
  entry?: SparkSavedWorkflowEntry;
  match?: SparkWorkflowsForRunResult["match"];
  /** The arguments used when this run ran, for "Run again" to prefill the arguments window. */
  runArgs?: Record<string, unknown>;
}

/** JSON-RPC "method not found": the capability probe of old agents relies on it (the hub uses -32602 to tell an old scope apart, the same precedent). */
const METHOD_NOT_FOUND = -32601;

interface WorkflowRunSavedStoreState {
  /** The invalidation generation (incremented by invalidate): the hook puts it into its dependencies, and one invalidation makes every present card recheck. */
  generation: number;
  byKey: Record<string, WorkflowRunSavedState>;
  load: (key: string, loader: () => Promise<SparkWorkflowsForRunResult>) => Promise<void>;
  /**
   * The copy it just wrote itself: this one card flips immediately (keeping the arguments already found), and all others are invalidated and rechecked - an override by the same name
   * may change the answer of other runs at the same time (the rule of hitting by name).
   */
  applySaved: (key: string, entry: SparkSavedWorkflowEntry) => void;
  /** Invalidate after save / delete / hub refresh: recheck on the next render. */
  invalidate: () => void;
  reset: () => void;
}

const inFlight = new Map<string, Promise<void>>();

function extractErrorCode(error: unknown): number | null {
  const code = (error as { code?: unknown } | null)?.code;
  return typeof code === "number" ? code : null;
}

export const useWorkflowRunSavedStore = create<WorkflowRunSavedStoreState>((set, get) => ({
  generation: 0,
  byKey: {},
  async load(key, loader) {
    const current = inFlight.get(key);
    if (current) return current;
    // If there is already a conclusion, do not ask again: the row window rebuilds the candidate table on every projection update (a new array, same content), so the card's effect
    // reruns frequently - without blocking it here, every beat of streaming output would send one RPC for each completion card on screen.
    // The conclusion is invalidated only by invalidate (save, delete, hub refresh); a candidate that really changed is a different key.
    if (get().byKey[key] !== undefined) return;
    set((state) => ({
      byKey: { ...state.byKey, [key]: { ...state.byKey[key], status: "loading" } },
    }));
    // The generation at the moment of sending: when invalidation happens mid-flight, the returning answer is a fact from **before** the invalidation, so drop it
    // and let the next render recheck by the new generation (otherwise a copy the hub just deleted would be written back onto the card by a late answer).
    const issuedAt = get().generation;
    const request = loader()
      .then((result) => {
        if (get().generation !== issuedAt) return;
        set((state) => ({
          byKey: {
            ...state.byKey,
            [key]: {
              status: "ready",
              ...(result.entry === undefined ? {} : { entry: result.entry }),
              ...(result.match === undefined ? {} : { match: result.match }),
              ...(result.runArgs === undefined ? {} : { runArgs: result.runArgs }),
            },
          },
        }));
      })
      .catch((error: unknown) => {
        if (get().generation !== issuedAt) return;
        const unsupported = extractErrorCode(error) === METHOD_NOT_FOUND;
        if (!unsupported) {
          logger.warn("[workflowRunSavedStore] Failed to query the saved workflow of this run", {
            error: error instanceof Error ? error.message : String(error),
          });
        }
        set((state) => ({
          byKey: { ...state.byKey, [key]: { status: unsupported ? "unsupported" : "error" } },
        }));
      })
      .finally(() => {
        if (inFlight.get(key) === request) inFlight.delete(key);
      });
    inFlight.set(key, request);
    return request;
  },
  applySaved(key, entry) {
    inFlight.clear();
    // Invalidating first and landing this copy afterwards would lose it (invalidate clears the whole table), and the card would flash back to "Save" before the recheck returns;
    // so both things are done in one set: the generation increments to make other cards recheck, and this card stays with its answer and does not recheck.
    set((state) => ({
      generation: state.generation + 1,
      byKey: { [key]: { ...state.byKey[key], status: "ready", entry } },
    }));
  },
  invalidate() {
    inFlight.clear();
    // The whole table is cleared rather than a single key: one save may affect other runs with the same name at the same time (the rule of hitting by name),
    // and this table's size is on the order of "the number of completion cards on screen", so the cost of rechecking is far less than a card that says the wrong thing.
    set((state) => ({ generation: state.generation + 1, byKey: {} }));
  },
  reset() {
    inFlight.clear();
    useWorkflowRunSavedStore.setState({ generation: 0, byKey: {} });
  },
}));

/** Cache key: workspace + run + candidate signature. When the candidate changes (just saved once in the conversation) it is a different question and must be rechecked. */
export function workflowRunSavedKey(
  workspaceKey: string,
  runId: string,
  candidates: readonly SparkWorkflowsForRunCandidate[] | undefined,
): string {
  const signature = (candidates ?? [])
    .map((candidate) => `${candidate.scope ?? ""}:${candidate.name}`)
    .join(",");
  return `${workspaceKey}\u0000${runId}\u0000${signature}`;
}

export function selectWorkflowRunSavedState(
  state: WorkflowRunSavedStoreState,
  key: string | null,
): WorkflowRunSavedState | undefined {
  return key === null ? undefined : state.byKey[key];
}

/** For tests. */
export function resetWorkflowRunSavedStoreForTests(): void {
  useWorkflowRunSavedStore.getState().reset();
}
