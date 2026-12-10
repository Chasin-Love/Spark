import { memo, useCallback, useEffect, useMemo, useState } from "react";
import type {
  WorkflowRunArtifactSummary,
  WorkflowRunPendingQuestion,
} from "@spark/shared/forge-protocol-v4";
import { buildWorkflowTimeline } from "@/components/workflow-timeline/timeline-model.js";
import { workflowSubagentModelCardLabel } from "@/components/workflow-timeline/subagent-model-label.js";
import { workflowSummaryParts } from "@/components/workflow-timeline/timeline-summary.js";
import { WorkflowRunArtifactsSection } from "@/app-shell/WorkflowRunArtifactsSection.js";
import { WorkflowRunPhaseList } from "@/app-shell/WorkflowRunPhaseList.js";
import { WorkflowRunProvenance } from "@/app-shell/WorkflowRunProvenance.js";
import {
  WorkflowRunResultSections,
  WorkflowRunStatusHeader,
} from "@/app-shell/WorkflowRunSidePaneSections.js";
import {
  useWorkflowRunPaneSettings,
  workflowRunTabScope,
} from "@/app-shell/useWorkflowRunPaneSettings.js";
import { WorkflowRunSettingsPopover } from "@/components/workflow-timeline/WorkflowRunSettingsPopover.js";
import { WorkflowRunPaneSaveSlots } from "@/project-workflow/WorkflowRunPaneSaveSlots.js";
import { resolveWorkflowLaunchProvenance } from "@/app-shell/workflowRunLaunchProvenance.js";
import {
  describeWorkflowRunActionRejection,
  workflowRunActionRejectionMessageId,
  type WorkflowRunAction,
  type WorkflowRunActionRejection,
} from "@/app-shell/workflowRunActionRejection.js";
import { useWorkflowSubagentModelProviderName } from "@/hooks/useWorkflowSubagentModelProviderName.js";
import { useSparkIntl } from "@/i18n/IntlProvider.js";
import type {
  OpenScopedWorkflowActorSessionSideTabRequest,
  OpenScopedWorkflowArtifactSideTabRequest,
  OpenScopedWorkflowRunSideTabRequest,
  OpenScopedWorkflowWorkspaceSideTabRequest,
  WorkflowRunSidePaneTab,
} from "@/lib/workspaceSidePane.js";
import { logger } from "@/logger.js";
import {
  isWorkflowRunCancellable,
  isWorkflowRunResumable,
  workflowRunResultView,
  type WorkflowActorInstance,
} from "@/app-shell/workflowRunPanel.js";
import { useDynamicWorkflowAvailability } from "@/hooks/useDynamicWorkflowAvailability.js";
import { useWorkflowRunArtifacts } from "@/hooks/useWorkflowRunArtifacts.js";
import { createCommandEnvelope } from "@/v4/commandFactory.js";
import {
  buildWorkflowFillGraphByRunId,
  buildWorkflowGraphByToolCallId,
  resolveWorkflowRunGraphForRun,
} from "@/v4/workflowRunCardJoin.js";
import type { PaneWorkspaceScope } from "@/v4/paneLayoutStore.js";
import type { SessionLease } from "@/v4/sessionDataLayer.js";
import { useConversationProjection } from "@/v4/useConversationProjection.js";
import { useV4Conversation, V4PaneConversationProvider } from "@/v4/V4ConversationContext.js";

/**
 * A stably referenced empty list: the pendingQuestions key moves **in and out** (the whole key disappears once a question is answered);
 * the empty reference must be stable, or memoized child components re-render for nothing on every render.
 */
const EMPTY_QUESTIONS: readonly WorkflowRunPendingQuestion[] = [];
/** Same reasoning. The `artifacts` key is absent with zero artifacts, and it is one of the artifact hook's dependencies for re-querying journal. */
const EMPTY_ARTIFACTS: readonly WorkflowRunArtifactSummary[] = [];

