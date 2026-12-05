import { useContext } from "react";
import { SummaryIconOnlyContext } from "@/v4/conversationRowContext.js";
import { useToolPresentationHostCapabilities } from "@/hooks/useToolPresentationHostCapabilities.js";
import { ToolPresentationCapabilitiesProvider } from "@/ToolCallBlocks/presentationCapabilities.js";
import { memo, useMemo } from "react";
import { TID_CHAT_TOOL_CALL_BLOCK, testId } from "@spark/shared/test-ids";
import { useIsOfficeMode } from "@/hooks/useInterfaceMode.js";
import { useSparkIntl } from "@/i18n/IntlProvider.js";
import { mapToolStatus } from "@/lib/mapToolStatus.js";
import { buildToolDisplayModel } from "@/lib/toolDisplay.js";
import type { TaskChatToolCallTreeNode } from "@/lib/toolCallTree.js";
import { getToolCallErrorText } from "@/lib/toolError.js";
import {
  getCompactToolCallStatusMessageId,
  isCompactToolCallRunningState,
} from "@/lib/toolCallSummary.js";
import type { CodeViewerSource } from "@/lib/codeViewer.js";
import { resolveToolCallRenderer } from "@/ToolCallBlocks/resolveRenderer.js";
import * as PluginUi from "@/plugin-ui/index.js";
import { resolveToolCallIdentity } from "@/lib/toolIdentity.js";
import {
  readRawToolCallFileSummaries,
  type ToolCallBlockRenderContext,
} from "@/ToolCallBlocks/shared.js";
import type { MessageFileLinkTarget } from "@/components/ai-elements/message.js";

const NESTED_TOOLCALL_CONTAINER_CLASS =
  "ml-2 space-y-2 border-border border-l pl-3.5 border-border";

export function isAgentToolCall(toolCall: TaskChatToolCallTreeNode["toolCall"]): boolean {
  return resolveToolCallIdentity(toolCall).family === "agent";
}

