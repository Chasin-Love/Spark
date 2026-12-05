import { buildEditCodeViewerSource } from "@/ToolCallBlocks/renderers/edit.js";
import { CollapsedChangeSummary } from "@/ToolCallBlocks/renderers.js";
import { SummaryGroupBoundaryContext } from "@/v4/conversationRowContext.js";
import { ConsecutiveSummaryGroup } from "@/ToolCallBlocks/ToolSummaryRow.js";
import { useShallow } from "zustand/react/shallow";
import { BotTopicPreparation } from "@/v4/BotTopicPreparation.js";
import { useBotTopicInterruption } from "@/v4/botGroupDeliveryContext.js";
import { ConnectedBotGroupDeliveryAction } from "@/v4/BotGroupDeliveryAction.js";
/* eslint-disable max-lines -- the turn group needs to maintain the strict row order of ordinary assistant and background results in one place, and splitting would duplicate the actions/preview/tail protocol. */
import { useIsOfficeMode } from "@/hooks/useInterfaceMode.js";
import {
  Fragment,
  memo,
  useContext,
  useEffect,
  useMemo,
  useState,
  useSyncExternalStore,
} from "react";
import { ChevronRightIcon, EyeIcon } from "lucide-react";
import {
  sparkProviderRuntimeHeadersErrorCode,
  type HighspeedMessageMeta,
  type SparkApiRetryStatus,
} from "@spark/shared";
import {
  TID_CHAT_ASSISTANT_HISTORY_CONTENT,
  TID_CHAT_ASSISTANT_HISTORY_TRIGGER,
  TID_CHAT_BACKGROUND_RESULT_TITLE,
  TID_CHAT_LOADING,
  testId,
} from "@spark/shared/test-ids";
import type { ApiRetryState, ConversationRowTarget } from "@spark/shared/zcode-protocol-v4";
import { ChatLoading } from "@/components/ai-elements/chat-loading.js";
import { ChatApiRetryStatus } from "@/chat-input-toolbar/display.js";
import { cn } from "@/components/lib/utils.js";
import { Button } from "@/components/ui/button.js";
import { MessageActions } from "@/components/ai-elements/message.js";
import {
  Collapsible,
  CollapsibleContent,
  CollapsibleTrigger,
} from "@/components/ui/collapsible.js";
import {
  CronCreateAutomationCard,
  isCronAutomationCardToolCall,
  readCronCreateAutomationSummary,
  type CronCreateAutomationSummary,
} from "@/ToolCallBlocks/renderers/cron-create.js";
import {
  isOffPeakCreateToolCall,
  OffPeakCreateTaskCard,
  readOffPeakCreateTaskSummary,
  type OffPeakCreateTaskSummary,
} from "@/ToolCallBlocks/renderers/offpeak-create.js";
import { useSparkIntl } from "@/i18n/IntlProvider.js";
import { HighspeedShareDialog } from "@/highspeed/HighspeedShareNoticeCard.js";
import { isHighspeedShareEligible } from "@/highspeed/highspeedShare.js";
import {
  aggregateHighspeedCardMetrics,
  getHighspeedTurnByCommandId,
  getHighspeedTurnDependencies,
  subscribeHighspeedTurns,
  type HighspeedShareMetrics,
} from "@/highspeed/highspeedTurnStore.js";
import type { AssistantPreviewCard } from "@/lib/assistantPreviewCards.js";
import { useAssistantCodeCommentFeatureEnabled } from "@/AssistantCodeCommentFeatureProvider.js";
import {
  buildAssistantCodeCommentCards,
  projectAssistantCodeComments,
  type AssistantCodeCommentCard,
} from "@/lib/assistantCodeComment.js";
import { useAssistantPreviewCardsForAssistantTextRow } from "@/v4/useAssistantPreviewCardsForRow.js";
import { shouldShowTurnChatLoading } from "@/v4/chatLoadingVisibility.js";
import {
  buildAssistantWorkRenderItems,
  groupConsecutiveAssistantSummaries,
  formatAssistantSummaryStatistics,
  getAssistantSummaryTailRowId,
  getActiveAssistantSummaryItem,
  getAssistantSummaryIconItem,
  getAssistantSummaryChangeFiles,
  type ConversationAssistantWorkRenderItem,
} from "@/v4/conversationAssistantWorkItems.js";
import { ConversationAgentToolCallRow } from "@/v4/ConversationAgentToolCallRow.js";
import { ConversationFileSummaryPanel } from "@/v4/ConversationFileSummaryPanel.js";
import {
  WorkflowNotificationToolRow,
  workflowRowNotification,
  type WorkflowRowNotification,
} from "@/v4/WorkflowNotificationToolRow.js";
import { ConversationWorkflowDigests } from "@/v4/ConversationWorkflowDigests.js";
import { ConversationWorkflowCompletion } from "@/v4/ConversationWorkflowCompletion.js";
import { resolveWorkflowTurnDigests } from "@/v4/workflowTurnDigests.js";
import { resolveWorkflowTurnCompletion } from "@/v4/workflowTurnCompletion.js";
import {
  ConversationAssistantTextActions,
  type UserInputEditHandler,
} from "@/v4/ConversationRowView.js";
import { readAssistantFeedback } from "@/v4/ConversationRowView.js";
import type {
  AssistantFeedbackHandler,
  EditWorkspaceRewindAvailability,
} from "@/v4/ConversationRowView.js";
import { type ConversationRowRenderContext } from "@/v4/conversationRowContext.js";
import type {
  AssistantWorkRow,
  ConversationTurnRenderUnit,
  ConversationTurnWorkSegment,
} from "@/v4/conversationTurnRenderUnits.js";
import { formatConversationWorkDuration } from "@/v4/conversationWorkDuration.js";
import { ConversationTurnRow, resolveAssistantCopyText } from "@/v4/ConversationTurnRow.js";
import { ConversationHookDetailsAction } from "@/v4/ConversationHookDetailsAction.js";
import { toolCallRowToLegacyNode } from "@/v4/toolCallRowAdapter.js";

interface ConversationTurnGroupProps {
  unit: ConversationTurnRenderUnit;
  /** The Timeline's shared UI clock; used to immediately revoke the running-state purple shimmer at the Highspeed expiry boundary. */
  nowMs?: number;
  /** Injected by the Timeline only into the current live turn; a history turn never carries a runtime retry. */
  apiRetry?: ApiRetryState | null;
  context: ConversationRowRenderContext;
  onFork?: (target: ConversationRowTarget) => void;
  onRetry?: (target: ConversationRowTarget) => void;
  onFeedbackChange?: AssistantFeedbackHandler;
  onEdit?: UserInputEditHandler;
}

interface CronAutomationTurnCard {
  rowId: number;
  toolCallId: string;
  automation: CronCreateAutomationSummary;
}

interface OffPeakTurnCard {
  rowId: number;
  toolCallId: string;
  task: OffPeakCreateTaskSummary;
}

const MIN_VISIBLE_API_RETRY_ATTEMPT = 3;

interface HighspeedOutputFooterProps {
  generatedLabel: string;
  shareLabel: string;
  shareAriaLabel: string;
  shareEnabled: boolean;
  sharePending: boolean;
  onShare: () => void;
}

function HighspeedOutputFooter({
  generatedLabel,
  shareLabel,
  shareAriaLabel,
  shareEnabled,
  sharePending,
  onShare,
}: HighspeedOutputFooterProps) {
  return (
    <div
      data-highspeed-output-footer="true"
      className="relative flex w-full items-center justify-center py-[18px] opacity-80"
    >
      <div aria-hidden="true" className="absolute inset-x-0 top-1/2 border-t border-border" />
      <div className="relative flex items-center gap-2 bg-background px-3">
        <span className="text-ui-base text-foreground-subtle">{generatedLabel}</span>
        {shareEnabled ? (
          <Button
            type="button"
            variant="ghost"
            size="default"
            className="h-7 gap-1 rounded-[8px] bg-black/5 px-2 py-1 text-ui-base font-medium leading-5 text-foreground hover:bg-black/10 dark:bg-white/5 dark:hover:bg-white/10"
            data-highspeed-output-share="true"
            disabled={sharePending}
            aria-label={shareAriaLabel}
            onClick={onShare}
          >
            <EyeIcon
              className="size-4 text-foreground/85"
              strokeWidth={4 / 3}
              aria-hidden="true"
              data-highspeed-output-share-icon="true"
            />
            {shareLabel}
          </Button>
        ) : null}
      </div>
    </div>
  );
}

function toRetryStatus(apiRetry: ApiRetryState): SparkApiRetryStatus {
  const attempt = Math.max(1, Math.floor(apiRetry.attempt));
  // v4 maxAttempts includes the first request, while the display basis is the retry count; displaying it directly would write
  // the default 10 retries as 1/11.
  const maxRetries = Math.max(Math.floor(apiRetry.maxAttempts) - 1, attempt);
  return {
    kind: "api_retry",
    attempt,
    maxRetries,
    retryDelayMs: 0,
    errorStatus: null,
    error: apiRetry.reasonCode,
  };
}

