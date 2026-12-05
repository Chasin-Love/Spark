/**
 * Spark Session Store navigation slice - task forward/back history management
 *
 * Split out of sparkSessionStore.ts, encapsulating all initial state and actions related to task navigation.
 * createNavigationSlice(set, get) returns an object that can be spread directly into the store.
 */
import { Emitter } from "@spark/rpc";
import {
  createTaskNavigationHistory,
  goBack as navGoBack,
  goForward as navGoForward,
  pushAutomationsNavEntry,
  pushPluginStoreNavEntry,
  removeTaskFromHistory,
  type AutomationsNavigationTab,
  type WorkspaceNavEntry,
  type TaskNavEntry,
} from "@/lib/taskNavigationHistory.js";
import type { SparkSessionStoreState } from "./sparkSessionStoreTypes.js";

type SetFn = (
  partial:
    | SparkSessionStoreState
    | Partial<SparkSessionStoreState>
    | ((state: SparkSessionStoreState) => SparkSessionStoreState | Partial<SparkSessionStoreState>),
) => void;
type GetFn = () => SparkSessionStoreState;

// The viewing fact is published only by a complete navigation commit; both tab activation and history cursor movement may expose a cached task, and neither can stand in for a commit.
const taskNavigationCommitted = new Emitter<TaskNavEntry>();
export const onTaskNavigationCommitted = taskNavigationCommitted.event;
export function notifyTaskNavigationCommitted(target: Omit<TaskNavEntry, "kind">): void {
  taskNavigationCommitted.fire({ kind: "task", ...target });
}

/** The target for a deep component to request a jump to a task (spec 0.13). */
export interface TaskNavigationRequest {
  taskId: string;
  workspacePath: string;
  workspaceIdentity?: string;
}

/**
 * The jump **request** channel, the opposite of the "committed" channel above: this one is inbound.
 *
 * A deep display component such as the conversation bubble's "From conversation X" is separated from the App top level by multiple layers such as SessionPane / WorkbenchPane /
 * V4ChatPane, and passing a callback layer by layer would bind the display component to the shell structure. Here only the intent is sent, and
 * useWorkspaceTaskNavigation (the sole holder of handleSelectTask) subscribes and executes -
 * the same shape as the App control tool's OpenSession, "external request -> existing navigation owner".
 * The navigation owner is still unique, and no second navigation path is added.
 */
const taskNavigationRequested = new Emitter<TaskNavigationRequest>();
export const onTaskNavigationRequested = taskNavigationRequested.event;
export function requestTaskNavigation(target: TaskNavigationRequest): void {
  taskNavigationRequested.fire(target);
}

/**
 * Create the navigation slice, for the store creator to spread:
 * `...createNavigationSlice(set, get)`
 */
export function createNavigationSlice(set: SetFn, get: GetFn) {
  return {
    taskNavHistory: createTaskNavigationHistory(),

    taskNavPushAutomations: (
      workspacePath: string,
      workspaceIdentity?: string,
      automationId?: string,
      automationTab?: AutomationsNavigationTab,
    ) => {
      set((state) => ({
        taskNavHistory: pushAutomationsNavEntry(
          state.taskNavHistory,
          workspacePath,
          workspaceIdentity,
          automationId,
          automationTab,
        ),
      }));
    },

    taskNavPushPluginStore: (workspacePath: string, workspaceIdentity?: string) => {
      set((state) => ({
        taskNavHistory: pushPluginStoreNavEntry(
          state.taskNavHistory,
          workspacePath,
          workspaceIdentity,
        ),
      }));
    },

    taskNavGoBack: (): WorkspaceNavEntry | null => {
      const state = get();
      const result = navGoBack(state.taskNavHistory);
      if (!result) {
        return null;
      }

      set({ taskNavHistory: result.history });
      return result.entry;
    },

    taskNavGoForward: (): WorkspaceNavEntry | null => {
      const state = get();
      const result = navGoForward(state.taskNavHistory);
      if (!result) {
        return null;
      }

      set({ taskNavHistory: result.history });
      return result.entry;
    },

    removeTaskFromNavHistory: (taskId: string) => {
      set((state) => ({
        taskNavHistory: removeTaskFromHistory(state.taskNavHistory, taskId),
      }));
    },
  };
}
