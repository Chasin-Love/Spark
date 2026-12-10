import { modeTriggerColor } from "@/chat-input-toolbar/display-help.js";
import { useYoloModeConfirmation } from "@/hooks/useConfirmDialog.js";
import { useToolPresentationHostCapabilities } from "@/hooks/useToolPresentationHostCapabilities.js";
import { ToolPresentationCapabilitiesProvider } from "@/ToolCallBlocks/presentationCapabilities.js";
import { ToolCallBlock } from "@/ToolCallBlocks.js";
/* eslint-disable max-lines */
import {
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
  type KeyboardEvent as ReactKeyboardEvent,
  type ReactNode,
} from "react";
import {
  OFFICIAL_CUA_PERMISSION_RULE_TOOL_NAME,
  WORKFLOW_REFINE_PERMISSION_OPTION_ID,
  type SparkPermissionOption,
  type SparkPermissionRequest,
  type SparkProvider,
} from "@spark/shared";
import { resolveModeOptionIcon } from "@/chat-input-toolbar/display.js";
import {
  DropdownMenu,
  DropdownMenuTrigger,
  DropdownMenuContent,
  DropdownMenuRadioGroup,
  DropdownMenuRadioItem,
} from "@/components/ui/dropdown-menu.js";
import {
  MAX_PERMISSION_FEEDBACK_CHARS,
  PERMISSION_FULL_ACCESS_OPTION_ID,
  PERMISSION_GUARDED_OPTION_ID,
} from "@spark/shared/forge-protocol-v4";
import { Button } from "@/components/ui/button.js";
import { cn } from "@/components/lib/utils.js";
import { Textarea } from "@/components/ui/textarea.js";
import { isImeComposingKeyEvent } from "@/lib/imeComposition.js";
import {
  resolveMobileInputTextSizeClassName,
  shouldAvoidIosInputFocusZoom,
  useIsMobileTextInputViewport,
} from "@/lib/mobileTextInput.js";
import {
  getPermissionOptionDisplayKind,
  getPermissionRequestPreview,
  shouldPreferPermissionOptionName,
  sortPermissionOptions,
  type PermissionRequestScope,
} from "@/lib/permissionRequest.js";
import type { TaskChatToolCall } from "@/lib/taskChatMessageTypes.js";
import {
  readRawToolCallFileSummaries,
  type ToolCallBlockRenderContext,
} from "@/ToolCallBlocks/shared.js";
import { isPlainRecord, readRawToolCallInput } from "@/ToolCallBlocks/fileSummaryTypes.js";
import { ToolLayout } from "@/ToolCallBlocks/ToolLayout.js";
import { EditToolCallBlock } from "@/ToolCallBlocks/renderers/edit.js";
import { ExecuteToolCallBlock } from "@/ToolCallBlocks/renderers/execute.js";
import { FallbackToolCallBlock } from "@/ToolCallBlocks/renderers/fallback.js";
import { WebFetchToolCallBlock } from "@/ToolCallBlocks/renderers/web-fetch.js";
import { SearchToolCallBlock } from "@/ToolCallBlocks/renderers/search.js";
import { SkillToolCallBlock } from "@/ToolCallBlocks/renderers/skill.js";
import { resolveToolCallIdentity } from "@/lib/toolIdentity.js";
import { InteractionRequestOriginBadge } from "@/InteractionRequestOriginBadge.js";
import { WorkflowPermissionBlock } from "@/WorkflowPermissionBlock.js";
import {
  focusLastWorkflowSettingsControl,
  isWorkflowSettingsCarrier,
  usePermissionWorkflowSettings,
  workflowAdjustedOptionDescriptionId,
} from "@/permissionWorkflowSettings.js";
import { SaveWorkflowPermissionBlock } from "@/SaveWorkflowPermissionBlock.js";
import { isSaveWorkflowToolCall } from "@/lib/workflowToolNames.js";
import { useSparkStoreWithDefault } from "@/store/StoreProvider.js";
import { DEFAULT_CODE_PREVIEW_SETTINGS } from "@/lib/codePreviewSettings.js";
import { useSparkIntl } from "./i18n/IntlProvider.js";
import { ChevronDownIcon, Info, LoaderCircle, WrenchIcon } from "lucide-react";

const MCP_PERMISSION_TOOL_ICON = <WrenchIcon className="size-4 shrink-0 text-foreground-subtle" />;

type PermissionBlockKind =
  | "edit"
  | "execute"
  | "mcp"
  | "web-fetch"
  | "search"
  | "skill"
  | "workflow"
  | "saveWorkflow"
  | "fallback";

interface PermissionBlockInteraction {
  canToggle: boolean;
  forceOpen: boolean;
}

interface PermissionRuleScope {
  display: string;
  truncated: boolean;
}

const PERMISSION_RULE_SCOPE_MAX_DISPLAY_CHARS = 160;
const NON_USER_FACING_PERMISSION_REASONS = new Set([
  "High risk tools require explicit approval",
  "Tool has side effects and requires approval",
]);

function formatPermissionRuleScope(content: string): PermissionRuleScope {
  const lineBreakIndex = content.search(/\r?\n/);
  const firstLine = lineBreakIndex === -1 ? content : content.slice(0, lineBreakIndex);
  const truncated =
    lineBreakIndex !== -1 || firstLine.length > PERMISSION_RULE_SCOPE_MAX_DISPLAY_CHARS;

  const suffix = " …";
  const visible = firstLine
    .slice(0, PERMISSION_RULE_SCOPE_MAX_DISPLAY_CHARS - suffix.length)
    .trimEnd();
  return { display: `${visible}${suffix}`, truncated };
}

function readPermissionRuleScopes(option: SparkPermissionOption): PermissionRuleScope[] {
  const scopes: PermissionRuleScope[] = [];
  for (const update of option.response?.permissionUpdates ?? []) {
    if (update.type !== "addRules" || update.behavior !== "allow") continue;
    for (const rule of update.rules) {
      if (rule.toolName.toLowerCase() !== "bash") continue;
      const content = rule.ruleContent?.trim();
      if (!content?.endsWith(":*")) continue;
      scopes.push(formatPermissionRuleScope(content.slice(0, -2)));
    }
  }
  return scopes.slice(0, 5);
}

function isOfficialCuaProjectPermission(option: SparkPermissionOption): boolean {
  return (option.response?.permissionUpdates ?? []).some(
    (update) =>
      update.type === "addRules" &&
      update.behavior === "allow" &&
      update.rules.some((rule) => rule.toolName === OFFICIAL_CUA_PERMISSION_RULE_TOOL_NAME),
  );
}