function ToolCallBlockComponent({
  toolCallNode,
  depth = 0,
  workspacePath,
  theme,
  codePreviewSettings,
  showIcon = true,
  cuaAppIconClassName,
  onOpenCodeViewer,
  onOpenFileLink,
  onOpenBrowserUrl,
  onOpenAutomationsMain,
  onOpenPlanDetail,
  pluginUi: providedPluginUi,
  onOpenWorkflowRun,
  onResumeWorkflowRun,
  onOpenWorkflowActor,
  onOpenWorkflowWorkspace,
  onOpenWorkflowArtifact,
  workflowRun,
  workflowDraft,
  onLoadFullToolCallFields,
  suppressSourceLabel = false,
  showTodoToolCalls = true,
  disableSummaryContentAnimation = false,
  animateDiffCountOnMount = false,
  agentSummaryAction,
  authoritativeAgentType,
}: {
  toolCallNode: TaskChatToolCallTreeNode;
  depth?: number;
  workspacePath: string;
  /** The app theme (store-coupling removal): passed by the host (v4 SessionPane etc.), defaulting to "system" as fallback. */
  theme?: ToolCallBlockRenderContext["theme"];
  /** Code preview settings (store-coupling removal): passed by the host with a stable reference. */
  codePreviewSettings?: ToolCallBlockRenderContext["codePreviewSettings"];
  showIcon?: boolean;
  cuaAppIconClassName?: ToolCallBlockRenderContext["cuaAppIconClassName"];
  onOpenCodeViewer?: (source: CodeViewerSource) => void;
  onOpenFileLink?: (target: MessageFileLinkTarget) => void;
  onOpenBrowserUrl?: (url: string) => void;
  onOpenAutomationsMain?: (automationId?: string) => void;
  onOpenPlanDetail?: ToolCallBlockRenderContext["onOpenPlanDetail"];
  pluginUi?: ToolCallBlockRenderContext["pluginUi"];
  onOpenWorkflowRun?: ToolCallBlockRenderContext["onOpenWorkflowRun"];
  /** The tool card footer's Resume; like workflowRun, never passed through to child tool cards. */
  onResumeWorkflowRun?: ToolCallBlockRenderContext["onResumeWorkflowRun"];
  /** Pill -> sub-agent transcript; likewise never passed through to child tool cards. */
  onOpenWorkflowActor?: ToolCallBlockRenderContext["onOpenWorkflowActor"];
  /** Script pill -> script transcript; likewise never passed through to child tool cards. */
  onOpenWorkflowWorkspace?: ToolCallBlockRenderContext["onOpenWorkflowWorkspace"];
  /** Artifact pill -> artifact tab; likewise never passed through to child tool cards. */
  onOpenWorkflowArtifact?: ToolCallBlockRenderContext["onOpenWorkflowArtifact"];
  /**
   * The workflow run summary this tool call joins to (resolved by the host from the workflowRuns projection by toolCallId).
   * Deliberately **not** passed through to child tool cards: the summary is joined by toolCallId, and handing the parent card's run summary to
   * a child card with a different toolCallId would draw someone else's run state.
   */
  workflowRun?: ToolCallBlockRenderContext["workflowRun"];
  /** The compile feedback's draft location (the host joins it from the row window by toolCallId); like workflowRun, never passed to child tool cards. */
  workflowDraft?: ToolCallBlockRenderContext["workflowDraft"];
  onLoadFullToolCallFields?: (toolId: string) => Promise<boolean | void> | boolean | void;
  suppressSourceLabel?: boolean;
  showTodoToolCalls?: boolean;
  disableSummaryContentAnimation?: boolean;
  animateDiffCountOnMount?: boolean;
  agentSummaryAction?: ToolCallBlockRenderContext["agentSummaryAction"];
  authoritativeAgentType?: ToolCallBlockRenderContext["authoritativeAgentType"];
}) {
  const presentationCapabilities = useToolPresentationHostCapabilities(workspacePath);
  const inheritedPluginUi = PluginUi.usePluginUiToolBinding(toolCallNode.toolCall.toolId);
  const pluginUi = providedPluginUi ?? inheritedPluginUi;
  const { toolCall, childToolCalls } = toolCallNode;
  const { intl } = useSparkIntl();
  const isOfficeMode = useIsOfficeMode();
  // Note: the early return below must come after all hook calls.
  // This used to `return null` before useMemo, so when some toolCall's
  // family switched between todo and non-todo (or showTodoToolCalls changed),
  // the number of hooks this component ran this render differed from the last, and React threw
  // "Rendered fewer hooks than expected", white-screen-crashing the whole chat page.
  // The fix: move the early return below all hooks, keeping the hook call order stable.
  const identity = resolveToolCallIdentity(toolCall);
  const toolState = mapToolStatus(toolCall.status);
  const displayModel = useMemo(
    () => buildToolDisplayModel(toolCall, workspacePath),
    [toolCall, workspacePath],
  );
  const rawFileSummaries = useMemo(
    () =>
      readRawToolCallFileSummaries(toolCall.raw, {
        toolName: toolCall.toolName,
        kind: toolCall.kind,
        title: toolCall.title,
        input: toolCall.input,
        output: toolCall.output,
        raw: toolCall.raw,
      }),
    [
      toolCall.input,
      toolCall.kind,
      toolCall.output,
      toolCall.raw,
      toolCall.title,
      toolCall.toolName,
    ],
  );
  const isRunning = isCompactToolCallRunningState(toolState);
  const statusLabel = intl.formatMessage({
    id: getCompactToolCallStatusMessageId(toolState, toolCall.status),
  });
  const errorText = getToolCallErrorText(toolCall);
  const isCurrentAgentToolCall = isAgentToolCall(toolCall);
  const isSubAgentToolCall = !isCurrentAgentToolCall && (depth > 0 || toolCall.parentToolUseId);
  const sourceLabel =
    !suppressSourceLabel && isSubAgentToolCall
      ? intl.formatMessage({ id: "chat.toolCall.source.subAgent" })
      : undefined;
  // It used to null out onOpenCodeViewer globally to avoid "double preview",
  // which made edit/read file summaries unclickable, regressing to "filename visible but not clickable".
  // Here pass-through is restored, keeping the historical interaction; "avoid double preview" should become a finer-grained switch, not a blanket disable.
  const toolPreviewCodeViewer: ToolCallBlockRenderContext["onOpenCodeViewer"] = onOpenCodeViewer;

  const childToolList = useMemo(
    () =>
      childToolCalls.length > 0 ? (
        <div className={NESTED_TOOLCALL_CONTAINER_CLASS}>
          {childToolCalls.map((childToolCallNode) => (
            <ToolCallBlock
              key={childToolCallNode.toolCall.toolId}
              toolCallNode={childToolCallNode}
              depth={depth + 1}
              workspacePath={workspacePath}
              theme={theme}
              codePreviewSettings={codePreviewSettings}
              showIcon={showIcon}
              onOpenCodeViewer={toolPreviewCodeViewer}
              onOpenFileLink={onOpenFileLink}
              onOpenBrowserUrl={onOpenBrowserUrl}
              onOpenAutomationsMain={onOpenAutomationsMain}
              onOpenPlanDetail={onOpenPlanDetail}
              onOpenWorkflowRun={onOpenWorkflowRun}
              onLoadFullToolCallFields={onLoadFullToolCallFields}
              suppressSourceLabel={suppressSourceLabel}
              showTodoToolCalls={showTodoToolCalls}
              disableSummaryContentAnimation={disableSummaryContentAnimation}
              animateDiffCountOnMount={animateDiffCountOnMount}
            />
          ))}
        </div>
      ) : null,
    [
      childToolCalls,
      depth,
      onLoadFullToolCallFields,
      onOpenAutomationsMain,
      onOpenBrowserUrl,
      onOpenPlanDetail,
      onOpenFileLink,
      showIcon,
      showTodoToolCalls,
      suppressSourceLabel,
      theme,
      codePreviewSettings,
      toolPreviewCodeViewer,
      workspacePath,
    ],
  );

  const renderContext: ToolCallBlockRenderContext = useMemo(
    () => ({
      nestedToolRenderer: ToolCallBlock,
      isOfficeMode,
      toolCallNode,
      workspacePath,
      theme,
      codePreviewSettings,
      displayModel,
      viewerSource: displayModel.viewerSource,
      rawFileSummaries,
      isRunning,
      statusLabel,
      sourceLabel,
      errorText,
      childToolList,
      showIcon,
      cuaAppIconClassName,
      showTodoToolCalls,
      disableSummaryContentAnimation,
      animateDiffCountOnMount,
      agentSummaryAction,
      authoritativeAgentType,
      onOpenCodeViewer: toolPreviewCodeViewer,
      onOpenFileLink,
      onOpenBrowserUrl,
      onOpenAutomationsMain,
      onOpenPlanDetail,
      pluginUi,
      // onOpenWorkflowRun used to be passed only to child tool cards and never entered renderContext,
      // so the CreateWorkflow renderer never received it - the "open detail page" entry was not buried deep,
      // it was never rendered at all. The run-state compact card hangs on this callback, so it must be here.
      onOpenWorkflowRun,
      onResumeWorkflowRun,
      onOpenWorkflowActor,
      onOpenWorkflowWorkspace,
      onOpenWorkflowArtifact,
      workflowRun,
      workflowDraft,
      onLoadFullToolCallFields,
    }),
    [
      isOfficeMode,
      agentSummaryAction,
      authoritativeAgentType,
      childToolList,
      codePreviewSettings,
      cuaAppIconClassName,
      displayModel,
      disableSummaryContentAnimation,
      animateDiffCountOnMount,
      errorText,
      isRunning,
      onLoadFullToolCallFields,
      onOpenAutomationsMain,
      onOpenBrowserUrl,
      onOpenPlanDetail,
      pluginUi,
      onOpenWorkflowRun,
      onResumeWorkflowRun,
      onOpenWorkflowActor,
      onOpenWorkflowWorkspace,
      onOpenWorkflowArtifact,
      onOpenFileLink,
      rawFileSummaries,
      showIcon,
      showTodoToolCalls,
      sourceLabel,
      statusLabel,
      suppressSourceLabel,
      theme,
      toolCallNode,
      toolPreviewCodeViewer,
      workflowRun,
      workflowDraft,
      workspacePath,
    ],
  );

  const iconOnly = useContext(SummaryIconOnlyContext);
  const ToolCallRenderer = useMemo(() => {
    const Renderer = resolveToolCallRenderer(renderContext);
    // Plugin declarations and session binding are already validated by the host; the entry must not be truncated by generic renderer identity.
    // Without a legal plugin declaration, the shared registry's dedicated-tool priority still holds.
    return PluginUi.shouldRenderPluginUi(renderContext) ? PluginUi.PluginUiToolCallBlock : Renderer;
  }, [renderContext]);
  // The early return must come after all hooks (see the comment above for the crash cause)
  if (!showTodoToolCalls && identity.family === "todo") {
    return null;
  }
  // An icon projection is not another tool record; no duplicate tool identity or entrance animation node is created.
  if (iconOnly)
    return (
      <ToolPresentationCapabilitiesProvider value={presentationCapabilities}>
        <ToolCallRenderer {...renderContext} />
      </ToolPresentationCapabilitiesProvider>
    );
  return (
    <ToolPresentationCapabilitiesProvider value={presentationCapabilities}>
      <div
        className="w-full"
        data-testid={testId(TID_CHAT_TOOL_CALL_BLOCK, toolCall.toolId)}
        data-tool-call-id={toolCall.toolId}
        data-tool-name={toolCall.toolName ?? toolCall.kind ?? ""}
        data-status={toolCall.status}
      >
        <ToolCallRenderer {...renderContext} />
      </div>
    </ToolPresentationCapabilitiesProvider>
  );
}

export const ToolCallBlock = memo(ToolCallBlockComponent);
ToolCallBlock.displayName = "ToolCallBlock";
