import type { DraftPluginUiOpenRequest } from "@/plugin-ui/contract.js";
import type { ManagedWorktreeCreation, SessionCreateSource } from "@spark/shared";
/* eslint-disable max-lines -- workspace-level state actions are centralized in the same slice, keeping the wrap-up first for easy maintenance. */
import {
  buildNativeSupplierKey,
  normalizeAgentProviderToSparkAgent,
  type SparkConfigOption,
  type ModelSelectionResolution,
  type SparkProvider,
  type SparkSlashCommand,
  type SparkTaskMeta,
  type SparkTaskRuntimeStatus,
  type SparkWorkspaceInitStatus,
} from "@spark/shared";
import { persistLastSelectedAgentProvider } from "@/lib/sparkProviderPreference.js";
import { areConfigOptionsEquivalent } from "@/lib/configOptionsEquality.js";
import type { SparkUiError } from "@/lib/forgeUiError.js";
import { pushNavEntry } from "@/lib/taskNavigationHistory.js";
import { notifyTaskNavigationCommitted } from "@/store/sparkSessionStoreNavigation.js";
import { resolveTaskRestorePreloadConfigOptions } from "@/lib/taskModelRecovery.js";
import type {
  SparkSessionStoreState,
  ComposerInitialConfig,
  ComposerInitialization,
  ConfigOptionsStatus,
  ComposerMentionPrefill,
  ModelSwitchStage,
  WorkspaceSparkUIState,
} from "@/store/sparkSessionStoreTypes.js";
import {
  getTaskMeta,
  getWorkspaceState,
  getWorkspaceInitState,
  updateWorkspaceState,
} from "@/store/sparkSessionStoreSelectors.js";

type SetFn = (
  partial:
    | SparkSessionStoreState
    | Partial<SparkSessionStoreState>
    | ((state: SparkSessionStoreState) => SparkSessionStoreState | Partial<SparkSessionStoreState>),
) => void;

function normalizeThoughtLevelConfigOption(option: SparkConfigOption): SparkConfigOption {
  if (
    option.type !== "select" ||
    (option.id !== "thought_level" && option.category !== "thought_level")
  ) {
    return option;
  }
  const currentValue = typeof option.currentValue === "string" ? option.currentValue : "";
  if (option.options?.some((entry) => entry.value === currentValue)) {
    return option;
  }
  const fallbackValue = option.options?.[0]?.value;
  if (!fallbackValue) {
    return option;
  }
  // In a model switch race thought_level may be briefly empty; the store normalizes uniformly, to avoid the toolbar Select entering an empty selected state.
  return { ...option, currentValue: fallbackValue };
}

function normalizeConfigOptions(options: SparkConfigOption[]): SparkConfigOption[] {
  return options.map(normalizeThoughtLevelConfigOption);
}

function cloneConfigOptions(options: readonly SparkConfigOption[]): SparkConfigOption[] {
  return options.map((option) => ({
    ...option,
    options: option.options?.map((entry) => ({ ...entry })),
  }));
}

function isModeConfigOption(option: SparkConfigOption): boolean {
  return option.category === "mode" && option.type === "select";
}

function createFallbackModeOption(params: {
  currentModeId: string;
  options?: NonNullable<SparkConfigOption["options"]>;
}): SparkConfigOption {
  const options = params.options?.length
    ? params.options
    : [{ value: params.currentModeId, name: params.currentModeId }];
  return {
    id: "mode",
    name: "Mode",
    category: "mode",
    type: "select",
    currentValue: params.currentModeId,
    options,
  };
}

function replaceModeConfigOption(
  currentOptions: SparkConfigOption[] | null,
  nextModeOption: SparkConfigOption | null,
): SparkConfigOption[] | null {
  const options = currentOptions ?? [];
  const modeIndex = options.findIndex(isModeConfigOption);
  if (modeIndex === -1) {
    if (!nextModeOption) {
      return currentOptions;
    }
    return normalizeConfigOptions([...options, nextModeOption]);
  }

  if (!nextModeOption) {
    return normalizeConfigOptions([
      ...options.slice(0, modeIndex),
      ...options.slice(modeIndex + 1),
    ]);
  }

  return normalizeConfigOptions([
    ...options.slice(0, modeIndex),
    nextModeOption,
    ...options.slice(modeIndex + 1),
  ]);
}

