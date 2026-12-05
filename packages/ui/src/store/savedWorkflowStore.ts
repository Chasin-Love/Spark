// The read cache of the saved workflow hub.
// Sharded by workspaceKey; disk is still the only authority (invariant 2) - the cache serves only re-renders within the same page,
// and always does a `bypass` refresh after changes (the same lesson as skillStore: reusing an in-flight Promise gets an old scan).
import { create } from "zustand";
import {
  resolveWorkspaceKey,
  type SparkSavedWorkflowEntry,
  type SparkSavedWorkflowInvalidEntry,
  type SparkSavedWorkflowRun,
  type SparkWorkflowsListResult,
} from "@spark/shared";
import type { ISparkAgentService, SparkAgentSavedWorkflowTarget } from "@spark/services";
import { logger } from "@/logger.js";
import { useWorkflowRunSavedStore } from "@/store/workflowRunSavedStore.js";

/** The maximum number of runs pulled in a page to compute "last run"; a project's active workflows rarely exceed this. */
const SAVED_WORKFLOW_RUNS_PAGE = 50;

/**
 * Needed for declaration output: the return type of useSavedWorkflowGlobalGroup references it, and tsc -d requires it to be nameable;
 * knip cannot see this usage, so it is marked public.
 * @public
 */
export interface SavedWorkflowWorkspaceState {
  entries: SparkSavedWorkflowEntry[];
  invalid: SparkSavedWorkflowInvalidEntry[];
  runs: SparkSavedWorkflowRun[];
  /** The scanned directories (local absolute paths), by which the global group watches; null when not loaded or the list has not returned. */
  dir: string | null;
  loading: boolean;
  loaded: boolean;
  error: string | null;
  /** The JSON-RPC error code of the list call (filled if any); the global group uses -32602 to distinguish "old agent does not support" from other errors. */
  errorCode: number | null;
}

const EMPTY_SAVED_WORKFLOW_STATE: SavedWorkflowWorkspaceState = {
  entries: [],
  invalid: [],
  runs: [],
  dir: null,
  loading: false,
  loaded: false,
  error: null,
  errorCode: null,
};

interface SavedWorkflowStoreState {
  byWorkspaceKey: Record<string, SavedWorkflowWorkspaceState>;
  load: (
    target: SparkAgentSavedWorkflowTarget,
    agentService: ISparkAgentService,
    options?: { bypassCache?: boolean },
  ) => Promise<void>;
}

const inFlight = new Map<string, Promise<void>>();

/**
 * The shard key of the read cache: the global tier (`scope:"global"` without workspace)
 * uses the fixed key `"global"` - it spans projects and services pick its carrier, so it must not be confused with any project's workspaceKey;
 * the project tier is still sharded by `resolveWorkspaceKey`.
 */
function savedWorkflowStoreKey(target: SparkAgentSavedWorkflowTarget): string {
  if (target.scope === "global" && !target.workspacePath) return "global";
  return resolveWorkspaceKey({
    workspacePath: target.workspacePath ?? "",
    ...(target.workspaceIdentity ? { workspaceIdentity: target.workspaceIdentity } : {}),
  });
}

/** Take the JSON-RPC code from a thrown error (ChannelClient keeps error.code); return null when it cannot be obtained. */
function extractErrorCode(error: unknown): number | null {
  const code = (error as { code?: unknown } | null)?.code;
  return typeof code === "number" ? code : null;
}

async function fetchWorkspace(
  target: SparkAgentSavedWorkflowTarget,
  agentService: ISparkAgentService,
): Promise<{ list: SparkWorkflowsListResult; runs: SparkSavedWorkflowRun[] }> {
  // The list and run history run in parallel; a run history failure does not drag down the list (when the journal is absent the hub can still be viewed and managed as usual).
  const [list, runs] = await Promise.all([
    agentService.listSavedWorkflows(target),
    agentService
      .listSavedWorkflowRuns({ ...target, limit: SAVED_WORKFLOW_RUNS_PAGE })
      .then((result) => result.runs)
      .catch((error: unknown) => {
        logger.warn("[savedWorkflowStore] Failed to fetch the run history, treating it as no record", {
          error: error instanceof Error ? error.message : String(error),
        });
        return [] as SparkSavedWorkflowRun[];
      }),
  ]);
  return { list, runs };
}

export const useSavedWorkflowStore = create<SavedWorkflowStoreState>((set) => ({
  byWorkspaceKey: {},
  async load(target, agentService, options = {}) {
    const key = savedWorkflowStoreKey(target);
    if (!options.bypassCache) {
      const current = inFlight.get(key);
      if (current) return current;
    }
    set((state) => ({
      byWorkspaceKey: {
        ...state.byWorkspaceKey,
        [key]: { ...(state.byWorkspaceKey[key] ?? EMPTY_SAVED_WORKFLOW_STATE), loading: true },
      },
    }));
    const request = fetchWorkspace(target, agentService)
      .then(({ list, runs }) => {
        // The hub has just looked at the disk: invalidate together the read cache of the completion card "which workflow this run was saved as"
        // （docs/dynamic-workflow/transcript-and-notifications.md「Which workflow a run is saved as」）。
        // Delete / move / metadata change in the hub all end with one refresh, and this line lets those actions reach the card in the conversation too.
        useWorkflowRunSavedStore.getState().invalidate();
        set((state) => ({
          byWorkspaceKey: {
            ...state.byWorkspaceKey,
            [key]: {
              entries: list.workflows,
              invalid: list.invalid,
              runs,
              dir: list.dir,
              loading: false,
              loaded: true,
              error: null,
              errorCode: null,
            },
          },
        }));
      })
      .catch((error: unknown) => {
        const message = error instanceof Error ? error.message : String(error);
        logger.warn("[savedWorkflowStore] Failed to fetch the saved workflows", { error: message });
        set((state) => ({
          byWorkspaceKey: {
            ...state.byWorkspaceKey,
            [key]: {
              ...(state.byWorkspaceKey[key] ?? EMPTY_SAVED_WORKFLOW_STATE),
              loading: false,
              loaded: true,
              error: message,
              errorCode: extractErrorCode(error),
            },
          },
        }));
      })
      .finally(() => {
        if (inFlight.get(key) === request) inFlight.delete(key);
      });
    inFlight.set(key, request);
    return request;
  },
}));

export function selectSavedWorkflowState(
  state: SavedWorkflowStoreState,
  target: SparkAgentSavedWorkflowTarget | null,
): SavedWorkflowWorkspaceState {
  if (!target) return EMPTY_SAVED_WORKFLOW_STATE;
  return state.byWorkspaceKey[savedWorkflowStoreKey(target)] ?? EMPTY_SAVED_WORKFLOW_STATE;
}

/** For tests: clear the in-flight dedup table. */
export function resetSavedWorkflowStoreForTests(): void {
  inFlight.clear();
  useSavedWorkflowStore.setState({ byWorkspaceKey: {} });
}
