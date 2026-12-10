/* eslint-disable max-lines -- The onboarding dialog centrally orchestrates session migration, external import and the final execution state, and splitting it would add the complexity of passing state across steps */
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { Dialog, DialogContent, DialogDescription, DialogTitle } from "@/components/ui/dialog.js";
import { useClaudeSessionMigration } from "@/hooks/useClaudeSessionMigration.js";
import { useConfirmDialog } from "@/hooks/useConfirmDialog.js";
import { useSettingsSync } from "@/hooks/useSettingsSync.js";
import { useSparkIntl } from "@/i18n/IntlProvider.js";
import { getPathLeaf } from "@/lib/path.js";
import { logger } from "@/logger.js";
import {
  getOnboardingStepMessageKey,
  OnboardingWizardSidebar,
  OnboardingWizardFooter,
  OnboardingWizardHeader,
  type OnboardingWizardStep,
} from "@/onboarding/OnboardingDialogParts.js";
import {
  OnboardingExternalAgentImportStep,
  OnboardingMigrationStep,
  OnboardingSessionsStep,
  OnboardingFinishStep,
  type OnboardingWorkspaceCandidate,
} from "@/onboarding/OnboardingFlowParts.js";
import { OnboardingAgentsFileStep } from "@/onboarding/OnboardingAgentsFileStep.js";
import { useSparkStore } from "@/store/StoreProvider.js";
import {
  shouldAutoScanOnboardingSessions,
  useOnboardingMigration,
} from "@/onboarding/useOnboardingMigration.js";
import { useOnboardingAgentsFileMigration } from "@/onboarding/useOnboardingAgentsFileMigration.js";
import { useServices } from "@/hooks/useServices.js";
import { useExternalAgentImportCategoryState } from "@/settings/ExternalAgentImportDialog.js";

export { shouldAutoScanOnboardingSessions } from "@/onboarding/useOnboardingMigration.js";

const ONBOARDING_STEP_ORDER: OnboardingWizardStep[] = [
  "session",
  "skills-import",
  "mcp-import",
  // The plugin import step is not enabled.
  // "plugins-import",
  "commands-import",
  "agents-file",

  "migration",
];