const WorkflowRunContent = memo(function WorkflowRunContent({
  tab,
  onOpenWorkflowActorSession,
  onOpenWorkflowArtifact,
  onOpenWorkflowRun,
  onOpenWorkflowWorkspace,
}: {
  tab: WorkflowRunSidePaneTab;
  onOpenWorkflowActorSession?: (request: OpenScopedWorkflowActorSessionSideTabRequest) => void;
  onOpenWorkflowArtifact?: (request: OpenScopedWorkflowArtifactSideTabRequest) => void;
  /** "Superseded by run X" -> the successor run's details tab. */
  onOpenWorkflowRun?: (request: OpenScopedWorkflowRunSideTabRequest) => void;
  /** A script row on the spine -> the script transcript tab, landing on that stop. */
  onOpenWorkflowWorkspace?: (request: OpenScopedWorkflowWorkspaceSideTabRequest) => void;
}) {
  const { intl } = useSparkIntl();
  const { layer, sendCommand } = useV4Conversation();
  const [lease, setLease] = useState<SessionLease | null>(null);

  // The details page re-subscribes to the **parent session's** projection (per PlanDetailSidePane): run state is the parent session's authoritative projection,
  // not this panel's local query cache.
  useEffect(() => {
    const nextLease = layer.acquire(tab.parentSessionId);
    setLease(nextLease);
    return () => nextLease.release();
  }, [layer, tab.parentSessionId]);
  const state = useConversationProjection(lease);
  const snapshot = state.snapshot;
  // The workspace scope in the open request (actor / script / artifact / successor tabs all carry the same copy).
  const { remoteSessionId, workspaceIdentity, workspacePath } = tab;
  const tabScope = useMemo(
    () => workflowRunTabScope({ remoteSessionId, workspaceIdentity, workspacePath }),
    [remoteSessionId, workspaceIdentity, workspacePath],
  );

  const run = useMemo(
    () => snapshot?.workflowRuns?.runs.find((candidate) => candidate.runId === tab.runId),
    [snapshot?.workflowRuns, tab.runId],
  );
  // A successor (`run.supersededBy`) opens only if it is in the projection and carries its own originating row id: the open request's toolCallId is
  // the key the details page uses to find the graph, and a wrong one lands the successor's details page on "no such graph in history".
  const successor = useMemo(() => {
    const supersededBy = run?.supersededBy;
    if (supersededBy === undefined) return undefined;
    const candidate = snapshot?.workflowRuns?.runs.find((item) => item.runId === supersededBy);
    return candidate?.toolCallId === undefined ? undefined : candidate;
  }, [run?.supersededBy, snapshot?.workflowRuns]);
  const handleOpenSuccessor = useCallback(() => {
    if (successor?.toolCallId === undefined) return;
    onOpenWorkflowRun?.({
      ...tabScope,
      parentSessionId: tab.parentSessionId,
      toolCallId: successor.toolCallId,
      runId: successor.runId,
      ...(tab.workflowName ? { workflowName: tab.workflowName } : {}),
    });
  }, [onOpenWorkflowRun, successor, tab.parentSessionId, tab.workflowName, tabScope]);

  // The static graph is fetched by **originating toolCallId**: the same table as the round-end run card and
  // the script transcript - whether the graph hangs on the CreateWorkflow tool row or the direct launch round's metadata makes no difference. The row window is
  // bounded, and not finding the originating row in an old conversation is normal, not an error - there is simply no graph to give then.
  // A run amended out by "configure" borrows the predecessor's graph until its settings round lands (rule and reasons in resolveWorkflowRunGraph).
  // A filled run takes the valid script graph of its newest fill row (docs/dynamic-workflow/presentation.md "Holes on the timeline").
  const { graph, holeLabels } = useMemo(() => {
    const fills = buildWorkflowFillGraphByRunId(snapshot?.rows.window);
    const graphs = buildWorkflowGraphByToolCallId(snapshot?.rows.window);
    const runs = snapshot?.workflowRuns?.runs;
    return {
      graph: resolveWorkflowRunGraphForRun(graphs, fills, tab.toolCallId, tab.runId, runs),
      holeLabels: fills.get(tab.runId)?.holeLabels,
    };
  }, [snapshot?.rows.window, snapshot?.workflowRuns, tab.runId, tab.toolCallId]);

  // The provenance of a direct launch: scope, description, arguments and
  // "launched by you from the workflow hub". Present only for hub-launched runs; tool-path runs have no such section.
  const provenance = useMemo(
    () => resolveWorkflowLaunchProvenance(snapshot?.rows.window, tab.toolCallId),
    [snapshot?.rows.window, tab.toolCallId],
  );

  // One model, three consumers: the list and the summary row both start from it.
  const model = useMemo(
    () => (graph === undefined ? undefined : buildWorkflowTimeline(graph, run, holeLabels)),
    [graph, holeLabels, run],
  );
  // Sub-agent model: the status header's first row no longer carries a chip;
  // the model name became the summary row's first segment - this row was always "a few numbers about this run". Effort and canonical string go into the tooltip.
  const subagentModelProviderName = useWorkflowSubagentModelProviderName(
    tab.workspacePath,
    tab.workspaceIdentity,
  );
  const subagentModel = useMemo(
    () =>
      workflowSubagentModelCardLabel(run?.subagentModel, {
        formatMessage: intl.formatMessage.bind(intl),
        ...(subagentModelProviderName === undefined
          ? {}
          : { providerName: subagentModelProviderName }),
      }),
    [intl, run?.subagentModel, subagentModelProviderName],
  );
  const summaryParts = useMemo(
    () =>
      model === undefined || run === undefined
        ? undefined
        : workflowSummaryParts(
            intl.formatMessage.bind(intl),
            model,
            run,
            subagentModel === undefined ? {} : { subagentModelName: subagentModel.name },
          ),
    [intl, model, run, subagentModel],
  );

  const cancellable = isWorkflowRunCancellable(run);
  // The most recently denied Cancel / Resume. Once the run state
  // changes (really cancelled / really resumed / cold replay backfilled the settlement) the notice no longer applies and clears with the state change - "changed", not
  // "differs from then": when the state loops back to its original value, the old notice should not resurface either.
  const [rejection, setRejection] = useState<WorkflowRunActionRejection | undefined>(undefined);
  const runStatus = run?.status;
  useEffect(() => {
    setRejection(undefined);
  }, [runStatus]);
  const recordAck = useCallback(
    (action: WorkflowRunAction, ack: Parameters<typeof describeWorkflowRunActionRejection>[1]) => {
      const next = describeWorkflowRunActionRejection(action, ack);
      setRejection(next);
      if (next !== undefined) {
        logger.warn(`[workflow-run] ${action} was rejected`, {
          reasonCode: ack.reasonCode,
          runId: tab.runId,
          status: ack.status,
        });
      }
    },
    [tab.runId],
  );
  const rejectionView = useMemo(() => {
    if (rejection === undefined) return undefined;
    return {
      text: intl.formatMessage(
        { id: workflowRunActionRejectionMessageId(rejection) },
        { code: rejection.code },
      ),
      ...(rejection.message === undefined ? {} : { detail: rejection.message }),
    };
  }, [intl, rejection]);

  const handleCancel = useCallback(() => {
    // Cancel has exactly one path: the existing v4 cancelBackgroundWork {workId = runId}.
    void sendCommand(
      createCommandEnvelope({
        type: "cancelBackgroundWork",
        payload: { workId: tab.runId },
        sessionId: tab.parentSessionId,
      }),
    ).then((ack) => recordAck("cancel", ack));
  }, [recordAck, sendCommand, tab.parentSessionId, tab.runId]);

  // Resume availability reads only the projection's `resumable` state bit:
  // after a restart the projection is backfilled by CLI cold replay; no separate journal summary query here anymore.
  //
  // One more gray-rollout gate stacked on top: existing runs render as usual
  // - status header, timeline, artifacts, nothing missing - except Resume is tucked away, because pressing it really starts an engine.
  // While the snapshot is not ready, enabled is false and treated as a miss: better the button appears half a beat late than a button that could vanish at any moment.
  const { enabled: dynamicWorkflowEnabled } = useDynamicWorkflowAvailability();
  const resumable = isWorkflowRunResumable(run) && dynamicWorkflowEnabled;
  // "Configure": the same gray-rollout gate as Resume;
  // once accepted, the panel follows the workflow to the new run (useWorkflowRunPaneSettings).
  const settings = useWorkflowRunPaneSettings({
    enabled: dynamicWorkflowEnabled,
    run,
    runs: snapshot?.workflowRuns?.runs,
    sendCommand,
    sessionConfig: snapshot?.sessionId === tab.parentSessionId ? snapshot?.config : undefined,
    tab,
    ...(onOpenWorkflowRun === undefined ? {} : { onOpenWorkflowRun }),
  });
  const handleResume = useCallback(() => {
    // resume is a new v4 command (carries no baseRevision, same kind as cancel); workId = runId.
    // `name` feeds the subject of the post-resume completion notification - after a restart the original tool input is unavailable, and the display name on the tab is the only surviving source.
    void sendCommand(
      createCommandEnvelope({
        type: "resumeWorkflowRun",
        payload: {
          workId: tab.runId,
          ...(tab.workflowName?.trim() ? { name: tab.workflowName.trim() } : {}),
        },
        sessionId: tab.parentSessionId,
      }),
    ).then((ack) => {
      recordAck("resume", ack);
      // After acceptance the live projection flips back to running with run-started, the reducer strips resumable, and the button collapses naturally.
    });
  }, [recordAck, sendCommand, tab.parentSessionId, tab.runId, tab.workflowName]);

  const handleOpenActor = useCallback(
    (instance: WorkflowActorInstance) => {
      onOpenWorkflowActorSession?.({
        ...tabScope,
        parentSessionId: tab.parentSessionId,
        runId: tab.runId,
        ...(instance.sessionId ? { actorSessionId: instance.sessionId } : {}),
        siteId: instance.siteId,
        ordinal: instance.ordinal,
        ...(instance.name ? { actorName: instance.name } : {}),
      });
    },
    [onOpenWorkflowActorSession, tab.parentSessionId, tab.runId, tabScope],
  );

  // Script transcript: structured like actor - the row hands over only the phase id, and scope plus run identity are filled in here.
  const handleOpenWorkspace = useCallback(
    (phaseId: string) => {
      onOpenWorkflowWorkspace?.({
        ...tabScope,
        parentSessionId: tab.parentSessionId,
        toolCallId: tab.toolCallId,
        runId: tab.runId,
        ...(tab.workflowName ? { workflowName: tab.workflowName } : {}),
        phaseId,
      });
    },
    [
      onOpenWorkflowWorkspace,
      tab.parentSessionId,
      tab.runId,
      tab.toolCallId,
      tab.workflowName,
      tabScope,
    ],
  );

  // Landing: re-land on every open - `openedAt` refreshes with the open, so clicking the same stop again
  // changes the key and the list lands again.
  const landing = useMemo(
    () =>
      tab.focusPhaseId === undefined
        ? undefined
        : { key: `${tab.focusPhaseId}@${tab.openedAt ?? 0}`, phaseId: tab.focusPhaseId },
    [tab.focusPhaseId, tab.openedAt],
  );

  // Artifacts. The live projection carries only the latest version's metadata; spec and version history live in
  // journal, so the hook reads both - when `run` is not in the projection (cold recovery / evicted by the 8-run cap)
  // `live` is absent and the whole list goes through journal.
  const { artifacts } = useWorkflowRunArtifacts({
    sessionId: tab.parentSessionId,
    runId: tab.runId,
    ...(run === undefined ? {} : { live: run.artifacts ?? EMPTY_ARTIFACTS }),
  });
  const handleOpenArtifact = useCallback(
    (artifactId: string) => {
      // The card only emits intent (which artifact); session and workspace identity are filled in here - the same argument as actor transcript:
      // the card is scope-agnostic. **No version number**: opening lands on the latest version.
      //
      // This list is a merged view of live projection + journal, so both `contentType` and `sourcePath` keys are present:
      // the former lets the host open an html artifact directly as a browser tab, the latter saves the host a second journal query
      const artifact = artifacts.find((candidate) => candidate.id === artifactId);
      onOpenWorkflowArtifact?.({
        ...tabScope,
        parentSessionId: tab.parentSessionId,
        runId: tab.runId,
        artifactId,
        ...(artifact?.title === undefined ? {} : { title: artifact.title }),
        ...(artifact?.contentType === undefined ? {} : { contentType: artifact.contentType }),
        ...(artifact?.sourcePath === undefined ? {} : { sourcePath: artifact.sourcePath }),
      });
    },
    [artifacts, onOpenWorkflowArtifact, tab.parentSessionId, tab.runId, tabScope],
  );

  const result = workflowRunResultView(run);
  const pendingQuestions = run?.pendingQuestions ?? EMPTY_QUESTIONS;
  const runTitle = tab.workflowName?.trim() || intl.formatMessage({ id: "sidePane.workflowRun" });

  return (
    <div
      className="flex h-full min-h-0 flex-col bg-background"
      data-workflow-run-id={tab.runId}
      data-workflow-run-status={run?.status ?? "absent"}
    >
      {/* 「保存 / 再次运行」（docs/dynamic-workflow/transcript-and-notifications.md「Saving the run,
          and running it again"): the same controller as the completion card, so the same run says the same sentence in both places. */}
      <WorkflowRunPaneSaveSlots rows={snapshot?.rows.window} run={run} tab={tab}>
        {(slots) => (
          <WorkflowRunStatusHeader
            cancellable={cancellable}
            configureOpen={settings.popover.open}
            onCancel={handleCancel}
            {...(settings.configurable ? { onConfigureFrom: settings.popover.toggleFrom } : {})}
            {...(onOpenWorkflowRun === undefined || successor === undefined
              ? {}
              : { onOpenSuccessor: handleOpenSuccessor })}
            onResume={handleResume}
            {...(rejectionView === undefined ? {} : { rejection: rejectionView })}
            resumable={resumable}
            run={run}
            saveSlots={slots}
            {...(subagentModel === undefined ? {} : { subagentModel })}
            summaryParts={summaryParts}
            title={runTitle}
            usage={run?.usage}
          />
        )}
      </WorkflowRunPaneSaveSlots>

      {run === undefined || !settings.configurable ? null : (
        <WorkflowRunSettingsPopover
          anchorRef={settings.popover.anchorRef}
          host={settings.host}
          onAccepted={settings.onAccepted}
          onOpenChange={settings.popover.setOpen}
          open={settings.popover.open}
          run={run}
        />
      )}

      {provenance === undefined ? null : (
        <WorkflowRunProvenance
          meta={provenance.meta}
          {...(subagentModelProviderName === undefined
            ? {}
            : { providerName: subagentModelProviderName })}
          {...(provenance.startedAt === undefined ? {} : { startedAt: provenance.startedAt })}
        />
      )}

      <WorkflowRunResultSections result={result} />

      {/*
       * Stage list: the timeline reads as a vertical list,
       *           with escalated questions hanging under the asker's row. When the graph is not available (an old conversation cannot find the launch row), it says "graph unavailable".
       */}
      {graph !== undefined && model !== undefined ? (
        <WorkflowRunPhaseList
          graph={graph}
          model={model}
          pendingQuestions={pendingQuestions}
          run={run}
          {...(onOpenWorkflowActorSession === undefined ? {} : { onOpenActor: handleOpenActor })}
          {...(onOpenWorkflowWorkspace === undefined
            ? {}
            : { onOpenWorkspace: handleOpenWorkspace })}
          {...(landing === undefined ? {} : { landing })}
          {...(subagentModelProviderName === undefined ? {} : { subagentModelProviderName })}
        />
      ) : (
        <p
          className="flex-1 px-4 py-3 text-ui-xs text-foreground-subtle"
          data-testid="workflow-run-graph-unavailable"
        >
          {intl.formatMessage({ id: "chat.toolCall.workflow.run.graph.unavailable" })}
        </p>
      )}

      {/*
       * Artifacts section: outputs the script delivers to the **user** through `artifact.*`. The last section of the panel, expanded by default - it is
       *           the deliverable of this run, and also the most common reason users open this panel. With zero items the whole section is absent; runs that failed or were canceled
       *           render the same way (a run that died at step 12 may still have delivered a pdf). The `report` entry,
       *           event log and script source sections have been removed: technical details whose readers are the model and the CLI.
       */}
      {artifacts.length === 0 ? null : (
        <WorkflowRunArtifactsSection
          artifacts={artifacts}
          runId={tab.runId}
          sessionId={tab.parentSessionId}
          {...(onOpenWorkflowArtifact === undefined ? {} : { onOpenArtifact: handleOpenArtifact })}
        />
      )}
    </div>
  );
});