function TurnChatLoadingSlot({
  apiRetry,
  eligible,
  initialElapsedMs,
}: {
  apiRetry: ApiRetryState | null;
  eligible: boolean;
  initialElapsedMs: number;
}) {
  const { intl, locale } = useSparkIntl();
  const retryStatus = useMemo(() => (apiRetry ? toRetryStatus(apiRetry) : null), [apiRetry]);
  // Config reading has not yet sent a model request; show progress on the first recovery, to avoid users thinking the message was already sent.
  // The first two other brief recoveries are equivalent to ordinary loading for the user; keep the apiRetry running state, but show the count only after
  // the third retry starts. It must converge before the retry/loading branches, otherwise an empty slot would be left,
  // instead of falling back to ChatLoading.
  const visibleRetryStatus =
    retryStatus &&
    (apiRetry?.reasonCode === sparkProviderRuntimeHeadersErrorCode.configNetwork ||
      retryStatus.attempt >= MIN_VISIBLE_API_RETRY_ATTEMPT)
      ? retryStatus
      : null;
  if (!visibleRetryStatus && !eligible) return null;
  return (
    <div data-zcode-chat-loading-slot="true" className="min-h-5">
      {visibleRetryStatus ? (
        <ChatApiRetryStatus apiRetry={visibleRetryStatus} intl={intl} locale={locale} />
      ) : (
        // running is ChatLoading's authoritative fact; an extra silent timer would make projection
        // updates repeatedly restart visibility, and make the UI lag behind the real state.
        <ChatLoading loading data-testid={TID_CHAT_LOADING} initialElapsedMs={initialElapsedMs} />
      )}
    </div>
  );
}

function useConversationAssistantWorkItems(
  rows: readonly AssistantWorkRow[],
  context: ConversationRowRenderContext,
  stageTailIsRunning = false,
) {
  const showReasoning = context.messageStreamShowReasoning === true;
  const firstReasoningRowId = context.messageStreamFirstReasoningRowId;
  return useMemo(
    () =>
      buildAssistantWorkRenderItems(rows, {
        messageStreamShowReasoning: showReasoning,
        messageStreamShowTodos: context.messageStreamShowTodos,
        ...(firstReasoningRowId !== undefined
          ? { messageStreamFirstReasoningRowId: firstReasoningRowId }
          : {}),
      }),
    [firstReasoningRowId, rows, showReasoning, context.messageStreamShowTodos],
  );
}

function ConversationAssistantWorkItems({
  rows,
  stageTailIsRunning = false,
  ...props
}: {
  rows: readonly AssistantWorkRow[];
  stageTailIsRunning?: boolean;
} & Omit<React.ComponentProps<typeof ConversationAssistantWorkContent>, "items">) {
  const items = useConversationAssistantWorkItems(rows, props.context, stageTailIsRunning);
  return <ConversationAssistantWorkContent items={items} {...props} />;
}

function ConversationAssistantWorkContent({
  items,
  context,
  assistantCodeCommentProjectionEnabled = false,
  historyContainer,
}: {
  items: readonly ConversationAssistantWorkRenderItem[];
  context: ConversationRowRenderContext;
  /** The body of a running turn may temporarily land in the history renderer, and the raw text of the specialized protocol still needs to be hidden. */
  assistantCodeCommentProjectionEnabled?: boolean;
  historyContainer?: { chunkKey: string; open: boolean };
}) {
  const { intl } = useSparkIntl();
  const summaryBoundary = useContext(SummaryGroupBoundaryContext);
  const groups = useMemo(() => groupConsecutiveAssistantSummaries(items), [items]);
  const groupKeys = useContinuousGroupKeys(groups, (group) => ({
    kind: "summary",
    rowIds: group.items.map((item) => item.row.rowId),
    key: group.items.length < 2 ? group.items[0]!.key : undefined,
  }));
  // Identity reconciliation schedules a same-pass re-render during render; the display derivation must be reused, otherwise every streaming update
  // would traverse the history groups twice and build stats and children. The key and expansion state are still held by the original identity reconciliation/grouping.
  const content = useMemo(() => {
    const renderItem = (item: ConversationAssistantWorkRenderItem) =>
      item.kind === "row" ? (
        <ConversationTurnRow
          key={item.key}
          row={item.row}
          context={context}
          hideAssistantActions={item.row.kind === "assistantText"}
          assistantCodeCommentProjectionEnabled={assistantCodeCommentProjectionEnabled}
        />
      ) : (
        <ConversationAgentToolCallRow key={item.key} item={item} context={context} />
      );
    return (
      <div className="flex flex-col gap-1" data-conversation-work-items>
        {groups.map((group, index) => {
          if (group.items.length < 2) return renderItem(group.items[0]!);
          const last = group.items.at(-1)!;
          const active = getActiveAssistantSummaryItem(group.items);
          const current = active ?? last;
          const iconItem = getAssistantSummaryIconItem(group.items);
          // The copy and the group header share the structural closing condition, and completion cannot be judged by whether a child tool is running.
          const completed = !(
            summaryBoundary.taskRunning && summaryBoundary.tailRowId === last.row.rowId
          );
          const statistics = formatAssistantSummaryStatistics(
            group.items,
            intl,
            context.workspacePath,
            completed,
          );
          const changes = getAssistantSummaryChangeFiles(group.items, context.workspacePath);
          return (
            <ConsecutiveSummaryGroup
              key={groupKeys[index]}
              statistics={statistics}
              collapsedStatistics={
                changes ? (
                  <CollapsedChangeSummary
                    files={changes.files}
                    label={
                      changes.files.length === 1 && changes.unresolved === 0
                        ? intl.formatMessage({
                            id: completed
                              ? "chat.summaryGroup.change.completed.label"
                              : "chat.summaryGroup.change.label",
                          })
                        : statistics
                    }
                    basePath={context.workspacePath}
                    onOpenFile={
                      context.onOpenCodeViewer
                        ? (file) => context.onOpenCodeViewer?.(buildEditCodeViewerSource(file))
                        : undefined
                    }
                  />
                ) : undefined
              }
              lastRowId={last.row.rowId}
              hasActiveItem={active !== undefined}
              contentKey={current.key}
              refreshVersion={current.row}
              statisticsIcon={iconItem ? renderItem(iconItem) : undefined}
              summary={renderItem(current)}
            >
              {group.items.map(renderItem)}
            </ConsecutiveSummaryGroup>
          );
        })}
      </div>
    );
  }, [
    groups,
    groupKeys,
    context,
    assistantCodeCommentProjectionEnabled,
    intl,
    summaryBoundary.taskRunning,
    summaryBoundary.tailRowId,
  ]);

  // When there is no visible work item, do not mount the history shell, to avoid leaving pt-5 and an empty gap.
  if (items.length === 0) return null;

  if (!historyContainer) {
    return content;
  }

  return (
    <CollapsibleContent
      // Runtime confirms that overflow-hidden here clips the overlapping badge; extend the paint bounds and offset the displacement, keeping the collapse clipping.
      className="-mx-1 -mb-1 px-1 pb-1"
      data-testid={testId(TID_CHAT_ASSISTANT_HISTORY_CONTENT, historyContainer.chunkKey)}
      data-history-open={String(historyContainer.open)}
    >
      <div className="pt-5">{content}</div>
    </CollapsibleContent>
  );
}

function resolveCronAutomationTurnCards(
  rows: readonly AssistantWorkRow[],
): CronAutomationTurnCard[] {
  let cards: CronAutomationTurnCard[] = [];

  for (const row of rows) {
    if (row.kind !== "toolCall" || row.status !== "success") {
      continue;
    }

    const normalizedToolName = row.toolName.toLowerCase().replace(/[^a-z0-9]/gu, "");
    if (normalizedToolName === "crondelete") {
      const deletedAutomationId = readCronDeleteAutomationId(row);
      if (deletedAutomationId) {
        // Accumulating only this turn's successful Create/Update ignores a later CronDelete, causing an already
        // undone intermediate result to still be promoted to an end-of-turn success card.
        cards = cards.filter((card) => card.automation.automationId !== deletedAutomationId);
      }
      continue;
    }

    const node = toolCallRowToLegacyNode(row);
    if (!isCronAutomationCardToolCall(node.toolCall)) {
      continue;
    }

    const automation = readCronCreateAutomationSummary(node.toolCall);
    if (!automation) {
      continue;
    }

    if (automation.automationId) {
      cards = cards.filter((card) => card.automation.automationId !== automation.automationId);
    }
    cards.push({
      rowId: row.rowId,
      toolCallId: row.toolCallId,
      automation,
    });
  }

  return cards;
}