export function OnboardingDialog(props: {
  workspacePath?: string;
  workspaceIdentity?: string;
  isDesktop?: boolean;
}) {
  const { intl } = useSparkIntl();
  const confirmDialog = useConfirmDialog();
  const settingsSync = useSettingsSync({
    workspacePath: props.workspacePath,
    workspaceIdentity: props.workspaceIdentity,
  });
  const sessionMigration = useClaudeSessionMigration({
    workspacePath: props.workspacePath ?? null,
    isDesktop: props.isDesktop,
  });
  const onboardingDialogRequested = useSparkStore((state) => state.onboardingDialogRequested);
  const clearOnboardingDialogRequest = useSparkStore((state) => state.clearOnboardingDialogRequest);
  const [wizardStep, setWizardStep] = useState<OnboardingWizardStep>("session");
  const [selectedWorkspacePaths, setSelectedWorkspacePaths] = useState<string[]>([]);
  const initializedWorkspaceSelectionRef = useRef(false);
  const autoScannedSessionStepRef = useRef(false);

  // There is no Scope selection in the onboarding phase, and target is always the workspace of the current context, injecting its service directly.
  const { settingsSyncService } = useServices();

  const skillsImportState = useExternalAgentImportCategoryState({
    category: "skills",
    enabled: wizardStep === "skills-import",
    settingsSyncService,
    workspacePath: props.workspacePath,
    workspaceIdentity: props.workspaceIdentity,
  });
  const mcpImportState = useExternalAgentImportCategoryState({
    category: "mcpServers",
    enabled: wizardStep === "mcp-import",
    settingsSyncService,
    workspacePath: props.workspacePath,
    workspaceIdentity: props.workspaceIdentity,
  });
  /*
   * The plugin import step is not enabled.
   * const pluginsImportState = useExternalAgentImportCategoryState({
   *   category: "plugins",
   *   enabled: wizardStep === "plugins-import",
   *   settingsSyncService,
   *   workspacePath: props.workspacePath,
   *   workspaceIdentity: props.workspaceIdentity,
   * });
   */
  const commandsImportState = useExternalAgentImportCategoryState({
    category: "commands",
    enabled: wizardStep === "commands-import",
    settingsSyncService,
    workspacePath: props.workspacePath,
    workspaceIdentity: props.workspaceIdentity,
  });
  const agentsFileMigration = useOnboardingAgentsFileMigration({
    enabled: wizardStep === "agents-file",
    workspacePath: props.workspacePath,
    workspaceIdentity: props.workspaceIdentity,
  });

  const workspaceCandidates = useMemo<OnboardingWorkspaceCandidate[]>(() => {
    const byWorkspace = new Map<string, OnboardingWorkspaceCandidate>();

    for (const candidate of sessionMigration.candidates) {
      const current = byWorkspace.get(candidate.workspacePath);
      if (current) {
        current.sessionCount += 1;
        continue;
      }

      byWorkspace.set(candidate.workspacePath, {
        workspacePath: candidate.workspacePath,
        label: getPathLeaf(candidate.workspacePath),
        sessionCount: 1,
      });
    }

    return [...byWorkspace.values()].sort((left, right) => right.sessionCount - left.sessionCount);
  }, [sessionMigration.candidates]);

  const externalImportSelections = useMemo(
    () => [
      ...skillsImportState.selections,
      ...mcpImportState.selections,
      ...commandsImportState.selections,
    ],
    [commandsImportState.selections, mcpImportState.selections, skillsImportState.selections],
  );
  const totalExternalImportSelectedCount =
    skillsImportState.selectedCount +
    mcpImportState.selectedCount +
    commandsImportState.selectedCount;
  const { finishExecution, resetFinishExecution } = useOnboardingMigration(
    wizardStep,
    selectedWorkspacePaths,
    externalImportSelections,
    sessionMigration,
    agentsFileMigration,
    settingsSync,
    // The proxy settings step is not enabled, and its default selection is not imported.
    { includeSettingsSelections: false },
  );

  useEffect(() => {
    if (!settingsSync.state.open) {
      setWizardStep("session");
      setSelectedWorkspacePaths([]);
      resetFinishExecution();
      initializedWorkspaceSelectionRef.current = false;
      autoScannedSessionStepRef.current = false;
      return;
    }
  }, [settingsSync.state.open, resetFinishExecution]);

  useEffect(() => {
    if (!onboardingDialogRequested) {
      return;
    }

    setWizardStep("session");
    resetFinishExecution();
    settingsSync.actions.reopen();
    clearOnboardingDialogRequest();
  }, [
    clearOnboardingDialogRequest,
    onboardingDialogRequested,
    resetFinishExecution,
    settingsSync.actions,
  ]);

  useEffect(() => {
    if (wizardStep !== "session") {
      autoScannedSessionStepRef.current = false;
    }
  }, [wizardStep]);

  useEffect(() => {
    // Reason for fix: when the welcome page was deleted, the `view === "wizard"` gate was deleted with it, while wizardStep starts as session,
    // and the component stays mounted, so every launch also scanned Claude history while the dialog was closed. Fix: auto-scan only while the dialog is open;
    // when closed, the effect above resets the flag, and it scans once more the next time it opens.
    if (
      !settingsSync.state.open ||
      !shouldAutoScanOnboardingSessions({
        wizardStep,
        supported: sessionMigration.supportState.supported,
        isScanning: sessionMigration.isScanning,
        candidateCount: sessionMigration.candidates.length,
        scanError: sessionMigration.scanError,
        hasAutoScannedInCurrentEntry: autoScannedSessionStepRef.current,
      })
    ) {
      return;
    }

    autoScannedSessionStepRef.current = true;
    void sessionMigration.scan();
  }, [
    sessionMigration.candidates.length,
    sessionMigration.isScanning,
    sessionMigration.scan,
    sessionMigration.scanError,
    sessionMigration.supportState.supported,
    settingsSync.state.open,
    wizardStep,
  ]);

  useEffect(() => {
    setSelectedWorkspacePaths((previous) => {
      const nextWorkspacePaths = [
        ...new Set(sessionMigration.candidates.map((candidate) => candidate.workspacePath)),
      ];

      if (nextWorkspacePaths.length === 0) {
        initializedWorkspaceSelectionRef.current = false;
        return [];
      }

      if (!initializedWorkspaceSelectionRef.current) {
        initializedWorkspaceSelectionRef.current = true;
        return nextWorkspacePaths;
      }

      return previous.filter((workspacePath) => nextWorkspacePaths.includes(workspacePath));
    });
  }, [sessionMigration.candidates]);

  const selectedWorkspaceCount = selectedWorkspacePaths.length;
  // Temporarily hide the proxy settings step in the data migration wizard, while not secretly counting the default-selected proxy settings into the migration tasks.
  const settingsTaskCount = 0;
  /** When there are neither sessions nor external import items, entering the migration step is forbidden. */
  const beginMigrationDisabled =
    selectedWorkspaceCount === 0 &&
    totalExternalImportSelectedCount === 0 &&
    !agentsFileMigration.selected;
  const settingsCompletedTaskCount = useMemo(
    () =>
      settingsSync.state.tasks.filter(
        (task) => task.status !== "pending" && task.status !== "running",
      ).length,
    [settingsSync.state.tasks],
  );
  const totalExecutionTaskCount =
    finishExecution.sessionTotalCount +
    finishExecution.agentsFileTotalCount +
    settingsTaskCount +
    externalImportSelections.length;
  const completedExecutionTaskCount =
    finishExecution.sessionCompletedCount +
    finishExecution.agentsFileCompletedCount +
    settingsCompletedTaskCount;
  const overallProgress =
    totalExecutionTaskCount > 0
      ? Math.round((completedExecutionTaskCount / totalExecutionTaskCount) * 100)
      : finishExecution.finished
        ? 100
        : 0;

  const stepMessageKey = getOnboardingStepMessageKey(wizardStep);
  const dialogTitle = intl.formatMessage({ id: `onboarding.step.${stepMessageKey}` });
  const dialogDescription =
    wizardStep === "agents-file"
      ? ""
      : intl.formatMessage({ id: `onboarding.stepDescription.${stepMessageKey}` });

  const toggleWorkspaceSelection = (workspacePath: string) => {
    setSelectedWorkspacePaths((previous) =>
      previous.includes(workspacePath)
        ? previous.filter((current) => current !== workspacePath)
        : [...previous, workspacePath],
    );
  };

  const clearWorkspaceSelection = () => {
    setSelectedWorkspacePaths([]);
  };

  const selectAllWorkspaces = () => {
    setSelectedWorkspacePaths(workspaceCandidates.map((workspace) => workspace.workspacePath));
  };

  const goToPreviousWizardStep = useCallback(() => {
    const currentIndex = ONBOARDING_STEP_ORDER.indexOf(wizardStep);
    if (currentIndex <= 0) {
      return;
    }
    setWizardStep(ONBOARDING_STEP_ORDER[currentIndex - 1] ?? "session");
  }, [wizardStep]);

  const goToNextWizardStep = useCallback(() => {
    const currentIndex = ONBOARDING_STEP_ORDER.indexOf(wizardStep);
    const nextStep = ONBOARDING_STEP_ORDER[currentIndex + 1];
    if (nextStep && nextStep !== "migration") {
      setWizardStep(nextStep);
    }
  }, [wizardStep]);

  const handleBeginMigration = useCallback(async () => {
    if (agentsFileMigration.selected) {
      const confirmed = await confirmDialog({
        confirmVariant: "destructive",
        title: intl.formatMessage({ id: "onboarding.agentsFile.confirmTitle" }),
        description: intl.formatMessage(
          { id: "onboarding.agentsFile.confirmDescription" },
          {
            source: agentsFileMigration.status?.sourcePath ?? "~/.claude/CLAUDE.md",
            target: agentsFileMigration.status?.targetPath ?? "~/.spark/AGENTS.md",
          },
        ),
        confirmLabel: intl.formatMessage({ id: "onboarding.agentsFile.confirmAction" }),
        cancelLabel: intl.formatMessage({ id: "common.cancel" }),
      });

      if (!confirmed) {
        logger.info("[OnboardingDialog] AGENTS.md migration canceled by user", {
          workspacePath: props.workspacePath ?? null,
          workspaceIdentity: props.workspaceIdentity ?? null,
        });
        return;
      }
    }

    setWizardStep("migration");
  }, [
    agentsFileMigration.selected,
    agentsFileMigration.status?.sourcePath,
    agentsFileMigration.status?.targetPath,
    confirmDialog,
    intl,
    props.workspaceIdentity,
    props.workspacePath,
  ]);

  const handleCloseRequest = useCallback(async () => {
    if (!finishExecution.running) {
      settingsSync.actions.close();
      return;
    }

    logger.info("[OnboardingDialog] migration close requested while running", {
      workspacePath: props.workspacePath ?? null,
      workspaceIdentity: props.workspaceIdentity ?? null,
      currentTaskLabel: finishExecution.currentTaskLabel,
      overallProgress,
    });

    const confirmed = await confirmDialog({
      title: intl.formatMessage({ id: "onboarding.migration.confirmCloseTitle" }),
      description: intl.formatMessage({
        id: "onboarding.migration.confirmCloseDescription",
      }),
      confirmLabel: intl.formatMessage({ id: "onboarding.migration.confirmCloseConfirm" }),
      cancelLabel: intl.formatMessage({ id: "common.cancel" }),
    });

    if (!confirmed) {
      logger.info("[OnboardingDialog] migration close canceled by user", {
        workspacePath: props.workspacePath ?? null,
        workspaceIdentity: props.workspaceIdentity ?? null,
      });
      return;
    }

    settingsSync.actions.close();
  }, [
    confirmDialog,
    finishExecution.currentTaskLabel,
    finishExecution.running,
    intl,
    overallProgress,
    props.workspaceIdentity,
    props.workspacePath,
    settingsSync.actions,
  ]);

  const renderWizardBody = () => {
    switch (wizardStep) {
      case "session":
        return (
          <OnboardingSessionsStep
            migration={sessionMigration}
            workspaceCandidates={workspaceCandidates}
            selectedWorkspacePaths={selectedWorkspacePaths}
            onToggleWorkspace={toggleWorkspaceSelection}
            onSelectAll={selectAllWorkspaces}
            onClearSelection={clearWorkspaceSelection}
          />
        );
      case "skills-import":
        return (
          <OnboardingExternalAgentImportStep
            category="skills"
            state={skillsImportState}
            workspacePath={props.workspacePath}
          />
        );
      case "mcp-import":
        return (
          <OnboardingExternalAgentImportStep
            category="mcpServers"
            state={mcpImportState}
            workspacePath={props.workspacePath}
          />
        );
      /*
       * The plugin import step is not enabled.
       * case "plugins-import":
       *   return (
       *     <OnboardingExternalAgentImportStep
       *       category="plugins"
       *       state={pluginsImportState}
       *       workspacePath={props.workspacePath}
       *     />
       *   );
       */
      case "commands-import":
        return (
          <OnboardingExternalAgentImportStep
            category="commands"
            state={commandsImportState}
            workspacePath={props.workspacePath}
          />
        );
      case "agents-file":
        return <OnboardingAgentsFileStep migration={agentsFileMigration} />;

      case "migration":
        return finishExecution.finished ? (
          <OnboardingFinishStep
            overallProgress={overallProgress}
            finishExecution={finishExecution}
            settingsImportedCount={settingsSync.state.result?.successCount ?? 0}
            settingsSkippedCount={settingsSync.state.result?.skippedCount ?? 0}
            settingsFailedCount={settingsSync.state.result?.failedCount ?? 0}
            settingsWorkspaceRequiredCount={settingsSync.state.workspaceRequiredCount}
          />
        ) : (
          <OnboardingMigrationStep
            overallProgress={overallProgress}
            finishExecution={finishExecution}
          />
        );
    }
  };

  return (
    <Dialog
      open={settingsSync.state.open}
      onOpenChange={(nextOpen) => {
        if (!nextOpen) {
          // While an onboarding migration is running, even though the top-right close button is hidden, Radix still responds to overlay clicks and Esc.
          // Previously a direct close here would instantly shut down a long-running migration task without the user getting a second confirmation; only after unifying into the confirm logic is it not closed by mistake.
          void handleCloseRequest();
        }
      }}
    >
      <DialogContent
        className="h-[calc(100vh-6rem)] max-w-4xl max-h-168 overflow-hidden rounded-2xl p-0"
        showCloseButton
        data-testid="onboarding-migration-dialog"
        data-wizard-step={wizardStep}
      >
        <DialogTitle className="sr-only">{dialogTitle}</DialogTitle>
        <DialogDescription className="sr-only">{dialogDescription}</DialogDescription>

        <div className="flex h-full min-h-0 min-w-0">
          <OnboardingWizardSidebar currentStep={wizardStep} />
          <div className="flex min-h-0 min-w-0 flex-1 flex-col gap-5 overflow-hidden p-6">
            <OnboardingWizardHeader title={dialogTitle} description={dialogDescription} />
            <div className="min-h-0 flex-1">{renderWizardBody()}</div>
            <OnboardingWizardFooter
              currentStep={wizardStep}
              selectedWorkspaceCount={selectedWorkspaceCount}
              settingsTaskCount={settingsTaskCount}
              finishRunning={finishExecution.running}
              finishReady={finishExecution.finished}
              onCancelFirstStep={settingsSync.actions.close}
              onBackStep={goToPreviousWizardStep}
              onNextStep={goToNextWizardStep}
              onBeginMigration={() => void handleBeginMigration()}
              onFinish={settingsSync.actions.finish}
              beginMigrationDisabled={beginMigrationDisabled}
            />
            {/*
              The proxy settings step in the data migration wizard is temporarily hidden, and the bulk select button is hidden along with the step.
              onAgentSettingsBulkToggle={toggleAgentSettingsBulk}
              agentSettingsBulkToggleDisabled={agentSettingsBulkToggleDisabled}
              agentSettingsBulkIsClear={agentSettingsFullySelected}
            */}
          </div>
        </div>
      </DialogContent>
    </Dialog>
  );
}
