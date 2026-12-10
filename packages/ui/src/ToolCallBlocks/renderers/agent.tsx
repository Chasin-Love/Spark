import { XIcon, SquareIcon } from "lucide-react";
import { useToolPresentationCapabilities } from "@/ToolCallBlocks/presentationCapabilities.js";
import { SUBAGENT_WORKFLOW_COLOR } from "@/lib/subagentColors.js";
import {
  agentColor as workflowAgentColor,
  WorkflowAgentFace,
} from "@/components/workflow-timeline/WorkflowAgentFace.js";
import { useCallback, useMemo, type ReactNode } from "react";
import { MessageResponse } from "@/components/ai-elements/message.js";
import { useSparkIntl } from "@/i18n/IntlProvider.js";
import { ToolSnapshotFieldNotice } from "@/ToolCallBlocks/ToolSnapshotFieldNotice.js";
import { ToolLayout } from "../ToolLayout.js";
import type { ToolCallBlockRenderContext } from "../shared.js";
import { getLatestAgentChildSummaryFromChildren } from "@/ToolCallBlocks/renderers/explore.js";
import { AgentPromptSection } from "./agentPromptSection.js";
import {
  formatAgentMessage,
  getAgentColor,
  getAgentKindLabel,
  getAgentActivityContent,
  getAgentPrimaryText,
  getAgentPrompt,
  readBackgroundAgentInfo,
} from "./agentHelpers.js";

function AgentChildToolList({
  nestedToolRenderer,
  childToolCalls,
  workspacePath,
  theme,
  codePreviewSettings,
  onOpenCodeViewer,
  onOpenFileLink,
  onOpenBrowserUrl,
  onOpenAutomationsMain,
  onLoadFullToolCallFields,
}: {
  nestedToolRenderer: ToolCallBlockRenderContext["nestedToolRenderer"];
  childToolCalls: ToolCallBlockRenderContext["toolCallNode"]["childToolCalls"];
  workspacePath: string;
  theme?: ToolCallBlockRenderContext["theme"];
  codePreviewSettings?: ToolCallBlockRenderContext["codePreviewSettings"];
  onOpenCodeViewer?: ToolCallBlockRenderContext["onOpenCodeViewer"];
  onOpenFileLink?: ToolCallBlockRenderContext["onOpenFileLink"];
  onOpenBrowserUrl?: ToolCallBlockRenderContext["onOpenBrowserUrl"];
  onOpenAutomationsMain?: ToolCallBlockRenderContext["onOpenAutomationsMain"];
  onLoadFullToolCallFields?: ToolCallBlockRenderContext["onLoadFullToolCallFields"];
}) {
  if (childToolCalls.length === 0) {
    return null;
  }

  const ToolCallBlock = nestedToolRenderer;
  return (
    <div className="space-y-2">
      {childToolCalls.map((childToolCallNode) => (
        <ToolCallBlock
          key={childToolCallNode.toolCall.toolId}
          toolCallNode={childToolCallNode}
          depth={1}
          workspacePath={workspacePath}
          theme={theme}
          codePreviewSettings={codePreviewSettings}
          showIcon={false}
          onOpenCodeViewer={onOpenCodeViewer}
          onOpenFileLink={onOpenFileLink}
          onOpenBrowserUrl={onOpenBrowserUrl}
          onOpenAutomationsMain={onOpenAutomationsMain}
          onLoadFullToolCallFields={onLoadFullToolCallFields}
          suppressSourceLabel
        />
      ))}
    </div>
  );
}

function AgentActivitySection({
  label,
  content,
  workspacePath,
  theme,
  codePreviewSettings,
  onOpenCodeViewer,
  onOpenFileLink,
  onOpenBrowserUrl,
}: {
  label: string;
  content: string;
  workspacePath: string;
  theme?: ToolCallBlockRenderContext["theme"];
  codePreviewSettings?: ToolCallBlockRenderContext["codePreviewSettings"];
  onOpenCodeViewer?: ToolCallBlockRenderContext["onOpenCodeViewer"];
  onOpenFileLink?: ToolCallBlockRenderContext["onOpenFileLink"];
  onOpenBrowserUrl?: ToolCallBlockRenderContext["onOpenBrowserUrl"];
}) {
  return (
    <section className="space-y-2">
      <div className="rounded-lg border border-border bg-background-alt/40 flex flex-col">
        <h4 className="p-3 text-ui-base font-medium tracking-wide text-foreground-subtlest uppercase">
          {label}
        </h4>
        <div className="overflow-auto max-h-64" data-markdown-table-sticky-scrollbar="disabled">
          {/* Agent activity content may also contain long code/paths, so horizontal scrolling is allowed to avoid truncation on narrow screens.*/}
          <MessageResponse
            className="px-3 py-2 min-w-0 break-words text-ui-base [&>*:first-child]:mt-0 [&>*:last-child]:mb-0"
            workspacePath={workspacePath}
            theme={theme}
            codePreviewSettings={codePreviewSettings}
            onOpenCodeViewer={onOpenCodeViewer}
            onOpenFileLink={onOpenFileLink}
            onOpenExternalUrl={onOpenBrowserUrl}
          >
            {content}
          </MessageResponse>
        </div>
      </div>
    </section>
  );
}