// Collect only this turn's OffPeakCreate with status==="success"; for repeated output of the same id keep the latest one.
// Deliberately do not reuse resolveCronAutomationTurnCards -- that one carries CronDelete undo filtering semantics, and off-peak has no corresponding tool.
function resolveOffPeakTurnCards(rows: readonly AssistantWorkRow[]): OffPeakTurnCard[] {
  let cards: OffPeakTurnCard[] = [];

  for (const row of rows) {
    if (row.kind !== "toolCall" || row.status !== "success") {
      continue;
    }
    const node = toolCallRowToLegacyNode(row);
    if (!isOffPeakCreateToolCall(node.toolCall)) {
      continue;
    }
    const task = readOffPeakCreateTaskSummary(node.toolCall);
    if (!task) {
      continue;
    }
    if (task.offPeakTaskId) {
      cards = cards.filter((card) => card.task.offPeakTaskId !== task.offPeakTaskId);
    }
    cards.push({
      rowId: row.rowId,
      toolCallId: row.toolCallId,
      task,
    });
  }

  return cards;
}

function parseJsonRecord(value: unknown): Record<string, unknown> | null {
  let candidate = value;
  if (typeof candidate === "string") {
    try {
      candidate = JSON.parse(candidate) as unknown;
    } catch {
      return null;
    }
  }
  return typeof candidate === "object" && candidate !== null && !Array.isArray(candidate)
    ? (candidate as Record<string, unknown>)
    : null;
}

function readCronDeleteAutomationId(
  row: Extract<AssistantWorkRow, { kind: "toolCall" }>,
): string | undefined {
  for (const candidate of [row.output?.text, row.input, row.inputText]) {
    const record = parseJsonRecord(candidate);
    const id = record?.id;
    if (typeof id === "string" && id.trim()) {
      return id.trim();
    }
  }
  return undefined;
}

function CronAutomationTurnCards({
  cards,
  context,
}: {
  cards: readonly CronAutomationTurnCard[];
  context: ConversationRowRenderContext;
}) {
  if (cards.length === 0) {
    return null;
  }

  return (
    <div className="flex flex-col gap-3">
      {cards.map((card) => (
        <CronCreateAutomationCard
          key={`${card.rowId}:${card.toolCallId}`}
          automation={card.automation}
          onOpenAutomationsMain={context.onOpenAutomationsMain}
        />
      ))}
    </div>
  );
}

function OffPeakTurnCards({
  cards,
  context,
}: {
  cards: readonly OffPeakTurnCard[];
  context: ConversationRowRenderContext;
}) {
  if (cards.length === 0) {
    return null;
  }

  return (
    <div className="flex flex-col gap-3">
      {cards.map((card) => (
        <OffPeakCreateTaskCard
          key={`${card.rowId}:${card.toolCallId}`}
          task={card.task}
          onOpenAutomationsMain={context.onOpenAutomationsMain}
        />
      ))}
    </div>
  );
}

function AssistantHistoryStatus({
  segment,
  open,
  highspeed,
  highspeedMeta,
  sourceCommandIds,
  collapsible = true,
}: {
  segment: ConversationTurnWorkSegment;
  open: boolean;
  highspeed: boolean;
  highspeedMeta?: HighspeedMessageMeta;
  sourceCommandIds: readonly string[];
  collapsible?: boolean;
}) {
  const { intl, locale } = useSparkIntl();
  const topicInterrupted = useBotTopicInterruption(sourceCommandIds);
  const durationLabel = formatConversationWorkDuration(
    segment.workStatus?.durationMs,
    intl,
    locale,
  );
  const savedDurationLabel =
    segment.workStatus?.state === "completed" &&
    highspeedMeta?.savedDurationMs !== undefined &&
    highspeedMeta.savedDurationMs > 0
      ? formatConversationWorkDuration(highspeedMeta.savedDurationMs, intl, locale)
      : null;
  const label =
    segment.workStatus?.state === "interrupted"
      ? intl.formatMessage({
          id: topicInterrupted ? "chat.history.topicInterrupted" : "chat.history.stopped",
        })
      : segment.workStatus?.state === "running"
        ? intl.formatMessage({ id: "chat.history.workingFor" }, { duration: durationLabel ?? "" })
        : durationLabel
          ? intl.formatMessage({ id: "chat.history.workedFor" }, { duration: durationLabel })
          : intl.formatMessage({ id: "chat.history.worked" });

  const Status = collapsible ? CollapsibleTrigger : "span";

  return (
    <div
      className={cn(
        "flex w-full flex-wrap items-center justify-between gap-2 border-b",
        highspeed ? "border-icon-purple/30 pb-3 pl-1" : "border-[var(--color-border)]/50 pb-2",
      )}
    >
      <Status
        data-testid={
          collapsible ? testId(TID_CHAT_ASSISTANT_HISTORY_TRIGGER, segment.key) : undefined
        }
        data-history-open={collapsible ? String(open) : undefined}
        className="group/history-message inline-flex max-w-full items-center gap-2 text-left text-ui-base text-foreground-subtle focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--color-input-border-focused)]"
      >
        <span
          className={cn("truncate", highspeed && "font-medium leading-5 text-icon-purple")}
          data-highspeed-duration={highspeed ? "true" : undefined}
        >
          {label}
        </span>
        {collapsible && !segment.assistantHistoryDefaultOpen ? (
          <ChevronRightIcon
            aria-hidden
            className={cn(
              "size-4 shrink-0 text-[var(--color-foreground-subtlest)] opacity-70 transition-transform",
              open ? "rotate-90" : "rotate-0",
            )}
          />
        ) : null}
      </Status>
      {highspeed ? (
        <div className="ml-auto flex shrink-0 items-center gap-2 text-icon-purple">
          {savedDurationLabel ? (
            <span className="text-ui-sm font-medium leading-4" data-highspeed-saved-duration="true">
              {intl.formatMessage(
                { id: "chat.highspeed.savedDuration" },
                { duration: savedDurationLabel },
              )}
            </span>
          ) : null}
          <span
            className="rounded-full bg-hover px-2 py-0.5 text-ui-sm leading-4"
            data-highspeed-status-tag="true"
          >
            {intl.formatMessage({ id: "chat.highspeed.statusTag" })}
          </span>
        </div>
      ) : null}
    </div>
  );
}

interface GroupIdentity<T> {
  items: readonly T[];
  keys: string[];
  nextId: number;
}

function useContinuousGroupKeys<T>(
  items: readonly T[],
  describe: (item: T) => { kind: string; rowIds: readonly number[]; key?: string },
): string[] {
  const reconcile = (previous?: GroupIdentity<T>): GroupIdentity<T> => {
    const previousRows = new Map<number, { kind: string; key: string }>();
    previous?.items.forEach((item, index) => {
      const group = describe(item);
      // A standalone row has no group component; a newly added group must not wrongly inherit the standalone row's identity.
      if (group.key !== undefined) return;
      const identity = { kind: group.kind, key: previous.keys[index]! };
      for (const rowId of group.rowIds) previousRows.set(rowId, identity);
    });
    const usedKeys = new Set<string>();
    let nextId = previous?.nextId ?? 0;
    const keys = items.map((item) => {
      const group = describe(item);
      if (group.key !== undefined) return group.key;
      const inherited = group.rowIds
        .map((rowId) => previousRows.get(rowId))
        .find((identity) => identity?.kind === group.kind && !usedKeys.has(identity.key));
      const key = inherited?.key ?? `${group.kind}:${group.rowIds[0]}:${nextId++}`;
      usedKeys.add(key);
      return key;
    });
    return { items, keys, nextId };
  };
  const [previous, setIdentity] = useState(() => reconcile());
  const identity = previous.items === items ? previous : reconcile(previous);
  // The first row changes with page backfill, and the right boundary changes with appends. The work segment and the inner summary both carry identity by the shared rows;
  // on a split the original key is reused only once. Conditional render state lets React commit/discard the projection and identity together,
  // avoiding effect flicker frames and ref concurrent pollution; each list holds only the previous identity, released when the list unmounts.
  if (identity !== previous) setIdentity(identity);
  return identity.keys;
}

