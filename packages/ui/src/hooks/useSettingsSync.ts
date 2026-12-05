/* eslint-disable max-lines -- The settings sync flow aggregates the discovery, selection and import state machines, and maintaining them in one place makes issues easier to locate */
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import type {
  SettingsSyncCategory,
  SettingsSyncDiscoveryResult,
  SettingsSyncImportResult,
  SettingsSyncSelection,
} from "@spark/shared";
import { logger } from "@/logger.js";
import { useServices } from "@/hooks/useServices.js";
import { useSparkSessionService } from "@/hooks/useSparkSessionService.js";
import { invalidateDeferredDraftSessionForSkillChange } from "@/lib/sparkDraftSkillInvalidation.js";
import type { SettingsSyncUiState, SettingsSyncUiTask } from "@/settings-sync/types.js";

const IMPORTING_TASK_DELAY_MS = 320;
const FORCE_SHOW_ONBOARDING_ON_EVERY_REFRESH = false;
// Spark: no automatic first-run scan of other tools' settings or chat history (Claude Code import was
// removed by his decision). The Data Sync page can still open the import by hand. Set true to bring back.
const SPARK_FIRST_RUN_IMPORT_SCAN = false;

/** The first-launch auto detection and a manual reopen from the settings page handle an "empty discovery" differently. */
type LoadDiscoveryIntent = "firstRun" | "manual";

function createInitialState(): SettingsSyncUiState {
  return {
    open: false,
    loading: false,
    importing: false,
    step: "selection",
    discovery: null,
    selectedKeys: [],
    tasks: [],
    result: null,
    workspaceRequiredCount: 0,
    error: null,
  };
}

function getSelectionKey(agent: string, category: string): string {
  return `${agent}:${category}`;
}

/**
 * First-launch Onboarding agent settings: model providers (providers) only; skills and plugins are neither shown nor migrated.
 */
function visibleCategoriesForOnboarding(): SettingsSyncCategory[] {
  return ["providers"];
}

function normalizeDiscovery(discovery: SettingsSyncDiscoveryResult): SettingsSyncDiscoveryResult {
  return {
    agents: discovery.agents.map((agent) => {
      const categoryMap = new Map(
        agent.categories.map((category) => [category.category, category]),
      );
      const categories = visibleCategoriesForOnboarding().map((category) => {
        const existing = categoryMap.get(category);
        if (existing) {
          return existing;
        }
        return {
          category,
          discoveredCount: 0,
          importableCount: 0,
          selectedByDefault: false,
        };
      });
      return {
        ...agent,
        categories,
      };
    }),
  };
}

function buildDefaultSelectedKeys(discovery: SettingsSyncDiscoveryResult): string[] {
  return discovery.agents.flatMap((agent) =>
    agent.categories
      .filter((category) => category.selectedByDefault && category.discoveredCount > 0)
      .map((category) => getSelectionKey(agent.agent, category.category)),
  );
}

function buildTasks(
  discovery: SettingsSyncDiscoveryResult,
  selectedKeys: string[],
): SettingsSyncUiTask[] {
  const selected = new Set(selectedKeys);
  return discovery.agents.flatMap((agent) =>
    agent.categories
      .filter((category) => selected.has(getSelectionKey(agent.agent, category.category)))
      .map((category) => ({
        id: getSelectionKey(agent.agent, category.category),
        agent: agent.agent,
        category: category.category,
        discoveredCount: category.discoveredCount,
        status: "pending" as const,
      })),
  );
}

function buildStateSelections(selectedKeys: string[]): SettingsSyncSelection[] {
  return selectedKeys.map((key) => {
    const [agent, category] = key.split(":");
    return {
      agent: agent as SettingsSyncSelection["agent"],
      category: category as SettingsSyncSelection["category"],
    };
  });
}

function countSelectionItems(selection: SettingsSyncSelection): number {
  return (
    selection.skillPaths?.length ??
    selection.commandPaths?.length ??
    selection.pluginPaths?.length ??
    selection.mcpServerPaths?.length ??
    1
  );
}

