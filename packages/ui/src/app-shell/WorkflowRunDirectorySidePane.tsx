import { stationLampClass } from "@/components/workflow-timeline/WorkflowTimelineLedge.js";
import { memo, useEffect, useMemo, useState } from "react";
import type { WorkflowRunState } from "@spark/shared/zcode-protocol-v4";
import { WorkflowAgentFace } from "@/components/workflow-timeline/WorkflowAgentFace.js";
import { cn } from "@/components/lib/utils.js";
import {
  RUN_STATUS_TEXT,
  readWorkflowRunStopReason,
  workflowRunStopReasonMessageId,
} from "@/components/workflow-graph/run-status-presentation.js";
import { useWorkflowRunJournalSummaries } from "@/hooks/useWorkflowRunJournalSummaries.js";
import { useSparkIntl } from "@/i18n/IntlProvider.js";
import type {
  OpenScopedWorkflowRunSideTabRequest,
  WorkflowRunDirectorySidePaneTab,
} from "@/lib/workspaceSidePane.js";
import { formatTaskRelativeTime } from "@/lib/taskListItemPresentation.js";
import type { PaneWorkspaceScope } from "@/v4/paneLayoutStore.js";
import type { SessionLease } from "@/v4/sessionDataLayer.js";
import { V4PaneConversationProvider, useV4Conversation } from "@/v4/V4ConversationContext.js";
import { useConversationProjection } from "@/v4/useConversationProjection.js";
import {
  WORKFLOW_RUN_DIRECTORY_LIMIT,
  buildWorkflowRunDirectory,
  workflowRunDirectoryRefreshKey,
  type WorkflowRunDirectoryRow,
} from "@/v4/workflowRunDirectoryModel.js";

/**
 * A conversation's workflow run catalog. The three-step shape is character-identical to the subagent catalog: task list footer row -> this page -> the `workflow-run`
 * details page.
 *
 * **Rows render only journal summaries**: the discovery query returns `pending`/
 * `running` anyway, so both segments are complete; a live run's step count and duration live on the task list (right above the row you clicked) and the details page,
 * and this page does not repeat that live status.
 *
 * The projection it subscribes to provides both avatar status and the catalog freshness trigger. The first version was implemented
 * as "no session lease, no projection subscription", so the page had no signal at all: the hook settled on its first answer and finished runs stayed
 * "running" forever. This lease + projection wiring is character-identical to `SubagentDirectorySidePane`, which relies on
 * `subagents.revision`; the key here is pickier (see `workflowRunDirectoryRefreshKey`), because dwf's
 * `revision` rises with every node event.
 */
function buildWorkflowRunDirectoryOpenRequest(
  tab: WorkflowRunDirectorySidePaneTab,
  row: WorkflowRunDirectoryRow,
): OpenScopedWorkflowRunSideTabRequest {
  return {
    workspacePath: tab.workspacePath,
    ...(tab.workspaceIdentity ? { workspaceIdentity: tab.workspaceIdentity } : {}),
    ...(tab.remoteSessionId ? { remoteSessionId: tab.remoteSessionId } : {}),
    parentSessionId: tab.parentSessionId,
    runId: row.runId,
    toolCallId: row.toolCallId,
    // The display name frozen into the tab serves only as the title fallback when the projection is absent (see the comment on WorkflowRunSidePaneTab).
    ...(row.label ? { workflowName: row.label } : {}),
  };
}