function ConversationWorkSegmentFlow({
  segment,
  turnRunning,
  sourceCommandIds,
  context,
  onFork,
  onRetry,
  onEdit,
  editWorkspaceRewindAvailability,
  assistantCopyText,
  assistantPreviewCards,
  assistantPreviewCardsAutoOpenKey,
  assistantCodeCommentCards,
  assistantCodeCommentProjectionEnabled,
  canForkLatestAssistant,
  canRetryLatestAssistant,
  highspeed,
  highspeedMeta,
}: {
  segment: ConversationTurnWorkSegment;
  turnRunning: boolean;
  sourceCommandIds: readonly string[];
  context: ConversationRowRenderContext;
  onFork?: (target: ConversationRowTarget) => void;
  onRetry?: (target: ConversationRowTarget) => void;
  onEdit?: ConversationTurnGroupProps["onEdit"];
  editWorkspaceRewindAvailability: EditWorkspaceRewindAvailability;
  assistantCopyText?: string;
  assistantPreviewCards: AssistantPreviewCard[];
  assistantPreviewCardsAutoOpenKey?: string;
  assistantCodeCommentCards: AssistantCodeCommentCard[];
  assistantCodeCommentProjectionEnabled: boolean;
  canForkLatestAssistant: boolean;
  canRetryLatestAssistant: boolean;
  highspeed: boolean;
  highspeedMeta?: HighspeedMessageMeta;
}) {
  // The outer process collapse is controlled independently by the work segment, and cannot have its entry hidden or be forced open by the inner tool group.
  const [historyOpen, setHistoryOpen] = useState(segment.assistantHistoryDefaultOpen);
  const flowItemKeys = useContinuousGroupKeys(segment.flowItems, (item) =>
    item.kind === "userInput" || item.kind === "assistantText"
      ? { kind: item.kind, rowIds: [item.row.rowId], key: `${item.kind}:${item.row.rowId}` }
      : { kind: item.kind, rowIds: item.rows.map((row) => row.rowId) },
  );
  useEffect(() => {
    setHistoryOpen(segment.assistantHistoryDefaultOpen);
  }, [segment.assistantHistoryDefaultOpen, segment.key]);

  // Restoring the outer collapse once overrode the staging dedup condition, causing the Working title and ChatLoading to show at the same time.
  // While the whole turn is running, keep only the loading hint and expand the process content; the inner tool groups still manage their own collapse independently.
  const shouldShowHistoryStatus =
    !turnRunning && segment.workStatus !== undefined && segment.workStatus.state !== "running";
  const firstAssistantFlowItemIndex = segment.flowItems.findIndex(
    (item) => item.kind !== "userInput",
  );
  let historyChunkIndex = 0;
  const open = turnRunning || segment.assistantHistoryDefaultOpen || historyOpen;

  return (
    <Collapsible
      open={open}
      onOpenChange={turnRunning || segment.assistantHistoryDefaultOpen ? undefined : setHistoryOpen}
      // The outer flex gap is not part of the content height Radix measures, so after collapsing to 0 there would be another 20px less
      // in the last display:none frame. Ordinary siblings keep the original box model with margins, while history
      // spacing is put into the animation layer.
      className="history-message flex flex-col [&>*+*:not([data-slot='collapsible-content'])]:mt-5"
    >
      {segment.flowItems.map((item, index) => {
        const showHistoryStatus = shouldShowHistoryStatus && index === firstAssistantFlowItemIndex;
        let content: React.ReactNode;

        if (item.kind === "userInput") {
          const userRow = (
            <ConversationTurnRow
              row={item.row}
              context={context}
              onEdit={item.row.actions?.canEdit === true ? onEdit : undefined}
              editWorkspaceRewindAvailability={editWorkspaceRewindAvailability}
            />
          );
          content = userRow;
        } else if (item.kind === "assistantHistory") {
          const chunkKey =
            historyChunkIndex === 0 ? segment.key : `${segment.key}:chunk-${historyChunkIndex}`;
          historyChunkIndex += 1;
          content = (
            <ConversationAssistantWorkItems
              rows={item.rows}
              context={context}
              assistantCodeCommentProjectionEnabled={assistantCodeCommentProjectionEnabled}
              historyContainer={{ chunkKey, open }}
            />
          );
        } else if (item.kind === "assistantText") {
          content = (
            <ConversationTurnRow
              row={item.row}
              context={context}
              onFork={item.latest && canForkLatestAssistant ? onFork : undefined}
              onRetry={item.latest && canRetryLatestAssistant ? onRetry : undefined}
              hideAssistantActions={!item.latest}
              deferAssistantActions={item.latest}
              assistantCopyText={item.latest ? assistantCopyText : undefined}
              assistantPreviewCards={item.latest ? assistantPreviewCards : undefined}
              assistantPreviewCardsAutoOpenKey={
                item.latest ? assistantPreviewCardsAutoOpenKey : undefined
              }
              assistantCodeCommentCards={item.latest ? assistantCodeCommentCards : undefined}
              assistantCodeCommentProjectionEnabled={assistantCodeCommentProjectionEnabled}
            />
          );
        } else {
          content = (
            <ConversationAssistantWorkItems
              rows={item.rows}
              context={context}
              assistantCodeCommentProjectionEnabled={assistantCodeCommentProjectionEnabled}
            />
          );
        }

        return (
          <Fragment key={flowItemKeys[index]}>
            {showHistoryStatus ? (
              <AssistantHistoryStatus
                segment={segment}
                open={open}
                highspeed={highspeed}
                highspeedMeta={highspeedMeta}
                sourceCommandIds={sourceCommandIds}
              />
            ) : null}
            {content}
          </Fragment>
        );
      })}
      {shouldShowHistoryStatus && firstAssistantFlowItemIndex < 0 ? (
        <AssistantHistoryStatus
          segment={segment}
          sourceCommandIds={sourceCommandIds}
          open={open}
          highspeed={highspeed}
          highspeedMeta={highspeedMeta}
        />
      ) : null}
    </Collapsible>
  );
}

function ConversationTurnFlow({
  unit,
  apiRetry,
  context,
  onFork,
  onRetry,
  onEdit,
  editWorkspaceRewindAvailability,
  assistantCopyText,
  assistantCodeCommentCards,
  assistantCodeCommentProjectionEnabled,
  assistantPreviewCardsAutoOpenKey,
  highspeed,
  highspeedMeta,
}: {
  unit: ConversationTurnRenderUnit;
  apiRetry: ApiRetryState | null;
  context: ConversationRowRenderContext;
  onFork?: (target: ConversationRowTarget) => void;
  onRetry?: (target: ConversationRowTarget) => void;
  onEdit?: ConversationTurnGroupProps["onEdit"];
  editWorkspaceRewindAvailability: EditWorkspaceRewindAvailability;
  assistantCopyText?: string;
  assistantCodeCommentCards: AssistantCodeCommentCard[];
  assistantCodeCommentProjectionEnabled: boolean;
  assistantPreviewCardsAutoOpenKey?: string;
  highspeed: boolean;
  highspeedMeta?: HighspeedMessageMeta;
}) {
  // Product semantics: visible body or tools do not mean the main turn has ended; ChatLoading follows the last turn's
  // running lifecycle, but while waiting for a user answer/authorization the interaction UI owns the progress feedback exclusively.
  const showLoading = shouldShowTurnChatLoading({
    blockedByActiveWork: context.chatLoadingBlockedByActiveWork === true,
    blockedByInteraction: context.chatLoadingBlockedByInteraction === true,
    isLastTurn: unit.isLastTurn,
    isRunning: unit.isRunning,
    rows: unit.assistantWorkRows,
  });
  const assistantPreviewCards = useAssistantPreviewCardsForAssistantTextRow({
    row: unit.latestAssistantTextRow,
    assistantTextRows: unit.assistantTextRows,
    latestAssistantTextRow: unit.latestAssistantTextRow,
    workspacePath: context.workspacePath,
    workspaceHomePath: context.workspaceHomePath,
    compactForRemoteControl: context.compactForRemoteControl,
    fileChangesTarget: unit.header?.entityId
      ? { rowId: unit.header.rowId, entityId: unit.header.entityId }
      : null,
    fileChangesState: unit.header?.fileChanges?.state,
    fetchFileChanges: context.fetchFileChanges,
  });

  if (unit.timelineOnly) {
    return (
      <div className="flex flex-col gap-2">
        <ConversationAssistantWorkItems
          rows={unit.assistantWorkRows}
          context={context}
          assistantCodeCommentProjectionEnabled={assistantCodeCommentProjectionEnabled}
        />
        <TurnChatLoadingSlot
          apiRetry={apiRetry}
          eligible={showLoading}
          initialElapsedMs={unit.workStatus?.durationMs ?? 0}
        />
      </div>
    );
  }

  const projectedWorkSegments = unit.workSegments ?? [];
  const workSegments: ConversationTurnWorkSegment[] =
    projectedWorkSegments.length > 0
      ? projectedWorkSegments.length === 1
        ? [
            {
              ...projectedWorkSegments[0]!,
              // Compatible with callers that still construct/override the old render unit directly; a real multi-segment guide does not take this branch.
              assistantHistoryDefaultOpen: unit.assistantHistoryDefaultOpen,
            },
          ]
        : projectedWorkSegments
      : [
          {
            key: unit.key,
            flowItems: unit.flowItems,
            assistantWorkRows: unit.assistantWorkRows,
            assistantHistoryRows: unit.assistantHistoryRows,
            assistantFollowingRows: unit.assistantFollowingRows,
            assistantHistoryDefaultOpen: unit.assistantHistoryDefaultOpen,
            ...(unit.workStatus ? { workStatus: unit.workStatus } : {}),
          },
        ];
  if (
    workSegments.every(
      (segment) => segment.flowItems.length === 0 && segment.workStatus === undefined,
    ) &&
    !showLoading
  ) {
    return null;
  }

  const latestAssistantTextRow = unit.latestAssistantTextRow;
  const canRetryLatestAssistant = latestAssistantTextRow?.actions?.canRetry === true;
  const canForkLatestAssistant = latestAssistantTextRow?.actions?.canFork === true;

  // Even after the guide's row total order is restored, all history chunks must not share the same
  // Collapsible. An accepted guide is now delimited by the CLI workSegments, and each segment component maintains its own collapse state.
  return (
    <div className="flex flex-col gap-5 [&>[data-zcode-chat-loading-slot]:not(:first-child)]:-mt-2">
      {workSegments.map((segment) => (
        <ConversationWorkSegmentFlow
          key={segment.key}
          segment={segment}
          turnRunning={unit.isRunning}
          sourceCommandIds={[
            ...segment.flowItems.flatMap((item) =>
              item.kind === "userInput" && item.row.sourceCommandId
                ? [item.row.sourceCommandId]
                : [],
            ),
            ...(segment === workSegments[0] && unit.header?.sourceCommandId
              ? [unit.header.sourceCommandId]
              : []),
          ]}
          context={context}
          onFork={onFork}
          onRetry={onRetry}
          onEdit={onEdit}
          editWorkspaceRewindAvailability={editWorkspaceRewindAvailability}
          assistantCopyText={assistantCopyText}
          assistantPreviewCards={assistantPreviewCards}
          assistantPreviewCardsAutoOpenKey={assistantPreviewCardsAutoOpenKey}
          assistantCodeCommentCards={assistantCodeCommentCards}
          assistantCodeCommentProjectionEnabled={assistantCodeCommentProjectionEnabled}
          canForkLatestAssistant={canForkLatestAssistant}
          canRetryLatestAssistant={canRetryLatestAssistant}
          highspeed={highspeed}
          highspeedMeta={highspeedMeta}
        />
      ))}
      <TurnChatLoadingSlot
        apiRetry={apiRetry}
        eligible={showLoading}
        initialElapsedMs={unit.workStatus?.durationMs ?? 0}
      />
    </div>
  );
}