function BackgroundAgentProcessRow({ label, children }: { label: string; children: ReactNode }) {
  return (
    <div className="grid grid-cols-[5rem_minmax(0,1fr)] items-start gap-2">
      <div className="text-foreground-subtlest">{label}</div>
      <div className="min-w-0 text-foreground-subtle">{children}</div>
    </div>
  );
}

function AgentNameText({ name }: { name: string }) {
  return (
    <span
      data-summary-preserve-color
      className="inline-flex max-w-36 items-center truncate text-ui-base font-normal leading-[1.5]"
      title={name}
    >
      {name.replace(/-/g, " ").replace(/\b\p{L}/gu, (letter) => letter.toUpperCase())}
    </span>
  );
}

function BackgroundAgentProcessSection({
  outputFile,
  hasActivity,
  isRunning,
  status,
}: {
  outputFile?: string;
  hasActivity: boolean;
  isRunning: boolean;
  status: string | undefined;
}) {
  const { intl } = useSparkIntl();
  const msg = (id: string, fallback: string) => formatAgentMessage(intl, id, fallback);
  const launchStatus =
    status === "failed"
      ? msg("chat.toolCall.agent.backgroundLaunchFailed", "Failed to start")
      : status === "pending"
        ? msg("chat.toolCall.agent.backgroundLaunching", "Starting")
        : msg("chat.toolCall.agent.backgroundLaunched", "Started");
  const launchStatusKind =
    status === "failed" ? "failed" : status === "pending" ? "pending" : "launched";
  const activityStatus = isRunning
    ? hasActivity
      ? msg("chat.toolCall.agent.backgroundActivityStreaming", "Running in the background, syncing output")
      : msg("chat.toolCall.agent.backgroundActivityRunningWaiting", "Running in the background, waiting for output")
    : hasActivity
      ? msg("chat.toolCall.agent.backgroundActivityReceived", "Sub-agent result received")
      : msg("chat.toolCall.agent.backgroundActivityWaiting", "Waiting for the sub-agent result");
  const activityStatusKind = isRunning
    ? hasActivity
      ? "streaming"
      : "running_waiting"
    : hasActivity
      ? "received"
      : "waiting";

  return (
    <section
      data-background-agent-activity-status={activityStatusKind}
      data-background-agent-launch-status={launchStatusKind}
      className="rounded-lg border border-border bg-background-alt/40 p-3 text-ui-base"
    >
      <div className="font-medium text-foreground-subtle">
        {msg("chat.toolCall.agent.backgroundProcess", "Background agent process")}
      </div>
      <div className="mt-2 space-y-2">
        <BackgroundAgentProcessRow label={msg("chat.toolCall.agent.backgroundLaunch", "Start")}>
          {launchStatus}
        </BackgroundAgentProcessRow>
        <BackgroundAgentProcessRow label={msg("chat.toolCall.agent.backgroundActivity", "Activity")}>
          {activityStatus}
        </BackgroundAgentProcessRow>
        {outputFile ? (
          <BackgroundAgentProcessRow label={msg("chat.toolCall.agent.outputFile", "Output file")}>
            <span className="block break-all rounded-md bg-background px-2 py-1 font-mono text-foreground-subtle">
              {outputFile}
            </span>
          </BackgroundAgentProcessRow>
        ) : null}
      </div>
    </section>
  );
}