const DirectoryRow = memo(function DirectoryRow({
  onOpen,
  row,
  actors,
}: {
  onOpen: (row: WorkflowRunDirectoryRow) => void;
  row: WorkflowRunDirectoryRow;
  actors?: WorkflowRunState["actors"];
}) {
  const { intl } = useSparkIntl();
  // An unnamed run uses the same fallback name as the tool card / task list; the runId never reaches the surface.
  const name = row.label ?? intl.formatMessage({ id: "chat.toolCall.workflow.fallbackName" });
  const statusLabel = intl.formatMessage({
    id: `chat.toolCall.workflow.run.status.${row.status}`,
  });
  const stopReason = readWorkflowRunStopReason(row);

  return (
    <button
      type="button"
      data-run-id={row.runId}
      data-run-status={row.status}
      aria-label={intl.formatMessage({ id: "chat.toolCall.workflow.openRunDetails" })}
      onClick={() => onOpen(row)}
      className="flex w-full min-w-0 items-start gap-3 rounded-lg px-3 py-2 text-left text-ui-base transition-colors hover:bg-hover focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-input-border-focused"
    >
      <span className="flex h-[1lh] w-5 shrink-0 items-center justify-center">
        <span
          aria-hidden
          className={stationLampClass(
            row.status === "completed"
              ? "done"
              : row.status === "errored"
                ? "failed"
                : row.status === "stopped"
                  ? "pending"
                  : row.status,
          )}
        />
      </span>
      <span className="min-w-0 flex-1">
        <span className="flex min-w-0 items-center gap-2">
          <span className="truncate font-medium text-foreground">{name}</span>
          {row.status !== "completed" ? (
            <span className={cn("shrink-0 text-ui-sm", RUN_STATUS_TEXT[row.status])}>
              {statusLabel}
            </span>
          ) : null}
        </span>
        {(row.status === "running" || row.status === "completed") && actors?.length ? (
          <span className="mt-1 flex flex-wrap items-center gap-2">
            {actors.map((actor) => (
              <span key={`${actor.siteId}:${actor.ordinal}`} title={actor.name || actor.siteId}>
                <WorkflowAgentFace
                  avatarIndex={undefined}
                  name={actor.name || actor.siteId}
                  status={
                    actor.status === "completed"
                      ? "done"
                      : actor.status === "running"
                        ? "running"
                        : undefined
                  }
                  showCompletionMark={actor.status === "completed"}
                  className="size-4 min-h-4! min-w-4!"
                />
              </span>
            ))}
          </span>
        ) : null}
        {stopReason ? (
          <span className="mt-0.5 block truncate text-ui-sm text-foreground-subtle">
            {intl.formatMessage({ id: workflowRunStopReasonMessageId(stopReason) })}
          </span>
        ) : (row.status === "errored" || row.status === "stopped") && row.failureCode ? (
          <span className="mt-0.5 block truncate text-ui-sm text-foreground-subtle">
            {row.failureCode}
          </span>
        ) : null}
      </span>
      {row.updatedAt === undefined ? null : (
        <span className="shrink-0 text-ui-sm text-foreground-subtle">
          {formatTaskRelativeTime(row.updatedAt, intl)}
        </span>
      )}
    </button>
  );
});

function DirectorySection({
  runs,
  countTestId,
  emptyLabel,
  emptyTestId,
  onOpen,
  rows,
  section,
  title,
}: {
  runs?: readonly WorkflowRunState[];
  countTestId: string;
  emptyLabel: string;
  emptyTestId: string;
  onOpen: (row: WorkflowRunDirectoryRow) => void;
  rows: readonly WorkflowRunDirectoryRow[];
  section: "running" | "ended";
  title: string;
}) {
  return (
    <section data-workflow-directory-section={section} className="[&+section]:mt-3">
      <h3 className="px-3 pb-1.5 text-ui-sm font-medium text-foreground-subtlest">
        {title} · <span data-testid={countTestId}>{rows.length}</span>
      </h3>
      {rows.length > 0 ? (
        rows.map((row) => (
          <DirectoryRow
            key={row.runId}
            row={row}
            actors={runs?.find((run) => run.runId === row.runId)?.actors}
            onOpen={onOpen}
          />
        ))
      ) : (
        <p data-testid={emptyTestId} className="px-3 py-3 text-ui-base text-foreground-subtlest">
          {emptyLabel}
        </p>
      )}
    </section>
  );
}