/**
 * workflow Refine (deny with revision feedback).
 * This option does not render as a button; it is the reply target of the feedback row: the user writes revision feedback in the same numbered input row of other confirmation windows,
 * and on submit the reply carries freeText, by which the CLI broker upgrades the deny into user feedback with workflow_refine_feedback.
 */
function isWorkflowRefineOption(option: SparkPermissionOption): boolean {
  return option.optionId === WORKFLOW_REFINE_PERMISSION_OPTION_ID;
}

function InlinePermissionPrefixScopes({ scopes }: { scopes: readonly PermissionRuleScope[] }) {
  if (scopes.length === 0) return null;
  return (
    <span
      className="flex min-w-0 flex-1 basis-48 flex-col gap-1"
      data-permission-rule-scopes="true"
      data-permission-rule-prefixes="true"
    >
      {scopes.map((scope, index) => (
        <code
          key={`${scope.display}:${index}`}
          className="min-w-0 whitespace-pre-wrap break-all font-mono text-ui-base leading-5 text-foreground-subtle"
          data-permission-rule-scope="prefix"
          data-permission-rule-scope-truncated={scope.truncated ? "true" : undefined}
        >
          {scope.display}
        </code>
      ))}
    </span>
  );
}

function getOptionLabelMessageId(kind: string): string | null {
  switch (getPermissionOptionDisplayKind(kind)) {
    case "allowOnce":
      return "chat.permission.approve";
    case "allowAlways":
      return "chat.permission.approveAlways";
    case "rejectOnce":
      return "chat.permission.deny";
    case "rejectAlways":
      return "chat.permission.denyAlways";
    default:
      return null;
  }
}

const PROVIDER_PERMISSION_OPTION_NAME_LABELS: Partial<
  Record<SparkProvider, Record<string, string>>
> = {
  glm: {
    // The project-level memory authorization copy GLM/Spark Agent sends through Spark Agent is the English original.
    // Here known provider-native permission copy is uniformly normalized into i18n, avoiding it being output as English like a custom option.
    "always allow in this project": "chat.permission.allowForProject",
  },
};

interface PermissionOptionNameMessageIds {
  label: string;
  /** A name hit may override the kind-derived description: a session-level option cannot keep the project-level "never ask again for the same request" copy. */
  description?: string;
}

const GLOBAL_PERMISSION_OPTION_NAME_LABELS: Record<string, PermissionOptionNameMessageIds> = {
  "full access": {
    label: "chat.permission.fullAccess",
    description: "chat.permission.fullAccess.description",
  },
  "always allow in this project": { label: "chat.permission.allowForProject" },
  "always allow computer use in this project": { label: "chat.permission.cua.allowForProject" },
  // The workflow run confirmation window's session no-confirm:
  // CLI-side name is the match key, and the wire kind is allowAlways (same ordering / styling as always allow).
  "always allow in this session": {
    label: "chat.permission.workflow.allowForSession",
    description: "chat.permission.workflow.allowForSession.description",
  },
};

function getProviderOptionNameMessageIds(
  provider: SparkProvider | undefined,
  name: string,
): PermissionOptionNameMessageIds | null {
  const normalizedName = name.trim().replace(/\s+/g, " ").toLowerCase();
  const global = GLOBAL_PERMISSION_OPTION_NAME_LABELS[normalizedName];
  if (global) {
    return global;
  }
  const providerLabel = provider
    ? PROVIDER_PERMISSION_OPTION_NAME_LABELS[provider]?.[normalizedName]
    : undefined;
  return providerLabel ? { label: providerLabel } : null;
}

function getOptionDescriptionMessageId(kind: string, scope: PermissionRequestScope): string | null {
  switch (getPermissionOptionDisplayKind(kind)) {
    case "allowOnce":
      return "chat.permission.allowOnce.description";
    case "allowAlways":
      return `chat.permission.allowAlways.description.${scope}`;
    case "rejectOnce":
      return "chat.permission.denyOnce.description";
    case "rejectAlways":
      return `chat.permission.denyAlways.description.${scope}`;
    default:
      return null;
  }
}

function readNonEmptyString(value: unknown): string | null {
  return typeof value === "string" && value.trim().length > 0 ? value.trim() : null;
}

function readUserFacingPermissionReason(value: unknown): string | null {
  const reason = readNonEmptyString(value);
  // A generic permission-policy reason serves protocol diagnostics; it is not a concrete explanation that helps the user judge this operation.
  // The UI used to show reason indiscriminately, so permission dialogs repeated English copy semantically identical to "waiting for confirmation".
  return reason && !NON_USER_FACING_PERMISSION_REASONS.has(reason) ? reason : null;
}

function getPermissionDisplayReason(request: SparkPermissionRequest): string | null {
  const rawInput = readRawToolCallInput(request.raw);
  const inputReason = isPlainRecord(rawInput)
    ? (readUserFacingPermissionReason(rawInput.description) ??
      readUserFacingPermissionReason(rawInput.reason) ??
      readUserFacingPermissionReason(rawInput.summary))
    : null;
  const rawReason = isPlainRecord(request.raw)
    ? readUserFacingPermissionReason(request.raw.reason)
    : null;

  return inputReason ?? readUserFacingPermissionReason(request.description) ?? rawReason;
}

function getMcpPermissionToolName(toolCall: TaskChatToolCall): string | null {
  const rawToolName = isPlainRecord(toolCall.raw)
    ? (readNonEmptyString(toolCall.raw.toolName) ?? readNonEmptyString(toolCall.raw.tool_name))
    : null;
  const toolName =
    readNonEmptyString(toolCall.toolName) ??
    rawToolName ??
    readNonEmptyString(toolCall.kind) ??
    readNonEmptyString(toolCall.title);

  return toolName?.startsWith("mcp__") ? toolName : null;
}

function getMcpPermissionReason(toolCall: TaskChatToolCall): string | null {
  return isPlainRecord(toolCall.raw) ? readNonEmptyString(toolCall.raw.reason) : null;
}