/**
 * The whitelist of sources that can support the "background result header" rendering.
 *
 * It is deliberately still a whitelist rather than trusting the schema directly: `originMeta` is optional on userInputRow,
 * and a fourth value may still appear across versions, while a source never seen cannot get suitable title semantics, and falling back to the ordinary assistant
 * branch is better than reporting a false title.
 *
 * A workflow run's `backgroundSource` is `"workflow"` (the CLI-side
 * `background-tasks.ts` reports it on the CreateWorkflow terminal state, with the title minted by `workflowTaskSubject`),
 * and it originally fell outside the whitelist, so after a run finished that turn had **neither a title, nor anything but an ordinary
 * assistant paragraph collapsed by work time** -- the background result grouping disappeared entirely. The title does not need localizing: it is given authoritatively by the CLI,
 * and bash / subagent are passed through directly in the same way.
 */
const BACKGROUND_RESULT_TITLE_SOURCES: ReadonlySet<string> = new Set([
  "bash",
  "subagent",
  "workflow",
]);

function resolveBackgroundResultTitle(unit: ConversationTurnRenderUnit): string | undefined {
  if (unit.header?.origin !== "backgroundResult") return undefined;
  const originMeta = unit.header.originMeta;
  if (!originMeta?.workId.trim() || !originMeta.title.trim()) return undefined;
  if (!BACKGROUND_RESULT_TITLE_SOURCES.has(originMeta.backgroundSource)) {
    return undefined;
  }
  return originMeta.title.trim();
}

/**
 * Whether the turn starts with a workflow notification card (a ToolLayout row).
 *
 * Used in two places: `ConversationBackgroundResultWork` decides whether to render a notification row or a bare title row; the turn container decides whether to
 * drop the turn-top `pt-14`. A background result turn has no visible user row, and the notification card is the first node in the turn -- if the turn-top padding were kept as usual,
 * the card would be stacked with 56px + the previous turn's pb-5, about 76px of blank space above it, which users judged excessive.
 */
function resolveWorkflowNotification(
  unit: ConversationTurnRenderUnit,
): WorkflowRowNotification | undefined {
  if (unit.header?.origin !== "backgroundResult") return undefined;
  return workflowRowNotification(unit.header.originMeta);
}

function ConversationBackgroundResultWork({
  unit,
  apiRetry,
  context,
  onFork,
  onRetry,
  title,
  assistantCopyText,
  assistantCodeCommentCards,
  assistantCodeCommentProjectionEnabled,
  assistantPreviewCardsAutoOpenKey,
}: {
  unit: ConversationTurnRenderUnit;
  apiRetry: ApiRetryState | null;
  context: ConversationRowRenderContext;
  onFork?: (target: ConversationRowTarget) => void;
  onRetry?: (target: ConversationRowTarget) => void;
  title: string;
  assistantCopyText?: string;
  assistantCodeCommentCards: AssistantCodeCommentCard[];
  assistantCodeCommentProjectionEnabled: boolean;
  assistantPreviewCardsAutoOpenKey?: string;
}) {
  const [historyOpen, setHistoryOpen] = useState(unit.assistantHistoryDefaultOpen);
  useEffect(() => {
    setHistoryOpen(unit.assistantHistoryDefaultOpen);
  }, [unit.assistantHistoryDefaultOpen, unit.key]);
  const open =
    !unit.workStatus || unit.isRunning || unit.assistantHistoryDefaultOpen || historyOpen;
  const historySegment: ConversationTurnWorkSegment = {
    key: unit.key,
    flowItems: unit.flowItems,
    assistantWorkRows: unit.assistantWorkRows,
    assistantHistoryRows: unit.assistantHistoryRows,
    assistantFollowingRows: unit.assistantFollowingRows,
    assistantHistoryDefaultOpen: unit.assistantHistoryDefaultOpen,
    ...(unit.workStatus ? { workStatus: unit.workStatus } : {}),
  };
  // A background notification may have a result but the main model has no visible process; the original empty container still took the outer gap,
  // and clicking collapse would jump 20px at display:none. The entry and the content share the same visible work item projection.
  const historyItems = useConversationAssistantWorkItems(unit.assistantHistoryRows, context);
  const hasHistory = historyItems.length > 0;
  const hasFollowing = unit.assistantFollowingRows.length > 0;
  const showLoading = shouldShowTurnChatLoading({
    blockedByActiveWork: context.chatLoadingBlockedByActiveWork === true,
    blockedByInteraction: context.chatLoadingBlockedByInteraction === true,
    isLastTurn: unit.isLastTurn,
    isRunning: unit.isRunning,
    rows: unit.assistantWorkRows,
  });
  const latestAssistantTextRow = unit.latestAssistantTextRow;
  const assistantPreviewCards = useAssistantPreviewCardsForAssistantTextRow({
    row: latestAssistantTextRow,
    assistantTextRows: unit.assistantTextRows,
    latestAssistantTextRow,
    workspacePath: context.workspacePath,
    workspaceHomePath: context.workspaceHomePath,
    compactForRemoteControl: context.compactForRemoteControl,
    fileChangesTarget: unit.header?.entityId
      ? { rowId: unit.header.rowId, entityId: unit.header.entityId }
      : null,
    fileChangesState: unit.header?.fileChanges?.state,
    fetchFileChanges: context.fetchFileChanges,
  });

  // A background wake turn uses the same completed-state collapse as an ordinary reply; the duration counts only this wake turn.
  //
  // When a workflow run's workflow notification carries a structured payload, render a notification row in the existing tool card syntax instead (replacing the bare title row);
  // when the payload is absent (batch turn, old transcript, bash/subagent) -> fall back to the title row as is.
  const workflowNotification = resolveWorkflowNotification(unit);
  const workflowRunId = unit.header?.originMeta?.workId;
  // Open the run details: clickable only when the host injects onOpenWorkflowRun + the toolCallId is joined; when a cold restore cannot find it,
  // no link is rendered inside the expanded body. toolCallId goes through the projection/journal join table, the same open path as the CreateWorkflow tool card.
  const workflowRunSummary =
    workflowNotification && workflowRunId
      ? context.workflowRunByRunId?.get(workflowRunId)
      : undefined;
  const openWorkflowRun =
    workflowNotification &&
    workflowRunId &&
    context.onOpenWorkflowRun &&
    context.sessionId &&
    workflowRunSummary?.toolCallId
      ? () =>
          context.onOpenWorkflowRun?.({
            parentSessionId: context.sessionId!,
            toolCallId: workflowRunSummary.toolCallId!,
            runId: workflowRunId,
            workflowName: title,
          })
      : undefined;
  const workflowPendingQids =
    workflowNotification && workflowRunId
      ? context.workflowRunPendingQuestionsByRunId?.get(workflowRunId)
      : undefined;
  // Artifact chip -> full-size view tab. The gate is one notch looser than `openWorkflowRun`: the artifact tab needs only
  // (parentSessionId, runId, artifactId) and **does not need** toolCallId -- it draws no causality graph, so it does not need to
  // go back to that CreateWorkflow tool row. A notification row whose toolCallId cannot be joined after a cold restore can therefore still open the artifact.
  const openWorkflowArtifact =
    workflowNotification && workflowRunId && context.onOpenWorkflowArtifact && context.sessionId
      ? (artifactId: string) => {
          // The `contentType` of that one in the payload (only a terminal-state notification has an artifact list): the host uses it to decide whether an html artifact
          // opens directly as a browser tab or as an artifact tab, so carry it here whenever available. The payload deliberately omits `sourcePath`
          // (status frame size), and when the host is absent it looks up the journal itself to fill it in.
          const contentType =
            workflowNotification.kind === "terminal"
              ? workflowNotification.artifacts?.find((candidate) => candidate.id === artifactId)
                  ?.contentType
              : undefined;
          context.onOpenWorkflowArtifact?.({
            parentSessionId: context.sessionId!,
            runId: workflowRunId,
            artifactId,
            ...(contentType === undefined ? {} : { contentType }),
          });
        }
      : undefined;

  return (
    <Collapsible
      open={open}
      onOpenChange={hasHistory ? setHistoryOpen : undefined}
      // Consistent with the ordinary work segment, history spacing goes into the animation layer, to avoid deleting the flex gap only in the last frame of collapse.
      className="history-message flex flex-col [&>*+*:not([data-slot='collapsible-content'])]:mt-5 [&>[data-zcode-chat-loading-slot]:not(:first-child)]:mt-3"
    >
      {!unit.isRunning && unit.workStatus ? (
        <AssistantHistoryStatus
          segment={historySegment}
          collapsible={hasHistory}
          open={open}
          highspeed={false}
          sourceCommandIds={unit.header?.sourceCommandId ? [unit.header.sourceCommandId] : []}
        />
      ) : null}
      {workflowNotification ? (
        <WorkflowNotificationToolRow
          notification={workflowNotification}
          runName={title}
          testIdKey={unit.key}
          theme={context.theme}
          onOpenRun={openWorkflowRun}
          onOpenArtifact={openWorkflowArtifact}
          pendingQids={workflowPendingQids}
          // The three states of the blank row (docs/dynamic-workflow/transcript-and-notifications.md "The hole row's live state"):
          // if the run is in the live projection it passes its blank table (possibly empty = filled in / no record); absent means undefined -> neutral wording.
          holes={
            workflowRunSummary?.run === undefined ? undefined : (workflowRunSummary.run.holes ?? [])
          }
        />
      ) : (
        <div className="flex w-full">
          <div
            data-testid={testId(TID_CHAT_BACKGROUND_RESULT_TITLE, unit.key)}
            className="min-w-0 whitespace-pre-wrap break-words text-left text-ui-base text-[var(--color-foreground-subtle)]"
          >
            {title}
          </div>
        </div>
      )}
      <ConversationAssistantWorkContent
        items={historyItems}
        context={context}
        assistantCodeCommentProjectionEnabled={assistantCodeCommentProjectionEnabled}
        historyContainer={{ chunkKey: unit.key, open }}
      />
      {latestAssistantTextRow ? (
        <ConversationTurnRow
          key={`${latestAssistantTextRow.rowId}:${latestAssistantTextRow.entityId ?? ""}`}
          row={latestAssistantTextRow}
          context={context}
          onFork={latestAssistantTextRow.actions?.canFork === true ? onFork : undefined}
          onRetry={latestAssistantTextRow.actions?.canRetry === true ? onRetry : undefined}
          deferAssistantActions
          assistantCopyText={assistantCopyText}
          assistantPreviewCards={assistantPreviewCards}
          assistantPreviewCardsAutoOpenKey={assistantPreviewCardsAutoOpenKey}
          assistantCodeCommentCards={assistantCodeCommentCards}
          assistantCodeCommentProjectionEnabled={assistantCodeCommentProjectionEnabled}
        />
      ) : null}
      {hasFollowing ? (
        <ConversationAssistantWorkItems
          rows={unit.assistantFollowingRows}
          context={context}
          assistantCodeCommentProjectionEnabled={assistantCodeCommentProjectionEnabled}
        />
      ) : null}
      <TurnChatLoadingSlot
        apiRetry={apiRetry}
        eligible={showLoading}
        initialElapsedMs={unit.workStatus?.durationMs ?? 0}
      />
    </Collapsible>
  );
}