function buildTasksFromSelections(selections: SettingsSyncSelection[]): SettingsSyncUiTask[] {
  return selections.map((selection, index) => ({
    id: `${selection.agent}:${selection.category}:${selection.sourceScope ?? "all"}:${selection.targetScope ?? "auto"}:${index}`,
    agent: selection.agent,
    category: selection.category,
    discoveredCount: countSelectionItems(selection),
    status: "pending" as const,
  }));
}

/** Whether the import target or source is a project selection: with no open project there is nowhere to read or write. */
function selectionRequiresWorkspace(selection: SettingsSyncSelection): boolean {
  return selection.targetScope === "project" || selection.sourceScope === "project";
}

/**
 * Merges results in the original order of selections: items that need a project are recorded as failed, and the rest take the import service's results in turn.
 * applyTaskResults aligns tasks by the order in which agent:category appears, so the order must be consistent with selections.
 */
function mergeWorkspaceRequiredResults(
  selections: SettingsSyncSelection[],
  blocked: ReadonlySet<SettingsSyncSelection>,
  imported: SettingsSyncImportResult,
): SettingsSyncImportResult {
  const importedResults = [...imported.taskResults];
  const taskResults = selections.flatMap((selection) => {
    if (!blocked.has(selection)) {
      const next = importedResults.shift();
      return next ? [next] : [];
    }
    const failedCount = countSelectionItems(selection);
    return [
      {
        agent: selection.agent,
        category: selection.category,
        status: "failed" as const,
        importedCount: 0,
        skippedCount: 0,
        failedCount,
      },
    ];
  });
  const blockedCount = [...blocked].reduce(
    (sum, selection) => sum + countSelectionItems(selection),
    0,
  );
  return {
    successCount: imported.successCount,
    skippedCount: imported.skippedCount,
    failedCount: imported.failedCount + blockedCount,
    taskResults: [...taskResults, ...importedResults],
  };
}

const EMPTY_IMPORT_RESULT: SettingsSyncImportResult = {
  successCount: 0,
  skippedCount: 0,
  failedCount: 0,
  taskResults: [],
};

function normalizeError(error: unknown): string {
  if (error instanceof Error) {
    return error.message;
  }
  return String(error);
}

function applyTaskResults(
  tasks: SettingsSyncUiTask[],
  result: SettingsSyncImportResult,
): SettingsSyncUiTask[] {
  const taskResultQueues = new Map<string, SettingsSyncImportResult["taskResults"]>();
  for (const task of result.taskResults) {
    const key = `${task.agent}:${task.category}`;
    taskResultQueues.set(key, [...(taskResultQueues.get(key) ?? []), task]);
  }
  return tasks.map((task) => {
    const matched = taskResultQueues.get(`${task.agent}:${task.category}`)?.shift();
    return matched ? { ...task, status: matched.status } : { ...task, status: "skipped" };
  });
}