function resolvePermissionBlockKind(
  preview: ReturnType<typeof getPermissionRequestPreview>,
  toolCall: TaskChatToolCall,
  rawFileSummaries: ToolCallBlockRenderContext["rawFileSummaries"],
): PermissionBlockKind {
  // SaveWorkflow is judged first by **tool name**, earlier than file-summary and family branching. Its normalized input carries `path`
  // and the full `script`, and any "looks like a file write" heuristic could suck it into the edit block; while once the workflow
  // family registers that name, it would fall into the run-confirmation block (graph + Refine - entirely the wrong language for a single disk write).
  if (isSaveWorkflowToolCall(toolCall)) {
    return "saveWorkflow";
  }

  if (rawFileSummaries.length > 0 || preview.fileChanges.length > 0) {
    return "edit";
  }

  const identity = resolveToolCallIdentity(toolCall);

  if (getMcpPermissionToolName(toolCall)) {
    // An MCP permission request is no ordinary unknown tool; the old fallback would spread the raw JSON out and show the tool name twice.
    // Here the MCP name and the protocol's reason show on their own, avoiding the user reading a debug payload while approving.
    return "mcp";
  }

  // The permission dialog used to guess kind/title/rawInput.skill on its own, drifting from the chat area's branching rules.
  // Here the fixed tool identity is reused, so a Skill permission request follows one semantics before and after confirmation.
  if (identity.family === "skill") {
    return "skill";
  }

  if (identity.family === "workflow") {
    // The workflow confirmation window's body is a causal graph + collapsed script, branched by the same tool identity as the chat area;
    // it must judge earlier than search/execute, or command fragments inside the script would misjudge it as an ordinary command confirmation.
    return "workflow";
  }

  if (identity.family === "web-fetch") return "web-fetch";
  if (identity.family === "search") {
    // WebFetch/WebSearch permission requests used to land in fallback, printing the whole toolCall JSON.
    // Here they go through the search renderer like the chat area, showing only the URL/query summary the user cares about.
    return "search";
  }

  if (preview.command) {
    return "execute";
  }

  return "fallback";
}

function getPermissionBlockInteraction(blockKind: PermissionBlockKind): PermissionBlockInteraction {
  switch (blockKind) {
    case "edit":
      return {
        canToggle: false,
        forceOpen: false,
      };
    case "mcp":
    case "skill":
    case "web-fetch":
    case "search":
    case "execute":
    case "workflow":
    case "saveWorkflow":
    case "fallback":
      // This is the permission dialog's intermediate-state display, with no collapse/expand interaction, avoiding the user hiding key content away.
      // workflow / saveWorkflow are listed here only for exhaustiveness: each renders through its own dedicated block, not the generic block,
      // and the in-block script collapse is a deliberate spec-recorded exception (graph, name and landing path still cannot collapse).
      return {
        canToggle: false,
        forceOpen: true,
      };
  }
}

function buildPermissionToolCall(
  request: SparkPermissionRequest,
  preview: ReturnType<typeof getPermissionRequestPreview>,
): TaskChatToolCall {
  const rawInput = readRawToolCallInput(request.raw);

  return {
    toolId: `permission:${request.requestId}`,
    kind: request.kind,
    title: request.title ?? request.description ?? preview.title,
    input: rawInput ?? preview.command ?? request.raw,
    status: "completed",
    raw: request.raw,
  };
}

function buildPermissionBlockContext(
  toolCall: TaskChatToolCall,
  rawFileSummaries: ToolCallBlockRenderContext["rawFileSummaries"],
  workspacePath: string,
  blockKind: PermissionBlockKind,
  kindLabelOverride: ReactNode,
  theme: ToolCallBlockRenderContext["theme"],
  codePreviewSettings: ToolCallBlockRenderContext["codePreviewSettings"],
): ToolCallBlockRenderContext {
  const { canToggle, forceOpen } = getPermissionBlockInteraction(blockKind);

  return {
    nestedToolRenderer: ToolCallBlock,
    toolCallNode: {
      toolCall,
      childToolCalls: [],
    } as ToolCallBlockRenderContext["toolCallNode"],
    workspacePath,
    // Store-coupling removal: the display component no longer reaches for the store itself; theme/code-preview settings are injected by the dialog host.
    theme,
    codePreviewSettings,
    displayModel: {
      inlinePreview: { type: "none" },
      planResult: null,
      viewerSource: null,
      viewerLabelId: "codeViewer.viewCode",
      showSummaryFileLink: false,
      showInput: false,
      showOutput: false,
      showKind: false,
    },
    viewerSource: null,
    rawFileSummaries,
    // While the permission dialog awaits user confirmation the tool has not run yet, so the running state cannot be reused.
    // Bash permission used to show "Executing" with a loading spinner, covering the real reason for the request.
    isRunning: false,
    // Permission previews use a synthesized completed node and must be distinguished explicitly, avoiding a false "no output" report.
    isPermissionPreview: true,
    statusLabel: "",
    childToolList: null,
    showIcon: true,
    kindLabelOverride,
    canToggle,
    forceOpen,
    onOpenCodeViewer: undefined,
    onOpenBrowserUrl: undefined,
  };
}

function McpPermissionBlock(context: ToolCallBlockRenderContext) {
  const { toolCall } = context.toolCallNode;
  const toolName = getMcpPermissionToolName(toolCall) ?? toolCall.title ?? toolCall.kind;
  const reason = getMcpPermissionReason(toolCall);
  const hasKindLabelOverride = context.kindLabelOverride != null;
  const primaryText = useMemo(
    () =>
      hasKindLabelOverride ? (
        <span className="min-w-0 truncate text-foreground-subtle">{toolName}</span>
      ) : reason ? (
        <span className="min-w-0 truncate text-foreground-subtle">{reason}</span>
      ) : null,
    [hasKindLabelOverride, reason, toolName],
  );

  return (
    <ToolLayout
      toolId={toolCall.toolId}
      icon={MCP_PERMISSION_TOOL_ICON}
      showIcon={context.showIcon !== false}
      canToggle={false}
      kindLabel={context.kindLabelOverride ?? toolName}
      primaryText={primaryText}
      isRunning={context.isRunning}
      content={null}
    />
  );
}

/**
 * The save confirmation window: focus the last control in the scroll area (only the expand button and the script switch are inside). Returns false when the area or controls are absent,
 * handing back to the option list's own cycling.
 */
function focusLastSaveWorkflowControl(root: HTMLElement | null): boolean {
  const controls = root?.querySelectorAll<HTMLElement>(
    "[data-permission-dialog-scroll] button:not([disabled])",
  );
  const last = controls === undefined ? undefined : controls[controls.length - 1];
  if (last === undefined) return false;
  last.focus();
  return true;
}