/**
 * The workflow run details page.
 *
 * The details page carries usage, control and deliverables; the graph itself went back to the tool card in the chat area, and what is drawn here is the same timeline model's
 * vertical list. It does **not replicate** the card's bounded display - everything outside the graph reads the `workflowRuns` authoritative projection,
 * and the artifact list reads journal directly.
 *
 * The panel presents only what the **user** needs to see. The `report` entries, event log and script source
 * sections have been removed - they are technical detail for the model and the CLI, not for the person sitting in front of this panel.
 * None of journal's read surfaces changed (event queries, report rows remain); only their display here was removed.
 */
export const WorkflowRunSidePane = memo(function WorkflowRunSidePane({
  tab,
  onOpenWorkflowActorSession,
  onOpenWorkflowArtifact,
  onOpenWorkflowRun,
  onOpenWorkflowWorkspace,
}: {
  tab: WorkflowRunSidePaneTab;
  /** A sub-agent row -> the actor transcript tab. Absent means the row is not clickable. */
  onOpenWorkflowActorSession?: (request: OpenScopedWorkflowActorSessionSideTabRequest) => void;
  /** An artifact card -> the full-size viewing tab. Absent means the card is not clickable. */
  onOpenWorkflowArtifact?: (request: OpenScopedWorkflowArtifactSideTabRequest) => void;
  /** "Superseded by run X" -> the successor run's details tab. Absent means that line is static text. */
  onOpenWorkflowRun?: (request: OpenScopedWorkflowRunSideTabRequest) => void;
  /** A script row -> the script transcript tab, landing on that stop. Absent means the row is not clickable. */
  onOpenWorkflowWorkspace?: (request: OpenScopedWorkflowWorkspaceSideTabRequest) => void;
}) {
  const scope = useMemo<PaneWorkspaceScope>(
    () => ({
      workspacePath: tab.workspacePath,
      ...(tab.workspaceIdentity ? { workspaceIdentity: tab.workspaceIdentity } : {}),
      ...(tab.remoteSessionId ? { remoteSessionId: tab.remoteSessionId } : {}),
    }),
    [tab.remoteSessionId, tab.workspaceIdentity, tab.workspacePath],
  );

  return (
    <V4PaneConversationProvider scope={scope}>
      <WorkflowRunContent
        tab={tab}
        {...(onOpenWorkflowActorSession === undefined ? {} : { onOpenWorkflowActorSession })}
        {...(onOpenWorkflowWorkspace === undefined ? {} : { onOpenWorkflowWorkspace })}
        {...(onOpenWorkflowArtifact === undefined ? {} : { onOpenWorkflowArtifact })}
        {...(onOpenWorkflowRun === undefined ? {} : { onOpenWorkflowRun })}
      />
    </V4PaneConversationProvider>
  );
});