function ConversationTurnGroupImpl({
  unit,
  nowMs = Date.now(),
  apiRetry = null,
  context,
  onFork,
  onRetry,
  onFeedbackChange,
  onEdit,
}: ConversationTurnGroupProps) {
  const isOfficeMode = useIsOfficeMode();
  const { intl } = useSparkIntl();
  const visibleUserRows = useMemo(() => unit.visibleUserInputs, [unit.visibleUserInputs]);
  const sourceCommandId = unit.header?.sourceCommandId ?? visibleUserRows[0]?.sourceCommandId;
  const selectHighspeed = useShallow(getHighspeedTurnDependencies);
  const highspeedState = useSyncExternalStore(
    subscribeHighspeedTurns,
    () => selectHighspeed(sourceCommandId),
    () => selectHighspeed(sourceCommandId),
  );
  const highspeedTurn = getHighspeedTurnByCommandId(sourceCommandId);
  // Bug root cause: the history marker used to depend only on Renderer memory; after a card expired or a cold restore the record was unavailable,
  // and even if the transcript had persisted highspeed metadata, accelerated output would be rendered as ordinary work time.
  const isHighspeed = highspeedTurn !== null || visibleUserRows.some((row) => row.highspeed);
  const highspeedExpiresAt = Math.max(
    highspeedTurn?.card.expiresAt ?? Number.NEGATIVE_INFINITY,
    ...visibleUserRows.flatMap((row) => (row.highspeed ? [row.highspeed.expiresAt] : [])),
  );
  // Bug root cause: the purple shimmer used to look only at "this turn once used Highspeed"; after the card expired the metadata is still kept,
  // so a Tool still executing in the fallback phase was permanently tinted purple. The running-state style must also obey the card's validity period.
  const showHighspeedAnimatedGradient = isHighspeed && unit.isRunning && highspeedExpiresAt > nowMs;
  // Even if the completed-state stats arrive first because of a replayable event, they must wait until the whole turn stops generating before entering the UI.
  const highspeedMeta = unit.isRunning
    ? undefined
    : visibleUserRows.find((row) => row.highspeed)?.highspeed;
  const highspeedShareTarget = useMemo(() => {
    let target: { cardId: string; metrics: HighspeedShareMetrics } | null = null;
    if (
      highspeedTurn?.metrics &&
      highspeedTurn.metricsPersistedAt !== undefined &&
      highspeedTurn.metrics.regularTps > 0 &&
      highspeedTurn.metrics.highspeedTps !== undefined &&
      highspeedTurn.metrics.highspeedTps > 0
    ) {
      target = {
        cardId: highspeedTurn.card.cardId,
        metrics: aggregateHighspeedCardMetrics(highspeedTurn.card.cardId),
      };
    } else if (unit.highspeedOutputFooterTarget) {
      target = unit.highspeedOutputFooterTarget;
    } else if (
      highspeedMeta?.outputTokens !== undefined &&
      highspeedMeta.outputTokens > 0 &&
      highspeedMeta.highspeedTps !== undefined &&
      highspeedMeta.highspeedTps > 0 &&
      highspeedMeta.regularTps !== undefined &&
      highspeedMeta.regularTps > 0
    ) {
      // Bug reason: after a cold restore the Renderer memory record is empty, but the transcript has persisted the complete share stats;
      // relying only on highspeedTurn would leave the visible history share button permanently disabled.
      target = {
        cardId: highspeedMeta.cardId,
        metrics: {
          outputTokens: highspeedMeta.outputTokens,
          // The share API does not require durationMs; when missing, only the local duration degrades to 0, without blocking the share.
          durationMs: highspeedMeta.durationMs ?? 0,
          regularTps: highspeedMeta.regularTps,
          highspeedTps: highspeedMeta.highspeedTps,
          ...(highspeedMeta.savedDurationMs !== undefined
            ? { savedDurationMs: highspeedMeta.savedDurationMs }
            : {}),
        },
      };
    }
    // The card and the history marker are still kept, but when it does not exceed 1.2x or the full duration data is missing, no share entry is offered.
    return target && isHighspeedShareEligible(target.metrics) ? target : null;
  }, [highspeedMeta, highspeedTurn, highspeedState, unit.highspeedOutputFooterTarget]);
  const [highspeedShareDialogOpen, setHighspeedShareDialogOpen] = useState(false);
  const firstReasoningRowId = useMemo(
    () => unit.assistantWorkRows.find((row) => row.kind === "reasoning")?.rowId,
    [unit.assistantWorkRows],
  );
  const assistantRowContext = useMemo<ConversationRowRenderContext>(
    () => ({
      ...context,
      ...(firstReasoningRowId !== undefined
        ? { messageStreamFirstReasoningRowId: firstReasoningRowId }
        : {}),
    }),
    [context, firstReasoningRowId],
  );
  const latestAssistantTextRow = unit.latestAssistantTextRow;
  const assistantPreviewPptxAutoOpenTarget = context.assistantPreviewPptxAutoOpenTarget;
  const codeCommentCardsEnabled = useAssistantCodeCommentFeatureEnabled();
  const assistantCodeCommentProjectionEnabled =
    codeCommentCardsEnabled &&
    (unit.isRunning ||
      latestAssistantTextRow?.state === "complete" ||
      latestAssistantTextRow?.state === "interrupted");
  // Performance: all consumers of copyText are gated on the terminal state -- inline actions require row.state === "complete"
  // (ConversationRowView), and the end-of-turn actions via canRenderAssistantActions also require complete.
  // During streaming the computed value is read by no one, yet resolveAssistantCopyText merges the whole turn's text,
  // and the later projectAssistantCodeComments scans the full text once more, wasting a round every 30ms.
  // The criterion uses latestAssistantTextRow.state rather than unit.isRunning: the turn may still be running
  // (the model finished a passage and is calling a tool), but the latest text row is already terminal, and then copyText must still be available.
  const assistantTextTerminal =
    latestAssistantTextRow?.state === "complete" || latestAssistantTextRow?.state === "interrupted";
  const assistantRawCopyText = useMemo(
    () => (assistantTextTerminal ? resolveAssistantCopyText(unit) : undefined),
    [
      assistantTextTerminal,
      unit.assistantTextRows,
      unit.assistantWorkRows,
      unit.latestAssistantTextRow,
    ],
  );
  const assistantFileSummaryText = useMemo(
    () => unit.assistantTextRows.map((row) => row.text).join("\n\n"),
    [unit.assistantTextRows],
  );
  const assistantCopyText = useMemo(
    () =>
      assistantCodeCommentProjectionEnabled && assistantRawCopyText !== undefined
        ? projectAssistantCodeComments(assistantRawCopyText, {
            streaming: unit.isRunning,
          }).visibleText
        : assistantRawCopyText,
    [assistantRawCopyText, assistantCodeCommentProjectionEnabled, unit.isRunning],
  );
  const assistantCodeCommentCards = useMemo(
    () =>
      codeCommentCardsEnabled &&
      assistantRawCopyText !== undefined &&
      // Cards stay consistent with the zcode-file-citation preview cards: during streaming only the body is projected,
      // and only a terminal row generates a card, to avoid a running card appearing first and then rolling back because the model continues writing.
      (latestAssistantTextRow?.state === "complete" ||
        latestAssistantTextRow?.state === "interrupted")
        ? buildAssistantCodeCommentCards(assistantRawCopyText, context.workspacePath, 50, {
            homePath: context.workspaceHomePath,
          })
        : [],
    [
      assistantRawCopyText,
      codeCommentCardsEnabled,
      context.workspaceHomePath,
      context.workspacePath,
      latestAssistantTextRow?.state,
    ],
  );
  const cronAutomationTurnCards = useMemo(
    () => (unit.isRunning ? [] : resolveCronAutomationTurnCards(unit.assistantWorkRows)),
    [unit.assistantWorkRows, unit.isRunning],
  );
  // Above is already a tool summary; the run card below shows immediately once joined to the run, and must not wait for the main agent's reply to end.
  // Depend on the join table to stay live, with the resolver deduping by runId. The run card of a directly started turn
  // also comes from here: that turn has no user bubble and no assistant content, so the run card is its entire presentation.
  const workflowRunByToolCallId = context.workflowRunByToolCallId;
  const workflowRunByRunId = context.workflowRunByRunId;
  const workflowGraphByToolCallId = context.workflowGraphByToolCallId;
  const workflowFillGraphByRunId = context.workflowFillGraphByRunId;
  const workflowTurnDigests = useMemo(
    () =>
      resolveWorkflowTurnDigests(unit, {
        byToolCallId: workflowRunByToolCallId,
        byRunId: workflowRunByRunId,
        graphByToolCallId: workflowGraphByToolCallId,
        fillGraphByRunId: workflowFillGraphByRunId,
      }),
    [
      unit,
      workflowFillGraphByRunId,
      workflowGraphByToolCallId,
      workflowRunByRunId,
      workflowRunByToolCallId,
    ],
  );
  // Completion card: the turn where the main agent digests the completed notification, with the card landing at the end of the turn.
  // The same gate (turn end); the join recognizes only byRunId -- a notification turn has no CreateWorkflow row to join by toolCallId.
  const workflowTurnCompletion = useMemo(
    () =>
      unit.isRunning
        ? undefined
        : resolveWorkflowTurnCompletion(unit.header, { byRunId: workflowRunByRunId }),
    [unit.header, unit.isRunning, workflowRunByRunId],
  );
  const offPeakTurnCards = useMemo(
    () => (unit.isRunning ? [] : resolveOffPeakTurnCards(unit.assistantWorkRows)),
    [unit.assistantWorkRows, unit.isRunning],
  );
  const canRenderAssistantActions =
    !unit.timelineOnly &&
    latestAssistantTextRow?.state === "complete" &&
    assistantCopyText !== undefined;
  // The runtime turnId differs from the product turn ID; associate delivery with the command attribution on the CLI row, including the header of the trimmed input.
  const deliverySourceCommandIds = [
    ...(unit.header?.sourceCommandId ? [unit.header.sourceCommandId] : []),
    ...unit.visibleUserInputs.flatMap((row) => (row.sourceCommandId ? [row.sourceCommandId] : [])),
  ];
  const hasHookActions =
    // The Hook action shares turn eligibility with copy/feedback/fork;
    // a timelineOnly maintenance turn (compact/modelChange marker turn) must show no icon even with a legacy
    // didExecute=true Hook row, otherwise a /compact turn would expose an inexplicable action bar
    // because of a SessionStart Hook.
    !unit.timelineOnly &&
    !unit.isRunning &&
    unit.hookInvocations.some((row) => row.executions.some((execution) => execution.didExecute));
  const canRetryLatestAssistant = latestAssistantTextRow?.actions?.canRetry === true;
  const canForkLatestAssistant = latestAssistantTextRow?.actions?.canFork === true;
  const backgroundResultTitle = resolveBackgroundResultTitle(unit);
  const showHighspeedOutputFooter =
    unit.showHighspeedOutputFooter === true && isHighspeed && !unit.timelineOnly && !unit.isRunning;
  const hasAssistantWorkContent = unit.timelineOnly
    ? unit.assistantWorkRows.length > 0
    : unit.assistantWorkRows.length > 0 ||
      unit.workSegments?.some((segment) => segment.workStatus?.state === "running") === true ||
      unit.workStatus?.state === "running";
  const hasAssistantTurnContent =
    hasAssistantWorkContent ||
    Boolean(unit.header?.fileChanges) ||
    canRenderAssistantActions ||
    hasHookActions ||
    showHighspeedOutputFooter ||
    workflowTurnDigests.length > 0;
  const editWorkspaceRewindAvailability = useMemo<EditWorkspaceRewindAvailability>(() => {
    const fileChanges = unit.header?.fileChanges;
    if (!fileChanges || fileChanges.files <= 0) return { enabled: false, reason: "noFiles" };
    if (fileChanges.state === "reverted") return { enabled: false, reason: "reverted" };
    if (unit.isRunning) return { enabled: false, reason: "running" };
    // The row-level canRewindFiles does not include the session lock; only when the lock is off does the pane send down the file undo callback (SessionPane
    // workspaceFileRewindEnabled), and "edit and undo files" and the file summary's undo button share this gate.
    if (unit.header?.actions?.canRewindFiles !== true || !context.applyFileRewind) {
      return { enabled: false, reason: "unavailable" };
    }
    return { enabled: true, reason: "available" };
  }, [
    context.applyFileRewind,
    unit.header?.actions?.canRewindFiles,
    unit.header?.fileChanges,
    unit.isRunning,
  ]);

  // A turn starting with a workflow notification card drops the turn-top padding: the card sits only at the previous turn's pb-5 regular in-flow spacing.
  const startsWithWorkflowNotificationCard =
    backgroundResultTitle !== undefined && resolveWorkflowNotification(unit) !== undefined;
  // The other two sources of the same rule: a hub directly started turn and the "Configure" settings turn (docs/dynamic-workflow/presentation.md
  // "The run card"). Their user rows are canonical sentences written for the model, which conversationTurnRenderUnits trims off,
  // so the card / the "Settings adjusted" row becomes the first node in the turn.
  //
  // Bug root cause: `pt-14` is breathing room left for the user bubble, but the criterion was always "whether there is a turn" rather than "whether there is a bubble";
  // Without a bubble, these 56px stack on the previous turn's pb-5, piling up about 76px of blank space above the row (a settings turn always lands mid-conversation, the most noticeable).
  // After the status entry moved to the input box, the Timeline no longer provides top avoidance; the first turn's user bubble must also keep pt-14.
  const startsWithoutUserBubble =
    startsWithWorkflowNotificationCard || unit.workflowLaunch !== undefined;

  // Performance: a context change bypasses all downstream memo bailouts, so the provider's value must keep a stable reference.
  // It used to be an inline object literal here, taking a new identity on every streaming frame (one frame per 30ms on desktop),
  // causing every completed tool card in the current turn to re-render its summary row, though none of their props had changed.
  // tailRowId is the raw rowId value and taskRunning is a boolean, so when the semantics are unchanged the value identity is unchanged.
  const summaryTailRowId = useMemo(
    () => getAssistantSummaryTailRowId(unit.renderRows, assistantRowContext),
    [unit.renderRows, assistantRowContext],
  );
  const summaryGroupBoundary = useMemo(
    () => ({ taskRunning: unit.isRunning, tailRowId: summaryTailRowId }),
    [unit.isRunning, summaryTailRowId],
  );

  return (
    <SummaryGroupBoundaryContext.Provider value={summaryGroupBoundary}>
      <section
        data-turn-id={unit.turnId}
        data-turn-key={unit.key}
        data-highspeed-gradient={showHighspeedAnimatedGradient ? "true" : undefined}
        className={cn(
          "relative mx-auto flex w-full flex-col gap-5 px-4 @md/conversation:px-6 pb-5",
          startsWithoutUserBubble ? "pt-0" : "pt-14",
          showHighspeedAnimatedGradient && "highspeed-animated-gradient-text",
        )}
      >
        {unit.leadingBoundaryRows.map((row) => (
          <ConversationTurnRow
            key={`${row.rowId}:${row.entityId ?? ""}`}
            row={row}
            context={context}
          />
        ))}
        {hasAssistantTurnContent ? (
          // After deferAssistantActions the toolbar is moved after the file summary,
          // and previously the hover group wrapped only the toolbar itself, so one had to hover over the invisible button position for it to appear.
          // Here assistant work, summary and the toolbar are put into the same turn hover container, aligned with the old version.
          <div className="group/assistant-turn flex w-full flex-col gap-5">
            {backgroundResultTitle ? (
              <>
                {visibleUserRows.map((row) => (
                  <ConversationTurnRow
                    key={`${row.rowId}:${row.entityId ?? ""}`}
                    row={row}
                    context={context}
                    onEdit={row.actions?.canEdit === true ? onEdit : undefined}
                    editWorkspaceRewindAvailability={editWorkspaceRewindAvailability}
                  />
                ))}
                <ConversationBackgroundResultWork
                  unit={unit}
                  apiRetry={apiRetry}
                  context={assistantRowContext}
                  onFork={canForkLatestAssistant ? onFork : undefined}
                  onRetry={onRetry}
                  title={backgroundResultTitle}
                  assistantCopyText={assistantCopyText}
                  assistantCodeCommentCards={assistantCodeCommentCards}
                  assistantCodeCommentProjectionEnabled={assistantCodeCommentProjectionEnabled}
                  assistantPreviewCardsAutoOpenKey={
                    assistantPreviewPptxAutoOpenTarget?.turnId === unit.turnId
                      ? assistantPreviewPptxAutoOpenTarget.key
                      : undefined
                  }
                />
              </>
            ) : (
              <ConversationTurnFlow
                unit={unit}
                apiRetry={apiRetry}
                context={assistantRowContext}
                onFork={canForkLatestAssistant ? onFork : undefined}
                onRetry={onRetry}
                onEdit={onEdit}
                editWorkspaceRewindAvailability={editWorkspaceRewindAvailability}
                assistantCopyText={assistantCopyText}
                assistantCodeCommentCards={assistantCodeCommentCards}
                assistantCodeCommentProjectionEnabled={assistantCodeCommentProjectionEnabled}
                highspeed={isHighspeed}
                highspeedMeta={highspeedMeta}
                assistantPreviewCardsAutoOpenKey={
                  assistantPreviewPptxAutoOpenTarget?.turnId === unit.turnId
                    ? assistantPreviewPptxAutoOpenTarget.key
                    : undefined
                }
              />
            )}
            {/* Completion card: what the run digested this turn did and how much it cost, right after the last body segment. */}
            {workflowTurnCompletion === undefined ? null : (
              <ConversationWorkflowCompletion
                completion={workflowTurnCompletion}
                context={context}
                turnKey={unit.key}
              />
            )}
            {/* Turn tail summary: the run left running by this turn, placed after the completion card and before the other turn-tail blocks. */}
            <ConversationWorkflowDigests
              context={context}
              digests={workflowTurnDigests}
              turnKey={unit.key}
            />
            {/* Fix reason: the CronCreate/CronUpdate tools themselves are still shown as ordinary tool rows; the success card is a result summary of the whole turn
              once complete, and must wait until the reply ends and then close out following the final assistant body. */}
            <CronAutomationTurnCards cards={cronAutomationTurnCards} context={context} />
            <OffPeakTurnCards cards={offPeakTurnCards} context={context} />
            {!isOfficeMode && unit.header?.fileChanges ? (
              <ConversationFileSummaryPanel
                header={unit.header}
                context={context}
                assistantText={assistantFileSummaryText}
              />
            ) : null}
            {unit.browserTurnEndRows.length > 0 ? (
              // The auto screenshot expresses the page's final state at the end of the turn; placed inside assistant work it would
              // be interleaved between the Website preview and the file diff summary. It should be the last content block before the action bar.
              <ConversationAssistantWorkItems
                rows={unit.browserTurnEndRows}
                context={assistantRowContext}
                assistantCodeCommentProjectionEnabled={assistantCodeCommentProjectionEnabled}
              />
            ) : null}
            {canRenderAssistantActions && latestAssistantTextRow ? (
              // The file summary is the aggregated result after the whole turn completes; if the end-of-turn toolbar were rendered inline
              // with the assistant text, it would be inserted before the summary, reading as if the summary were not this turn's wrap-up.
              <ConversationAssistantTextActions
                rowId={latestAssistantTextRow.rowId}
                entityId={latestAssistantTextRow.entityId}
                text={assistantCopyText}
                createdAt={latestAssistantTextRow.createdAt}
                compactForRemoteControl={context.compactForRemoteControl}
                feedback={readAssistantFeedback(latestAssistantTextRow)}
                sessionId={context.sessionId}
                onFork={canForkLatestAssistant ? onFork : undefined}
                onRetry={canRetryLatestAssistant ? onRetry : undefined}
                onFeedbackChange={onFeedbackChange}
                hookInvocations={unit.hookInvocations}
                turnId={unit.turnId}
                sourceCommandIds={deliverySourceCommandIds}
                sourceMessageId={unit.header?.sourceCommandId}
                className={cn(
                  "flex items-center gap-1",
                  context.compactForRemoteControl
                    ? "opacity-100"
                    : "opacity-0 transition-opacity group-hover/assistant-turn:opacity-100 focus-within:opacity-100 has-[[data-bot-group-delivery]]:opacity-100",
                )}
              />
            ) : (hasHookActions || !unit.isRunning) && !canRenderAssistantActions ? (
              // A conflict merge once attached this fallback to the else of the Highspeed footer, causing an ordinary reply to duplicate the entry,
              // and a Highspeed turn with no body to lose the entry; it is exclusive only with the ordinary action bar, and the footer renders independently.
              <MessageActions
                className={cn(
                  context.compactForRemoteControl
                    ? "opacity-100"
                    : "opacity-0 transition-opacity group-hover/assistant-turn:opacity-100 focus-within:opacity-100 has-[[data-bot-group-delivery]]:opacity-100",
                )}
              >
                {hasHookActions ? (
                  <ConversationHookDetailsAction rows={unit.hookInvocations} turnId={unit.turnId} />
                ) : null}
                <ConnectedBotGroupDeliveryAction
                  turnId={unit.turnId}
                  sourceCommandIds={deliverySourceCommandIds}
                />
              </MessageActions>
            ) : null}
            {showHighspeedOutputFooter ? (
              <HighspeedOutputFooter
                generatedLabel={intl.formatMessage({ id: "chat.highspeed.generatedBy" })}
                shareLabel={intl.formatMessage({ id: "chat.highspeed.viewAction" })}
                shareAriaLabel={intl.formatMessage({ id: "chat.highspeed.share" })}
                shareEnabled={highspeedShareTarget !== null}
                sharePending={false}
                onShare={() => setHighspeedShareDialogOpen(true)}
              />
            ) : null}
            {highspeedShareTarget ? (
              <HighspeedShareDialog
                metrics={highspeedShareTarget.metrics}
                open={highspeedShareDialogOpen}
                onOpenChange={setHighspeedShareDialogOpen}
              />
            ) : null}
            {unit.assistantTailRows.length > 0 ? (
              // Although turnTailBoundary was split out of the work history, it was still rendered inside the flow,
              // making CronCreate, the file summary and the action bar look as if they landed after the fork divider. The boundary
              // must be placed uniformly after all turn-local accessory UI to be the true end of the logical turn.
              <ConversationAssistantWorkItems
                rows={unit.assistantTailRows}
                context={assistantRowContext}
                assistantCodeCommentProjectionEnabled={assistantCodeCommentProjectionEnabled}
              />
            ) : null}
          </div>
        ) : (
          <ConversationTurnFlow
            unit={unit}
            apiRetry={apiRetry}
            context={assistantRowContext}
            onEdit={onEdit}
            editWorkspaceRewindAvailability={editWorkspaceRewindAvailability}
            assistantCopyText={assistantCopyText}
            assistantCodeCommentCards={assistantCodeCommentCards}
            assistantCodeCommentProjectionEnabled={assistantCodeCommentProjectionEnabled}
            highspeed={isHighspeed}
            highspeedMeta={highspeedMeta}
          />
        )}
        {unit.topicPreparations?.length ? (
          <BotTopicPreparation items={unit.topicPreparations} />
        ) : null}
      </section>
    </SummaryGroupBoundaryContext.Provider>
  );
}

export const ConversationTurnGroup = memo(ConversationTurnGroupImpl);