function updateCurrentModeConfigOption(
  currentOptions: SparkConfigOption[] | null,
  modeId: string | null,
): SparkConfigOption[] | null {
  const options = currentOptions ?? [];
  const existingModeOption = options.find(isModeConfigOption);
  if (!modeId) {
    if (!existingModeOption) {
      return currentOptions;
    }
    if ((existingModeOption.options?.length ?? 0) === 0) {
      return replaceModeConfigOption(currentOptions, null);
    }
    return replaceModeConfigOption(currentOptions, {
      ...existingModeOption,
      currentValue: "",
    });
  }

  if (!existingModeOption) {
    return replaceModeConfigOption(
      currentOptions,
      createFallbackModeOption({ currentModeId: modeId }),
    );
  }

  return replaceModeConfigOption(currentOptions, {
    ...existingModeOption,
    currentValue: modeId,
  });
}

function updateActiveTaskConfigOptions(
  current: WorkspaceSparkUIState,
  updater: (options: SparkConfigOption[] | null) => SparkConfigOption[] | null,
): Pick<WorkspaceSparkUIState, "taskConfigOptionsByTaskId"> | null {
  const activeTaskId = current.activeTaskId;
  if (!activeTaskId) {
    return null;
  }

  const currentTaskOptions = current.taskConfigOptionsByTaskId[activeTaskId];
  if (!currentTaskOptions) {
    return null;
  }

  const nextTaskOptions = updater(currentTaskOptions);
  if (nextTaskOptions === currentTaskOptions || !nextTaskOptions) {
    return null;
  }

  return {
    taskConfigOptionsByTaskId: {
      ...current.taskConfigOptionsByTaskId,
      [activeTaskId]: nextTaskOptions,
    },
  };
}

function resolveActiveTaskConfigOptionsOnSwitch(
  current: WorkspaceSparkUIState,
  taskId: string,
): { configOptions: SparkConfigOption[]; status: ConfigOptionsStatus } | null {
  const cachedTaskConfigOptions = current.taskConfigOptionsByTaskId[taskId];
  if (cachedTaskConfigOptions) {
    return {
      configOptions: cachedTaskConfigOptions,
      status: current.taskConfigOptionsStatusByTaskId[taskId] ?? "ready",
    };
  }

  const taskMeta = getTaskMeta(current, taskId);
  // When switching to a historical task, the toolbar model and the context usage come from different state buckets.
  // When there is no task-level settings cache, first prewarm the model with task meta and enter loading to wait for the runtime settings backfill,
  // to avoid continuing to show the previous task's model (such as glm-0531[1m]) paired with the current task's contextWindow.
  const preloadedOptions = normalizeConfigOptions(
    resolveTaskRestorePreloadConfigOptions({
      taskMeta: {
        provider: taskMeta?.provider ?? current.selectedProvider,
        model: taskMeta?.model,
        mode: taskMeta?.mode,
        thoughtLevel: taskMeta?.thoughtLevel,
      },
    }),
  );
  if (preloadedOptions.length === 0) {
    return null;
  }

  return {
    configOptions: preloadedOptions,
    status: "loading",
  };
}