const WorkflowRunDirectoryContents = memo(function WorkflowRunDirectoryContents({
  onOpenWorkflowRun,
  tab,
}: {
  onOpenWorkflowRun: (request: OpenScopedWorkflowRunSideTabRequest) => void;
  tab: WorkflowRunDirectorySidePaneTab;
}) {
  const { intl } = useSparkIntl();
  const { layer } = useV4Conversation();
  const [lease, setLease] = useState<SessionLease | null>(null);
  const projection = useConversationProjection(lease);
  useEffect(() => {
    const nextLease = layer.acquire(tab.parentSessionId);
    setLease(nextLease);
    return () => nextLease.release();
  }, [layer, tab.parentSessionId]);
  // The pane is opened from a live conversation, so `live: true` is true; `limit` shares
  // the same constant as the task list count - two different depths would be two different standards.
  //
  // `refreshKey` is the **entire** basis for whether this page updates itself (observed bug: finished runs would not move to
  // "ended", because not a single signal was wired here initially). The projection is only a trigger here, not a source: rows still render only
  // journal summaries, and live runs' step counts and durations stay only on the task list and details page. The key's shape (run count + settled count)
  // refetches on "one more run / one run finished" but not on node-level progress - see the comment in the model.
  const summaries = useWorkflowRunJournalSummaries({
    sessionId: tab.parentSessionId,
    live: true,
    limit: WORKFLOW_RUN_DIRECTORY_LIMIT,
    refreshKey: workflowRunDirectoryRefreshKey(projection.snapshot?.workflowRuns?.runs),
  });
  const directory = useMemo(() => buildWorkflowRunDirectory(summaries ?? null), [summaries]);
  const handleOpen = (row: WorkflowRunDirectoryRow) => {
    onOpenWorkflowRun(buildWorkflowRunDirectoryOpenRequest(tab, row));
  };
  // The three "no rows on screen" cases must be distinguishable: cannot list (summary absent) / none at all / just one segment empty.
  const isUnavailable = summaries === null;
  const isEmpty = !isUnavailable && directory.running.length + directory.ended.length === 0;

  return (
    <div className="flex size-full min-h-0 flex-col bg-background">
      <div className="min-h-0 flex-1 overflow-y-auto px-2 py-3">
        {summaries === undefined ? (
          <p
            data-testid="workflow-run-directory-loading"
            role="status"
            className="px-3 py-3 text-ui-base text-foreground-subtlest"
          >
            {intl.formatMessage({ id: "common.loading" })}
          </p>
        ) : isUnavailable ? (
          // Not an error tone: the most common reason the list is unavailable is that this conversation's runtime offers no enumeration surface.
          <p
            data-testid="workflow-run-directory-unavailable"
            className="px-3 py-3 text-ui-base text-foreground-subtlest"
          >
            {intl.formatMessage({ id: "workflowDirectory.unavailable" })}
          </p>
        ) : isEmpty ? (
          <p
            data-testid="workflow-run-directory-empty"
            className="px-3 py-3 text-ui-base text-foreground-subtlest"
          >
            {intl.formatMessage({ id: "workflowDirectory.empty" })}
          </p>
        ) : (
          <>
            {directory.running.length > 0 ? (
              <DirectorySection
                runs={projection.snapshot?.workflowRuns?.runs}
                section="running"
                title={intl.formatMessage({ id: "workflowDirectory.running" })}
                rows={directory.running}
                countTestId="workflow-run-directory-running-count"
                emptyTestId="workflow-run-directory-running-empty"
                emptyLabel={intl.formatMessage({ id: "workflowDirectory.runningEmpty" })}
                onOpen={handleOpen}
              />
            ) : null}
            <DirectorySection
              runs={projection.snapshot?.workflowRuns?.runs}
              section="ended"
              title={intl.formatMessage({ id: "workflowDirectory.ended" })}
              rows={directory.ended}
              countTestId="workflow-run-directory-ended-count"
              emptyTestId="workflow-run-directory-ended-empty"
              emptyLabel={intl.formatMessage({ id: "workflowDirectory.endedEmpty" })}
              onOpen={handleOpen}
            />
            {/* Truncation must be stated explicitly: when a page is exactly full "that's all" is false, and the query has no cursor to page with. */}
            {directory.truncated ? (
              <p
                data-testid="workflow-run-directory-truncated"
                className="px-3 pt-4 text-ui-sm text-foreground-subtlest"
              >
                {intl.formatMessage(
                  { id: "workflowDirectory.truncated" },
                  { count: String(WORKFLOW_RUN_DIRECTORY_LIMIT) },
                )}
              </p>
            ) : null}
          </>
        )}
      </div>
    </div>
  );
});

export const WorkflowRunDirectorySidePane = memo(function WorkflowRunDirectorySidePane({
  onOpenWorkflowRun,
  tab,
}: {
  onOpenWorkflowRun: (request: OpenScopedWorkflowRunSideTabRequest) => void;
  tab: WorkflowRunDirectorySidePaneTab;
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
      <WorkflowRunDirectoryContents tab={tab} onOpenWorkflowRun={onOpenWorkflowRun} />
    </V4PaneConversationProvider>
  );
});