export function useSettingsSync(params: { workspacePath?: string; workspaceIdentity?: string }) {
  const { settingsSyncService } = useServices();
  const sparkSessionService = useSparkSessionService(
    params.workspacePath,
    undefined,
    params.workspaceIdentity,
  );
  const runningImportRef = useRef(0);
  const discoveryRequestRef = useRef(0);
  const [state, setState] = useState<SettingsSyncUiState>(createInitialState);

  const loadDiscovery = useCallback(
    async (intent: LoadDiscoveryIntent = "firstRun", requestId = ++discoveryRequestRef.current) => {
      if (!params.workspacePath) {
        return;
      }

      // A first-launch response used to overwrite the manual window; a response after closing or a workspace switch would also revive the old UI.
      // Each detection commits only to its own request generation, and even a queued React updater must recheck.
      const isCurrent = () => discoveryRequestRef.current === requestId;
      const updateState = (update: (current: SettingsSyncUiState) => SettingsSyncUiState) =>
        setState((current) => (isCurrent() ? update(current) : current));
      updateState((current) => ({ ...current, loading: true, error: null }));

      try {
        const rawDiscovery = await settingsSyncService.detect({
          workspacePath: params.workspacePath,
          workspaceIdentity: params.workspaceIdentity,
        });
        if (!isCurrent()) return;
        const discovery = normalizeDiscovery(rawDiscovery);
        if (discovery.agents.length === 0) {
          if (intent === "manual") {
            // Clicking "Migrate" on the data sync page reopens and runs detect again; if an empty result followed the first-launch logic it would reset open to false,
            // and the user would see the dialog flash and close at once. A manual open should keep the wizard's first step "Sessions", so the user can still go through flows such as session migration.
            updateState((current) => ({
              ...current,
              open: true,
              loading: false,
              step: "selection",
              discovery,
              selectedKeys: [],
              tasks: [],
              result: null,
              error: null,
            }));
            logger.info("[settings-sync] discovery empty, keep onboarding open (manual)", {
              workspacePath: params.workspacePath,
            });
            return;
          }
          // After third-party agent migration was removed, first-launch detection returns an empty result.
          // An empty result should not open an onboarding dialog with nothing to act on, and should be marked as handled directly.
          await settingsSyncService.markFirstRunPromptHandled();
          if (!isCurrent()) return;
          updateState(createInitialState);
          logger.info("[settings-sync] discovery empty, prompt handled", {
            workspacePath: params.workspacePath,
          });
          return;
        }
        const selectedKeys = buildDefaultSelectedKeys(discovery);
        updateState((current) => ({
          ...current,
          open: true,
          loading: false,
          step: "selection",
          discovery,
          selectedKeys,
          tasks: [],
          result: null,
          error: null,
        }));
        logger.info("[settings-sync] discovery loaded", {
          workspacePath: params.workspacePath,
          agentCount: discovery.agents.length,
          selectedCount: selectedKeys.length,
        });
      } catch (error) {
        if (!isCurrent()) return;
        const message = normalizeError(error);
        logger.error("[settings-sync] discovery failed", {
          workspacePath: params.workspacePath,
          error: message,
        });
        updateState((current) => ({
          ...current,
          open: true,
          loading: false,
          error: message,
        }));
      }
    },
    [params.workspaceIdentity, params.workspacePath, settingsSyncService],
  );

  useEffect(() => {
    const requestId = ++discoveryRequestRef.current;
    const cancel = () => {
      discoveryRequestRef.current += 1;
    };
    // A new workspace must not reuse the previous workspace's detection result or loading state.
    setState(createInitialState());
    if (!params.workspacePath) {
      return cancel;
    }

    if (!SPARK_FIRST_RUN_IMPORT_SCAN) {
      return cancel;
    }

    if (FORCE_SHOW_ONBOARDING_ON_EVERY_REFRESH) {
      void loadDiscovery("firstRun", requestId);
      return cancel;
    }

    void (async () => {
      try {
        // The onboarding dialog is a "first-launch hint", not an ordinary refresh hint.
        // During the debugging phase it popped up every time a workspace was entered, and a user who had skipped it was still interrupted repeatedly.
        // Here the handled state is read first, and detection and display continue only when the first one has not yet been consumed.
        const promptState = await settingsSyncService.getFirstRunPromptState();
        if (discoveryRequestRef.current !== requestId) {
          return;
        }

        if (promptState.handled) {
          setState((current) =>
            discoveryRequestRef.current === requestId ? createInitialState() : current,
          );
          return;
        }

        await loadDiscovery("firstRun", requestId);
      } catch (error) {
        if (discoveryRequestRef.current !== requestId) return;
        const message = normalizeError(error);
        logger.error("[settings-sync] first run prompt state failed", {
          workspacePath: params.workspacePath,
          error: message,
        });
        setState((current) =>
          discoveryRequestRef.current === requestId
            ? { ...current, open: true, loading: false, error: message }
            : current,
        );
      }
    })();

    return cancel;
  }, [loadDiscovery, params.workspacePath, settingsSyncService]);

  const selectedCount = state.selectedKeys.length;
  const taskProgress = useMemo(() => {
    if (state.tasks.length === 0) return 0;
    const completedCount = state.tasks.filter(
      (task) => task.status !== "pending" && task.status !== "running",
    ).length;
    return Math.round((completedCount / state.tasks.length) * 100);
  }, [state.tasks]);

  const close = useCallback(() => {
    discoveryRequestRef.current += 1;
    runningImportRef.current += 1;
    setState((current) => ({ ...current, open: false, loading: false, importing: false }));
    if (FORCE_SHOW_ONBOARDING_ON_EVERY_REFRESH) {
      return;
    }
    // "Closing onboarding" itself means the user has handled this first-launch hint,
    // and whether they start directly or skip the migration, it should be persisted immediately, so it does not pop up again on the next launch.
    void settingsSyncService.markFirstRunPromptHandled().catch((error) => {
      logger.error("[settings-sync] mark first run prompt handled failed", {
        workspacePath: params.workspacePath,
        error: normalizeError(error),
      });
    });
  }, [params.workspacePath, settingsSyncService]);

  const reopen = useCallback(() => {
    const requestId = ++discoveryRequestRef.current;
    setState((current) => ({ ...current, open: true, loading: false }));
    // A manual open takes over first-launch detection; it must not be blocked by an old loading, and must not start side effects inside an updater.
    if (!state.discovery && params.workspacePath) {
      void loadDiscovery("manual", requestId);
    }
  }, [loadDiscovery, params.workspacePath, state.discovery]);

  const toggleSelection = useCallback((key: string) => {
    setState((current) => {
      const set = new Set(current.selectedKeys);
      if (set.has(key)) {
        set.delete(key);
      } else {
        set.add(key);
      }
      return {
        ...current,
        selectedKeys: [...set],
      };
    });
  }, []);

  const setAgentSelection = useCallback((agent: string, checked: boolean) => {
    setState((current) => {
      if (!current.discovery) {
        return current;
      }
      const next = new Set(current.selectedKeys);
      const targetAgent = current.discovery.agents.find((item) => item.agent === agent);
      if (!targetAgent) {
        return current;
      }
      for (const category of targetAgent.categories) {
        const key = getSelectionKey(agent, category.category);
        if (checked) {
          next.add(key);
        } else {
          next.delete(key);
        }
      }
      return {
        ...current,
        selectedKeys: [...next],
      };
    });
  }, []);

  const setCategorySelectionAllAgents = useCallback(
    (category: SettingsSyncCategory, checked: boolean) => {
      setState((current) => {
        if (!current.discovery) {
          return current;
        }
        const next = new Set(current.selectedKeys);
        for (const agentSummary of current.discovery.agents) {
          if (!agentSummary.categories.some((c) => c.category === category)) {
            continue;
          }
          const key = getSelectionKey(agentSummary.agent, category);
          if (checked) {
            next.add(key);
          } else {
            next.delete(key);
          }
        }
        return {
          ...current,
          selectedKeys: [...next],
        };
      });
    },
    [],
  );

  const startImportWithAdditionalSelections = useCallback(
    async (
      additionalSelections: SettingsSyncSelection[] = [],
      options: { includeCurrentSelections?: boolean } = {},
    ) => {
      const includeCurrentSelections = options.includeCurrentSelections ?? true;
      // The data migration wizard can temporarily hide the agent settings step; when hidden, the providers selected by default must not be imported covertly.
      const stateSelections =
        includeCurrentSelections && state.discovery ? buildStateSelections(state.selectedKeys) : [];
      const selections: SettingsSyncSelection[] = [...stateSelections, ...additionalSelections];
      if (selections.length === 0) {
        return;
      }
      discoveryRequestRef.current += 1;
      // Fix (decision 24): it used to return directly when there was no workspacePath, so entering from "Migrate" on the data sync page
      // silently skipped the whole skills / MCP / commands import, while the result page still showed completion. The import service supports having no project:
      // user-level items are imported as usual; items that need a project are not imported, recorded as failed and counted, and the completion page states the reason.
      const workspaceRequired = new Set(
        params.workspacePath ? [] : selections.filter(selectionRequiresWorkspace),
      );
      const importableSelections = selections.filter(
        (selection) => !workspaceRequired.has(selection),
      );
      const workspaceRequiredCount = [...workspaceRequired].reduce(
        (sum, selection) => sum + countSelectionItems(selection),
        0,
      );
      const runId = runningImportRef.current + 1;
      runningImportRef.current = runId;
      const initialTasks =
        state.discovery && includeCurrentSelections
          ? [
              ...buildTasks(state.discovery, state.selectedKeys),
              ...buildTasksFromSelections(additionalSelections),
            ]
          : buildTasksFromSelections(selections);

      setState((current) => ({
        ...current,
        loading: false,
        importing: true,
        step: "importing",
        tasks: initialTasks,
        result: null,
        workspaceRequiredCount,
        error: null,
      }));

      logger.info("[settings-sync] import started", {
        workspacePath: params.workspacePath,
        selections,
        workspaceRequiredCount,
      });

      const importPromise =
        importableSelections.length > 0
          ? settingsSyncService
              .importSelected({
                workspacePath: params.workspacePath,
                workspaceIdentity: params.workspaceIdentity,
                selections: importableSelections,
              })
              .then((imported) =>
                mergeWorkspaceRequiredResults(selections, workspaceRequired, imported),
              )
          : Promise.resolve(
              mergeWorkspaceRequiredResults(selections, workspaceRequired, EMPTY_IMPORT_RESULT),
            );

      for (let index = 0; index < initialTasks.length; index += 1) {
        if (runningImportRef.current !== runId) {
          return;
        }
        const task = initialTasks[index];
        if (!task) {
          continue;
        }
        setState((current) => ({
          ...current,
          tasks: current.tasks.map((item) =>
            item.id === task.id ? { ...item, status: "running" } : item,
          ),
        }));
        await new Promise((resolve) => setTimeout(resolve, IMPORTING_TASK_DELAY_MS));
      }

      try {
        const result = await importPromise;
        if (runningImportRef.current !== runId) {
          return;
        }

        if (selections.some((selection) => selection.category === "skills")) {
          await invalidateDeferredDraftSessionForSkillChange({
            workspacePath: params.workspacePath,
            workspaceIdentity: params.workspaceIdentity,
            reason: "settings-sync-skill-import",
          });
        }

        setState((current) => ({
          ...current,
          importing: false,
          step: "complete",
          result,
          tasks: applyTaskResults(current.tasks, result),
        }));
        logger.info("[settings-sync] import completed", {
          workspacePath: params.workspacePath,
          result,
        });
      } catch (error) {
        const message = normalizeError(error);
        if (runningImportRef.current !== runId) {
          return;
        }
        logger.error("[settings-sync] import failed", {
          workspacePath: params.workspacePath,
          error: message,
        });
        setState((current) => ({
          ...current,
          importing: false,
          step: "complete",
          error: message,
          tasks: current.tasks.map((task) => ({ ...task, status: "failed" })),
          result: {
            successCount: 0,
            skippedCount: 0,
            failedCount: current.tasks.length,
            taskResults: current.tasks.map((task) => ({
              agent: task.agent,
              category: task.category,
              status: "failed" as const,
              importedCount: 0,
              skippedCount: 0,
              failedCount: 1,
            })),
          },
        }));
      }
    },
    [
      params.workspaceIdentity,
      params.workspacePath,
      settingsSyncService,
      sparkSessionService,
      state.discovery,
      state.selectedKeys,
    ],
  );

  const startImport = useCallback(async () => {
    await startImportWithAdditionalSelections();
  }, [startImportWithAdditionalSelections]);

  const finish = useCallback(() => {
    close();
  }, [close]);

  return {
    state,
    selectedCount,
    taskProgress,
    actions: {
      close,
      reopen,
      reloadDiscovery: loadDiscovery,
      toggleSelection,
      setAgentSelection,
      setCategorySelectionAllAgents,
      startImport,
      startImportWithAdditionalSelections,
      finish,
    },
  };
}