export function AgentToolCallBlock(context: ToolCallBlockRenderContext) {
  const { intl } = useSparkIntl();
  const { toolCall, childToolCalls } = context.toolCallNode;
  const prompt = getAgentPrompt(toolCall);
  const fallbackLabel = formatAgentMessage(intl, "chat.toolCall.agent.fallback", "SubAgent");
  const primaryText = getAgentPrimaryText(toolCall, fallbackLabel);
  const agentName = getAgentKindLabel(toolCall, "", context.authoritativeAgentType);
  // Explicit configuration remains the source of the identity color; when unconfigured, derive the workflow color from the original name - the selector must not break.
  const configuredColor =
    useToolPresentationCapabilities().agentColor?.(agentName) ?? getAgentColor(toolCall);
  const identityColor = configuredColor
    ? SUBAGENT_WORKFLOW_COLOR[configuredColor]
    : agentName
      ? workflowAgentColor(undefined, agentName)
      : undefined;
  // Hashing a generic Chinese placeholder name would land on red, misleadingly suggesting an error; before the identity is ready, use a neutral avatar and body color instead of coloring by the translated copy.
  const faceColor = identityColor ?? "var(--color-foreground-subtle)";
  // The avatar reads only the parent tool's state; stop using the neutral waiting emoji, and never misreport as success.
  const faceStatus =
    toolCall.status === "pending"
      ? "pending"
      : context.isRunning
        ? "running"
        : toolCall.status === "completed"
          ? "done"
          : toolCall.status === "failed"
            ? "failed"
            : "pending";
  // Use block-level flex, avoiding the baseline whitespace of the kindDetail line box making the avatar and name sit higher than the description.
  const agentNameDetail = (
    <span
      className="flex items-center gap-2"
      style={{ color: identityColor ?? "var(--color-foreground)" }}
    >
      {context.showIcon !== false ? (
        <WorkflowAgentFace
          avatarIndex={undefined}
          name={agentName || fallbackLabel}
          color={faceColor}
          status={faceStatus}
          showCompletionMark={faceStatus === "done"}
          className="size-4 min-h-4! min-w-4!"
        />
      ) : null}
      <AgentNameText name={agentName || fallbackLabel} />
    </span>
  );
  // The Agent parent block's completed/in-progress boundary is decided solely by the parent Agent tool.
  // A child tool is detail in the expanded area and must not keep the parent block's run state alive in reverse; otherwise after the parent Agent completes,
  // the gradient and child-tool summaries would still show, inconsistent with the parent tool lifecycle in the protocol.
  const isAgentVisuallyRunning = context.isRunning;
  const collapsedChildSummary = isAgentVisuallyRunning
    ? getLatestAgentChildSummaryFromChildren(intl, childToolCalls, context, {
        includeChildActionKindLabel: true,
      })
    : null;
  const backgroundAgentInfo = readBackgroundAgentInfo(toolCall);
  const activityContent = getAgentActivityContent(toolCall);
  const activityThought = toolCall.thought?.trim();
  // The Agent block and its inner child tools already express provenance through hierarchy,
  // Continuing to show the child-agent source badge would create duplicate noise.
  const sourceLabel = undefined;
  // Falling back separately for name and summary would produce "SubAgent SubAgent"; while waiting, replace the duplicate summary with the status, and drop a duplicate trailing status.
  const hasDuplicateSummary = primaryText.trim() === (agentName || fallbackLabel).trim();
  const showPendingInSummary = hasDuplicateSummary && toolCall.status === "pending";
  const summaryText = hasDuplicateSummary
    ? showPendingInSummary
      ? context.statusLabel
      : ""
    : primaryText;
  const collapsedPrimaryText = useMemo(
    () =>
      summaryText ? <span className="truncate text-foreground-subtlest">{summaryText}</span> : null,
    [summaryText],
  );
  const expandedPrimaryText = collapsedPrimaryText;
  const summaryAction = useMemo(
    () =>
      context.agentSummaryAction
        ? {
            ...context.agentSummaryAction,
            ariaLabel: formatAgentMessage(
              intl,
              "chat.toolCall.agent.openInSidePane",
              "Open on the right",
            ),
          }
        : undefined,
    [context.agentSummaryAction, intl],
  );
  const renderContent = useCallback(
    () => (
      <div className="ml-2 space-y-3 border-border border-l pl-3.5">
        {backgroundAgentInfo ? (
          <BackgroundAgentProcessSection
            outputFile={backgroundAgentInfo.outputFile}
            hasActivity={Boolean(activityContent || activityThought)}
            isRunning={isAgentVisuallyRunning}
            status={toolCall.status}
          />
        ) : null}
        {prompt ? (
          <AgentPromptSection
            prompt={prompt}
            workspacePath={context.workspacePath}
            theme={context.theme}
            codePreviewSettings={context.codePreviewSettings}
            onOpenCodeViewer={context.onOpenCodeViewer}
            onOpenFileLink={context.onOpenFileLink}
            onOpenBrowserUrl={context.onOpenBrowserUrl}
          />
        ) : null}
        {activityThought ? (
          <AgentActivitySection
            label={formatAgentMessage(intl, "chat.toolCall.agent.thought", "Agent thought")}
            content={activityThought}
            workspacePath={context.workspacePath}
            theme={context.theme}
            codePreviewSettings={context.codePreviewSettings}
            onOpenCodeViewer={context.onOpenCodeViewer}
            onOpenFileLink={context.onOpenFileLink}
            onOpenBrowserUrl={context.onOpenBrowserUrl}
          />
        ) : null}
        {activityContent ? (
          <AgentActivitySection
            label={formatAgentMessage(intl, "chat.toolCall.agent.output", "Agent output")}
            content={activityContent}
            workspacePath={context.workspacePath}
            theme={context.theme}
            codePreviewSettings={context.codePreviewSettings}
            onOpenCodeViewer={context.onOpenCodeViewer}
            onOpenFileLink={context.onOpenFileLink}
            onOpenBrowserUrl={context.onOpenBrowserUrl}
          />
        ) : null}
        <AgentChildToolList
          nestedToolRenderer={context.nestedToolRenderer}
          childToolCalls={childToolCalls}
          workspacePath={context.workspacePath}
          theme={context.theme}
          codePreviewSettings={context.codePreviewSettings}
          onOpenCodeViewer={context.onOpenCodeViewer}
          onOpenFileLink={context.onOpenFileLink}
          onOpenBrowserUrl={context.onOpenBrowserUrl}
          onOpenAutomationsMain={context.onOpenAutomationsMain}
          onLoadFullToolCallFields={context.onLoadFullToolCallFields}
        />
      </div>
    ),
    [
      activityContent,
      activityThought,
      backgroundAgentInfo,
      childToolCalls,
      context.codePreviewSettings,
      context.onLoadFullToolCallFields,
      context.onOpenBrowserUrl,
      context.onOpenCodeViewer,
      context.onOpenFileLink,
      context.theme,
      context.workspacePath,
      intl,
      isAgentVisuallyRunning,
      prompt,
      toolCall.status,
    ],
  );

  return (
    <>
      <ToolLayout
        toolId={toolCall.toolId}
        icon={null}
        showIcon={false}
        canToggle={false}
        forceOpen={false}
        summaryAction={summaryAction}
        // Product boundary: Agent/Task keeps only a single-line summary in the parent conversation; the full child timeline is viewed from
        // the right-side tab / mobile drawer, so there is neither auto-expand nor a manual expand entry here.
        kindLabel={null}
        expandedKindLabel={null}
        kindDetail={agentNameDetail}
        expandedKindDetail={agentNameDetail}
        sourceLabel={sourceLabel}
        autoCollapseOnComplete
        prioritizePrimaryText
        primaryText={
          collapsedChildSummary ? (
            <span className="min-w-0 truncate text-foreground-subtlest">
              {collapsedChildSummary.primaryText}
            </span>
          ) : (
            collapsedPrimaryText
          )
        }
        expandedPrimaryText={expandedPrimaryText}
        secondaryText={
          collapsedChildSummary?.secondaryText ? (
            <span className="min-w-0 truncate text-foreground-subtlest">
              {collapsedChildSummary.secondaryText}
            </span>
          ) : undefined
        }
        expandedSecondaryText={null}
        animateSummaryContent
        disableSummaryContentAnimation={context.disableSummaryContentAnimation}
        summaryContentKey={
          collapsedChildSummary?.animationKey ?? `agent:${toolCall.toolId}:${primaryText}`
        }
        // Running vs. completed is told apart by the row-leading avatar / check; only waiting, failed and stopped keep status text.
        showStatusLabel={!showPendingInSummary && faceStatus !== "running" && faceStatus !== "done"}
        statusIndicator={
          faceStatus === "failed" ? (
            <XIcon aria-hidden className="size-3.5" />
          ) : toolCall.status === "stopped" ? (
            <SquareIcon aria-hidden className="size-3.5" />
          ) : undefined
        }
        statusLabel={context.statusLabel}
        statusTooltip={toolCall.status === "failed" ? context.errorText : undefined}
        showFailureStatus={toolCall.status === "failed"}
        isRunning={isAgentVisuallyRunning}
        title={collapsedChildSummary?.title ?? primaryText}
        expandedTitle={primaryText}
        renderContent={renderContent}
      />
      <ToolSnapshotFieldNotice
        refs={toolCall.snapshotRefs ?? []}
        onLoadFullToolCallFields={
          context.onLoadFullToolCallFields
            ? () => context.onLoadFullToolCallFields?.(toolCall.toolId)
            : undefined
        }
      />
    </>
  );
}