export function PermissionDialog({
  request,
  onRespond,
  workspacePath,
  workspaceIdentity,
  remoteSessionId,
  workflowSessionModel,
  provider,
  isWebRemoteControl = false,
  responding = false,
  responseError,
  permissionMode,
  committedMode,
  modeSwitch,
}: {
  request: SparkPermissionRequest;
  responding?: boolean;
  permissionMode?: string;
  committedMode?: "guarded" | "yolo";
  modeSwitch?: "choose" | "fullAccessOnly";
  responseError?: string;
  /**
   * `content` appears only on the workflow confirmation window's allow reply: settings the user changed in the window (docs/dynamic-workflow/launch.md
   * "Adjusting the settings in the window"). Unchanged means not passed.
   */
  onRespond: (
    requestId: string,
    option: SparkPermissionOption,
    feedback?: string,
    content?: Record<string, unknown>,
  ) => void;
  workspacePath: string;
  /** The workflow confirmation window's model list scope and session model (given by the host). */
  workspaceIdentity?: string;
  remoteSessionId?: string;
  workflowSessionModel?: { providerId: string; modelId: string };
  provider?: SparkProvider;
  isWebRemoteControl?: boolean;
}) {
  const { intl } = useSparkIntl();
  const [pickedMode, setPickedMode] = useState<"guarded" | "yolo">("guarded");
  const canPickMode =
    !committedMode &&
    modeSwitch === "choose" &&
    permissionMode !== "guarded" &&
    permissionMode !== "yolo";
  const targetMode = committedMode ?? (canPickMode ? pickedMode : "yolo");
  const modeLabel = (mode: "guarded" | "yolo") =>
    intl.formatMessage({
      id: mode === "guarded" ? "mode.label.glm.guarded" : "mode.label.glm.yolo",
    });
  const switchLabel = (mode: string) =>
    intl.formatMessage({ id: "chat.permission.allowAndSwitch" }, { mode });
  // An optional mode is a standalone control; a fixed mode shows a colored badge at the full sentence's placeholder position.
  const [switchBeforeMode, switchAfterMode] = intl
    .formatMessage({ id: "chat.permission.allowAndSwitch" })
    .split("{mode}");
  const TargetIcon = resolveModeOptionIcon(targetMode);
  const confirmMode = useYoloModeConfirmation(
    JSON.stringify([
      workspacePath,
      workspaceIdentity,
      remoteSessionId,
      request.taskId,
      request.requestId,
      responding,
    ]),
    modeSwitch === "fullAccessOnly" ? "guarded" : permissionMode,
  );
  const presentationCapabilities = useToolPresentationHostCapabilities(workspacePath);
  const isMobileTextInputViewport = useIsMobileTextInputViewport();
  // Bug root cause: the feedback input also renders in the phone Web remote control's PermissionDialog, and focusing a 14px input triggers iOS page zoom.
  // It reuses the composer's viewport judgment and 16px compatibility token; desktop and non-remote-control Web keep the original font size.
  const avoidIosInputFocusZoom = shouldAvoidIosInputFocusZoom({
    isMobileTextInputViewport,
    isWebRemoteControl,
  });
  // M5(2.5) store-coupling removal: theme/code-preview settings are taken from the store at the host and flow down through props/render context.
  const theme = useSparkStoreWithDefault((state) => state.theme, "system");
  const codePreviewSettings = useSparkStoreWithDefault(
    (state) => state.codePreviewSettings,
    DEFAULT_CODE_PREVIEW_SETTINGS,
  );
  // The workflow confirmation window's Refine option does not enter the button list: it is this window's feedback row (see feedbackOption).
  const refineOption = useMemo(
    () => request.options.find(isWorkflowRefineOption),
    [request.options],
  );
  const orderedOptions = useMemo(
    () =>
      sortPermissionOptions(request.options).filter((option) => !isWorkflowRefineOption(option)),
    [request.options],
  );
  const preview = useMemo(() => getPermissionRequestPreview(request), [request]);
  const toolCall = useMemo(() => buildPermissionToolCall(request, preview), [preview, request]);
  const rawFileSummaries = useMemo(
    () =>
      // The permission dialog used to accept only preview.fileChanges; a Write request carrying only file_path/content
      // would lose its file summary here. Switched to reusing the chat area's edit parsing, avoiding the two entries showing inconsistent results.
      readRawToolCallFileSummaries(toolCall.raw, {
        kind: toolCall.kind,
        title: toolCall.title,
        input: toolCall.input,
        output: toolCall.output,
        raw: toolCall.raw,
      }),
    [toolCall],
  );
  const blockKind = useMemo(
    () => resolvePermissionBlockKind(preview, toolCall, rawFileSummaries),
    [preview, rawFileSummaries, toolCall],
  );
  const blockContext = useMemo(
    () =>
      buildPermissionBlockContext(
        toolCall,
        rawFileSummaries,
        workspacePath,
        blockKind,
        intl.formatMessage({ id: "chat.permission.awaitingApproval" }),
        theme,
        codePreviewSettings,
      ),
    [blockKind, codePreviewSettings, intl, rawFileSummaries, theme, toolCall, workspacePath],
  );
  const displayReason = useMemo(() => getPermissionDisplayReason(request), [request]);
  // The workflow confirmation window's two run settings (WorkflowPermissionBlock draws them; here only the changed values and "model unavailable" are kept).
  const isWorkflowAsk = blockKind === "workflow";
  const workflowSettings = usePermissionWorkflowSettings(request.requestId);
  const workflowSettingsContent = isWorkflowAsk ? workflowSettings.content : undefined;
  const isOptionBlocked = useCallback(
    (option: SparkPermissionOption) =>
      isWorkflowAsk && workflowSettings.blocked && isWorkflowSettingsCarrier(option),
    [isWorkflowAsk, workflowSettings.blocked],
  );
  const rootRef = useRef<HTMLDivElement | null>(null);
  const [selectedIndex, setSelectedIndex] = useState(0);
  const [feedback, setFeedback] = useState("");
  const optionRefs = useRef<Array<HTMLButtonElement | null>>([]);
  const feedbackInputRef = useRef<HTMLTextAreaElement | null>(null);
  const feedbackCompositionActiveRef = useRef(false);
  const feedbackInputFocusedRef = useRef(false);
  const denyOption = useMemo(
    () =>
      orderedOptions.find((option) =>
        getPermissionOptionDisplayKind(option.kind).startsWith("reject"),
      ),
    [orderedOptions],
  );
  // The feedback row's reply target: Refine for the workflow confirmation window (deny + revision feedback upgraded into a real user message),
  // Deny for other confirmation windows (deny + feedback). Both window kinds share one input row, swapping only the reply target and copy,
  // no longer each drawing its own input - two feedback inputs looking different in the same dock area is design debt.
  // Reason: reusing the Deny index would highlight the deny button and the input at once; the input row navigates independently and uses the target option only on submit.
  const feedbackOption = refineOption ?? (request.freeText === true ? denyOption : undefined);
  const hasFeedbackInput = Boolean(feedbackOption);
  const feedbackIndex = orderedOptions.length;
  const selectableCount = orderedOptions.length + (hasFeedbackInput ? 1 : 0);
  const isFeedbackSelected = hasFeedbackInput && selectedIndex === feedbackIndex;

  useEffect(() => {
    setSelectedIndex(0);
    setPickedMode("guarded");
    // Drafts reset per requestId, avoiding one request's feedback (or workflow revision feedback) leaking into the next confirmation window.
    setFeedback("");
  }, [request.requestId]);

  useEffect(() => {
    if (orderedOptions.length === 0) {
      return;
    }
    if (feedbackInputFocusedRef.current) {
      return;
    }

    // After the feedback input was added, an old RAF could call back only after the user got input focus and steal option focus back.
    // Re-confirm the focus state when the callback runs, avoiding interrupting the user's typing.
    const frameId = requestAnimationFrame(() => {
      if (!feedbackInputFocusedRef.current) {
        if (isFeedbackSelected) feedbackInputRef.current?.focus();
        else optionRefs.current[selectedIndex]?.focus();
      }
    });

    return () => {
      cancelAnimationFrame(frameId);
    };
  }, [isFeedbackSelected, orderedOptions.length, request.requestId, selectedIndex]);

  const moveSelection = useCallback(
    (direction: 1 | -1) => {
      if (selectableCount === 0) {
        return;
      }

      feedbackInputFocusedRef.current = false;
      setSelectedIndex(
        (currentIndex) => (currentIndex + direction + selectableCount) % selectableCount,
      );
    },
    [selectableCount],
  );

  const respondWithOption = useCallback(
    (option: SparkPermissionOption) => {
      // The chosen sub-agent model is no longer available: allowing waits for the user to switch, the same rule as the "Configure" popover's Apply.
      if (responding || isOptionBlocked(option)) return;
      const selectedKind = getPermissionOptionDisplayKind(option.kind);
      // In a generic confirmation window, Deny sends the feedback row's draft along as the rejection reason; the workflow confirmation window's draft belongs to Refine,
      // and clicking Deny is an ordinary rejection - otherwise revision feedback would go out as an ordinary rejection reason
      // and the model would never get the workflow_refine_feedback upgrade delivery.
      const trimmedFeedback =
        !refineOption && selectedKind.startsWith("reject") ? feedback.trim() : "";
      const content =
        workflowSettingsContent !== undefined && isWorkflowSettingsCarrier(option)
          ? { ...workflowSettingsContent }
          : undefined;
      const switchMode = option.optionId === PERMISSION_FULL_ACCESS_OPTION_ID;
      if (switchMode && targetMode === "guarded")
        option = { ...option, optionId: PERMISSION_GUARDED_OPTION_ID };
      confirmMode(switchMode ? targetMode : "unchanged", () => {
        if (content === undefined) {
          onRespond(request.requestId, option, trimmedFeedback || undefined);
        } else {
          onRespond(request.requestId, option, trimmedFeedback || undefined, content);
        }
      });
    },
    [
      confirmMode,
      targetMode,
      feedback,
      isOptionBlocked,
      onRespond,
      refineOption,
      request.requestId,
      responding,
      workflowSettingsContent,
    ],
  );

  const submitFeedback = useCallback(() => {
    // Trim before submit: the CLI broker lands blank freeText as an ordinary deny; pure whitespace must not count as feedback.
    const trimmedFeedback = feedback.trim();
    if (responding || !feedbackOption || !trimmedFeedback) {
      return;
    }
    onRespond(request.requestId, feedbackOption, trimmedFeedback);
  }, [feedback, feedbackOption, onRespond, request.requestId, responding]);

  const confirmSelection = useCallback(() => {
    if (isFeedbackSelected) {
      submitFeedback();
      return;
    }
    const selectedOption = orderedOptions[selectedIndex];
    if (selectedOption) respondWithOption(selectedOption);
  }, [isFeedbackSelected, orderedOptions, respondWithOption, selectedIndex, submitFeedback]);

  const handleFeedbackKeyDown = useCallback(
    (event: ReactKeyboardEvent<HTMLTextAreaElement>) => {
      event.stopPropagation();
      if (
        isImeComposingKeyEvent({
          compositionActive: feedbackCompositionActiveRef.current,
          nativeEvent: event.nativeEvent,
        })
      ) {
        return;
      }
      if (event.key === "ArrowUp" || event.key === "ArrowDown" || event.key === "Tab") {
        event.preventDefault();
        moveSelection(event.key === "ArrowUp" || (event.key === "Tab" && event.shiftKey) ? -1 : 1);
        return;
      }
      if (event.key === "Enter") {
        event.preventDefault();
        submitFeedback();
        return;
      }
      if (event.key === "Escape") {
        event.preventDefault();
        feedbackInputRef.current?.blur();
      }
    },
    [moveSelection, submitFeedback],
  );

  const handleOptionKeyDown = useCallback(
    (event: ReactKeyboardEvent<HTMLButtonElement>) => {
      if (hasFeedbackInput && event.key === String(feedbackIndex + 1)) {
        event.preventDefault();
        setSelectedIndex(feedbackIndex);
        return;
      }
      if (event.key === "1" || event.key === "2" || event.key === "3") {
        const shortcutIndex = Number(event.key) - 1;
        const shortcutOption = orderedOptions[shortcutIndex];
        if (!shortcutOption) {
          return;
        }

        event.preventDefault();
        setSelectedIndex(shortcutIndex);
        respondWithOption(shortcutOption);
        return;
      }

      switch (event.key) {
        case "ArrowUp":
        case "ArrowLeft":
          event.preventDefault();
          moveSelection(-1);
          return;
        case "ArrowDown":
        case "ArrowRight":
          event.preventDefault();
          moveSelection(1);
          return;
        case "Tab":
          if (!event.shiftKey && event.currentTarget.dataset.testid === "permission-allow-switch") {
            const picker = event.currentTarget.parentElement?.querySelector<HTMLButtonElement>(
              '[data-testid="permission-target-picker"]',
            );
            if (picker) {
              event.preventDefault();
              picker.focus();
              return;
            }
          }
          // Long commands gained a read button, and the old option cycling would trap focus; reverse Tab on the first item returns to the browser,
          // entering the command button above in DOM order, whose forward Tab naturally returns to the current first item without triggering authorization.
          if (
            event.shiftKey &&
            optionRefs.current.indexOf(event.currentTarget) === 0 &&
            rootRef.current?.querySelector("[data-command-preview-toggle]")
          ) {
            return;
          }
          // The workflow confirmation window: Shift+Tab on the first option leaves the list, returning to the settings controls above (reading order is focus order).
          // Judge by which button the event lands on, not by reading selectedIndex: focus and the keypress can be in the same frame, with state not yet committed.
          if (
            event.shiftKey &&
            optionRefs.current.indexOf(event.currentTarget) === 0 &&
            isWorkflowAsk &&
            focusLastWorkflowSettingsControl(rootRef.current)
          ) {
            event.preventDefault();
            return;
          }
          // The save confirmation window likewise: Shift+Tab on the first option returns to the last control in the scroll area above, and forward Tab walks back
          // to the current option in DOM order. Bugfix: there used to be no exit here - the option cycling trapped focus, and the collapsed description,
          // parameters and script could expand only by mouse.
          if (
            event.shiftKey &&
            optionRefs.current.indexOf(event.currentTarget) === 0 &&
            blockKind === "saveWorkflow" &&
            focusLastSaveWorkflowControl(rootRef.current)
          ) {
            event.preventDefault();
            return;
          }
          event.preventDefault();
          moveSelection(event.shiftKey ? -1 : 1);
          return;
        case "Enter":
          event.preventDefault();
          confirmSelection();
          return;
        default:
          return;
      }
    },
    [
      blockKind,
      confirmSelection,
      feedbackIndex,
      hasFeedbackInput,
      isWorkflowAsk,
      moveSelection,
      orderedOptions,
      respondWithOption,
    ],
  );

  const PermissionBlock =
    blockKind === "edit"
      ? EditToolCallBlock
      : blockKind === "mcp"
        ? McpPermissionBlock
        : blockKind === "skill"
          ? SkillToolCallBlock
          : blockKind === "web-fetch"
            ? WebFetchToolCallBlock
            : blockKind === "search"
              ? SearchToolCallBlock
              : blockKind === "execute"
                ? ExecuteToolCallBlock
                : FallbackToolCallBlock;
  // The current Spark Agent's ExitPlanMode permission request no longer passes legacy switch_mode.
  // Here the tool identity is reused, avoiding the approval dialog and the chat area's plan-mode tool branching drifting again.
  const shouldUseSwitchModePlaceholder = resolveToolCallIdentity(toolCall).family === "switch-mode";
  // The workflow confirmation window carries its own localized title ("Run this workflow?") and graph body, going through its own block, not the generic preview block.
  const shouldUseWorkflowBlock = isWorkflowAsk;
  // The save confirmation window likewise, but its question, content and options all differ: no graph, no Refine - the body is landing path + metadata + script.
  const shouldUseSaveWorkflowBlock = blockKind === "saveWorkflow";
  // The height-capped layout currently serves only the save confirmation window (docs/dynamic-workflow/launch.md "`SaveWorkflow`", step 4): the window ceiling matches the
  // Q&A window (ElicitationDialog); everything above the options is the **only** vertical scroll area, and options, feedback row and confirmation
  // are pinned below across a hairline. The scroll area fills the window width with negative margins, the scrollbar hugs the window edge, and the hairline spans the whole window.
  // Bugfix: the previous version pinned the question at top, scrolled the middle section, scrolled each of three blocks inside it, and scrolled the window as a fallback - up to five scroll containers stacked
  // together, a wheel gesture's destination depending on which box the pointer happened to be over; with long in-block content now collapsing, only one layer remains.
  // Pinning to the bottom holds only on tall enough screens (>=36rem): options, up-to-5-line feedback, the error row and the confirmation bar are about 320px themselves,
  // and on short screens (like a landscape phone) they would exceed the cap and get clipped by the window, the confirm button vanishing with them. So the base layout is one whole-window
  // scroll area (options scroll with content), switching to "scroll above the options, options pinned at bottom" only when tall enough; either height has exactly one scroll container.
  const bounded = shouldUseSaveWorkflowBlock;
  return (
    <div ref={rootRef} className="w-full shrink-0 relative z-1">
      <div
        className={cn(
          "w-full rounded-2xl border border-border bg-popover shadow-xs",
          bounded
            ? "max-h-[min(72dvh,42rem)] overflow-y-auto overscroll-contain [@media(min-height:36rem)]:flex [@media(min-height:36rem)]:flex-col [@media(min-height:36rem)]:overflow-hidden"
            : "overflow-hidden",
        )}
        {...(bounded ? { "data-permission-dialog-bounded": "true" } : {})}
      >
        <div
          className={cn(
            "flex flex-col gap-3 p-3",
            bounded && "[@media(min-height:36rem)]:min-h-0 [@media(min-height:36rem)]:flex-1",
          )}
        >
          <div
            className={cn(
              "space-y-4",
              bounded &&
                "-mx-3 -mt-3 border-b border-border p-3 [@media(min-height:36rem)]:min-h-0 [@media(min-height:36rem)]:overflow-y-auto [@media(min-height:36rem)]:overscroll-contain",
            )}
            {...(bounded ? { "data-permission-dialog-scroll": "true" } : {})}
          >
            <div className="flex flex-wrap items-center gap-2">
              <p className="text-ui-base font-medium leading-tight text-foreground-subtle">
                {intl.formatMessage({ id: "chat.permission.title" })}
              </p>
              <InteractionRequestOriginBadge origin={request.origin} />
            </div>
            {!shouldUseSwitchModePlaceholder &&
            !shouldUseWorkflowBlock &&
            !shouldUseSaveWorkflowBlock &&
            displayReason ? (
              <p className="text-ui-base leading-5 text-foreground">{displayReason}</p>
            ) : null}
            {shouldUseSwitchModePlaceholder ? (
              <div className="flex items-center gap-2 text-ui-base text-foreground">
                <LoaderCircle className="size-4 shrink-0 animate-spin text-foreground-subtle" />
                <span className="animated-gradient-text font-medium">
                  {intl.formatMessage({
                    id: "chat.permission.switchMode.placeholder",
                  })}
                </span>
              </div>
            ) : shouldUseWorkflowBlock ? (
              // The CLI-side reason serves protocol diagnostics ("createWorkflow.runConfirmation: ..."),
              // and displayReason is deliberately not rendered here: the block's localized title is the question meant for the user.
              <WorkflowPermissionBlock
                onSettingsBlockedChange={workflowSettings.onBlockedChange}
                onSettingsChange={workflowSettings.onContentChange}
                request={request}
                settingsDisabled={responding}
                workspacePath={workspacePath}
                {...(workspaceIdentity === undefined ? {} : { workspaceIdentity })}
                {...(remoteSessionId === undefined ? {} : { remoteSessionId })}
                {...(workflowSessionModel === undefined
                  ? {}
                  : { sessionModel: workflowSessionModel })}
              />
            ) : shouldUseSaveWorkflowBlock ? (
              // Same as above: the save gate's question (the save / overwrite pair) comes from the block itself, not the protocol reason.
              <SaveWorkflowPermissionBlock request={request} />
            ) : (
              // Approvals use the renderer directly, and bypassing ToolCallBlock still requires the host display capability.
              <ToolPresentationCapabilitiesProvider value={presentationCapabilities}>
                <PermissionBlock {...blockContext} />
              </ToolPresentationCapabilitiesProvider>
            )}
          </div>

          {/* The feedback row used to be separated by the outer gap-3; the same 4px visual group is used, keeping the boundary of the listbox permission options. */}
          <div className="shrink-0 space-y-1">
            <div
              role="listbox"
              aria-label={intl.formatMessage({ id: "chat.permission.title" })}
              className="space-y-1"
            >
              {orderedOptions.map((option, index) => {
                const isSelected = index === selectedIndex;
                const officialCuaProjectPermission = isOfficialCuaProjectPermission(option);
                const labelMessageId = officialCuaProjectPermission
                  ? "chat.permission.cua.allowForProject"
                  : option.name.trim().toLowerCase() === "always allow in this project" &&
                      preview.scope === "command"
                    ? "chat.permission.allowCommand"
                    : getOptionLabelMessageId(option.kind);
                const nameMessageIds = getProviderOptionNameMessageIds(provider, option.name);
                const baseDescriptionMessageId = officialCuaProjectPermission
                  ? "chat.permission.cua.allowForProject.description"
                  : labelMessageId === "chat.permission.allowCommand"
                    ? "chat.permission.allowCommand.description"
                    : (nameMessageIds?.description ??
                      getOptionDescriptionMessageId(option.kind, preview.scope));
                // Settings changed in the workflow confirmation window: the two allow items rephrase to "with the adjusted settings" (docs/dynamic-workflow/launch.md
                // 「The options」）。
                const descriptionMessageId =
                  workflowSettingsContent === undefined
                    ? baseDescriptionMessageId
                    : workflowAdjustedOptionDescriptionId(baseDescriptionMessageId);
                const blocked = isOptionBlocked(option);
                const fallbackLabel = labelMessageId
                  ? intl.formatMessage({ id: labelMessageId })
                  : null;
                const knownNameLabel = nameMessageIds
                  ? intl.formatMessage({ id: nameMessageIds.label })
                  : null;
                // In the Spark Agent protocol, option.name is the real option copy shown to the user; kind only expresses button semantics.
                // This used to localize uniformly by kind, so options with different semantics but the same allow_always, like switch_mode,
                // were wrongly flattened into two identical "Always allow" items.
                const preferOptionName = shouldPreferPermissionOptionName(option);
                const label =
                  (labelMessageId === "chat.permission.allowCommand"
                    ? fallbackLabel
                    : knownNameLabel) ??
                  (preferOptionName ? option.name : (fallbackLabel ?? option.name));
                const description =
                  (preferOptionName && !knownNameLabel) || !descriptionMessageId
                    ? null
                    : intl.formatMessage({ id: descriptionMessageId });
                const ruleScopes =
                  getPermissionOptionDisplayKind(option.kind) === "allowAlways"
                    ? readPermissionRuleScopes(option)
                    : [];

                const switchRow =
                  modeSwitch !== undefined && option.optionId === PERMISSION_FULL_ACCESS_OPTION_ID;
                const indexLabel = (
                  <span
                    className={cn(
                      "w-5 shrink-0 text-ui-base font-medium self-center",
                      isSelected ? "text-foreground" : "text-foreground-subtlest",
                    )}
                  >
                    {index + 1}.
                  </span>
                );
                const button = (
                  <button
                    key={option.optionId}
                    data-testid={switchRow ? "permission-allow-switch" : undefined}
                    // With exact rules no longer shown by product semantics, E2E can no longer guess the option from visible rule text;
                    // expose the normalized semantics for stable accessibility automation selection, without leaking raw command content.
                    data-permission-option-kind={getPermissionOptionDisplayKind(option.kind)}
                    ref={(node) => {
                      optionRefs.current[index] = node;
                    }}
                    type="button"
                    role="option"
                    aria-label={switchRow ? switchLabel(modeLabel(targetMode)) : label}
                    aria-selected={isSelected}
                    {...(blocked ? { "aria-disabled": true } : {})}
                    tabIndex={isSelected ? 0 : -1}
                    onClick={() => {
                      if (isSelected || switchRow) {
                        respondWithOption(option);
                      } else {
                        setSelectedIndex(index);
                      }
                    }}
                    onFocus={() => setSelectedIndex(index)}
                    onKeyDown={handleOptionKeyDown}
                    className={cn(
                      switchRow
                        ? "inline-flex items-center gap-1 text-left text-ui-base font-medium text-foreground outline-none after:absolute after:inset-0 after:rounded-xl"
                        : "flex w-full items-center gap-3 rounded-xl px-3 py-2 text-left outline-none transition-colors focus-visible:bg-selected",
                      !switchRow && (isSelected ? "bg-selected" : "hover:bg-hover"),
                      blocked && "cursor-not-allowed",
                      blocked && !switchRow && "opacity-50",
                    )}
                  >
                    {switchRow ? (
                      canPickMode ? (
                        intl.formatMessage({ id: "chat.permission.switchAction" })
                      ) : (
                        <>
                          {switchBeforeMode}
                          <span
                            className={cn(
                              "inline-flex items-center gap-1",
                              modeTriggerColor(targetMode),
                            )}
                          >
                            <TargetIcon className="size-4" />
                            {modeLabel(targetMode)}
                          </span>
                          {switchAfterMode}
                        </>
                      )
                    ) : (
                      <>
                        {indexLabel}
                        <span className="min-w-0 flex flex-1 flex-col">
                          <span className="flex min-w-0 flex-wrap items-baseline gap-x-3 gap-y-1">
                            <span className="inline-flex items-center gap-1 text-ui-base font-medium text-foreground">
                              {label}
                            </span>
                            {ruleScopes.length > 0 ? (
                              <InlinePermissionPrefixScopes scopes={ruleScopes} />
                            ) : description ? (
                              <span className="text-ui-base leading-4 text-foreground-subtle">
                                {description}
                              </span>
                            ) : null}
                          </span>
                        </span>
                      </>
                    )}
                  </button>
                );
                if (!switchRow) return button;
                // Bugfix: the mode menu is an independent button and cannot nest inside the submit button. The old implementation's submit button wrapped only "3. Allow, and switch to",
                // the outer div and it each drawing a bg-selected layer, stacking into a brighter capsule with hover lighting only half the row; the description went on its own line.
                // Now the outer layer alone draws the background, the submit button covers the whole row with ::after as the click area, and the menu lifts above the overlay;
                // the number, copy and description keep the other options' two-column layout, with the description left-aligned to the copy when wrapping on narrow screens.
                return (
                  <div
                    key={option.optionId}
                    className={cn(
                      "relative flex w-full items-center gap-3 rounded-xl px-3 py-2 transition-colors",
                      isSelected ? "bg-selected" : "hover:bg-hover",
                      blocked && "opacity-50",
                    )}
                  >
                    {indexLabel}
                    <span className="flex min-w-0 flex-1 flex-wrap items-baseline gap-x-3 gap-y-1">
                      <span className="inline-flex items-center gap-1">
                        {button}
                        {canPickMode && (
                          <DropdownMenu>
                            <DropdownMenuTrigger asChild>
                              <Button
                                type="button"
                                variant="ghost"
                                size="sm"
                                disabled={responding}
                                data-testid="permission-target-picker"
                                data-mode={targetMode}
                                aria-label={intl.formatMessage({ id: "chat.toolbar.mode.label" })}
                                onKeyDown={(event) => {
                                  if (event.key === "Tab") {
                                    event.preventDefault();
                                    optionRefs.current[event.shiftKey ? index : index + 1]?.focus();
                                  }
                                }}
                                className={cn(
                                  "relative z-1 h-7 gap-1 rounded-lg px-2 text-ui-base",
                                  modeTriggerColor(targetMode),
                                )}
                              >
                                <TargetIcon className="size-4" />
                                {modeLabel(targetMode)}
                                <ChevronDownIcon className="size-3.5" />
                              </Button>
                            </DropdownMenuTrigger>
                            <DropdownMenuContent side="top" align="start">
                              <DropdownMenuRadioGroup
                                value={targetMode}
                                onValueChange={(value) => {
                                  if (value === "guarded" || value === "yolo") {
                                    setPickedMode(value);
                                    // The menu only picks the target; the bottom confirm key should submit this row, not the previously highlighted allow-once.
                                    setSelectedIndex(index);
                                  }
                                }}
                              >
                                {(["guarded", "yolo"] as const).map((mode) => {
                                  const Icon = resolveModeOptionIcon(mode);
                                  return (
                                    <DropdownMenuRadioItem
                                      key={mode}
                                      value={mode}
                                      data-testid={`permission-target-${mode}`}
                                    >
                                      <span
                                        className={cn(
                                          "inline-flex items-center gap-1",
                                          modeTriggerColor(mode),
                                        )}
                                      >
                                        <Icon className="size-4" />
                                        {modeLabel(mode)}
                                      </span>
                                    </DropdownMenuRadioItem>
                                  );
                                })}
                              </DropdownMenuRadioGroup>
                            </DropdownMenuContent>
                          </DropdownMenu>
                        )}
                      </span>
                      <span className="text-ui-base leading-4 text-foreground-subtle">
                        {intl.formatMessage({ id: "chat.permission.switchProjectHint" })}
                      </span>
                    </span>
                  </div>
                );
              })}
            </div>

            {feedbackOption ? (
              <div
                onClick={(event) => {
                  if (event.target !== feedbackInputRef.current) {
                    feedbackInputRef.current?.focus();
                  }
                }}
                className={cn(
                  "flex w-full cursor-text items-center gap-3 rounded-xl px-3 py-2 transition-colors",
                  isFeedbackSelected ? "bg-selected" : "hover:bg-hover",
                )}
              >
                <span
                  className={cn(
                    // Match the textarea's first-line height and 1px border; phone input line heights differ, but the number's font size does not change.
                    "mt-px w-5 shrink-0 self-start text-ui-base font-medium md:leading-relaxed",
                    avoidIosInputFocusZoom ? "leading-6" : "leading-5",
                    isFeedbackSelected ? "text-foreground" : "text-foreground-subtlest",
                  )}
                >
                  {feedbackIndex + 1}.
                </span>
                <Textarea
                  ref={feedbackInputRef}
                  rows={1}
                  wrap="soft"
                  value={feedback}
                  maxLength={MAX_PERMISSION_FEEDBACK_CHARS}
                  // The Refine row's copy localizes by stable optionId: the protocol's name is the server-side English fallback.
                  aria-label={intl.formatMessage({
                    id: refineOption
                      ? "chat.permission.workflow.refine"
                      : "chat.permission.feedback.ariaLabel",
                  })}
                  placeholder={intl.formatMessage({
                    id: refineOption
                      ? "chat.permission.workflow.refine.placeholder"
                      : "chat.permission.feedback.placeholder",
                  })}
                  data-permission-feedback-option={feedbackOption.optionId}
                  onFocus={() => {
                    feedbackInputFocusedRef.current = true;
                    setSelectedIndex(feedbackIndex);
                  }}
                  onBlur={() => {
                    feedbackInputFocusedRef.current = false;
                  }}
                  onChange={(event) => {
                    setFeedback(event.target.value);
                  }}
                  onCompositionStart={() => {
                    feedbackCompositionActiveRef.current = true;
                  }}
                  onCompositionEnd={() => {
                    feedbackCompositionActiveRef.current = false;
                  }}
                  onKeyDown={handleFeedbackKeyDown}
                  className={cn(
                    // Bugfix: rejection feedback wraps automatically, but is capped at 5 lines with in-input scrolling, avoiding narrow screens covering the permission options and confirm button.
                    "h-auto !min-h-5 max-h-[5lh] min-w-0 max-w-full overflow-y-auto rounded-none border-transparent bg-transparent !px-0 !py-0 font-medium shadow-none hover:border-transparent focus-visible:border-transparent focus-visible:bg-transparent focus-visible:ring-0",
                    resolveMobileInputTextSizeClassName({ avoidIosInputFocusZoom }),
                  )}
                />
              </div>
            ) : null}
          </div>

          {responseError ? (
            <p role="alert" className="shrink-0 text-ui-base text-destructive">
              {responseError}
            </p>
          ) : null}
          <div className="flex shrink-0 items-center justify-between gap-2 px-1">
            <p className="flex gap-2 text-ui-base items-center text-foreground-subtle">
              <Info className="text-foreground size-4 shrink-0" />
              {intl.formatMessage({ id: "chat.permission.keyboardHint" })}
            </p>
            <Button
              type="button"
              aria-label={intl.formatMessage({ id: "common.confirm" })}
              size="lg"
              onClick={confirmSelection}
              disabled={
                responding ||
                (isFeedbackSelected
                  ? !feedback.trim()
                  : orderedOptions[selectedIndex] === undefined ||
                    isOptionBlocked(orderedOptions[selectedIndex]))
              }
              className="bg-brand text-foreground-inverse hover:bg-brand/80"
            >
              {intl.formatMessage({ id: "common.confirm" })}
            </Button>
          </div>
        </div>
      </div>
    </div>
  );
}