export function createWorkspaceSlice(set: SetFn) {
  return {
    setActiveTaskId: (
      workspacePath: string,
      id: string | null,
      workspaceIdentity?: string,
      composerConfig?: ComposerInitialConfig,
    ) => {
      set((state) => {
        const workspaceUpdate = updateWorkspaceState(
          state,
          workspacePath,
          (current) => {
            const { [id ?? ""]: _ignoredUnreadTask, ...restTaskUnreadByTaskId } =
              current.taskUnreadByTaskId;
            const optimisticTask = id ? current.optimisticTaskListByTaskId[id] : undefined;
            const nextOptimisticTaskListByTaskId =
              id && typeof optimisticTask?.unreadAt === "number"
                ? {
                    ...current.optimisticTaskListByTaskId,
                    [id]: {
                      ...optimisticTask,
                      // Right-click mark-as-unread writes unreadAt into the optimistic task at the same time;
                      // before, reopening the current task only cleared the old unread map, and the list merge wrote
                      // the blue dot back from the optimistic task. When opening a task, this projection must be cleared in the same workspace transaction.
                      unreadAt: undefined,
                    },
                  }
                : current.optimisticTaskListByTaskId;
            const activeTaskId = id;
            const activeTaskConfig = activeTaskId
              ? resolveActiveTaskConfigOptionsOnSwitch(current, activeTaskId)
              : null;
            const nextState = {
              ...current,
              taskUnreadByTaskId: restTaskUnreadByTaskId,
              optimisticTaskListByTaskId: nextOptimisticTaskListByTaskId,
              activeTaskId: id,
              // Navigation and first-send promotion share this entry; even when the config version is unchanged, the original draft's pending open request must be canceled.
              pluginUiOpenRequest: id ? null : current.pluginUiOpenRequest,
              composerInitialization:
                id && composerConfig
                  ? { taskId: id, config: composerConfig }
                  : current.activeTaskId === id
                    ? current.composerInitialization
                    : undefined,
            };
            return activeTaskId && activeTaskConfig
              ? {
                  ...nextState,
                  taskConfigOptionsByTaskId: {
                    ...current.taskConfigOptionsByTaskId,
                    [activeTaskId]: activeTaskConfig.configOptions,
                  },
                  taskConfigOptionsStatusByTaskId: {
                    ...current.taskConfigOptionsStatusByTaskId,
                    [activeTaskId]: activeTaskConfig.status,
                  },
                }
              : nextState;
          },
          workspaceIdentity,
        );

        const navUpdate = id
          ? {
              taskNavHistory: pushNavEntry(
                state.taskNavHistory,
                workspacePath,
                id,
                workspaceIdentity,
              ),
            }
          : {};

        return { ...workspaceUpdate, ...navUpdate };
      });
      if (id) notifyTaskNavigationCommitted({ workspacePath, workspaceIdentity, taskId: id });
    },

    invalidateDraftRuntime: (workspacePath: string, workspaceIdentity?: string) => {
      set((state) =>
        updateWorkspaceState(
          state,
          workspacePath,
          (current) => ({
            ...current,
            // The prewarmed session exists only inside the V4 pane; incrementing the version lets the owner reclaim and rebuild the capability snapshot.
            draftRuntimeInvalidationVersion: current.draftRuntimeInvalidationVersion + 1,
            pluginUiOpenRequest: null,
          }),
          workspaceIdentity,
        ),
      );
    },

    requestPluginUiOpen: (request: DraftPluginUiOpenRequest) => {
      set((state) =>
        updateWorkspaceState(
          state,
          request.workspacePath,
          (current) => ({
            ...current,
            pluginUiOpenVersion: current.pluginUiOpenVersion + 1,
            pluginUiOpenRequest: {
              ...request,
              requestId: current.pluginUiOpenVersion + 1,
              invalidationVersion: current.draftRuntimeInvalidationVersion,
            },
          }),
          request.workspaceIdentity,
        ),
      );
    },
    clearPluginUiOpenRequest: (
      workspacePath: string,
      requestId: number,
      workspaceIdentity?: string,
    ) => {
      set((state) =>
        updateWorkspaceState(
          state,
          workspacePath,
          (current) =>
            current.pluginUiOpenRequest?.requestId === requestId
              ? { ...current, pluginUiOpenRequest: null }
              : current,
          workspaceIdentity,
        ),
      );
    },
    requestComposerTextInsert: (
      workspacePath: string,
      text: string,
      workspaceIdentity?: string,
      mention?: ComposerMentionPrefill,
      mode?: "replace" | "prepend-if-missing",
    ) => {
      let nextRequestId = 0;
      set((state) =>
        updateWorkspaceState(
          state,
          workspacePath,
          (current) => {
            const requestId = current.composerTextInsertVersion + 1;
            nextRequestId = requestId;
            return {
              ...current,
              composerTextInsertVersion: requestId,
              composerTextInsertRequest: {
                requestId,
                text,
                ...(mention ? { mention } : {}),
                ...(mode ? { mode } : {}),
              },
            };
          },
          workspaceIdentity,
        ),
      );
      return nextRequestId;
    },

    clearComposerTextInsertRequest: (
      workspacePath: string,
      requestId: number,
      workspaceIdentity?: string,
    ) => {
      set((state) =>
        updateWorkspaceState(
          state,
          workspacePath,
          (current) =>
            current.composerTextInsertRequest?.requestId === requestId
              ? { ...current, composerTextInsertRequest: null }
              : current,
          workspaceIdentity,
        ),
      );
    },

    requestTimelineBottom: (workspacePath: string, taskId: string, workspaceIdentity?: string) => {
      let nextRequestId = 0;
      set((state) =>
        updateWorkspaceState(
          state,
          workspacePath,
          (current) => {
            const requestId = current.timelineBottomRequestVersion + 1;
            nextRequestId = requestId;
            return {
              ...current,
              timelineBottomRequestVersion: requestId,
              timelineBottomRequest: { requestId, taskId },
            };
          },
          workspaceIdentity,
        ),
      );
      return nextRequestId;
    },

    clearTimelineBottomRequest: (
      workspacePath: string,
      requestId: number,
      workspaceIdentity?: string,
    ) => {
      set((state) =>
        updateWorkspaceState(
          state,
          workspacePath,
          (current) =>
            current.timelineBottomRequest?.requestId === requestId
              ? { ...current, timelineBottomRequest: null }
              : current,
          workspaceIdentity,
        ),
      );
    },

    consumeComposerInitialization: (
      workspacePath: string,
      initialization: ComposerInitialization,
      workspaceIdentity?: string,
    ) => {
      set((state) =>
        updateWorkspaceState(
          state,
          workspacePath,
          (current) =>
            current.composerInitialization === initialization
              ? { ...current, composerInitialization: undefined }
              : current,
          workspaceIdentity,
        ),
      );
    },

    setDraftWorktree: (
      workspacePath: string,
      worktree: { ref: string | null } | null,
      workspaceIdentity?: string,
    ) => {
      set((state) =>
        updateWorkspaceState(
          state,
          workspacePath,
          (current) => ({ ...current, draftWorktree: worktree }),
          workspaceIdentity,
        ),
      );
    },

    beginWorktreeHandoff: (
      workspacePath: string,
      handoff: { sessionId: string; creation: ManagedWorktreeCreation },
      workspaceIdentity?: string,
    ) => {
      set((state) =>
        updateWorkspaceState(
          state,
          workspacePath,
          (current) => ({ ...current, worktreeHandoff: handoff }),
          workspaceIdentity,
        ),
      );
    },

    finishWorktreeHandoff: (
      workspacePath: string,
      sessionId: string,
      workspaceIdentity?: string,
    ) => {
      // When there is no handoff belonging to that session, return the original state, to avoid SessionPane's effect causing pointless renders.
      set((state) =>
        state.getWorkspaceState(workspacePath, workspaceIdentity).worktreeHandoff?.sessionId !==
        sessionId
          ? state
          : updateWorkspaceState(
              state,
              workspacePath,
              (current) => ({ ...current, worktreeHandoff: null }),
              workspaceIdentity,
            ),
      );
    },

    viewWorktreeCreation: (
      workspacePath: string,
      creationId: string | null,
      workspaceIdentity?: string,
    ) => {
      set((state) =>
        updateWorkspaceState(
          state,
          workspacePath,
          (current) => ({
            ...current,
            ...(creationId ? { activeTaskId: null, draftWorktree: null } : {}),
            draftWorktreeCreationId: creationId,
          }),
          workspaceIdentity,
        ),
      );
    },

    clearDraftTaskGroup: (workspacePath: string, workspaceIdentity?: string) => {
      // Closing a group row only revokes the organization intent; calling startDraft would reset prewarm, config and focus.
      set((state) =>
        updateWorkspaceState(
          state,
          workspacePath,
          (current) =>
            current.draftTaskGroupId === undefined
              ? current
              : { ...current, draftTaskGroupId: undefined },
          workspaceIdentity,
        ),
      );
    },

    startDraft: (
      workspacePath: string,
      provider?: SparkProvider,
      workspaceIdentity?: string,
      options?: {
        projectId?: string | null;
        taskGroupId?: string | null;
        createSource?: SessionCreateSource;
      },
    ) => {
      const normalizedProvider = provider
        ? normalizeAgentProviderToSparkAgent(provider)
        : undefined;
      if (normalizedProvider) {
        persistLastSelectedAgentProvider(normalizedProvider);
      }

      set((state) =>
        updateWorkspaceState(
          state,
          workspacePath,
          (current) => {
            const nextSelectedProvider = normalizeAgentProviderToSparkAgent(
              normalizedProvider ?? current.selectedProvider,
            );
            const shouldResetSupplierForDraftProvider =
              Boolean(normalizedProvider) && nextSelectedProvider !== current.selectedProvider;
            const shouldClearSlashCommands =
              current.activeTaskId !== null || shouldResetSupplierForDraftProvider;
            const shouldInheritActiveTaskConfig =
              current.activeTaskId !== null && !shouldResetSupplierForDraftProvider;
            const activeTaskIdForInheritance = shouldInheritActiveTaskConfig
              ? current.activeTaskId
              : null;
            const cachedActiveTaskConfigOptions = activeTaskIdForInheritance
              ? current.taskConfigOptionsByTaskId[activeTaskIdForInheritance]
              : null;
            const inheritedConfigOptions = activeTaskIdForInheritance
              ? cachedActiveTaskConfigOptions && cachedActiveTaskConfigOptions.length > 0
                ? cachedActiveTaskConfigOptions
                : // Bug reason: the protocol-v4 current task's config may have completed only the workspace projection,
                  // and the legacy task cache is not yet written or is still the first-frame empty array. At that time the toolbar already shows
                  // current.configOptions, so the new draft must inherit from the current projection and must not prewarm without a seed.
                  current.configOptions
              : null;
            const inheritedDraftConfigOptions =
              inheritedConfigOptions && inheritedConfigOptions.length > 0
                ? cloneConfigOptions(inheritedConfigOptions)
                : null;
            const inheritedConfigOptionsStatus =
              current.activeTaskId && inheritedDraftConfigOptions
                ? (current.taskConfigOptionsStatusByTaskId[current.activeTaskId] ?? "ready")
                : current.configOptionsStatus;
            return {
              ...current,
              activeTaskId: null,
              // Re-entering the same project does not increment the invalidation version; the caller delivers the new open request after entering the draft.
              pluginUiOpenRequest: null,
              composerInitialization: undefined,
              draftProjectId: options?.projectId,
              draftTaskGroupId: options?.taskGroupId,
              // A new draft runs locally by default, and no longer shows the previous worktree creation record (§3.2).
              draftWorktree: null,
              draftWorktreeCreationId: null,
              // The same cwd can belong to multiple projects; switching project must not reuse the previous project's prewarmed runtime directory scope.
              draftRuntimeInvalidationVersion:
                current.draftRuntimeInvalidationVersion +
                Number(current.draftProjectId !== options?.projectId),
              draftCreateSource: options?.createSource ?? "session",
              draftRuntime: { status: "idle", error: null },
              // When clicking New Task from an existing task, the draft input box must inherit the current task's full config.
              // Otherwise a later workspace prepare would rebuild the draft by Team Plan / default model, bouncing another already-selected model back to GLM.
              ...(inheritedDraftConfigOptions
                ? {
                    configOptions: inheritedDraftConfigOptions,
                    configOptionsStatus: inheritedConfigOptionsStatus,
                  }
                : {}),
              draftError: null,
              modelSwitchRequestId: null,
              modelSwitchPending: false,
              modelSwitchStage: "idle",
              // Cmd/Ctrl+N or the task list "New task" used to switch only the store state, without explicitly handing focus back to the input box.
              // Electron menus and button clicks take focus first, so the user sees the draft already open, but the cursor comes back only after a beat.
              // Here the version number is incremented on every entry into the draft state, so that ChatView can actively focus the Lexical input box after the state switch completes.
              draftFocusVersion: current.draftFocusVersion + 1,
              optimisticMessages: [],
              // The new-task state (taskId=null) now also has its own unsent draft.
              // Here when switching to the draft state only the "transient state of this task creation" is reset, and the null-scope draft is not actively cleared,
              // so that when the user switches back to "New task" from taskA/B/C, they can continue editing what was not sent just now.
              // If a new draft kept the previous session's slashCommands, typing `/` would show commands left over from the old task.
              // But before, every "new task" cleared them unconditionally here, and repeated clicks in the draft state would clear the command list without triggering a backfill.
              // Clear only on "switching from task to draft" or "the provider really switching", to avoid collateral damage from repeated clicks in the same draft state.
              ...(shouldClearSlashCommands ? { slashCommands: [] } : {}),
              ...(normalizedProvider ? { selectedProvider: nextSelectedProvider } : {}),
              ...(shouldResetSupplierForDraftProvider
                ? {
                    // Some "new task" entries pass the current selectedProvider back into startDraft.
                    // If the supplier were force-reset when the provider did not actually change, a torn state would appear: "a custom model is shown but the custom option is locked".
                    // Here it returns to native only when the provider really switches, to avoid a same-provider new draft hurting the existing supplier context.
                    selectedSupplierKey: buildNativeSupplierKey(nextSelectedProvider),
                    isGhostSupplier: false,
                    supplierMismatchReason: null,
                  }
                : {}),
            };
          },
          workspaceIdentity,
        ),
      );
    },

    bindRuntimeProvider: (
      workspacePath: string,
      provider: SparkProvider,
      workspaceIdentity?: string,
    ) =>
      set((state) =>
        updateWorkspaceState(
          state,
          workspacePath,
          (current) => ({
            ...current,
            selectedProvider: normalizeAgentProviderToSparkAgent(provider),
          }),
          workspaceIdentity,
        ),
      ),

    setModelSelectionResolution: (
      workspacePath: string,
      resolution: Pick<
        ModelSelectionResolution,
        "selectedSupplierKey" | "isGhostSupplier" | "supplierMismatchReason"
      >,
      workspaceIdentity?: string,
    ) => {
      set((state) =>
        updateWorkspaceState(
          state,
          workspacePath,
          (current) => ({
            ...current,
            selectedSupplierKey: resolution.selectedSupplierKey,
            isGhostSupplier: resolution.isGhostSupplier,
            supplierMismatchReason: resolution.supplierMismatchReason,
          }),
          workspaceIdentity,
        ),
      );
    },

    setWorkspaceInitState: (
      workspacePath: string,
      status: SparkWorkspaceInitStatus,
      error?: string | null,
      workspaceIdentity?: string,
    ) => {
      set((state) =>
        updateWorkspaceState(
          state,
          workspacePath,
          (current) => ({
            ...current,
            workspaceInit: {
              ...getWorkspaceInitState(current),
              status,
              error: error ?? null,
            },
          }),
          workspaceIdentity,
        ),
      );
    },

    setWorkspaceInitAttempts: (
      workspacePath: string,
      attempts: number,
      workspaceIdentity?: string,
    ) => {
      set((state) =>
        updateWorkspaceState(
          state,
          workspacePath,
          (current) => ({
            ...current,
            workspaceInit: {
              ...getWorkspaceInitState(current),
              attempts,
            },
          }),
          workspaceIdentity,
        ),
      );
    },

    setTaskState: (
      workspacePath: string,
      status: SparkTaskRuntimeStatus,
      error?: string | null,
      workspaceIdentity?: string,
    ) => {
      set((state) =>
        updateWorkspaceState(
          state,
          workspacePath,
          (current) => ({
            ...current,
            draftRuntime: {
              status,
              error: error ?? null,
            },
          }),
          workspaceIdentity,
        ),
      );
    },

    setDraftError: (
      workspacePath: string,
      error: SparkUiError | null,
      workspaceIdentity?: string,
    ) => {
      set((state) =>
        updateWorkspaceState(
          state,
          workspacePath,
          (current) => ({
            ...current,
            // When the first send fails in the draft state there is no taskId yet, and if the error stayed only in component memory,
            // it would not be visible after switching to another page and back. A separate workspace-level draftError is saved,
            // ensuring that an "error of a task not yet created" can also continue to be shown in the current workspace.
            draftError: error,
          }),
          workspaceIdentity,
        ),
      );
    },

    startModelSwitch: (
      workspacePath: string,
      requestId: string,
      stage: ModelSwitchStage = "settingModel",
      workspaceIdentity?: string,
      options?: { pending?: boolean },
    ) => {
      set((state) =>
        updateWorkspaceState(
          state,
          workspacePath,
          (current) => ({
            ...current,
            modelSwitchRequestId: requestId,
            // An ordinary session/setModel has already updated the UI optimistically, and only needs the requestId to prevent an old reply from overwriting the new selection.
            // Only heavy paths such as the custom provider and runtime restart need to put the toolbar into loading.
            modelSwitchPending: options?.pending ?? true,
            modelSwitchStage: stage,
          }),
          workspaceIdentity,
        ),
      );
    },

    updateModelSwitchStage: (
      workspacePath: string,
      requestId: string,
      stage: ModelSwitchStage,
      workspaceIdentity?: string,
    ) => {
      set((state) =>
        updateWorkspaceState(
          state,
          workspacePath,
          (current) => {
            if (current.modelSwitchRequestId !== requestId) {
              return current;
            }

            return {
              ...current,
              modelSwitchStage: stage,
            };
          },
          workspaceIdentity,
        ),
      );
    },

    finishModelSwitch: (workspacePath: string, requestId: string, workspaceIdentity?: string) => {
      set((state) =>
        updateWorkspaceState(
          state,
          workspacePath,
          (current) => {
            if (current.modelSwitchRequestId !== requestId) {
              return current;
            }

            return {
              ...current,
              modelSwitchRequestId: null,
              modelSwitchPending: false,
              modelSwitchStage: "idle",
            };
          },
          workspaceIdentity,
        ),
      );
    },

    setConfigOptions: (
      workspacePath: string,
      options: SparkConfigOption[],
      workspaceIdentity?: string,
    ) => {
      set((state) => {
        const current = getWorkspaceState(state, workspacePath, workspaceIdentity);
        const normalizedOptions = normalizeConfigOptions(options);
        const skipped = areConfigOptionsEquivalent(current.configOptions, normalizedOptions);
        if (skipped) {
          // With no API key / an unavailable old model, the toolbar recovery effect would commit the same empty model config multiple times.
          // An equivalent config should not trigger a workspace-level store notification, otherwise ChatInputToolbar would call setConfigOptions again in an effect.
          return state;
        }

        return updateWorkspaceState(
          state,
          workspacePath,
          (current) => ({
            ...current,
            // startDraft first saves the prewarm seed of the active task, and the async directory hydration afterwards reaches here.
            // A directory refresh is not the end of the draft lifecycle and must not clear the seed, otherwise createSession would fall back to the global default model.
            configOptions: normalizedOptions,
          }),
          workspaceIdentity,
        );
      });
    },

    setConfigOptionsStatus: (
      workspacePath: string,
      status: "idle" | "loading" | "ready" | "error",
      workspaceIdentity?: string,
    ) => {
      set((state) =>
        updateWorkspaceState(
          state,
          workspacePath,
          (current) => ({
            ...current,
            configOptionsStatus: status,
          }),
          workspaceIdentity,
        ),
      );
    },

    setSlashCommands: (
      workspacePath: string,
      commands: SparkSlashCommand[],
      workspaceIdentity?: string,
    ) => {
      set((state) =>
        updateWorkspaceState(
          state,
          workspacePath,
          (current) => ({
            ...current,
            slashCommands: commands,
          }),
          workspaceIdentity,
        ),
      );
    },

    setCurrentModeId: (
      workspacePath: string,
      modeId: string | null,
      workspaceIdentity?: string,
    ) => {
      set((state) =>
        updateWorkspaceState(
          state,
          workspacePath,
          (current) => {
            const nextConfigOptions = updateCurrentModeConfigOption(current.configOptions, modeId);
            const activeTaskPatch = updateActiveTaskConfigOptions(current, (options) =>
              updateCurrentModeConfigOption(options, modeId),
            );
            if (nextConfigOptions === current.configOptions && !activeTaskPatch) {
              return current;
            }
            return {
              ...current,
              configOptions: nextConfigOptions,
              // The active task run state ignores workspace_config_options_update,
              // and first-send/restore may first write a task config containing only model.
              // mode_update is the session source of truth, and must be added to the task config bucket in sync, otherwise the mode entry would disappear after sending.
              ...activeTaskPatch,
            };
          },
          workspaceIdentity,
        ),
      );
    },

    bumpTaskListVersion: (workspacePath: string, workspaceIdentity?: string) => {
      set((state) =>
        updateWorkspaceState(
          state,
          workspacePath,
          (current) => ({
            ...current,
            taskListVersion: current.taskListVersion + 1,
          }),
          workspaceIdentity,
        ),
      );
    },

    setTaskListCache: (
      workspacePath: string,
      tasks: SparkTaskMeta[],
      workspaceIdentity?: string,
    ) => {
      set((state) =>
        updateWorkspaceState(
          state,
          workspacePath,
          (current) => ({
            ...current,
            taskListCache: tasks,
            // The real source of unread has been unified into task meta.unreadAt.
            // The list cache is no longer rebuilt here into another "unread source of truth", to avoid cache refresh and local optimistic updates fighting each other.
            taskUnreadByTaskId: current.taskUnreadByTaskId,
          }),
          workspaceIdentity,
        ),
      );
    },

    setTaskUnreadIndicator: (
      workspacePath: string,
      taskId: string,
      hasUnread: boolean,
      workspaceIdentity?: string,
    ) => {
      set((state) =>
        updateWorkspaceState(
          state,
          workspacePath,
          (current) => {
            const optimisticTaskMeta = current.optimisticTaskListByTaskId[taskId];
            const cachedTaskMeta = current.taskListCache?.find((task) => task.taskId === taskId);
            const baseTaskMeta = optimisticTaskMeta ?? cachedTaskMeta;
            const currentHasUnread = current.taskUnreadByTaskId[taskId] === true;
            const currentUnreadAt = optimisticTaskMeta?.unreadAt ?? cachedTaskMeta?.unreadAt;

            if (hasUnread) {
              const nextUnreadAt = baseTaskMeta?.unreadAt ?? Date.now();
              if (currentHasUnread && currentUnreadAt === nextUnreadAt) {
                return current;
              }

              const nextOptimisticTaskListByTaskId = baseTaskMeta
                ? {
                    ...current.optimisticTaskListByTaskId,
                    [taskId]: {
                      ...baseTaskMeta,
                      unreadAt: nextUnreadAt,
                    },
                  }
                : current.optimisticTaskListByTaskId;

              return {
                ...current,
                optimisticTaskListByTaskId: nextOptimisticTaskListByTaskId,
                taskUnreadByTaskId: {
                  ...current.taskUnreadByTaskId,
                  [taskId]: true,
                },
              };
            }

            if (!currentHasUnread && currentUnreadAt === undefined) {
              // After a permission confirmation, both the local response and the stream response clear unread once.
              // When it is already read, reuse the workspace state directly, to avoid pointless refreshes of the task list and ChatView.
              return current;
            }

            const { [taskId]: _removedTaskUnread, ...restTaskUnreadByTaskId } =
              current.taskUnreadByTaskId;
            const nextOptimisticTaskListByTaskId = baseTaskMeta
              ? {
                  ...current.optimisticTaskListByTaskId,
                  [taskId]: {
                    ...baseTaskMeta,
                    unreadAt: undefined,
                  },
                }
              : current.optimisticTaskListByTaskId;

            return {
              ...current,
              optimisticTaskListByTaskId: nextOptimisticTaskListByTaskId,
              taskUnreadByTaskId: restTaskUnreadByTaskId,
            };
          },
          workspaceIdentity,
        ),
      );
    },
  };
}
