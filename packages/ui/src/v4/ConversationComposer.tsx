import { ComposerStatusRow } from "@/v4/ConversationStatusPanel.js";
import type { SessionLifecycleSnapshot } from "@spark/shared";
import {
  WorkspaceHookPendingIndicator,
  WorkspaceMcpPendingIndicator,
} from "@/v4/WorkspaceHookPendingBanner.js";
import { StoreContext } from "@/store/StoreProvider.js";
import { toTelemetryUiMode } from "@/lib/appTelemetry.js";
import { ComposerSubmissionPendingContext } from "@/project-sidebar/index.js";
/* oxlint-disable eslint(max-lines) -- the composer centrally wraps up the input area wiring (attachments/draft/history/mention), and splitting would scatter the wrap-up granularity. */
import { useRemoteProjectReconnect } from "@/hooks/RemoteProjectPresentationContext.js";
import { useOptionalRemoteWorkspaceController } from "@/remote/useRemoteWorkspaceController.js";
import { useOptionalTabStore } from "@/store/TabStoreProvider.js";
import { useRemoteConversationAvailable } from "@/v4/RemoteConversationAvailability.js";
import { getLocalTtftObserver } from "@/v4/telemetry/local-ttft/contract.js";
import { formatConversationWorkDuration } from "@/v4/conversationWorkDuration.js";
/**
 * The v4 session composer (composer parity).
 *
 * Shell: ChatPromptEditor (Lexical editor + action menu + drag feedback + sticky base visuals),
 * also providing the attachment preview grid/large image preview/error hint area.
 *
 * Core: brand-new v4 wiring -
 * - Routing/state always read the v4 projection snapshot.inputRouting / control / config / usage;
 * - The send key state machine aligns with the old UI: canSend (has text or attachments + routing allows) / pending spinner /
 *   running + empty draft -> Stop (the v4 stop command) / paused queue (choice) -> after sending, a clear/keep confirm dialog pops up;
 * - The full attachment chain is in useComposerAttachments (sending goes through v4 sendText attachments);
 * - The full set of mention (@ file/board, # session, $ skill) and slash directory is wired inside LexicalChatInput;
 * - Draft per-session persistence (composerDraftStore) + prompt history (promptHistoryStorage);
 * - The toolbar (model/thinking depth/mode/context usage) is in V4ComposerToolbar.
 */
import {
  memo,
  useCallback,
  useContext,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  type DragEvent,
  type MouseEvent as ReactMouseEvent,
  type ReactNode,
} from "react";
import { flushSync } from "react-dom";
import { cn } from "@/components/lib/utils.js";
import { HighspeedComposerBackground } from "@/highspeed/HighspeedActivationVisual.js";
import { useHighspeedComposerEntrance } from "@/highspeed/useHighspeedComposerEntrance.js";
import {
  type HighspeedCardSnapshot,
  type PlanIdentitySnapshot,
  type SparkProvider,
} from "@spark/shared";
import {
  TID_CHAT_ATTACHMENT_BUTTON,
  TID_CHAT_ATTACHMENT_MENU_ITEM,
  TID_V4_COMPOSER,
  TID_V4_COMPOSER_CLEAR_QUEUE_SEND,
  TID_V4_COMPOSER_INPUT,
  TID_V4_COMPOSER_KEEP_QUEUE_SEND,
  TID_V4_COMPOSER_SEND,
  TID_V4_PAUSED_QUEUE_SEND_DIALOG,
  TID_V4_ATTACHMENT,
  TID_V4_ATTACHMENT_UPLOAD_PROGRESS,
  TID_V4_ATTACHMENT_UPLOAD_RETRY,
  TID_V4_STOP,
  testId,
} from "@spark/shared/test-ids";
import type {
  AttachmentRef,
  ConversationSnapshot,
  SessionConfigState,
} from "@spark/shared/forge-protocol-v4";
import {
  ArrowUpIcon,
  ClipboardPenLineIcon,
  InfoIcon,
  RotateCcwIcon,
  SquareIcon,
  XIcon,
} from "lucide-react";
import { ControlHintTooltip } from "@/ControlHintTooltip.js";
import {
  ChatErrorBanner,
  resolveChatErrorBannerDisplayMessage,
  shouldSuppressChatErrorBanner,
  type ChatErrorBannerModelConfigTarget,
} from "@/ChatErrorBanner.js";
import {
  Attachment,
  Attachments,
  AttachmentInfo,
  AttachmentPreview,
} from "@/components/ai-elements/attachments.js";
import { Button } from "@/components/ui/button.js";
import {
  Dialog,
  DialogClose,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog.js";
import { Spinner } from "@/components/ui/spinner.js";
import {
  useComposerVoiceInput,
  useVoiceInputShortcut,
  VoiceInputButton,
} from "@/voice-input/index.js";
import { ImagePreviewDialog } from "@/components/ai-elements/image-preview-dialog.js";
import {
  ChatMediaAttachmentPreviewDialog,
  type ChatMediaAttachmentPreviewTarget,
} from "@/ChatMediaAttachmentPreviewDialog.js";
import type { LexicalChatInputHandle } from "@/LexicalChatInput.js";
import { ChatPromptEditor } from "@/prompt-editor/ChatPromptEditor.js";
import { usePromptEditorDragState } from "@/prompt-editor/usePromptEditorDragState.js";
import { useSparkIntl } from "@/i18n/IntlProvider.js";
import { advanceComposerDraftRevision } from "@/v4/composer/composerDraftRevision.js";
import type { AppSlashCommand } from "@/slashCommandHelpers.js";
import { useOptionalServices } from "@/hooks/useServices.js";
import { logger } from "@/logger.js";
import { runUserAction, startUserAction } from "@/lib/userActionTelemetry.js";
import { useSparkSessionStore } from "@/store/sparkSessionStore.js";
import type { ComposerMentionPrefill } from "@/store/sparkSessionStoreTypes.js";
import { FileDisplayIcon, resolveFileDisplayDescriptor } from "@/lib/fileDisplay.js";
import {
  isImageChatComposerAttachment,
  isPdfChatComposerAttachment,
  isMediaChatComposerAttachment,
  isVideoChatComposerAttachment,
  type ChatComposerAttachment,
} from "@/lib/chatAttachments.js";
import { resolveChatPlaceholderKey } from "@/lib/chatPlaceholder.js";
import {
  resolveChatEnterShortcut,
  resolveChatEnterSubmits,
  shouldAvoidIosInputFocusZoom,
  useIsMobileTextInputViewport,
} from "@/lib/mobileTextInput.js";
import { appendPromptHistoryEntry } from "@/lib/promptHistory.js";
import {
  persistPromptHistoryEntries,
  readPromptHistoryEntries,
} from "@/lib/promptHistoryStorage.js";
import {
  WORKSPACE_FILE_ADD_TO_CHAT_EVENT,
  readWorkspaceFileDragPayload,
  isWorkspaceFileAddToChatEvent,
} from "@/lib/workspaceFileDrag.js";
import { appendWorkspaceFileMentionToComposer } from "@/lib/workspaceFileComposer.js";
import { resolveProviderBaseURL } from "@/lib/registryProviderView.js";
import type { ModelSelectionView } from "@spark/services";
import type {
  ModelSelectionState,
  ModelSelectionRefreshResult,
} from "@/hooks/useModelSelectionView.js";
import type { SparkUiError } from "@/lib/forgeUiError.js";
import {
  resolveComposerAutoFocus,
  type ComposerAutoFocusOptions,
} from "@/v4/composer/composerAutoFocus.js";
import type {
  ComposerDraftContent,
  ComposerSubmissionDraftTransaction,
} from "@/v4/composer/useDraftConfigControl.js";
import { V4_DRAFT_SCOPE_ROOT, type V4ComposerDraft } from "@/v4/composer/composerDraftStore.js";
import {
  resolveOppositeFollowupDelivery,
  resolveFollowupModifierTooltip,
  shouldEnableModifiedEnterSubmit,
  shouldReverseFollowupDeliveryForPointer,
} from "@/v4/composer/followupModeSettings.js";
import { isAppleKeyboardPlatform } from "@/lib/keyboardShortcuts.js";
import { usePrimaryFollowupModifier } from "@/v4/composer/usePrimaryFollowupModifier.js";
import {
  consumeV4ComposerDraftAttachments,
  registerV4ComposerDraftReader,
  consumeV4ComposerDraftWorkspaceTransferRequest,
} from "@/v4/composer/composerDraftWorkspaceTransfer.js";
import {
  buildScopeKey as buildComposerAttachmentScopeKey,
  useComposerAttachments,
} from "@/v4/composer/useComposerAttachments.js";
import { isComposerEditScopeId } from "@/composer-edit-mode/contract.js";
import {
  type RegisterConversationDropTarget,
  type ConversationDropTargetController,
} from "@/v4/composer/conversationDropTarget.js";
import { CodeCommentAttachmentChip } from "@/v4/composer/CodeCommentAttachmentChip.js";
import { removeCodeCommentPreview } from "@/v4/composer/codeCommentPreviewSync.js";
import {
  countComposerPromptContexts,
  serializeComposerPromptContexts,
} from "@/v4/composer/composerPromptContexts.js";
import { useCodeCommentContexts } from "@/v4/composer/useCodeCommentContexts.js";
import { useWebElementContexts } from "@/v4/composer/useWebElementContexts.js";
import {
  webElementScreenshotFiles,
  type WebElementContextComposerAttachment,
} from "@/lib/webElementContext.js";
import {
  PluginUiModelContextChip,
  type ContextImageAttachmentsOptions,
  useContextImageAttachments,
  usePluginUiContextImages,
  usePluginUiModelContexts,
} from "@/plugin-ui/index.js";
import { usePptxElementReferences } from "@/v4/composer/usePptxElementReferences.js";
import { PptxElementReferenceChip } from "@/v4/composer/PptxElementReferenceChip.js";
import { useOpenPptxElementReference } from "@/v4/composer/useOpenPptxElementReference.js";
import type { CodeViewerSource } from "@/lib/codeViewer.js";
import { useConversationSelectionReferences } from "@/v4/composer/useConversationSelectionReferences.js";
import {
  dispatchConversationSelectionEdit,
  recordSentConversationSelections,
} from "@/lib/conversationSelectionReference.js";
import { deleteConversationAnnotationWithUndo } from "@/selection-comment/index.js";
import { V4ComposerCuaEntry } from "@/v4/composer/V4ComposerCuaEntry.js";
import type { ModelConfigSelectGuide } from "@/ModelConfigSelect.js";
import {
  V4ComposerModeSwitch,
  V4ComposerModelControls,
  type ModelSelectionSource,
} from "@/v4/composer/V4ComposerToolbar.js";
import { ComposerStatusSlot } from "@/extension-slots/index.js";
import {
  resolveV4ComposerConfigPickerState,
  type V4ComposerConfigPicker,
} from "@/v4/composer/configPickerState.js";
import { WebElementContextAttachmentChip } from "@/v4/composer/WebElementContextAttachmentChip.js";
import { ElementMentionSyncPlugin } from "@/v4/composer/ElementMentionSyncPlugin.js";
import { ConversationSelectionReferenceChip } from "@/v4/composer/ConversationSelectionReferenceChip.js";
import type { AttachmentPutFn } from "@/v4/composer/attachmentUpload.js";
import { useScopedConversationTelemetrySupervisor } from "@/v4/telemetry/ConversationTelemetryAttachment.js";
import type { ConversationPromptTelemetrySeed } from "@/v4/telemetry/conversationTelemetrySupervisor.js";
import type { ComposerSubmissionConfig } from "@/v4/composer/composerSubmissionConfig.js";
import { buildV4ConversationPromptTelemetryExtraDetail } from "@/v4/telemetry/conversationPromptTelemetry.js";
import { pendingCommandRegistry } from "@/v4/pendingCommandRegistry.js";
import {
  subscribeComposerSubmissionSettled,
  trackUnsettledComposerSubmission,
} from "@/v4/composer/composerSubmissionSettlement.js";
import { resolveAttachableShareContext } from "@/lib/conversationShareContext.js";

const MODEL_SELECTION_LOADING_STATE: ModelSelectionState = { status: "loading" };

export interface ConversationComposerSendOptions {
  /** The original body is for accept-recovery reconciliation; the protocol body may already have appended file or page context. */
  submittedDraftText?: string;
  /** The config copied when send is clicked; null means the selection is not complete, and the Host must not fill it in from the Session. */
  submission?: ComposerSubmissionConfig | null;
  heldQueueDisposition?: "clearQueueAndSend" | "keepQueueAndSend";
  /** The paused queue ID seen when the send confirm dialog opened; the CLI uses it to block cross-device add/delete races. */
  expectedHeldQueueItemIds?: readonly string[];
  /** Attachment command surface: serialized attachments (the host converts them to AttachmentRef and sends them with v4 sendText/createSession). */
  attachments?: AttachmentRef[];
  /** The number of context attachments carried inside the Prompt text; used to prevent local commands such as /goal from consuming them by mistake. */
  contextAttachmentCount?: number;
  conversationQuotes?: import("@spark/shared").ConversationSelectionText[];
  /** renderer-only: after ACK accepted, SessionPane binds the real commandId/sessionId. */
  telemetrySeed?: ConversationPromptTelemetrySeed;
  /** A one-time delivery override for this busy input, not changing session preference. */
  requestedDelivery?: "startNow" | "queue" | "guide";
  /** After the submit command is created, the Composer subscribes to the authoritative projection, covering the wrap-up after an ACK is lost. */
  onCommandCreated?: (commandId: string) => void;
  sharedContextRefs?: Array<{ kind: "shared_context_import"; context_id: string }>;
  /** Plugin UI sending on behalf: persisted with sendText, and the user message card shows "From plugin X". */
  source?: import("@spark/shared/forge-protocol-v4").ConversationInputSource;
}

export type ConversationComposerSendResult = "sent" | "blocked" | "confirmationRequired";

type ComposerSubmit = (
  heldQueueDisposition?: "clearQueueAndSend" | "keepQueueAndSend",
  expectedHeldQueueItemIds?: readonly string[],
  existingTelemetrySeed?: ConversationPromptTelemetrySeed,
  requestedDelivery?: "startNow" | "queue" | "guide",
) => Promise<void>;
function getComposerAttachmentTypeLabel(filename: string, mimeType: string): string {
  const leaf = filename.split(/[\\/]/u).at(-1) ?? filename;
  const dotIndex = leaf.lastIndexOf(".");
  if (dotIndex > 0 && dotIndex < leaf.length - 1) {
    return leaf.slice(dotIndex + 1).toUpperCase();
  }
  return (mimeType.split("/").at(-1) ?? mimeType).toUpperCase();
}

export interface ExternalTextInsertRequest {
  requestId: number;
  text: string;
  mention?: ComposerMentionPrefill;
  mode?: "replace" | "prepend-if-missing";
}

export function restorePersistedComposerDraftIntoInput({
  draft,
  inputApi,
  onEditorStateError,
}: {
  draft: Pick<V4ComposerDraft, "editorStateJson" | "mention" | "text">;
  inputApi: Pick<
    LexicalChatInputHandle,
    "getMarkdown" | "setEditorStateJson" | "setMention" | "setText"
  >;
  onEditorStateError?: (error: unknown) => void;
}): string {
  if (draft.editorStateJson) {
    try {
      inputApi.setEditorStateJson(draft.editorStateJson);
      return inputApi.getMarkdown();
    } catch (error) {
      onEditorStateError?.(error);
    }
  }
  if (draft.mention && draft.text.startsWith(draft.mention.markdown)) {
    // The Workspace plugin detail unmounts the chat Composer. A structured mention must be restored from the shared draft source of truth,
    // and cannot depend only on a one-time insert event, otherwise on remount it would degrade into canonical plain text.
    inputApi.setMention(draft.mention, draft.text.slice(draft.mention.markdown.length));
    return draft.text;
  }
  inputApi.setText(draft.text);
  return draft.text;
}

export function applyExternalTextInsertRequestToComposer({
  appliedRequestId,
  inputApi,
  request,
  requestFocus,
  scheduleDraftPersist,
  updateText,
}: {
  appliedRequestId: number | null;
  inputApi: Pick<
    LexicalChatInputHandle,
    | "getMarkdown"
    | "prependMentionIfMissing"
    | "setMention"
    | "setText"
    | "setTextWithPluginMentions"
  > | null;
  request: ExternalTextInsertRequest | null | undefined;
  requestFocus: () => void;
  scheduleDraftPersist: () => void;
  updateText: (text: string) => void;
}): number | null {
  if (!request || request.requestId === appliedRequestId) {
    return appliedRequestId;
  }
  if (!inputApi) {
    return appliedRequestId;
  }
  if (request.mode === "prepend-if-missing" && request.mention) {
    if (!inputApi.prependMentionIfMissing(request.mention)) {
      return request.requestId;
    }
    // Bug reason: after installation completes, replaying the old prompt saved at click time would overwrite the user's edits made during installation.
    // Node-level front-loading keeps the editor's current mention and paragraph structure, and then reads the canonical draft from the editor.
    updateText(inputApi.getMarkdown());
    scheduleDraftPersist();
    requestFocus();
    return request.requestId;
  }
  if (request.mention && request.text.startsWith(request.mention.markdown)) {
    // Root cause: the store trial used to pass only canonical text, so Lexical could not know the leading link is a structured Plugin mention.
    // The request also carries display-only node data; sending and the draft source of truth still use the request.text original.
    inputApi.setMention(request.mention, request.text.slice(request.mention.markdown.length));
  } else if (request.text.includes("](plugin://")) {
    // A recommended task may combine multiple plugins in the body; build them into real mention nodes at their original positions.
    inputApi.setTextWithPluginMentions(request.text);
  } else {
    inputApi.setText(request.text);
  }
  updateText(request.text);
  scheduleDraftPersist();
  requestFocus();
  return request.requestId;
}

function arePromptHistoryEntriesEqual(left: readonly string[], right: readonly string[]): boolean {
  return left.length === right.length && left.every((entry, index) => entry === right[index]);
}

export interface ConversationComposerProps {
  statusContent?: ReactNode;
  queueContent?: ReactNode;

  snapshot: ConversationSnapshot | null;
  /** The real command has been sent and the authoritative input projection has not yet taken over; consume the projection store directly, without storing separate display state. */
  inputPending?: boolean;
  /** Draft scope (sessionId; in draft state null -> "__draft__" scope). */
  lifecycle?: SessionLifecycleSnapshot;
  sessionId?: string | null;
  /** Skill catalog authority; after draft prewarm completes it is prewarmSessionId, not changing task/draft identity. */
  skillCatalogSessionId?: string | null;
  pluginUiSessionId?: string | null;
  /** The draft state has no snapshot, but createSession can still send the first message. */
  draftMode?: boolean;
  /** The renderer's current draft config intent; overrides a late prewarm projection only under draftMode. */
  draftConfig?: Partial<SessionConfigState>;
  /** The complete Draft owner injected by SessionPane; in the production path the editor no longer overwrites persisted records directly. */
  composerDraft: V4ComposerDraft;
  rootDraftScopeKey?: string;
  /** The current draft scope incarnation; the token is not reused for A1 -> B -> A2. */
  composerDraftScopeToken: symbol;
  /** The input hot path only stashes the current scope body, without triggering a parent render or a synchronous disk write. */
  stageComposerContent: (content: ComposerDraftContent) => void;
  /** Effect setup captures a one-time lifecycle wrap-up; after a switch it still writes back only to the corresponding old scope. */
  captureComposerContentLifecycleCommit: () => (content: ComposerDraftContent) => void;
  captureComposerSubmissionDraftTransaction: (
    content: ComposerDraftContent,
  ) => ComposerSubmissionDraftTransaction;
  persistComposerContent: (content: ComposerDraftContent) => void;
  updateComposerContent: (content: ComposerDraftContent) => void;
  replaceComposerDraft: (draft: Omit<V4ComposerDraft, "updatedAt">) => void;
  /** Whether the current Composer can build a complete Submission; false when the model or Reasoning is empty. */
  submissionReady?: boolean;
  createSubmissionFromComposer?: () => ComposerSubmissionConfig | null;
  /** Only for send telemetry to freeze the model dimension; the merged value of the draft initialization config and the explicit intent. */
  telemetryDraftConfig?: Partial<SessionConfigState>;
  /**
   * The empty-state contextHeader (m5-composer-parity): the workspace switch menu + Git branch
   * switcher, rendered above the editor (the same position as the old ChatViewComposer contextHeaderContent).
   * Sent down by the host only in the draft state; empty after the session is established.
   */
  contextHeader?: ReactNode;
  /** Centered draft layout (the old shouldUseCenteredDraftChatLayout): narrow to max-w-2xl, remove sticky. */
  centered?: boolean;
  /** Input box layout, see ChatPromptEditor; inline is the single-line form of the Side Pane full view floating window. */
  layout?: "stacked" | "inline";
  /**
   * The working duration while the conversation is running in single-line layout (the same value as the streaming message "Working N s"),
   * and the placeholder text changes to "Working {duration}"; when undefined the original placeholder is kept.
   */
  workingDurationMs?: number;
  /**
   * The v4 bottom dock blocking interaction id. When present, the composer is only hidden and not unmounted, keeping the draft, attachments and the editor instance.
   */
  blockingRequestId?: string | null;
  disabled?: boolean;
  modelSelectionPending?: boolean;
  onRetryInitialization?: () => void;
  onRetryError?: () => void;
  /** The Highspeed card available to the current Task; affects only the static badge and model locking. */
  highspeedCard?: HighspeedCardSnapshot | null;
  /**
   * A one-time activation request registered for a new draw hit on the send path (the value is cardId).
   * The activation effect plays only when it hits the current card, and the composer consumes it via callback after locking the entry mode; switching back, restoring and remounting do not replay it.
   */
  highspeedActivationCardId?: string | null;
  onHighspeedActivationApplied?: (cardId: string) => void;
  /**
   * Whether to automatically focus the cursor on the input box after a new task / switching session / mount (default on).
   * With vertically split multiple panes the host passes in SessionPane.focused, so only the focused pane takes focus, and background panes do not steal focus.
   */
  autoFocusEnabled?: boolean;
  /**
   * Whether the window-level shortcut (voice input) is handled by this Composer, decided by SessionPane by the conversation area the event target is in.
   * When omitted this Composer does not respond to such shortcuts.
   */
  ownsKeyboardShortcut?: (event: KeyboardEvent) => boolean;
  /** Whether the current composer runs inside the phone Web remote control shell. */
  isWebRemoteControl?: boolean;
  workspacePath: string;
  workspaceIdentity?: string;
  /** The session cwd of a managed worktree task; the Hook pending-review entry uses it to let the settings page discover by worktree (D23). */
  worktreeCwd?: string;
  remoteSessionId?: string;
  /** The selection facts SessionPane atomically reads from the target Host; the Composer does not resolve the Host itself. */
  modelSelectionView?: ModelSelectionView | null;
  modelSelectionState?: ModelSelectionState;
  /** The explicit retry entry after the first Model Selection read fails. */
  modelSelectionReload?: () => void;
  modelSelectionRefresh?: () => Promise<ModelSelectionRefreshResult>;
  /** The draft state uses the prewarmed session as the attachment transaction carrier. */
  attachmentSessionId?: string | null;
  attachmentPut: AttachmentPutFn;
  onRuntimeRestart?: (listener: () => void) => () => void;
  /** When the hosting transport exposes the runtime liveness state, prefer it, replacing onRuntimeRestart. */
  onRuntimeLifecycle?: (listener: (state: "available" | "unavailable") => void) => () => void;
  provider?: SparkProvider;
  /** The real visibility decided jointly by the host pane and the workspace mask, used only for visible-only telemetry. */
  telemetryVisible?: boolean;
  /** Read the plan identity when send is clicked; the second confirmation continues to reuse the same frozen seed. */
  readPlanIdentitySnapshot?: () => PlanIdentitySnapshot;
  onSendText: (
    text: string,
    options?: ConversationComposerSendOptions,
  ) => Promise<ConversationComposerSendResult | void>;
  /** Pass the current input text up to the parent component (editUserQuery uses the composer text as newText). */
  onTextChange?: (text: string) => void;
  /** The full composer occupancy state read by queue-withdraw admission; attachments include the uploading state. */
  onDraftStateChange?: (state: { hasContent: boolean; busy: boolean }) => void;
  onStop: () => void;
  /** The model selected from the catalog (providerId/modelId); thought/revision are filled in by the host from the latest projection. */
  onSelectModel: (
    provider: string,
    model: string,
    sourceModel: ModelSelectionSource | null,
    reasoningLevel?: string,
  ) => void | Promise<void>;
  /** The selected thinking depth; also carries the model the user saw at the time of the action, to avoid attributing thought to another model after an async reflow. */
  onSelectThought: (thought: string, modelContext: { provider: string; model: string }) => void;
  onSwitchMode: (mode: string) => void;
  /** When prepare/configOptions fails, the custom provider selection goes through the workspace recovery chain. */
  onRecoverCustomModelSelection?: (
    value: string,
    sourceModel: ModelSelectionSource | null,
  ) => Promise<void> | void;
  /** The /compact entry of the context usage panel (the host goes through the v4 compact command). */
  onSendCompressionCommand?: (command: string) => void;
  /** A one-time guide bubble on the model button (such as a server rule switching the draft model). */
  modelGuide?: ModelConfigSelectGuide | null;
  /** A v4 session-level error (snapshot.control.lastError), shown above the input box. */
  error?: SparkUiError | null;
  onDismissError?: () => void;
  /** The recovery action of the no-available-model banner; shell navigation is injected by SessionPane, and the component does not operate tabs directly. */
  onOpenModelSettings?: () => void;
  onOpenModelUpgrade?: () => void;
  modelConfigTarget?: ChatErrorBannerModelConfigTarget;
  onOpenCodeViewer?: (source: CodeViewerSource) => void;
  /**
   * Whether to listen for the global "Add to conversation" event (workspace file tree / board button).
   * When split, only the primary pane listens, to avoid one click inserting two copies.
   */
  listenAddToChatEvents?: boolean;
  /**
   * An external one-time text prefill request (Example Prompt etc.).
   * requestId ensures that the backfill still triggers when the same text can be fetched twice in a row.
   */
  externalTextInsertRequest?: ExternalTextInsertRequest | null;
  onExternalTextInsertApplied?: (requestId: number) => void;
  /**
   * composer edit mode (docs/ui/composer-edit-mode.md): the draft switches to the edit scope, and the original draft stays in its original scope;
   * exiting edit mode just switches back to fully restore the original draft. Default = the ordinary scope corresponding to sessionId.
   */
  draftScopeId?: string;
  /** When the current session CLI supports annotation comments, the annotation list provides an "Edit/Add comment" entry (opening the edit overlay at the number in the body). */
  selectionCommentEnabled?: boolean;
  /** The edit-mode status bar, rendered at the top inside the input box card. */
  editBar?: ReactNode;
  /** Incremented when the "Editing below" placeholder at the original message position is clicked: only focuses the input box, without scrolling. */
  editFocusRequest?: number;
  /** Incremented by edit-mode actions of the status bar such as "Conversation + file reset": go through the same submit flow by the current content. */
  editSubmitRequest?: number;
  /**
   * Called back after a submit has been accepted, attachments handed over and the draft settled (scopeId = the draft scope at submit time).
   * The composer edit mode exits on this: it must be later than the attachment adopt, otherwise switching back to the original scope would clean up the new attachments as unsent.
   */
  onSubmissionSettled?: (scopeId: string) => void;
  /** A secondary-screen session does not provide the goal capability; the protocol layer still rejects direct calls. */
  suppressGoalCommands?: boolean;
  /** App-layer local slash commands (such as `/side`), assembled by SessionPane per gating and passed through. */
  appSlashCommands?: readonly AppSlashCommand[];
  /** Expose the composer's drop routing to the whole conversation pane / desktop draft title bar. */
  onDropTargetControllerChange?: RegisterConversationDropTarget;
}

function formatAttachmentLineCount(attachment: ChatComposerAttachment, locale: string): string {
  const formatter = new Intl.NumberFormat(locale, { maximumFractionDigits: 0 });
  return formatter.format(typeof attachment.lineCount === "number" ? attachment.lineCount : 0);
}

const WEB_ELEMENT_CONTEXT_IMAGE_OPTIONS: ContextImageAttachmentsOptions<WebElementContextComposerAttachment> =
  { toFiles: webElementScreenshotFiles, removeStrategy: "attached" };

function ConversationComposerImpl({
  statusContent,
  queueContent,

  snapshot,
  inputPending = false,
  lifecycle,
  sessionId = null,
  skillCatalogSessionId = sessionId,
  pluginUiSessionId = sessionId,
  draftMode = false,
  draftConfig,
  composerDraft,
  composerDraftScopeToken,
  rootDraftScopeKey,
  stageComposerContent,
  captureComposerContentLifecycleCommit,
  captureComposerSubmissionDraftTransaction,
  updateComposerContent,
  persistComposerContent,
  replaceComposerDraft,
  submissionReady = true,
  createSubmissionFromComposer,
  telemetryDraftConfig,
  contextHeader,
  centered = false,
  layout = "stacked",
  workingDurationMs,
  blockingRequestId = null,
  disabled: disabledProp = false,
  modelSelectionPending = false,
  onRetryInitialization,
  onRetryError,
  highspeedCard = null,
  highspeedActivationCardId = null,
  onHighspeedActivationApplied,
  autoFocusEnabled = true,
  ownsKeyboardShortcut,
  isWebRemoteControl = false,
  workspacePath,
  workspaceIdentity,
  worktreeCwd,
  remoteSessionId,
  modelSelectionView = null,
  modelSelectionState = MODEL_SELECTION_LOADING_STATE,
  modelSelectionReload,
  modelSelectionRefresh,
  attachmentSessionId = null,
  attachmentPut,
  onRuntimeRestart,
  onRuntimeLifecycle,
  provider,
  telemetryVisible = true,
  readPlanIdentitySnapshot,
  onSendText,
  onTextChange,
  onDraftStateChange,
  onStop,
  onSelectModel,
  onSelectThought,
  onSwitchMode,
  onRecoverCustomModelSelection,
  onSendCompressionCommand,
  modelGuide = null,
  error,
  onDismissError,
  onOpenModelSettings,
  onOpenModelUpgrade,
  modelConfigTarget = "local",
  onOpenCodeViewer,
  listenAddToChatEvents = true,
  externalTextInsertRequest = null,
  onExternalTextInsertApplied,
  draftScopeId: draftScopeIdProp,
  selectionCommentEnabled = false,
  editBar,
  editFocusRequest = 0,
  editSubmitRequest = 0,
  onSubmissionSettled,
  suppressGoalCommands = false,
  appSlashCommands,
  onDropTargetControllerChange,
}: ConversationComposerProps) {
  const remoteAvailable = useRemoteConversationAvailable();
  const remoteController = useOptionalRemoteWorkspaceController();
  const reconnectProject = useRemoteProjectReconnect();
  const remoteKind = useOptionalTabStore((state) =>
    state.tabs.find(
      (tab) =>
        tab.kind === "workspace" &&
        (tab.workspaceIdentity?.trim() || tab.workspacePath) ===
          (workspaceIdentity?.trim() || workspacePath),
    ),
  );
  const [targetSelectionPending, setTargetSelectionPending] = useState(false);
  const targetSelectionPendingRef = useRef(false);
  const updateTargetSelectionPending = useCallback((pending: boolean) => {
    targetSelectionPendingRef.current = pending;
    setTargetSelectionPending(pending);
  }, []);
  const disabled = disabledProp || !remoteAvailable || targetSelectionPending;
  const { intl, locale } = useSparkIntl();
  const services = useOptionalServices();
  const conversationTelemetry = useScopedConversationTelemetrySupervisor({
    workspacePath,
    ...(workspaceIdentity ? { workspaceIdentity } : {}),
    ...(remoteSessionId ? { remoteSessionId } : {}),
  });
  const draftScopeId =
    draftScopeIdProp ??
    sessionId ??
    (rootDraftScopeKey ? `${V4_DRAFT_SCOPE_ROOT}:${rootDraftScopeKey}` : V4_DRAFT_SCOPE_ROOT);
  const workspaceKey = workspaceIdentity?.trim() || workspacePath;
  const configPickerScopeKey = `${workspaceKey}\0${draftScopeId}`;
  const [reloadText, setReloadText] = useState(false);
  const reloadTextRef = useRef(false);
  const [textPresence, setTextPresence] = useState({ raw: false, trimmed: false });
  const textPresenceRef = useRef(textPresence);
  textPresenceRef.current = textPresence;
  const [pending, setPending] = useState(false);
  const [presentedHighspeedCardId, setPresentedHighspeedCardId] = useState<string | null>(null);
  const [highspeedSweepActive, setHighspeedSweepActive] = useState(false);
  const highspeedCardId = highspeedCard?.cardId ?? null;
  const highspeedEntrance = useHighspeedComposerEntrance({
    cardId: highspeedCardId,
    activationCardId: highspeedActivationCardId,
    onActivationApplied: onHighspeedActivationApplied,
  });
  const highspeedEntranceAnimated = highspeedEntrance === "activation";
  // Restore entry (switching back to a Task, snapshot restore, remount) does not go through the spread handoff, and the card shows the model and countdown as soon as it appears.
  const highspeedPresented =
    highspeedCardId !== null &&
    (!highspeedEntranceAnimated || presentedHighspeedCardId === highspeedCardId);
  const handleHighspeedModelTransitionStart = useCallback(() => {
    // Record only the identity of cards that have completed the visual handoff, without changing card validity or send state.
    setPresentedHighspeedCardId(highspeedCardId);
  }, [highspeedCardId]);
  useEffect(() => {
    // The shine sweep belongs to the activation effect, and plays once only after a handoff of a new draw hit.
    if (!highspeedPresented || !highspeedEntranceAnimated) {
      setHighspeedSweepActive(false);
      return;
    }
    const timer = window.setTimeout(() => setHighspeedSweepActive(true), 1_900);
    return () => window.clearTimeout(timer);
  }, [highspeedEntranceAnimated, highspeedPresented]);
  const [configPickerState, setConfigPickerState] = useState<{
    scopeKey: string;
    activePicker: V4ComposerConfigPicker | null;
  }>(() => ({
    scopeKey: configPickerScopeKey,
    activePicker: null,
  }));
  // A fixed-key SessionPane reuses the composer across task/draft, and the old picker owner
  // therefore follows the instance into the new scope. Reset to zero synchronously before the new scope portal is committed, to avoid the menu flashing for a frame;
  // the close event that the old Radix layer delivers later is discarded by the scope guard below.
  if (configPickerState.scopeKey !== configPickerScopeKey) {
    setConfigPickerState({
      scopeKey: configPickerScopeKey,
      activePicker: null,
    });
  }
  const activeConfigPicker =
    configPickerState.scopeKey === configPickerScopeKey ? configPickerState.activePicker : null;
  const handleConfigPickerOpenChange = useCallback(
    (picker: V4ComposerConfigPicker, open: boolean) => {
      // After the composer content restores pointer-events for the navigation rail, the independent open states of the three Radix modal
      // pickers compete within the same pointerdown, and the old layer cannot reliably dismiss.
      // A close callback may come later than a sibling picker's open callback; allow it to clean up only itself, to avoid wrongly closing the one that took over.
      setConfigPickerState((current) => {
        if (current.scopeKey !== configPickerScopeKey) {
          return current;
        }
        return {
          scopeKey: current.scopeKey,
          activePicker: resolveV4ComposerConfigPickerState(current.activePicker, picker, open),
        };
      });
    },
    [configPickerScopeKey],
  );
  const [heldQueueConfirmation, setHeldQueueConfirmation] = useState<{
    queueItemIds: readonly string[];
    telemetrySeed: ConversationPromptTelemetrySeed;
    requestedDelivery?: "startNow" | "queue" | "guide";
  } | null>(null);
  const [sendTooltipOpen, setSendTooltipOpen] = useState(false);
  // submit reads the latest text/pending through a ref, to avoid the callback changing its reference with every input change.
  const textRef = useRef("");
  const contentRevisionRef = useRef(0);
  const pendingRef = useRef(false);
  const uiStore = useContext(StoreContext);
  const snapshotRef = useRef(snapshot);
  snapshotRef.current = snapshot;
  // Points to the latest rendered submit: after waiting for speech recognition, it re-reads the latest attachments, references and sendable state.
  const latestSubmitRef = useRef<ComposerSubmit | null>(null);
  // This line was broken once: the composer originally read a parallel sharedContextImport prop, while SessionPane never
  // passed it (zero hits repo-wide for `sharedContextImport=`), so the first message never carried sharedContextRefs.
  // Now it is derived from the snapshot that is always available; the reasons and boundaries are in resolveAttachableShareContext.
  const activeShareContext = resolveAttachableShareContext(snapshot?.sharedContextImport);
  const pendingShareContext = activeShareContext?.status === "pending" ? activeShareContext : null;
  const inputApiRef = useRef<LexicalChatInputHandle | null>(null);
  // Voice input is available only on the local desktop (docs/chat/composer-voice-input.md); the phone remote control does not show it.
  // When the input box is unavailable (disabled, or hidden by an approval/Q&A card), voice input is unavailable too: the button is disabled, the shortcut is not registered,
  // and an in-progress recording is canceled. The button, the shortcut and the hook share this one value.
  const voiceInputBlocked = disabled || blockingRequestId !== null;
  const voiceInput = useComposerVoiceInput({
    inputApiRef,
    sessionId,
    enabled: !isWebRemoteControl,
    blocked: voiceInputBlocked,
  });
  const settleVoiceInput = voiceInput.settle;
  const voiceInputShortcut = useVoiceInputShortcut({
    enabled: voiceInput.available && remoteAvailable && !voiceInputBlocked,
    ownsEvent: ownsKeyboardShortcut,
    inputApiRef,
    state: voiceInput.state,
    toggle: voiceInput.toggle,
  });
  const composerMountedRef = useRef(true);
  useEffect(() => {
    composerMountedRef.current = true;
    return () => {
      composerMountedRef.current = false;
    };
  }, []);
  const commandResolutionCleanupsRef = useRef(new Set<() => void>());
  const reportedErrorKeysRef = useRef(new Set<string>());
  const isMobileTextInputViewport = useIsMobileTextInputViewport();
  const primaryModifierPressed = usePrimaryFollowupModifier();
  const appleKeyboardPlatform = isAppleKeyboardPlatform();
  // Bugfix: after M3 deleted the old ChatView, M5 restored only the desktop hardcoded false, and the registered phone remote control
  // wiring was not added back, causing Enter to send by mistake. Restore the old semantics: under the phone viewport Enter inserts a newline and sending uses the button;
  // the desktop still keeps Enter-to-send through the viewport gate of resolveChatEnterSubmits.
  const enterSubmits = resolveChatEnterSubmits({
    isMobileTextInputViewport,
    preferEnterNewline: isWebRemoteControl,
  });
  // Fix reason: after the old ChatView was deleted, the wiring for iOS anti-focus-zoom was not migrated to the v4 composer,
  // and the phone Web remote control input box would again trigger Safari's page zoom.
  const avoidIosInputFocusZoom = shouldAvoidIosInputFocusZoom({
    isMobileTextInputViewport,
    isWebRemoteControl,
  });
  // Bugfix: after the phone remote control put the full capability description into an absolutely positioned placeholder, three lines of English would go beyond
  // the 40px edit area and cover the toolbar. The phone now uses short text limited to two lines; the desktop keeps the full hint.
  const compactMobilePlaceholder = isWebRemoteControl && isMobileTextInputViewport;
  const sendShortcut = resolveChatEnterShortcut({ enterSubmits });
  const updateText = useCallback(
    (next: string) => {
      textRef.current = next;
      const reload = next.trim() === "/reload";
      if (reloadTextRef.current !== reload) {
        reloadTextRef.current = reload;
        setReloadText(reload);
      }
      contentRevisionRef.current += 1;
      advanceComposerDraftRevision(workspacePath, workspaceIdentity);
      const nextPresence = { raw: next.length > 0, trimmed: next.trim().length > 0 };
      const currentPresence = textPresenceRef.current;
      if (
        currentPresence.raw !== nextPresence.raw ||
        currentPresence.trimmed !== nextPresence.trimmed
      ) {
        textPresenceRef.current = nextPresence;
        setTextPresence(nextPresence);
      }
      onTextChange?.(next);
    },
    [onTextChange, workspaceIdentity, workspacePath],
  );

  const initialization = snapshot?.runtimeInitialization;
  const runtimeBlocked =
    (initialization !== undefined && initialization.status !== "ready") ||
    (lifecycle !== undefined && lifecycle.state !== "ready");

  // -- Full attachment chain (select/paste/drag/board/pre-upload/gating) --
  const attachmentsApi = useComposerAttachments({
    workspacePath,
    workspaceIdentity,
    remoteSessionId,
    scopeId: draftScopeId,
    attachmentSessionId,
    attachmentPut,
    onRuntimeRestart,
    onRuntimeLifecycle,
    disabled: disabled || runtimeBlocked,
    listenAddToChatEvents: listenAddToChatEvents && !disabled && !runtimeBlocked,
  });
  // Aligned with the old useChatComposer: the window-level dragover lights up the whole chat area and the desktop draft title bar
  // before the pointer enters ChatView; the workspace payload's text takes priority over system attachments.
  const { externalFileDragging, workspaceFileDragging } = usePromptEditorDragState({
    enableExternalFileDrop: true,
    enableWorkspaceFileDrop: true,
  });
  const handleConversationDragOver = useCallback(
    (event: DragEvent<HTMLElement>) => {
      attachmentsApi.handleDragOverComposer(event);
    },
    [attachmentsApi.handleDragOverComposer],
  );
  const handleConversationDragLeave = useCallback(
    (event: DragEvent<HTMLElement>) => {
      attachmentsApi.handleDragLeaveComposer(event);
    },
    [attachmentsApi.handleDragLeaveComposer],
  );
  const handleConversationDrop = useCallback(
    (event: DragEvent<HTMLElement>) => {
      const workspaceFilePayload = readWorkspaceFileDragPayload(event.dataTransfer);
      if (workspaceFilePayload) {
        // The file tree payload and OS File[] have different semantics: it only inserts a mention, and must never enter the upload queue.
        event.preventDefault();
        attachmentsApi.handleDropComposer(event);
        appendWorkspaceFileMentionToComposer({
          inputApiRef,
          currentMarkdown: inputApiRef.current?.getMarkdown() ?? textRef.current,
          payload: workspaceFilePayload,
          workspacePath,
          workspaceIdentity,
          onTextChange: updateText,
        });
        return;
      }
      attachmentsApi.handleDropComposer(event);
    },
    [attachmentsApi.handleDropComposer, updateText, workspaceIdentity, workspacePath],
  );
  const conversationDragKind = workspaceFileDragging
    ? "workspace"
    : externalFileDragging
      ? "attachment"
      : (attachmentsApi.composerDragKind ??
        (attachmentsApi.isDraggingOverComposer ? "attachment" : null));
  const dropTargetController = useMemo<ConversationDropTargetController>(
    () => ({
      active: conversationDragKind !== null,
      kind: conversationDragKind,
      onDragOver: handleConversationDragOver,
      onDragLeave: handleConversationDragLeave,
      onDrop: handleConversationDrop,
    }),
    [
      conversationDragKind,
      handleConversationDragLeave,
      handleConversationDragOver,
      handleConversationDrop,
    ],
  );
  useLayoutEffect(
    () => onDropTargetControllerChange?.(dropTargetController),
    [dropTargetController, onDropTargetControllerChange],
  );
  const [attachmentPreviewIndex, setAttachmentPreviewIndex] = useState(0);
  const [attachmentPreviewOpen, setAttachmentPreviewOpen] = useState(false);
  const [pdfAttachmentPreview, setPdfAttachmentPreview] =
    useState<ChatMediaAttachmentPreviewTarget | null>(null);
  const [pdfAttachmentPreviewOpen, setPdfAttachmentPreviewOpen] = useState(false);
  const attachmentPreviewTitle = intl.formatMessage({
    id: "chat.attachments.preview.open",
  });
  const videoAttachmentPreviewTitle = intl.formatMessage({
    id: "chat.attachments.preview.openVideo",
  });
  const hasAttachments = attachmentsApi.hasAttachments;
  const {
    contexts: webElementContexts,
    hasContexts: hasWebElementContexts,
    removeContextByUser: removeWebElementContextByUser,
    clearContextsByUser: clearWebElementContextsByUser,
    removeSentContexts: removeSentWebElementContexts,
  } = useWebElementContexts({
    workspacePath,
    workspaceIdentity,
    // While queue withdraw is waiting for ACK the composer is disabled; at this time global add-to-chat must also be blocked
    // from writing web context, to avoid a new draft within the ACK window colliding after the authoritative delete succeeds.
    listenAddToChatEvents: listenAddToChatEvents && !disabled,
    scopeId: draftScopeId,
  });
  // An element picked in design mode (inline) is an element token in the body; for an ordinary web "Select element" it is still the element tag above the input box
  const [inlineWebElementContexts, pillWebElementContexts] = useMemo(() => {
    const inline: WebElementContextComposerAttachment[] = [];
    const pill: WebElementContextComposerAttachment[] = [];
    for (const context of webElementContexts) (context.inline ? inline : pill).push(context);
    return [inline, pill];
  }, [webElementContexts]);
  const elementMentions = useMemo(
    () =>
      inlineWebElementContexts.map((context) => ({
        id: context.id,
        label: context.accessibleName || context.text || context.tagName.toLowerCase(),
      })),
    [inlineWebElementContexts],
  );
  const elementMentionPlugin = useMemo(
    () => (
      <ElementMentionSyncPlugin
        mentions={elementMentions}
        onRemovedByUser={(ids) => ids.forEach(removeWebElementContextByUser)}
      />
    ),
    [elementMentions, removeWebElementContextByUser],
  );
  // The screenshot of a design-mode element token -> this composer's image attachment (pre-uploaded, sent with the message), but no thumbnail appears in the attachment row: the body already has the token.
  // Withdrawn when the token is overwritten / deleted / the session is switched (on switch, the old scope's is withdrawn). The element card of an ordinary web page carries no screenshot (11-05 feedback).
  const webElementScreenshotIds = useContextImageAttachments(
    inlineWebElementContexts,
    attachmentsApi,
    WEB_ELEMENT_CONTEXT_IMAGE_OPTIONS,
  );
  // A screenshot whose upload failed is shown as usual (!3450 SG-03): a failure blocks sending, and hiding it would keep the user from seeing the reason and the retry entry
  const isHiddenWebElementScreenshot = useCallback(
    (attachment: { id: string; uploadStatus?: string }) =>
      webElementScreenshotIds.has(attachment.id) && attachment.uploadStatus !== "failed",
    [webElementScreenshotIds],
  );
  // Context attached by the plugin UI via ui/update-model-context; received by sessionId, and cleared on send.
  const {
    contexts: pluginUiContexts,
    hasContexts: hasPluginUiContexts,
    removeContext: removePluginUiContext,
    clearContexts: clearPluginUiContexts,
  } = usePluginUiModelContexts({ sessionId: pluginUiSessionId, workspacePath, workspaceIdentity });
  // The image blocks in the context -> this composer's image attachments, sent with the next turn.
  usePluginUiContextImages(pluginUiContexts, attachmentsApi);
  const {
    references: pptxElementReferences,
    hasReferences: hasPptxElementReferences,
    removeReference: removePptxElementReference,
    clearReferences: clearPptxElementReferences,
  } = usePptxElementReferences({
    workspacePath,
    workspaceIdentity,
    remoteSessionId,
    listenAddToChatEvents: listenAddToChatEvents && !disabled,
    scopeId: draftScopeId,
  });
  const openPptxElementReference = useOpenPptxElementReference({
    workspacePath,
    workspaceIdentity,
    remoteSessionId,
    onOpenCodeViewer,
  });
  const {
    references: conversationSelectionReferences,
    limitReason: conversationSelectionLimitReason,
    removeReference: removeConversationSelectionReference,
    clearReferences: clearConversationSelectionReferences,
  } = useConversationSelectionReferences({
    // The session references of the edit mode belong to the edit scope, and must not share the same copy with the original draft.
    sessionId: draftScopeIdProp ?? sessionId,
    workspaceKey,
    draftScopeKey: rootDraftScopeKey,
    liveSourceRows: draftScopeIdProp ? null : snapshot?.rows,
  });
  const hasConversationSelectionReferences = conversationSelectionReferences.length > 0;

  // -- Draft per-session persistence (not lost on switching session/refresh; the mention pill is kept faithful via editorStateJson) --
  const draftScopeRef = useRef(draftScopeId);
  const editorDraftScopeTokenRef = useRef(composerDraftScopeToken);
  const draftTargetRef = useRef({
    workspacePath,
    workspaceIdentity,
    scopeId: draftScopeId,
    scopeToken: composerDraftScopeToken,
  });
  const ownerDraftRef = useRef({
    draft: composerDraft,
    workspacePath,
    workspaceIdentity,
    scopeId: draftScopeId,
  });
  const draftPersistTimerRef = useRef<number | null>(null);
  const activeSubmissionDraftTransactionRef = useRef<ComposerSubmissionDraftTransaction | null>(
    null,
  );

  const snapshotDraftOfEditor = useCallback((): {
    text: string;
    editorStateJson?: string;
  } => {
    let currentText = textRef.current;
    let editorStateJson: string | undefined;
    try {
      const inputApi = inputApiRef.current;
      const editorState = inputApi?.getEditorState();
      if (inputApi && editorState) {
        // Bug root cause: during the IME candidate phase the body is not published to React, so textRef may temporarily lag behind Lexical.
        // The lifecycle flush must read the editor's facts directly, otherwise switching task or closing the window before compositionend would lose the draft.
        currentText = inputApi.getMarkdown();
        editorStateJson = JSON.stringify(editorState.toJSON());
      }
    } catch (error) {
      logger.warn(`[v4-composer] Failed to serialize the draft editorState: ${String(error)}`);
    }
    return currentText.trim()
      ? { text: currentText, ...(editorStateJson ? { editorStateJson } : {}) }
      : { text: "" };
  }, []);

  useEffect(() => {
    // A newly created scope already includes the project identity; it must not match only the old bare __draft__ and miss the current editor.
    if (!draftScopeId.startsWith(V4_DRAFT_SCOPE_ROOT)) return;
    return registerV4ComposerDraftReader(workspaceKey, () => ({
      draft: { ...ownerDraftRef.current.draft, ...snapshotDraftOfEditor() },
      attachments: attachmentsApi.attachments,
    }));
  }, [draftScopeId, workspaceKey, snapshotDraftOfEditor, attachmentsApi.attachments]);

  const persistDraftNow = useCallback(
    (scopeId: string) => {
      if (activeSubmissionDraftTransactionRef.current?.matchesTarget(composerDraftScopeToken)) {
        return;
      }
      const content = snapshotDraftOfEditor();
      if (scopeId === draftScopeRef.current) {
        persistComposerContent(content);
        return;
      }
    },
    [composerDraftScopeToken, snapshotDraftOfEditor, persistComposerContent],
  );

  const scheduleDraftPersist = useCallback(() => {
    if (typeof window === "undefined") return;
    stageComposerContent({ text: textRef.current });
    if (draftPersistTimerRef.current !== null) {
      window.clearTimeout(draftPersistTimerRef.current);
    }
    draftPersistTimerRef.current = window.setTimeout(() => {
      draftPersistTimerRef.current = null;
      persistDraftNow(draftScopeRef.current);
    }, 350);
  }, [persistDraftNow, stageComposerContent]);

  // -- Auto focus (after a new task / switching session / mount, hand the cursor back to the input box) --
  // Trigger sources: the draftFocusVersion incremented by startDraft (covering Cmd/Ctrl+N and all "New task" entries),
  // a change of sessionId->draftScopeId (switching session/draft), and mount. All three set the focus intent; since when switching to a session that needs
  // connecting the composer is briefly disabled, the focus intent is stashed and fulfilled once when it becomes editable.
  const draftFocusVersion = useSparkSessionStore(
    (state) => state.getWorkspaceState(workspacePath, workspaceIdentity).draftFocusVersion,
  );
  useEffect(() => {
    if (!draftScopeId.startsWith(V4_DRAFT_SCOPE_ROOT)) return;
    const attachments = consumeV4ComposerDraftAttachments(workspaceKey, draftFocusVersion);
    if (attachments) attachmentsApi.restoreDraftAttachments(attachments);
  }, [draftFocusVersion, draftScopeId, workspaceKey, attachmentsApi.restoreDraftAttachments]);
  const pendingFocusRef = useRef(false);
  // Whether this focus was triggered programmatically (see flushPendingFocus), for send_input_focus to filter out non-user actions.
  const programmaticFocusRef = useRef(false);
  // The send key and Enter share the same form submit; the button onClick fires before submit,
  // which is used to distinguish send_click's send_trigger, and after reading it is immediately reset to the default shortcut.
  const sendTriggerRef = useRef<"button" | "shortcut">("shortcut");
  // A modifier-key click comes before the form submit; here only this beat's delivery reversal intent is saved, and it is zeroed after submit consumes it.
  const reversePointerDeliveryRef = useRef(false);
  const appliedExternalTextInsertRequestRef = useRef<number | null>(null);
  // The decision inputs are read through refs, to avoid pouring autoFocusEnabled/disabled/viewport into the scope effect dependencies,
  // which would trigger redundant draft re-restores (a change of disabled should not replay the draft).
  const focusOptsRef = useRef<ComposerAutoFocusOptions>({
    autoFocusEnabled,
    disabled,
    isMobileViewport: isMobileTextInputViewport,
  });
  focusOptsRef.current = {
    autoFocusEnabled,
    disabled,
    isMobileViewport: isMobileTextInputViewport,
  };
  const flushPendingFocus = useCallback(() => {
    if (!pendingFocusRef.current) return;
    if (resolveComposerAutoFocus(focusOptsRef.current) !== "focus-now") return;
    if (!inputApiRef.current) return;
    pendingFocusRef.current = false;
    // A programmatic focus and a user click on the input box trigger the same DOM focus event; after the flag is set, handleEditorFocus
    // consumes it, to avoid misreporting "switching session / refocus on mount / refocus after the context block is removed" as send_input_focus.
    const focusInput = () => {
      // Connection recovery may come later than the user opening an overlay such as Git; an old focus intent must not steal focus and trigger an outside-close of the overlay.
      if (document.activeElement?.closest('[data-slot="popover-content"], [role="dialog"]')) return;
      programmaticFocusRef.current = true;
      inputApiRef.current?.focus();
    };
    // The Lexical root may be ready a frame late, so focus is scheduled for the next frame (the same timing as the draft backfill).
    if (typeof requestAnimationFrame === "function") {
      requestAnimationFrame(focusInput);
    } else {
      focusInput();
    }
  }, []);
  const requestComposerFocus = useCallback(() => {
    if (resolveComposerAutoFocus(focusOptsRef.current) === "skip") return;
    pendingFocusRef.current = true;
    flushPendingFocus();
  }, [flushPendingFocus]);

  const handleCodeCommentRemoved = useCallback(
    (comment: Parameters<typeof removeCodeCommentPreview>[0]) => {
      removeCodeCommentPreview(comment, services?.broadcastService);
    },
    [services?.broadcastService],
  );
  const {
    contexts: codeCommentContexts,
    hasContexts: hasCodeCommentContexts,
    removeContext: removeCodeCommentContext,
    clearContexts: clearCodeCommentContexts,
    getContexts: getCodeCommentContexts,
  } = useCodeCommentContexts({
    // While queue withdraw is waiting for ACK the composer is disabled; keep the same write gate as web context.
    listenAddToChatEvents: listenAddToChatEvents && !disabled,
    onContextRemoved: handleCodeCommentRemoved,
    requestFocus: requestComposerFocus,
    scopeKey: `${workspaceKey}\0${draftScopeId}`,
  });

  // When leaving the edit scope of the composer edit mode (cancel, switch target), discard the uncommitted attachments in it;
  // committed attachments were already adopted and removed at settlement, and what remains here is only the part to be cleaned up by the unsent rule.
  const previousDraftScopeIdRef = useRef(draftScopeId);
  useEffect(() => {
    const previousScopeId = previousDraftScopeIdRef.current;
    previousDraftScopeIdRef.current = draftScopeId;
    if (previousScopeId === draftScopeId || !isComposerEditScopeId(previousScopeId)) return;
    attachmentsApi.clearAttachments(
      undefined,
      buildComposerAttachmentScopeKey(workspacePath, workspaceIdentity, previousScopeId),
    );
  }, [attachmentsApi, draftScopeId, workspaceIdentity, workspacePath]);

  const lastEditFocusRequestRef = useRef(editFocusRequest);
  useEffect(() => {
    if (lastEditFocusRequestRef.current === editFocusRequest) return;
    lastEditFocusRequestRef.current = editFocusRequest;
    // A placeholder click is explicit user intent: focus directly, not limited by the auto-focus policy, and without scrolling the timeline.
    inputApiRef.current?.focus();
  }, [editFocusRequest]);

  // The most recent edit scope whose draft has been loaded into Lexical; used only for the display timing of the edit-mode top content.
  const [appliedDraftScopeId, setAppliedDraftScopeId] = useState<string | null>(null);
  // Scope switch: first persist the old scope's draft, then restore the new scope (editorStateJson first, falling back to plain text).
  useEffect(() => {
    const previousTarget = draftTargetRef.current;
    const targetChanged =
      previousTarget.scopeId !== draftScopeId ||
      previousTarget.workspacePath !== workspacePath ||
      previousTarget.workspaceIdentity !== workspaceIdentity;
    let transferredDraft: ReturnType<typeof snapshotDraftOfEditor> | null = null;
    if (
      targetChanged &&
      !activeSubmissionDraftTransactionRef.current?.matchesTarget(previousTarget.scopeToken)
    ) {
      if (draftPersistTimerRef.current !== null) {
        window.clearTimeout(draftPersistTimerRef.current);
        draftPersistTimerRef.current = null;
      }
      const previousDraft = snapshotDraftOfEditor();
      const shouldTransferDraft =
        previousTarget.scopeId.startsWith(V4_DRAFT_SCOPE_ROOT) &&
        draftScopeId.startsWith(V4_DRAFT_SCOPE_ROOT) &&
        consumeV4ComposerDraftWorkspaceTransferRequest({
          sourceWorkspacePath: previousTarget.workspacePath,
          sourceWorkspaceIdentity: previousTarget.workspaceIdentity,
          targetWorkspacePath: workspacePath,
          targetWorkspaceIdentity: workspaceIdentity,
        });
      if (shouldTransferDraft) {
        // Project unbinding changes only the draft's cwd; the input body, the mention editor state and in-component attachments are kept.
        replaceComposerDraft({ ...ownerDraftRef.current.draft, ...previousDraft });
        transferredDraft = previousDraft;
      }
    }
    draftScopeRef.current = draftScopeId;
    draftTargetRef.current = {
      workspacePath,
      workspaceIdentity,
      scopeId: draftScopeId,
      scopeToken: composerDraftScopeToken,
    };

    const draft = transferredDraft ?? composerDraft;
    const restoreDraftInto = (api: LexicalChatInputHandle) => {
      // When the Composer was reused across sessions, restoring the body was also pushed into the same undo stack, leaving old session content.
      // Disconnect the old history before the new scope backfill; promotion keeps the token and project unbinding keeps the body, and neither ends the edit cycle.
      if (editorDraftScopeTokenRef.current !== composerDraftScopeToken && !transferredDraft) {
        api.clearHistory();
      }
      editorDraftScopeTokenRef.current = composerDraftScopeToken;
      if (!draft) {
        if (textRef.current) {
          api.clear();
          updateText("");
        }
        return;
      }
      updateText(
        restorePersistedComposerDraftIntoInput({
          draft,
          inputApi: api,
          onEditorStateError: (error) => {
            logger.warn(`[v4-composer] Failed to restore the draft editorState, falling back to plain text: ${String(error)}`);
          },
        }),
      );
    };
    let unsubscribeSettled: (() => void) | null = null;
    const applyDraft = () => {
      const api = inputApiRef.current;
      if (api) restoreDraftInto(api);
      // Show the edit-mode top content in the same frame as the draft body (see editPresentationReady); when the input box is not ready
      // there is no body to wait for, and it must also be let through, otherwise the edit-mode status bar (including "Cancel") would not appear.
      if (isComposerEditScopeId(draftScopeId)) {
        flushSync(() => setAppliedDraftScopeId(draftScopeId));
      }
      if (!api) return;
      // Bug root cause (R3A-B-07): when ACK is lost the transport rejects first, and the submitted body is restored back into the draft; then a disconnect makes
      // SessionPane unmount together with this component, and the settlement subscription in the closure disappears with it. After reconnect remount the body is backfilled from the draft,
      // and when the authoritative projection arrives nobody clears it, so the user clicking send again would duplicate ownership. Here after the backfill, the module-level ledger
      // is asked to claim the not-yet-settled submit of that scope: if settlement has arrived, clear synchronously, otherwise wait for it to arrive.
      const restoredText = draft?.text ?? "";
      const restoredRevision = contentRevisionRef.current;
      unsubscribeSettled = subscribeComposerSubmissionSettled(
        `${workspaceKey}\0${draftScopeId}`,
        (submission) => {
          // Clear only the body that "really is from that submit, and the user has not continued editing on top of it"; if the editor's re-serialization of the backfilled body
          // matches the submitted original, it is also treated as unedited.
          if (submission.text !== restoredText) return;
          if (
            contentRevisionRef.current !== restoredRevision &&
            textRef.current !== submission.text
          ) {
            return;
          }
          inputApiRef.current?.clear();
          updateText("");
          updateComposerContent({ text: "" });
        },
      );
      // After draft restore, hand the cursor back to the input box (switching session/switching draft/mount); a session that is connecting is fulfilled after it becomes editable.
      requestComposerFocus();
    };
    // The Lexical root may be ready a frame late; the draft restore is scheduled for the next frame (the same timing as the old initialValue backfill).
    if (typeof requestAnimationFrame === "function") {
      const frame = requestAnimationFrame(applyDraft);
      return () => {
        cancelAnimationFrame(frame);
        unsubscribeSettled?.();
      };
    }
    applyDraft();
    return () => unsubscribeSettled?.();
    // Dependencies converge on scope/workspace: draft restore should happen only on a scope switch or workspace switch.
  }, [
    draftScopeId,
    composerDraftScopeToken,
    persistDraftNow,
    requestComposerFocus,
    snapshotDraftOfEditor,
    updateText,
    updateComposerContent,
    workspaceIdentity,
    workspacePath,
    replaceComposerDraft,
  ]);

  useEffect(() => {
    ownerDraftRef.current = {
      draft: composerDraft,
      workspacePath,
      workspaceIdentity,
      scopeId: draftScopeId,
    };
  }, [composerDraft, draftScopeId, workspaceIdentity, workspacePath]);

  // An external prefill and a scope restore may happen in the same round. If the prefill effect ran first, the later restore would overwrite
  // the Example Prompt the user just clicked with the old draft; so the single insert request must be applied and confirmed after the scope restore.
  useEffect(() => {
    if (!externalTextInsertRequest) return;
    const applyRequest = () => {
      const nextAppliedRequestId = applyExternalTextInsertRequestToComposer({
        appliedRequestId: appliedExternalTextInsertRequestRef.current,
        inputApi: inputApiRef.current,
        request: externalTextInsertRequest,
        requestFocus: requestComposerFocus,
        scheduleDraftPersist,
        updateText,
      });
      const applied = nextAppliedRequestId === externalTextInsertRequest.requestId;
      appliedExternalTextInsertRequestRef.current = nextAppliedRequestId;
      if (applied) {
        onExternalTextInsertApplied?.(externalTextInsertRequest.requestId);
      }
      return applied;
    };
    if (applyRequest()) return;
    if (typeof requestAnimationFrame !== "function") return;
    const frame = requestAnimationFrame(applyRequest);
    return () => cancelAnimationFrame(frame);
  }, [
    externalTextInsertRequest,
    onExternalTextInsertApplied,
    requestComposerFocus,
    scheduleDraftPersist,
    updateText,
  ]);

  // New task (including a repeated Cmd/Ctrl+N already in the draft state, scope unchanged): startDraft incrementing the nonce refocuses.
  const lastFocusVersionRef = useRef(draftFocusVersion);
  useEffect(() => {
    if (lastFocusVersionRef.current === draftFocusVersion) return;
    lastFocusVersionRef.current = draftFocusVersion;
    requestComposerFocus();
  }, [draftFocusVersion, requestComposerFocus]);

  // When switching to a session that needs connecting disabled=true and the focus intent is deferred; fulfilled once when connection completes and disabled->false.
  useEffect(() => {
    flushPendingFocus();
  }, [disabled, flushPendingFocus]);

  // Persist the current draft before refresh/closing the window.
  useEffect(() => {
    if (typeof window === "undefined") return;
    const commitLifecycleContent = captureComposerContentLifecycleCommit();
    const flush = () => persistDraftNow(draftScopeRef.current);
    window.addEventListener("pagehide", flush);
    window.addEventListener("blur", flush);
    return () => {
      if (!activeSubmissionDraftTransactionRef.current?.matchesTarget(composerDraftScopeToken)) {
        commitLifecycleContent(snapshotDraftOfEditor());
      }
      window.removeEventListener("pagehide", flush);
      window.removeEventListener("blur", flush);
      if (draftPersistTimerRef.current !== null) {
        window.clearTimeout(draftPersistTimerRef.current);
        draftPersistTimerRef.current = null;
      }
      for (const cleanup of commandResolutionCleanupsRef.current) cleanup();
      commandResolutionCleanupsRef.current.clear();
    };
  }, [
    captureComposerContentLifecycleCommit,
    composerDraftScopeToken,
    persistDraftNow,
    snapshotDraftOfEditor,
  ]);

  // -- prompt history (per-workspace localStorage, up/down navigation consumed by PromptHistoryPlugin) --
  const [promptHistory, setPromptHistory] = useState<readonly string[]>(() =>
    readPromptHistoryEntries(workspacePath),
  );
  useEffect(() => {
    setPromptHistory(readPromptHistoryEntries(workspacePath));
  }, [workspacePath]);

  const mode = snapshot?.inputRouting.mode ?? "startNow";
  const modifiedEnterSubmits = shouldEnableModifiedEnterSubmit({
    inputRoutingMode: mode,
    isMobileTextInputViewport,
    isWebRemoteControl,
  });
  const canStop = Boolean(snapshot?.control.canStop);
  const modifiedEnterReversesDelivery = modifiedEnterSubmits && canStop;
  const hasText = textPresence.trimmed;
  const hasDraftToSubmit =
    hasText ||
    hasAttachments ||
    hasCodeCommentContexts ||
    hasWebElementContexts ||
    hasPptxElementReferences ||
    hasConversationSelectionReferences ||
    hasPluginUiContexts ||
    Boolean(pendingShareContext);
  const hasComposerDraftContent =
    textPresence.raw ||
    hasAttachments ||
    hasCodeCommentContexts ||
    hasWebElementContexts ||
    hasPptxElementReferences ||
    hasConversationSelectionReferences ||
    hasPluginUiContexts ||
    Boolean(pendingShareContext);
  useEffect(() => {
    onDraftStateChange?.({
      hasContent: hasComposerDraftContent,
      busy: pending,
    });
  }, [hasComposerDraftContent, onDraftStateChange, pending]);
  // choice keeps the normal send button; after submit SessionPane decides by slash semantics whether to pop up the confirm dialog.
  // In the V4 refactor guide was treated as a "not submittable" state, which made the button and Enter both stop working;
  // guide is a busy-input route already authorized by the CLI, and whether it finally steers or falls back to queue is decided by the command layer.
  const routingAllowsSend = draftMode || (snapshot !== null && mode !== "reject");
  const attachmentsReady = !attachmentsApi.hasUnreadyAttachments;
  const recoveryCommand = appSlashCommands?.find(
    (command) => command.recovery && command.value === "reload",
  );
  // A panel selection is an AppSlashCommand operation, and the draft is not a parameter; only a text submit requires a separate command.
  const recoveryAvailable = Boolean(recoveryCommand) && remoteAvailable;
  const recoveryAllowed =
    recoveryAvailable &&
    !hasAttachments &&
    !hasCodeCommentContexts &&
    !hasWebElementContexts &&
    !hasPptxElementReferences &&
    !hasConversationSelectionReferences &&
    !hasPluginUiContexts &&
    !pendingShareContext;
  const connectionPendingRef = useRef(false);
  const [connectionPending, setConnectionPending] = useState(false);
  const handleConnectionPendingChange = useCallback((pending: boolean) => {
    connectionPendingRef.current = pending;
    setConnectionPending(pending);
  }, []);
  const canReload = recoveryAllowed && reloadText && remoteAvailable;
  const canSend =
    !connectionPending &&
    !disabled &&
    !pending &&
    hasDraftToSubmit &&
    (canReload || (routingAllowsSend && attachmentsReady && submissionReady && !runtimeBlocked));
  // Old UI state machine: streaming + empty draft -> Stop; with a draft -> the send key (enqueue).
  const showStopControl = canStop && !hasDraftToSubmit;

  useEffect(() => {
    if (!canSend) setSendTooltipOpen(false);
  }, [canSend]);

  const submit: ComposerSubmit = useCallback(
    async (
      heldQueueDisposition?: "clearQueueAndSend" | "keepQueueAndSend",
      expectedHeldQueueItemIds?: readonly string[],
      existingTelemetrySeed?: ConversationPromptTelemetrySeed,
      requestedDelivery?: "startNow" | "queue" | "guide",
    ) => {
      // Connection pending enters a ref synchronously, covering the one frame after a menu click that React has not yet committed and shortcut submits.
      // Only block new input, without canceling executing or already queued messages, and without clearing the draft.
      if (connectionPendingRef.current) return;
      // On send, consistent with clicking stop: first wait for the final speech recognition result to be written into the editor, then read the draft and send.
      // A repeated send during the wait is blocked at the pendingRef check below (there is no await before pending is read afterwards).
      // When there is no voice input in progress, do not wait, and the synchronous path of a normal send is unchanged.
      const voiceSettled = settleVoiceInput("submit");
      if (voiceSettled) {
        // Fix reason: the Composer is reused across sessions, and when the session is switched during the wait, the old submit closure still holds A's send function,
        // while draftScopeRef already points to B and the editor is being restored to B's draft (runtime log: scope=B, sessionId=A).
        // Continuing could cross-send or clear the wrong draft, so the target is frozen before waiting, and when the target changes or it has unmounted, this send is aborted.
        const target = draftTargetRef.current;
        await voiceSettled;
        const current = draftTargetRef.current;
        if (
          !composerMountedRef.current ||
          current.scopeId !== target.scopeId ||
          current.scopeToken !== target.scopeToken ||
          current.workspacePath !== target.workspacePath ||
          current.workspaceIdentity !== target.workspaceIdentity
        ) {
          logger.lifecycle.info("[voice-input] submit aborted", { reason: "target-changed" });
          return;
        }
        // Fix reason: the attachments, web elements and other references in this closure, as well as remoteAvailable / runtimeBlocked, are all values from the render at click
        // time; attachments the user added during the wait would be sent with the message (prepareForSend reads the latest store), but since the old id list
        // was not handed over and cleaned up (runtime log: closureIds=0, preparedRefs=1). Hand over to the latest rendered submit to re-read;
        // at that time the attempt has ended, and settle returns undefined, so it will not wait again.
        return latestSubmitRef.current?.(
          heldQueueDisposition,
          expectedHeldQueueItemIds,
          existingTelemetrySeed,
          requestedDelivery,
        );
      }
      const submittedAt = performance.timeOrigin + performance.now();
      // During IME candidates textRef has not yet received the final onChange; the submit must share the Lexical snapshot with claim/restore.
      const submittedDraft = snapshotDraftOfEditor();
      const trimmed = submittedDraft.text.trim();
      const submittedQueueItemIds =
        snapshotRef.current?.queue.items.map((item) => item.queueItemId) ?? [];
      const hasPendingAttachments = attachmentsApi.attachments.length > 0;
      const currentCodeCommentContexts = getCodeCommentContexts();
      const hasPendingCodeCommentContexts = currentCodeCommentContexts.length > 0;
      const currentWebElementContexts = webElementContexts;
      const hasPendingWebElementContexts = currentWebElementContexts.length > 0;
      const currentPluginUiContexts = pluginUiContexts;
      const hasPendingPluginUiContexts = currentPluginUiContexts.length > 0;
      const currentPptxElementReferences = pptxElementReferences;
      const hasPendingPptxElementReferences = currentPptxElementReferences.length > 0;
      const currentConversationSelections = conversationSelectionReferences;
      const hasPendingConversationSelections = currentConversationSelections.length > 0;
      const submittedShareContext = pendingShareContext;
      // /reload is a local operation, intercepted before model config, queue and message history handling; the arguments and attachments are not sent to the model.
      if (/^\/reload(?:\s|$)/.test(trimmed)) {
        if (
          trimmed !== "/reload" ||
          !recoveryCommand ||
          !recoveryAllowed ||
          !remoteAvailable ||
          pendingRef.current
        )
          return;
        const revision = contentRevisionRef.current;
        const scope = draftScopeRef.current;
        pendingRef.current = true;
        setPending(true);
        try {
          const completed = await recoveryCommand.run();
          if (
            completed !== false &&
            scope === draftScopeRef.current &&
            revision === contentRevisionRef.current
          ) {
            inputApiRef.current?.clear();
            updateText("");
            persistDraftNow(scope);
          }
        } finally {
          pendingRef.current = false;
          setPending(false);
        }
        return;
      }
      // After the draft first send is accepted, the same composer promotes in place from __draft__ to
      // the session scope; if a mutable ref were read again at successful cleanup, it would wrongly clear the new scope, and leave the first input behind in
      // __draft__, to be restored again on the next new task. Freeze the scope actually submitted when sending starts.
      const submissionDraftTransaction = captureComposerSubmissionDraftTransaction(submittedDraft);
      const submittedScopeId = draftScopeRef.current;
      const submittedScopeKey = `${workspaceKey}\0${submittedScopeId}`;
      let cleanupRevision = contentRevisionRef.current;
      const submission = createSubmissionFromComposer?.() ?? null;
      const submittedAttachmentIds = attachmentsApi.attachments.map((item) => item.id);
      const submittedAttachmentScopeKey = attachmentsApi.scopeKey;
      if (
        (!trimmed &&
          !hasPendingAttachments &&
          !hasPendingCodeCommentContexts &&
          !hasPendingWebElementContexts &&
          !hasPendingPptxElementReferences &&
          !hasPendingConversationSelections &&
          !hasPendingPluginUiContexts &&
          !submittedShareContext) ||
        pendingRef.current ||
        targetSelectionPendingRef.current ||
        !remoteAvailable ||
        !submissionReady ||
        runtimeBlocked ||
        (createSubmissionFromComposer !== undefined && submission === null) ||
        attachmentsApi.hasUnreadyAttachments
      ) {
        return;
      }
      const sendAction = startUserAction({
        featureId: "conversation.composer.message",
        action: "send",
        trigger: sendTriggerRef.current === "button" ? "button" : "shortcut",
        workspaceKind: workspaceIdentity?.trim() ? "remote" : "local",
      });
      pendingRef.current = true;
      setPending(true);
      // Bug root cause: the draft intent saves only the user's explicit changes, and the normally inherited model lives in the frozen initialization config.
      // If only draftConfig were read when the prewarm snapshot has not yet arrived, send_btn would wrongly land on an empty model/glm.
      const telemetryConfig = telemetryDraftConfig ?? snapshotRef.current?.config ?? draftConfig;
      let telemetrySeed: ConversationPromptTelemetrySeed;
      if (existingTelemetrySeed) {
        // The queue second confirmation reuses the seed of the first click: it does not re-report send_click, nor reset the send trigger source,
        // ensuring send_click and send_result are strictly 1:1.
        telemetrySeed = existingTelemetrySeed;
        if (telemetrySeed.localTtft)
          getLocalTtftObserver()?.confirmation(telemetrySeed.localTtft, false);
      } else {
        const freshSeed: ConversationPromptTelemetrySeed = {
          sendTime: Date.now(),
          localTtft: !workspaceIdentity?.trim()
            ? getLocalTtftObserver()?.start(
                workspacePath,
                (snapshotRef.current !== null &&
                  snapshotRef.current.inputRouting.mode !== "startNow") ||
                  false,
                trimmed.startsWith("/"),
                submittedAt,
              )
            : undefined,
          extraDetail: buildV4ConversationPromptTelemetryExtraDetail({
            // Frozen together with the first-send seed, so neither queue confirmation nor switching the UI during execution can rewrite this round's ownership.
            uiMode: toTelemetryUiMode(uiStore?.getState().interfaceMode),
            askMode: telemetryConfig?.mode,
            modelName: telemetryConfig?.model,
            configProvider: telemetryConfig?.provider,
            agentProvider: provider,
            providerBaseURL: resolveProviderBaseURL(telemetryConfig?.provider, modelSelectionView),
            planIdentitySnapshot: readPlanIdentitySnapshot?.(),
          }),
        };
        const sendTrigger = sendTriggerRef.current;
        sendTriggerRef.current = "shortcut";
        // recordSendClick backfills sendClickId, and its return value must be used as the later seed,
        // otherwise at settlement the correlation key cannot be obtained, and send_result would be skipped as a background task.
        telemetrySeed =
          conversationTelemetry?.recordSendClick({
            sessionId: sessionId ?? null,
            seed: freshSeed,
            trigger: sendTrigger,
          }) ?? freshSeed;
      }
      let promptHistoryBeforeSend: readonly string[] | null = null;
      let promptHistoryAfterAppend: readonly string[] | null = null;
      let promptHistoryWasPersisted = false;
      let editorClearedOptimistically = false;
      let submittedCommandId: string | null = null;
      const claimSubmittedDraft = () => {
        if (draftPersistTimerRef.current !== null) {
          window.clearTimeout(draftPersistTimerRef.current);
          draftPersistTimerRef.current = null;
        }
        // The first-send promotion switches the scope or rebuilds the Composer before onSendText returns.
        // If an old scope effect were still allowed to persist, the new Composer would restore the already sent body as a draft.
        // Before submitting, first take and hide that draft; restore it on the failure path, to avoid masking the race with wait time.
        activeSubmissionDraftTransactionRef.current = submissionDraftTransaction.claim()
          ? submissionDraftTransaction
          : null;
      };
      const restoreSubmittedDraft = (awaitsAuthority = false) => {
        const result = submissionDraftTransaction.restore();
        const shouldRestoreEditor =
          result.applied && result.current && draftScopeRef.current === submittedScopeId;
        if (result.applied && submittedCommandId && awaitsAuthority) {
          // A transport-layer failure does not equal the CLI not admitting (as when ACK is lost). Although the body has been restored back into the draft,
          // the command still awaits an authoritative conclusion; register it in the module-level ledger, so that a composer remounted after unmount can also wrap it up.
          trackUnsettledComposerSubmission(submittedScopeKey, {
            commandId: submittedCommandId,
            text: submittedDraft.text,
          });
        }
        // After the body has been restored to the user, write suppression ends immediately; the transaction closure still waits for the late authoritative settlement.
        activeSubmissionDraftTransactionRef.current = null;
        if (editorClearedOptimistically && shouldRestoreEditor) {
          if (submittedDraft.editorStateJson) {
            inputApiRef.current?.setEditorStateJson(submittedDraft.editorStateJson);
          } else {
            inputApiRef.current?.setText(submittedDraft.text);
          }
          updateText(submittedDraft.text);
          // A programmatic restore is not a new user edit; a late authoritative result should still be able to clear this original text.
          cleanupRevision = contentRevisionRef.current;
          editorClearedOptimistically = false;
        } else if (
          !result.applied &&
          result.current &&
          draftScopeRef.current === submittedScopeId
        ) {
          // The original scope produced new body during the wait; after the claim is released, only the current A2 owner flush is added.
          persistDraftNow(submittedScopeId);
        }
      };
      const settleSubmittedContent = async () => {
        const result = submissionDraftTransaction.finalize();
        if (!result) return;
        activeSubmissionDraftTransactionRef.current = null;
        if (
          result.applied &&
          result.current &&
          draftScopeRef.current === submittedScopeId &&
          contentRevisionRef.current === cleanupRevision
        ) {
          inputApiRef.current?.clear();
          updateText("");
        }
        // The body is first settled by transaction; an attachment handoff failure or a late exception of the send Promise must not revive an already accepted body.
        // Settle by the attachment scope at submit time: during the wait the scope may already have switched away (the composer edit mode has ended).
        await attachmentsApi.adoptSentAttachments(
          submittedAttachmentIds,
          submittedAttachmentScopeKey,
        );
        attachmentsApi.clearAttachments(submittedAttachmentIds, submittedAttachmentScopeKey);
        currentCodeCommentContexts.forEach(removeCodeCommentContext);
        removeSentWebElementContexts(currentWebElementContexts.map((context) => context.id));
        currentPluginUiContexts.forEach((context) => removePluginUiContext(context.id));
        currentPptxElementReferences.forEach((reference) =>
          removePptxElementReference(reference.id),
        );
        // A sent annotation has its marker redrawn in the body as a gray "Sent" mark; references in edit mode (the edit scope) do not belong to the main timeline.
        if (sessionId && !draftScopeIdProp) {
          recordSentConversationSelections(sessionId, workspaceKey, currentConversationSelections);
        }
        currentConversationSelections.forEach((reference) =>
          removeConversationSelectionReference(reference.id),
        );
        onSubmissionSettled?.(submittedScopeId);
      };
      const subscribeToCommandResolution = (commandId: string) => {
        let active = true;
        let cleanup = () => undefined;
        submittedCommandId = commandId;
        const unsubscribe = pendingCommandRegistry.subscribeResolution(commandId, (resolution) => {
          if (!active) return;
          cleanup();
          if (
            resolution !== "accepted" &&
            resolution !== "duplicate" &&
            resolution !== "authoritative"
          ) {
            // On a direct rejected/failed the claim still holds an empty draft; restore the body first, then release the transaction.
            restoreSubmittedDraft();
            submissionDraftTransaction.release();
            activeSubmissionDraftTransactionRef.current = null;
            return;
          }
          void settleSubmittedContent().catch((error) => {
            logger.warn("[v4-composer] Failed to hand over the attachments of the accepted input", error);
          });
        });
        cleanup = () => {
          if (!active) return;
          active = false;
          unsubscribe();
          commandResolutionCleanupsRef.current.delete(cleanup);
        };
        commandResolutionCleanupsRef.current.add(cleanup);
      };
      const rollbackPromptHistory = () => {
        if (!promptHistoryWasPersisted || !promptHistoryBeforeSend || !promptHistoryAfterAppend) {
          return;
        }
        const currentPromptHistory = readPromptHistoryEntries(workspacePath);
        if (arePromptHistoryEntriesEqual(currentPromptHistory, promptHistoryAfterAppend)) {
          persistPromptHistoryEntries(workspacePath, promptHistoryBeforeSend);
          setPromptHistory(promptHistoryBeforeSend);
          return;
        }
        setPromptHistory(currentPromptHistory);
      };
      try {
        // Second gate: consume only refs whose pre-upload has completed, and do not fall back to uploading at send click.
        const readyAttachmentRefs = await attachmentsApi.prepareForSend();
        if (readyAttachmentRefs === null) {
          if (telemetrySeed.localTtft)
            getLocalTtftObserver()?.exclude(telemetrySeed.localTtft, "rejected");
          // send_click has been reported, and not settling here would leave an unpaired dangling sample, polluting the success rate denominator.
          conversationTelemetry?.settleSendResult({
            seed: telemetrySeed,
            sessionId: sessionId ?? null,
            status: "fail",
            reasonCode: "attachment_not_ready",
          });
          sendAction.fail({ failureStage: "attachment_not_ready" });
          return;
        }
        // External context does not go through protocol attachments; it is serialized in the fixed tail block order selection -> code comment -> web -> PPTX,
        // so that a historical user row can be parsed losslessly in the reverse order and hide the internal prompt blocks.
        //
        // The share handover is not serialized here: the share URL block is purely made and consumed by the renderer (nothing in CLI/shared
        // parses it), its only effect is to drive a chip that the product has already cut, at the cost of stuffing a
        // share URL into the body sent to the model. The model-side content is injected by the hidden shared_context message via
        // inputIntent.sharedContextRefs, unrelated to the body.
        const promptText = serializeComposerPromptContexts(trimmed, {
          codeComments: currentCodeCommentContexts,
          conversationSelections: [],
          webElements: currentWebElementContexts,
          pptxElements: currentPptxElementReferences,
          pluginUiContexts: currentPluginUiContexts,
        });
        const contextAttachmentCount =
          countComposerPromptContexts({
            codeComments: currentCodeCommentContexts,
            conversationSelections: currentConversationSelections,
            webElements: currentWebElementContexts,
            pptxElements: currentPptxElementReferences,
            pluginUiContexts: currentPluginUiContexts,
          }) + (submittedShareContext ? 1 : 0);
        if (trimmed) {
          promptHistoryBeforeSend = readPromptHistoryEntries(workspacePath);
          promptHistoryAfterAppend = appendPromptHistoryEntry(promptHistoryBeforeSend, trimmed);
          if (!arePromptHistoryEntriesEqual(promptHistoryBeforeSend, promptHistoryAfterAppend)) {
            // After the prewarm first send is accepted, SessionPane immediately promotes to the new session,
            // and the draft composer may unmount before the await restore; the disk write must not be hidden inside a React state updater.
            // Here the old UI's localStorage history is still used, without connecting an input_history database:
            // Write to disk synchronously before initiating the real send, and if the send fails, restore to the pre-send snapshot.
            persistPromptHistoryEntries(workspacePath, promptHistoryAfterAppend);
            promptHistoryWasPersisted = true;
            setPromptHistory(promptHistoryAfterAppend);
          }
        }
        claimSubmittedDraft();
        if (requestedDelivery === "startNow") {
          // An atomic preempt needs to wait for the old turn to exit and the new TurnStarted ACK to be committed;
          // if the editor also waited for the whole chain before clearing, the user would mistakenly think the shortcut had no effect.
          // First clear the visible body; when the command is rejected, restore as-is with the frozen editor state.
          inputApiRef.current?.clear();
          updateText("");
          cleanupRevision = contentRevisionRef.current;
          editorClearedOptimistically = true;
        }
        const sendResult = await onSendText(promptText, {
          submittedDraftText: submittedDraft.text,
          submission,
          ...(currentConversationSelections.length
            ? {
                conversationQuotes: currentConversationSelections.map(
                  ({ text, path, senderName, senderId, messageId, sentAt, comment, agent }) => ({
                    text,
                    path,
                    senderName,
                    senderId,
                    messageId,
                    sentAt,
                    comment,
                    agent,
                  }),
                ),
              }
            : {}),
          telemetrySeed,
          onCommandCreated: subscribeToCommandResolution,
          ...(requestedDelivery ? { requestedDelivery } : {}),
          ...(heldQueueDisposition ? { heldQueueDisposition } : {}),
          ...(expectedHeldQueueItemIds ? { expectedHeldQueueItemIds } : {}),
          ...(readyAttachmentRefs.length > 0 ? { attachments: readyAttachmentRefs } : {}),
          ...(contextAttachmentCount > 0 ? { contextAttachmentCount } : {}),
          ...(submittedShareContext
            ? {
                sharedContextRefs: [
                  {
                    kind: "shared_context_import" as const,
                    context_id: submittedShareContext.contextId,
                  },
                ],
              }
            : {}),
        });
        if (sendResult === "blocked") {
          if (telemetrySeed.localTtft)
            getLocalTtftObserver()?.exclude(telemetrySeed.localTtft, "rejected");
          // A product guard is a normal rejection and should not express itself via an exception path; roll back the history temporarily recorded before sending,
          // and do not clear the editor/draft/attachments, so the user can retry directly after switching mode.
          rollbackPromptHistory();
          restoreSubmittedDraft();
          conversationTelemetry?.settleSendResult({
            seed: telemetrySeed,
            sessionId: sessionId ?? null,
            status: "fail",
            reasonCode: "blocked",
          });
          sendAction.reject({ resultSource: "authority_ack", admissionResult: "rejected" });
          return;
        }
        if (sendResult === "confirmationRequired") {
          if (telemetrySeed.localTtft)
            getLocalTtftObserver()?.confirmation(telemetrySeed.localTtft, true);
          rollbackPromptHistory();
          restoreSubmittedDraft();
          const latestQueueItemIds =
            snapshotRef.current?.queue.items.map((item) => item.queueItemId) ?? [];
          // The first submit freezes the current queue; after a cross-device stale it is replaced with the latest projection, requiring the user to confirm again.
          setHeldQueueConfirmation({
            // Mark queueConfirmed: after confirmation reuse that seed to settle, and send_cost_ms includes the user's time on the dialog.
            telemetrySeed: { ...telemetrySeed, queueConfirmed: true },
            ...(requestedDelivery ? { requestedDelivery } : {}),
            queueItemIds:
              latestQueueItemIds.length > 0 ? latestQueueItemIds : submittedQueueItemIds,
          });
          sendAction.noop();
          return;
        }
        setHeldQueueConfirmation(null);
        // After send success or ACK loss, settle by the authoritative projection: clear the content captured by this submit,
        // prompt history was already written to disk synchronously before the real send, to avoid the first-send promote losing it or wrongly clearing the new scope.
        await settleSubmittedContent();
        sendAction.complete({ resultSource: "authority_ack", admissionResult: "accepted" });
      } catch (error) {
        rollbackPromptHistory();
        // A settled transaction is not restored; only a transport failure with an undetermined command result keeps the late authoritative settlement subscription.
        restoreSubmittedDraft(true);
        if (telemetrySeed.localTtft)
          getLocalTtftObserver()?.exclude(telemetrySeed.localTtft, "failed");
        // On send failure the draft stays in the input box (not cleared), and only the reason is recorded.
        logger.warn(`[v4-composer] Send failed: ${String(error)}`);
        // An ACK-side failure has already been settled by SessionPane; what gets here is an anomaly of the composer's own chain.
        conversationTelemetry?.settleSendResult({
          seed: telemetrySeed,
          sessionId: sessionId ?? null,
          status: "fail",
          reasonCode: "composer_error",
        });
        sendAction.fail({ failureStage: "composer_send" });
      } finally {
        pendingRef.current = false;
        setPending(false);
      }
    },
    [
      settleVoiceInput,
      recoveryCommand,
      recoveryAllowed,
      uiStore,
      attachmentsApi,
      captureComposerSubmissionDraftTransaction,
      conversationSelectionReferences,
      conversationTelemetry,
      draftConfig,
      draftScopeIdProp,
      createSubmissionFromComposer,
      submissionReady,
      remoteAvailable,
      runtimeBlocked,
      getCodeCommentContexts,
      telemetryDraftConfig,
      modelSelectionView,
      onSendText,
      pendingShareContext,
      persistDraftNow,
      provider,
      readPlanIdentitySnapshot,
      removeCodeCommentContext,
      removeConversationSelectionReference,
      removePptxElementReference,
      removeSentWebElementContexts,
      removePluginUiContext,
      pluginUiContexts,
      sessionId,
      snapshotDraftOfEditor,
      updateText,
      updateComposerContent,
      webElementContexts,
      pptxElementReferences,
      workspaceIdentity,
      workspaceKey,
      workspacePath,
      onSubmissionSettled,
    ],
  );
  latestSubmitRef.current = submit;

  const lastEditSubmitRequestRef = useRef(editSubmitRequest);
  useEffect(() => {
    if (lastEditSubmitRequestRef.current === editSubmitRequest) return;
    lastEditSubmitRequestRef.current = editSubmitRequest;
    // Shares the submit transaction with the send button: draft freezing, attachment gating, failure recovery and success settlement stay consistent.
    void submit();
  }, [editSubmitRequest, submit]);

  const handleUserInputClear = useCallback(() => {
    conversationTelemetry?.resetComposerInputStart();
  }, [conversationTelemetry]);

  const handleUserInputPresenceChange = useCallback(
    (presence: { raw: boolean; trimmed: boolean }) => {
      const currentPresence = textPresenceRef.current;
      if (currentPresence.raw === presence.raw && currentPresence.trimmed === presence.trimmed) {
        return;
      }
      textPresenceRef.current = presence;
      setTextPresence(presence);
    },
    [],
  );

  const handleUserInputStart = useCallback(() => {
    conversationTelemetry?.recordComposerInputStart();
    // As soon as the user modifies the input box the recording ends (the same as clicking stop), no temporary result is written anymore, and the cursor does not move when the final result is written.
    void settleVoiceInput("user-input");
  }, [conversationTelemetry, settleVoiceInput]);

  // Lexical onChange (the first character is also reliably passed back, see LexicalChatInput.TextContentPlugin).
  const handleEditorChange = useCallback(
    (value: string) => {
      updateText(value);
      scheduleDraftPersist();
    },
    [scheduleDraftPersist, updateText],
  );

  const handleEditorFocus = useCallback(() => {
    conversationTelemetry?.recordComposerFocus();
    // A programmatic focus does not count as "click on the input box"; mark it consumed once, and later manual focus is reported as usual.
    if (programmaticFocusRef.current) {
      programmaticFocusRef.current = false;
      return;
    }
    conversationTelemetry?.recordComposerFocusClick({
      sessionId: sessionId ?? null,
    });
  }, [conversationTelemetry, sessionId]);

  // Editor submit (Enter / the send key form submit share the same path). Returning false: the editor does not reset itself,
  // and after submit succeeds it is cleared via inputApiRef.clear() - on failure the draft stays in the input box.
  const handleEditorSubmit = useCallback(
    (value: string) => {
      textRef.current = value;
      const reverseDelivery = reversePointerDeliveryRef.current;
      reversePointerDeliveryRef.current = false;
      const followupMode = snapshotRef.current?.config.followupMode;
      void submit(
        undefined,
        undefined,
        undefined,
        reverseDelivery && followupMode ? resolveOppositeFollowupDelivery(followupMode) : undefined,
      );
      return false;
    },
    [submit],
  );

  const handleModifiedEditorSubmit = useCallback(
    (value: string) => {
      const followupMode = snapshotRef.current?.config.followupMode;
      textRef.current = value;
      // inputRouting may still be startNow in the early stage of a turn start, and cannot be used
      // to infer idle. The combo key always expresses a single reverse delivery; when idle the CLI naturally does startNow.
      void submit(
        undefined,
        undefined,
        undefined,
        followupMode ? resolveOppositeFollowupDelivery(followupMode) : undefined,
      );
      return false;
    },
    [submit],
  );

  const handleClearQueueSend = useCallback(() => {
    if (!heldQueueConfirmation) return;
    void submit(
      "clearQueueAndSend",
      heldQueueConfirmation.queueItemIds,
      heldQueueConfirmation.telemetrySeed,
      heldQueueConfirmation.requestedDelivery,
    );
  }, [heldQueueConfirmation, submit]);

  const handleKeepQueueSend = useCallback(() => {
    if (!heldQueueConfirmation) return;
    void submit(
      "keepQueueAndSend",
      heldQueueConfirmation.queueItemIds,
      heldQueueConfirmation.telemetrySeed,
      heldQueueConfirmation.requestedDelivery,
    );
  }, [heldQueueConfirmation, submit]);

  const handleStopClick = useCallback(() => {
    runUserAction({
      input: { featureId: "conversation.composer.message", action: "stop", trigger: "button" },
      operation: onStop,
      completed: { resultSource: "optimistic_projection" },
      failureStage: "stop_generation",
    });
  }, [onStop]);

  // The send key is type="submit" and shares handleEditorSubmit with Enter; the DOM event order guarantees click comes before
  // submit, so here only a flag is set, read and reset by submit().
  const handleSendButtonClick = useCallback(
    (event: ReactMouseEvent<HTMLButtonElement>) => {
      sendTriggerRef.current = "button";
      reversePointerDeliveryRef.current = shouldReverseFollowupDeliveryForPointer({
        enabled: modifiedEnterReversesDelivery,
        metaKey: event.metaKey,
        ctrlKey: event.ctrlKey,
        isApplePlatform: appleKeyboardPlatform,
      });
    },
    [appleKeyboardPlatform, modifiedEnterReversesDelivery],
  );

  // -- "Add to conversation" global event (workspace file tree right-click/button) -> mention insert --
  useEffect(() => {
    if (!listenAddToChatEvents || typeof window === "undefined") {
      return;
    }
    const handleWorkspaceFileAddToChat = (event: Event) => {
      if (!isWorkspaceFileAddToChatEvent(event)) {
        return;
      }
      event.preventDefault();
      appendWorkspaceFileMentionToComposer({
        inputApiRef,
        currentMarkdown: inputApiRef.current?.getMarkdown() ?? textRef.current,
        payload: event.detail,
        workspacePath,
        workspaceIdentity,
        onTextChange: updateText,
      });
    };
    window.addEventListener(WORKSPACE_FILE_ADD_TO_CHAT_EVENT, handleWorkspaceFileAddToChat);
    return () => {
      window.removeEventListener(WORKSPACE_FILE_ADD_TO_CHAT_EVENT, handleWorkspaceFileAddToChat);
    };
  }, [listenAddToChatEvents, updateText, workspaceIdentity, workspacePath]);

  // The ACK clearing the body and the message projection are not at the same moment; the submit and the pending-projection command together cover the first-send handoff window.
  // The full view floating window (single line) uses a whole-second summary while running; the tenth of a second is shown separately at the bottom of the message stream.
  const workingDurationLabel =
    layout === "inline" && canStop
      ? formatConversationWorkDuration(workingDurationMs, intl, locale)
      : null;
  // When switching back to an existing session the lease switches first and the snapshot arrives later; unknown history must not be treated as a new draft,
  // otherwise a running input box would flash the new task hint. Wait only for the current snapshot, and do not reuse the previous session's state.
  const normalPlaceholder =
    sessionId !== null && snapshot === null
      ? ""
      : workingDurationLabel
        ? intl.formatMessage({ id: "chat.history.workingFor" }, { duration: workingDurationLabel })
        : intl.formatMessage({
            id: resolveChatPlaceholderKey({
              hasHistoryMessages: (snapshot?.rows.totalCount ?? 0) > 0,
              isTaskProcessing: pending || inputPending || canStop,
              // A single-line input box cannot fit the full new-task hint, so the phone remote control's short text is used.
              compactNewTask: compactMobilePlaceholder || layout === "inline",
            }),
          });
  const sendTooltipTitle = intl.formatMessage({
    id: mode === "enqueue" ? "chat.queue.enqueue" : "chat.send",
  });
  const modifierTooltip = resolveFollowupModifierTooltip({
    enabled: modifiedEnterReversesDelivery,
    canSend,
    modifierPressed: primaryModifierPressed,
    followupMode: snapshot?.config.followupMode,
    isApplePlatform: appleKeyboardPlatform,
  });
  const resolvedSendTooltipTitle = modifierTooltip
    ? intl.formatMessage({ id: modifierTooltip.titleId })
    : sendTooltipTitle;
  const resolvedSendTooltipShortcut = modifierTooltip?.shortcut ?? sendShortcut;
  const stopTooltipTitle = intl.formatMessage({ id: "chat.stop" });
  const visibleError = error && !shouldSuppressChatErrorBanner(error) ? error : null;

  useEffect(() => {
    if (!visibleError || !conversationTelemetry || !telemetryVisible) return;
    const telemetryKey = [
      visibleError.taskId ?? sessionId ?? "",
      visibleError.code ?? "",
      visibleError.traceId ?? "",
      visibleError.message,
    ].join(":");
    if (reportedErrorKeysRef.current.has(telemetryKey)) return;
    reportedErrorKeysRef.current.add(telemetryKey);
    // An error is exposed only when it really enters render after suppression; once per same key within the same composer mount.
    conversationTelemetry.reportVisibleChatError({
      errorKey: telemetryKey,
      displayMessage: resolveChatErrorBannerDisplayMessage(visibleError, intl),
      error: visibleError,
    });
  }, [conversationTelemetry, intl, sessionId, telemetryVisible, visibleError]);

  const attachmentAction = useMemo(
    () => ({
      label: intl.formatMessage({ id: "chat.composer.attachment" }),
      menuItemTestId: TID_CHAT_ATTACHMENT_MENU_ITEM,
      onSelect: () =>
        runUserAction({
          input: {
            featureId: "conversation.composer.attachment",
            action: "add",
            trigger: "button",
          },
          operation: attachmentsApi.openAttachmentPicker,
          completed: { resultSource: "local_commit" },
          failureStage: "attachment_picker",
        }),
      testId: TID_CHAT_ATTACHMENT_BUTTON,
    }),
    [intl, attachmentsApi.openAttachmentPicker],
  );

  // -- Attachment preview grid --
  const composerAttachments = attachmentsApi.attachments;
  const orderedComposerAttachments = useMemo(() => {
    // Media groups (images/videos) come first and files after; the add order is kept within a group.
    const media: (typeof composerAttachments)[number][] = [];
    const files: (typeof composerAttachments)[number][] = [];
    for (const attachment of composerAttachments) {
      (isMediaChatComposerAttachment(attachment) ? media : files).push(attachment);
    }
    return [...media, ...files];
  }, [composerAttachments]);
  const composerMediaPreviewItems = useMemo(
    () =>
      composerAttachments.flatMap((attachment) =>
        attachment.objectUrl && isMediaChatComposerAttachment(attachment)
          ? [
              {
                alt: attachment.filename,
                filename: attachment.filename,
                mediaType: attachment.mimeType,
                src: attachment.objectUrl,
              },
            ]
          : [],
      ),
    [composerAttachments],
  );
  // A hidden element screenshot does not enter the DOM attachment row; "filename:upload state" is left on the input box root node, from which E2E judges whether the screenshot is ready
  const hiddenElementScreenshotsMarker = useMemo(
    () =>
      composerAttachments
        .filter((item) => isHiddenWebElementScreenshot(item))
        .map((item) => `${item.filename}:${item.uploadStatus ?? "ready"}`)
        .join(" "),
    [composerAttachments, isHiddenWebElementScreenshot],
  );
  const attachmentsTopContentNode = useMemo(() => {
    // The screenshots of element tokens are hidden attachments: when only they remain the whole row is not rendered, otherwise the card's gap would stretch the input box taller when a screenshot arrives late
    const hasVisibleComposerAttachments = composerAttachments.some(
      (item) => !isHiddenWebElementScreenshot(item),
    );
    if (
      !hasVisibleComposerAttachments &&
      codeCommentContexts.length === 0 &&
      pillWebElementContexts.length === 0 &&
      pptxElementReferences.length === 0 &&
      conversationSelectionReferences.length === 0 &&
      pluginUiContexts.length === 0
    ) {
      return null;
    }
    return (
      <div className="flex max-w-full flex-col items-start gap-2">
        {hasVisibleComposerAttachments ? (
          <Attachments
            variant="inline"
            className="flex max-w-full flex-wrap gap-2"
            data-composer-file-attachments-row="true"
          >
            {orderedComposerAttachments.map((attachment) => {
              const isClipboardTextAttachment = attachment.sourceKind === "clipboard-text";
              const isMediaAttachment = isMediaChatComposerAttachment(attachment);
              const isVideoAttachment = isVideoChatComposerAttachment(attachment);
              const isPdfAttachment = isPdfChatComposerAttachment(attachment);
              const mediaType = attachment.objectUrl
                ? attachment.mimeType
                : attachment.mimeType.startsWith("image/")
                  ? "application/octet-stream"
                  : attachment.mimeType;
              const canPreviewImageAttachment =
                Boolean(attachment.objectUrl) && isImageChatComposerAttachment(attachment);
              const canPreviewVideoAttachment = Boolean(attachment.objectUrl) && isVideoAttachment;
              const canPreviewPdfAttachment = Boolean(attachment.objectUrl) && isPdfAttachment;
              const fileDisplayDescriptor = resolveFileDisplayDescriptor(
                attachment.localPath ?? attachment.filename,
              );
              const uploadStatusLabel =
                attachment.uploadStatus === "uploading"
                  ? intl.formatMessage(
                      { id: "chat.attachments.upload.uploading" },
                      { progress: String(attachment.uploadProgress) },
                    )
                  : attachment.uploadStatus === "failed"
                    ? intl.formatMessage(
                        { id: "chat.attachments.upload.failed" },
                        { message: attachment.uploadError ?? "unknown" },
                      )
                    : intl.formatMessage({
                        id: `chat.attachments.upload.${attachment.uploadStatus}`,
                      });
              const showUploadStatus =
                !attachment.localZeroCopy &&
                (attachment.uploadStatus !== "ready" || attachment.showComplete);
              return (
                <Attachment
                  key={attachment.id}
                  variant={isMediaAttachment ? "grid" : "inline"}
                  data-composer-attachment-kind={
                    isVideoAttachment
                      ? "video"
                      : isMediaAttachment
                        ? "image"
                        : isPdfAttachment
                          ? "pdf"
                          : "file"
                  }
                  data-testid={testId(TID_V4_ATTACHMENT, attachment.id)}
                  data-upload-status={attachment.uploadStatus}
                  className={cn(
                    isMediaAttachment
                      ? "relative size-12 overflow-hidden rounded-lg bg-surface after:pointer-events-none after:absolute after:inset-0 after:rounded-lg after:border after:border-border after:content-['']"
                      : "h-12 w-fit max-w-full min-w-0 gap-2 rounded-lg border border-border bg-surface p-1.5 pr-6 [--attachment-bg:var(--color-surface)] hover:bg-surface-hover",
                    isHiddenWebElementScreenshot(attachment) && "hidden",
                  )}
                  data={{
                    id: attachment.id,
                    type: "file",
                    filename: attachment.filename,
                    ...(isClipboardTextAttachment
                      ? {
                          description: intl.formatMessage(
                            {
                              id: "chat.attachments.clipboardText.description",
                            },
                            {
                              lineCount: formatAttachmentLineCount(attachment, locale),
                            },
                          ),
                          displayName: intl.formatMessage({
                            id: "chat.attachments.clipboardText",
                          }),
                          sourceKind: "clipboard-text" as const,
                        }
                      : {}),
                    mediaType,
                    url: attachment.objectUrl ?? "",
                  }}
                  onRemove={() => attachmentsApi.removeAttachment(attachment.id)}
                  // Attachments support non-image formats, and PDFs go through a separate PdfViewer,
                  // other files show a type icon and file name, to avoid ordinary files such as doc being rendered as images and failing.
                  // Images and videos enter the pre-send gallery uniformly in add order,
                  // ensuring the same group of media can be navigated continuously.
                  onOpen={
                    canPreviewImageAttachment || canPreviewVideoAttachment
                      ? () => {
                          const previewIndex = composerMediaPreviewItems.findIndex(
                            (item) => item.src === attachment.objectUrl,
                          );
                          if (previewIndex < 0) return;
                          setAttachmentPreviewIndex(previewIndex);
                          setAttachmentPreviewOpen(true);
                        }
                      : canPreviewPdfAttachment
                        ? () => {
                            setPdfAttachmentPreview({
                              filename: attachment.filename,
                              mediaType: "application/pdf",
                              url: attachment.objectUrl,
                            });
                            setPdfAttachmentPreviewOpen(true);
                          }
                        : undefined
                  }
                  openLabel={
                    canPreviewVideoAttachment
                      ? videoAttachmentPreviewTitle
                      : canPreviewImageAttachment
                        ? attachmentPreviewTitle
                        : canPreviewPdfAttachment
                          ? intl.formatMessage({ id: "chat.attachments.preview.openPdf" })
                          : undefined
                  }
                >
                  <div
                    className={cn(
                      "relative shrink-0",
                      isMediaAttachment ? "size-full" : "size-9 rounded-md bg-background",
                    )}
                  >
                    <AttachmentPreview
                      className={cn(
                        isMediaAttachment ? "size-full rounded-none" : "size-9 rounded-md",
                      )}
                      fallbackIcon={
                        isClipboardTextAttachment ? (
                          <ClipboardPenLineIcon className="size-3.5 text-muted-foreground" />
                        ) : (
                          <FileDisplayIcon
                            src={fileDisplayDescriptor.fileIconSrc}
                            size={16}
                            className="size-4 shrink-0"
                          />
                        )
                      }
                    />
                    {showUploadStatus && isMediaAttachment ? (
                      <span
                        data-testid={testId(TID_V4_ATTACHMENT_UPLOAD_PROGRESS, attachment.id)}
                        role={attachment.uploadStatus === "failed" ? "alert" : "status"}
                        aria-label={uploadStatusLabel}
                        className="absolute inset-0 grid place-items-center rounded-lg bg-background/85 text-[7px] font-semibold text-foreground"
                      >
                        <svg
                          aria-hidden="true"
                          className="absolute inset-0 size-full -rotate-90 text-brand"
                          viewBox="0 0 24 24"
                        >
                          <circle
                            className="stroke-border"
                            cx="12"
                            cy="12"
                            fill="none"
                            pathLength="100"
                            r="9"
                            strokeWidth="2"
                          />
                          <circle
                            className={
                              attachment.uploadStatus === "failed"
                                ? "stroke-destructive"
                                : "stroke-current"
                            }
                            cx="12"
                            cy="12"
                            fill="none"
                            pathLength="100"
                            r="9"
                            strokeDasharray={`${attachment.uploadProgress} 100`}
                            strokeLinecap="round"
                            strokeWidth="2"
                          />
                        </svg>
                        <span className="relative">
                          {attachment.uploadStatus === "failed"
                            ? "!"
                            : `${attachment.uploadProgress}%`}
                        </span>
                      </span>
                    ) : null}
                  </div>
                  {!isMediaAttachment ? (
                    isClipboardTextAttachment ? (
                      <AttachmentInfo className="max-w-48 text-ui-base text-foreground" />
                    ) : (
                      <div className="min-w-0 max-w-40 flex-1">
                        <span
                          className="block truncate text-ui-base font-medium text-foreground"
                          title={attachment.filename}
                        >
                          {attachment.sourceKind === "topic-history"
                            ? intl.formatMessage(
                                { id: "chat.attachments.topicHistory" },
                                { count: attachment.messageCount ?? 0 },
                              )
                            : attachment.filename}
                        </span>
                        <span className="block truncate text-ui-sm font-normal text-foreground-subtle">
                          {getComposerAttachmentTypeLabel(attachment.filename, attachment.mimeType)}
                        </span>
                      </div>
                    )
                  ) : null}
                  {showUploadStatus && !isMediaAttachment ? (
                    <span
                      data-testid={testId(TID_V4_ATTACHMENT_UPLOAD_PROGRESS, attachment.id)}
                      role={attachment.uploadStatus === "failed" ? "alert" : "status"}
                      title={uploadStatusLabel}
                      className={cn(
                        "max-w-28 truncate text-ui-sm font-normal text-foreground-subtle",
                        attachment.uploadStatus === "failed" && "text-destructive",
                      )}
                    >
                      {attachment.uploadStatus === "uploading"
                        ? `${attachment.uploadProgress}%`
                        : uploadStatusLabel}
                    </span>
                  ) : null}
                  {attachment.uploadStatus === "failed" ? (
                    <button
                      type="button"
                      data-testid={testId(TID_V4_ATTACHMENT_UPLOAD_RETRY, attachment.id)}
                      aria-label={intl.formatMessage({
                        id: "chat.attachments.upload.retry",
                      })}
                      title={uploadStatusLabel}
                      className="grid size-5 shrink-0 place-items-center rounded-md text-destructive hover:bg-hover focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-input-border-focused"
                      onClick={(event) => {
                        event.preventDefault();
                        event.stopPropagation();
                        attachmentsApi.retryAttachment(attachment.id);
                      }}
                    >
                      <RotateCcwIcon className="size-3" />
                    </button>
                  ) : null}
                  <Button
                    type="button"
                    variant="ghost"
                    size="icon-xs"
                    data-composer-attachment-remove={attachment.id}
                    aria-label={intl.formatMessage({
                      id: "chat.attachments.remove",
                    })}
                    className="absolute right-0.5 top-0.5 z-20 size-3.5 rounded-full bg-primary p-0 text-primary-foreground opacity-0 transition-opacity hover:bg-primary/80 hover:text-primary-foreground group-hover:opacity-100 focus-visible:opacity-100 [@media(hover:none)]:opacity-100"
                    onPointerDown={(event) => event.stopPropagation()}
                    onClick={(event) => {
                      event.preventDefault();
                      event.stopPropagation();
                      attachmentsApi.removeAttachment(attachment.id);
                    }}
                  >
                    <XIcon className="size-2.5" />
                  </Button>
                </Attachment>
              );
            })}
          </Attachments>
        ) : null}
        {codeCommentContexts.length > 0 ||
        pillWebElementContexts.length > 0 ||
        pptxElementReferences.length > 0 ||
        conversationSelectionReferences.length > 0 ||
        pluginUiContexts.length > 0 ? (
          <div
            className="flex max-w-full flex-wrap items-center gap-2"
            data-composer-context-attachments-row="true"
          >
            <CodeCommentAttachmentChip
              comments={codeCommentContexts}
              onRemove={removeCodeCommentContext}
              onRemoveAll={clearCodeCommentContexts}
            />
            <WebElementContextAttachmentChip
              contexts={pillWebElementContexts}
              onRemove={removeWebElementContextByUser}
              onRemoveAll={clearWebElementContextsByUser}
            />
            <PluginUiModelContextChip
              contexts={pluginUiContexts}
              onRemove={removePluginUiContext}
              onRemoveAll={clearPluginUiContexts}
            />
            <PptxElementReferenceChip
              references={pptxElementReferences}
              onOpen={onOpenCodeViewer ? openPptxElementReference : undefined}
              onRemove={removePptxElementReference}
              onRemoveAll={clearPptxElementReferences}
            />
            <ConversationSelectionReferenceChip
              references={conversationSelectionReferences}
              // The body numbering corresponds to the main composer scope; the list in edit mode (the edit scope) is not numbered, to avoid misalignment with the body.
              numbered={!draftScopeIdProp}
              onRemove={(id) => {
                deleteConversationAnnotationWithUndo({
                  sessionId: draftScopeIdProp ?? sessionId,
                  workspaceKey,
                  draftScopeKey: rootDraftScopeKey,
                  id,
                  formatMessage: (messageId) => intl.formatMessage({ id: messageId }),
                });
                // Already deleted in storage; here only the over-limit hint inside the hook is cleared in sync.
                removeConversationSelectionReference(id);
              }}
              onEdit={
                // The numbering corresponds to the main timeline body; references in edit mode (the edit scope) draw no marker on the main timeline.
                selectionCommentEnabled && sessionId && !draftScopeIdProp
                  ? (id, fallback) =>
                      dispatchConversationSelectionEdit({ sessionId, workspaceKey, id, fallback })
                  : undefined
              }
              onRemoveAll={clearConversationSelectionReferences}
            />
          </div>
        ) : null}
      </div>
    );
  }, [
    attachmentPreviewTitle,
    attachmentsApi,
    clearCodeCommentContexts,
    clearConversationSelectionReferences,
    clearWebElementContextsByUser,
    clearPluginUiContexts,
    clearPptxElementReferences,
    codeCommentContexts,
    composerAttachments,
    composerMediaPreviewItems,
    orderedComposerAttachments,
    isHiddenWebElementScreenshot,
    intl,
    locale,
    removeCodeCommentContext,
    removeConversationSelectionReference,
    removeWebElementContextByUser,
    removePluginUiContext,
    removePptxElementReference,
    conversationSelectionReferences,
    pendingShareContext,
    pillWebElementContexts,
    pluginUiContexts,
    pptxElementReferences,
    onOpenCodeViewer,
    openPptxElementReference,
    draftScopeIdProp,
    rootDraftScopeKey,
    selectionCommentEnabled,
    sessionId,
    workspaceKey,
  ]);
  // Bug root cause: the draft body is loaded into Lexical a frame late (rAF), while the status bar and attachment row render immediately on the scope switch;
  // during multi-line editing the queue panel first moves up because of the status bar, and then moves up again a frame later because of the body (two position jumps, reproduced by B09g frame-by-frame sampling).
  // When entering the edit scope, wait for the body to load before showing the top content, so the height change happens only once.
  const editPresentationReady =
    !isComposerEditScopeId(draftScopeId) || appliedDraftScopeId === draftScopeId;
  const topContentNode = !editPresentationReady ? null : editBar && attachmentsTopContentNode ? (
    <div className="flex w-full max-w-full flex-col gap-2">
      {editBar}
      {attachmentsTopContentNode}
    </div>
  ) : (
    (editBar ?? attachmentsTopContentNode)
  );

  // The send/stop control cluster (aligned with the structure of the old ChatViewComposer.submitControlNode:
  // left model/thought/usage cluster + right stop or send).
  // useMemo: the composer re-renders at high frequency with the streaming snapshot, and the control cluster is rebuilt only when semantic dependencies change,
  // to avoid rebuilding the Tooltip/Select subtree on every token batch.
  const composerUsage = snapshot?.usage ?? null;
  const composerPhase = snapshot?.control.phase ?? null;
  const handleSelectModelTrace = useCallback(
    (
      nextProvider: string,
      nextModel: string,
      sourceModel: ModelSelectionSource | null,
      reasoningLevel?: string,
    ) =>
      runUserAction({
        input: {
          featureId: "conversation.composer.config",
          action: "change_model",
          trigger: "select",
        },
        operation: () =>
          reasoningLevel === undefined
            ? onSelectModel(nextProvider, nextModel, sourceModel)
            : onSelectModel(nextProvider, nextModel, sourceModel, reasoningLevel),
        completed: { resultSource: "optimistic_projection" },
        failureStage: "model_change",
      }),
    [onSelectModel],
  );
  const submitControlNode = useMemo(
    () => (
      <div className="flex min-w-0 items-center gap-1">
        {!remoteAvailable ? (
          <span
            data-testid="remote-send-unavailable"
            className="max-w-40 text-right text-ui-sm text-foreground-subtle"
          >
            {intl.formatMessage({ id: "remote.conversation.sendUnavailable" })}
          </span>
        ) : null}
        {remoteAvailable ? (
          <span className="flex min-w-0 shrink items-center gap-1 overflow-hidden empty:hidden">
            {/* Extension slot composer.status: right next to the left of the usage ring (docs/plugins/extension-host.md §6).
                Scope uses the effective session: a draft takes the prewarmed session, the same source as the plugin UI. */}
            <ComposerStatusSlot
              workspacePath={workspacePath}
              workspaceIdentity={workspaceIdentity}
              sessionId={pluginUiSessionId ?? null}
            />
            <V4ComposerModelControls
              workspacePath={workspacePath}
              workspaceIdentity={workspaceIdentity}
              modelSelectionView={modelSelectionView}
              modelSelectionState={modelSelectionState}
              modelSelectionReload={modelSelectionReload}
              modelSelectionRefresh={modelSelectionRefresh}
              sessionId={sessionId ?? null}
              phase={composerPhase}
              provider={provider}
              isWebRemoteControl={isWebRemoteControl}
              isMobileViewport={isMobileTextInputViewport}
              draftMode={draftMode}
              draftConfig={draftConfig}
              usage={composerUsage}
              disabled={disabled || runtimeBlocked}
              modelSelectionPending={modelSelectionPending}
              onConnectionPendingChange={handleConnectionPendingChange}
              modelLocked={highspeedCard !== null}
              highspeedPresented={highspeedPresented}
              highspeedEntranceAnimated={highspeedEntranceAnimated}
              highspeedSweepActive={highspeedSweepActive}
              highspeedExpiresAt={highspeedCard?.expiresAt}
              highspeedModel={highspeedCard?.model}
              activeConfigPicker={activeConfigPicker}
              onConfigPickerOpenChange={handleConfigPickerOpenChange}
              onSelectModel={handleSelectModelTrace}
              onSelectThought={onSelectThought}
              onSwitchMode={onSwitchMode}
              onRecoverCustomModelSelection={onRecoverCustomModelSelection}
              onSendCompressionCommand={onSendCompressionCommand}
              modelGuide={modelGuide}
            />
          </span>
        ) : null}
        {voiceInput.available && remoteAvailable ? (
          <VoiceInputButton
            state={voiceInput.state}
            onToggle={voiceInput.toggle}
            subscribeLevel={voiceInput.subscribeLevel}
            permissionGuide={voiceInput.permissionGuide}
            shortcut={voiceInputShortcut}
            disabled={voiceInputBlocked}
          />
        ) : null}
        {showStopControl ? (
          <ControlHintTooltip title={stopTooltipTitle} shortcut="Esc">
            <Button
              type="button"
              variant="secondary"
              size="icon-md"
              onClick={handleStopClick}
              data-testid={TID_V4_STOP}
              className="rounded-full"
              aria-label={stopTooltipTitle}
            >
              <SquareIcon className="size-4 fill-current" />
              <span className="sr-only">{stopTooltipTitle}</span>
            </Button>
          </ControlHintTooltip>
        ) : (
          <ControlHintTooltip
            title={resolvedSendTooltipTitle}
            shortcut={resolvedSendTooltipShortcut}
            open={Boolean(modifierTooltip) || sendTooltipOpen}
            onOpenChange={setSendTooltipOpen}
          >
            <Button
              type="submit"
              size="icon-md"
              disabled={!canSend}
              onClick={handleSendButtonClick}
              data-testid={TID_V4_COMPOSER_SEND}
              aria-label={resolvedSendTooltipTitle}
              className="cursor-pointer gap-1 rounded-full bg-brand text-ui-base text-foreground-inverse hover:bg-brand/80"
            >
              {pending ? <Spinner className="size-4" /> : <ArrowUpIcon className="size-4" />}
              <span className="sr-only">{resolvedSendTooltipTitle}</span>
            </Button>
          </ControlHintTooltip>
        )}
      </div>
    ),
    [
      canSend,
      activeConfigPicker,
      composerPhase,
      voiceInput.available,
      voiceInput.state,
      voiceInput.toggle,
      voiceInput.subscribeLevel,
      voiceInput.permissionGuide,
      voiceInputShortcut,
      voiceInputBlocked,
      composerUsage,
      disabled,
      modelSelectionPending,
      handleConnectionPendingChange,
      runtimeBlocked,
      draftConfig,
      draftMode,
      handleStopClick,
      handleSendButtonClick,
      handleConfigPickerOpenChange,
      highspeedCard,
      highspeedEntranceAnimated,
      highspeedPresented,
      highspeedSweepActive,
      isWebRemoteControl,
      mode,
      handleSelectModelTrace,
      modelSelectionReload,
      modelSelectionRefresh,
      modelSelectionState,
      modelSelectionView,
      onSelectThought,
      onRecoverCustomModelSelection,
      onSendCompressionCommand,
      onSwitchMode,
      modelGuide,
      pending,
      provider,
      modifierTooltip,
      resolvedSendTooltipShortcut,
      resolvedSendTooltipTitle,
      sendTooltipOpen,
      remoteAvailable,
      sendShortcut,
      sendTooltipTitle,
      sessionId,
      pluginUiSessionId,
      showStopControl,
      stopTooltipTitle,
      workspaceIdentity,
      workspacePath,
    ],
  );

  // Bottom left: mode selection + Hook / MCP + CUA entry. followupMode is synced by the app settings page to the CLI,
  // and no local switch is exposed in the composer; the background entry only consumes the same snapshot, and keeps no second copy of task state.
  // Having the memo capture the whole snapshot would make the stable send callback in the shared lexical environment hold old history too; capture only the display fields.
  const workspaceHookAdmission = snapshot?.workspaceHookAdmission;
  const workspaceMcpAdmission = snapshot?.workspaceMcpAdmission;
  const leadingActionsNode = useMemo(
    () => (
      <>
        <V4ComposerModeSwitch
          workspacePath={workspacePath}
          workspaceIdentity={workspaceIdentity}
          provider={provider}
          draftConfig={draftConfig}
          disabled={disabled || runtimeBlocked}
          activeConfigPicker={activeConfigPicker}
          onConfigPickerOpenChange={handleConfigPickerOpenChange}
          onSwitchMode={onSwitchMode}
        />
        {sessionId && workspaceHookAdmission ? (
          <WorkspaceHookPendingIndicator
            key={JSON.stringify([sessionId, workspaceHookAdmission.bundleDigest])}
            sessionId={sessionId}
            workspacePath={workspacePath}
            workspaceIdentity={workspaceIdentity}
            worktreeCwd={worktreeCwd}
            admission={workspaceHookAdmission}
          />
        ) : null}
        {sessionId && workspaceMcpAdmission ? (
          <WorkspaceMcpPendingIndicator
            key={JSON.stringify([
              workspaceIdentity,
              workspacePath,
              sessionId,
              workspaceMcpAdmission.bundleDigest,
            ])}
            sessionId={sessionId}
            workspacePath={workspacePath}
            workspaceIdentity={workspaceIdentity}
            admission={workspaceMcpAdmission}
          />
        ) : null}
        {/* Bug reason: the attachment gallery rebase once overwrote leadingActions wholesale, wrongly deleting the staging CUA persistent entry.
            The entry itself keeps handling platform, remote and settings visibility, which is not re-judged in the composer. */}
        <V4ComposerCuaEntry
          workspacePath={workspacePath}
          workspaceIdentity={workspaceIdentity}
          remoteSessionId={remoteSessionId}
          isWebRemoteControl={isWebRemoteControl}
          currentSessionBusy={canStop}
        />
      </>
    ),
    [
      activeConfigPicker,
      canStop,
      disabled,
      runtimeBlocked,
      draftConfig,
      handleConfigPickerOpenChange,
      isWebRemoteControl,
      onSwitchMode,
      provider,
      remoteSessionId,
      sessionId,
      workspaceHookAdmission,
      workspaceMcpAdmission,
      workspaceIdentity,
      workspacePath,
      worktreeCwd,
    ],
  );
  const isBlockedByInteraction = blockingRequestId !== null;

  // v4 pendingInteractions is a bottom dock blocking state; the composer must stay mounted,
  // and be hidden only visually and in the accessibility tree, to avoid losing the draft and the editor's internal state when a permission/Q&A card appears.

  return (
    // The outer bottom dock is responsible for sticky and the horizontal main column width; the composer itself organizes error hints and the input shell.
    // centered (centered draft layout, m5): narrow to max-w-2xl (the draft tier of the old
    // getChatViewComposerWidthClassName), positioned by the host's centering container.
    // When there is a contextHeader (draft state), the inner input surface wears the same card as the old ChatViewComposer:
    // rounded-2xl bg-surface shadow-xl/5; the session state falls back to the opaque page background.
    // Although the error banner is ordered before the contextHeader, it must not share the same rounded surface with the input area,
    // or it would be visually mistaken for the input card's title bar; after narrowing the surface boundary to the workspace header and the editor, desktop and phone
    // Web still share the same DOM order, while the independent hierarchy between the error hint and the input card is restored.
    <div
      data-testid={TID_V4_COMPOSER}
      data-input-routing={mode}
      aria-hidden={isBlockedByInteraction ? true : undefined}
      style={isBlockedByInteraction ? { display: "none" } : undefined}
      className={cn(
        "chat-composer-region z-20 w-full shrink-0 @container/composer",
        centered && "max-w-2xl",
      )}
    >
      {/* The same hidden file input as the old ChatViewComposer (fallback for web / platforms without a native picker). */}
      <input
        ref={attachmentsApi.attachmentInputRef}
        type="file"
        multiple
        className="hidden"
        onChange={attachmentsApi.handleAttachmentInputChange}
      />
      {visibleError ? (
        // Showing only attachment errors would miss the session-level lastError, and after a task fails the reason should also show above the input box.
        // The old ChatErrorBanner shell is reused here, receiving only the current error already normalized by SessionPane.
        // The error banner is independent of the input surface, and comes before the contextHeader shared by desktop and phone.
        <div className="mb-6 w-full shrink-0">
          <ChatErrorBanner
            error={visibleError}
            remoteKind={
              remoteKind?.kind === "workspace" ? remoteKind.remoteTarget?.kind : undefined
            }
            onReconnect={
              reconnectProject || remoteController
                ? () => {
                    const request = reconnectProject
                      ? reconnectProject(workspaceKey)
                      : remoteController?.dispatch({ type: "reconnect-workspace", workspaceKey });
                    void request?.catch((error: unknown) =>
                      logger.warn("[v4-composer] Project reconnect failed", { error }),
                    );
                  }
                : undefined
            }
            onRetry={onRetryError}
            onDismiss={onDismissError}
            onOpenModelSettings={onOpenModelSettings}
            onOpenUpgrade={onOpenModelUpgrade}
            modelConfigTarget={modelConfigTarget}
          />
        </div>
      ) : null}
      {initialization?.status === "failed" ? (
        // During initialization only execution is restricted, with no extra hint; an error and retry are shown only on failure.
        // Shares the visual spec with session errors, and an initialization failure still independently keeps the original retry callback.
        <div
          data-testid="v4-session-initialization"
          role="alert"
          className="mb-2 flex w-full flex-wrap items-center gap-2 rounded-xl border-[0.5px] border-border bg-surface backdrop-blur-md py-2 pl-3 pr-2 text-ui-base text-foreground"
        >
          <div className="flex min-w-0 flex-1 items-center gap-2">
            <InfoIcon aria-hidden="true" className="size-4 shrink-0" />
            <span className="min-w-0 truncate font-medium">
              {intl.formatMessage({ id: "chat.initialization.failed" })}
            </span>
          </div>
          {onRetryInitialization ? (
            <Button
              type="button"
              variant="secondary"
              size="sm"
              data-testid="v4-session-initialization-retry"
              onClick={onRetryInitialization}
            >
              {intl.formatMessage({ id: "chat.initialization.retry" })}
            </Button>
          ) : null}
        </div>
      ) : null}
      {/* Consistent with the banner's actual render condition, only the entry is hidden, and task state is not cleared. */}
      {!visibleError && initialization?.status !== "failed" ? (
        <ComposerStatusRow key={JSON.stringify([workspaceIdentity, workspacePath, sessionId])}>
          {statusContent}
        </ComposerStatusRow>
      ) : null}
      {/* The queue's negative bottom margin joins it to the input box; it must sit right next to the input box, to avoid covering the status capsule. */}
      {queueContent}

      <div
        data-composer-element-screenshots={hiddenElementScreenshotsMarker || undefined}
        data-highspeed-composer={highspeedCard ? "true" : undefined}
        data-highspeed-entrance={highspeedCard ? highspeedEntrance : undefined}
        className={cn(
          "chat-composer-input-surface relative w-full",
          contextHeader && "rounded-2xl bg-surface shadow-xl/5",
          highspeedCard && "highspeed-composer-surface",
          highspeedPresented && "highspeed-placeholder-presented",
        )}
      >
        {highspeedCard ? (
          <HighspeedComposerBackground
            key={highspeedCard.cardId}
            animated={highspeedEntranceAnimated}
            onModelTransitionStart={handleHighspeedModelTransitionStart}
          />
        ) : null}
        {contextHeader ? (
          // The same wrapper as the old ChatViewComposer contextHeaderContent (workspace menu + Git branch).
          <div className="relative z-10 p-1.5 flex min-w-0 flex-wrap items-center gap-0">
            <ComposerSubmissionPendingContext.Provider value={updateTargetSelectionPending}>
              {contextHeader}
            </ComposerSubmissionPendingContext.Provider>
          </div>
        ) : null}
        {conversationSelectionLimitReason ? (
          <div
            role="alert"
            className="relative z-10 mb-2 w-full rounded-lg border border-[var(--color-warning)]/30 bg-[var(--color-warning)]/10 px-3 py-2 text-ui-base text-foreground"
          >
            {intl.formatMessage({
              id: `chat.selections.limit.${conversationSelectionLimitReason}`,
            })}
          </div>
        ) : null}
        <ChatPromptEditor
          extraPlugins={elementMentionPlugin}
          workspacePath={workspacePath}
          workspaceIdentity={workspaceIdentity}
          taskId={sessionId}
          skillCatalogSessionId={skillCatalogSessionId}
          placeholder={
            remoteAvailable
              ? normalPlaceholder
              : intl.formatMessage({ id: "remote.conversation.sendUnavailable" })
          }
          disabled={disabled || (mode === "reject" && !recoveryAvailable)}
          submitting={pending}
          submitDisabled={
            pending ||
            connectionPending ||
            (!canReload &&
              (runtimeBlocked || !routingAllowsSend || !attachmentsReady || !submissionReady))
          }
          allowSubmitWhenEmpty={
            // The send button already treats code comments as sendable context, but the same state was once missed here,
            // so with empty text plus only a code comment, Enter was judged empty by the editor, and the send button had to be clicked.
            hasCodeCommentContexts ||
            hasAttachments ||
            hasWebElementContexts ||
            hasPptxElementReferences ||
            hasConversationSelectionReferences ||
            hasPluginUiContexts
          }
          enterSubmits={enterSubmits}
          onModifiedSubmit={modifiedEnterSubmits ? handleModifiedEditorSubmit : undefined}
          submitLabel={sendTooltipTitle}
          showSlashButton
          // @ is the main entry for Plugin / file / conversation / board; # session and $ / ¥ / ￥ Skills
          // are still kept for compatibility triggers by MentionPlugin, but are not shown again in the + menu.
          showMentionButton
          topContent={topContentNode}
          attachmentAction={runtimeBlocked ? undefined : attachmentAction}
          inputTestId={TID_V4_COMPOSER_INPUT}
          inputApiRef={inputApiRef}
          promptHistory={promptHistory}
          avoidIosInputFocusZoom={avoidIosInputFocusZoom}
          compactPlaceholder={compactMobilePlaceholder}
          // Bugfix reason: the command directory must come entirely from the CLI workspace slash catalog; the UI only
          // hides goal in the secondary pane by product capability, and no longer appends any built-in command or alias.
          excludedSlashCommandNames={suppressGoalCommands ? ["goal"] : undefined}
          appSlashCommands={appSlashCommands?.filter((command) =>
            command.recovery ? recoveryAvailable : !runtimeBlocked,
          )}
          enableMentionPanel
          leadingActions={leadingActionsNode}
          submitControl={submitControlNode}
          layout={layout}
          className="p-0"
          shellClassName={
            highspeedCard
              ? "relative z-10 !rounded-none !border-0 !bg-transparent !transition-none hover:!border-transparent focus-within:!border-transparent focus-within:!bg-transparent"
              : undefined
          }
          onChange={handleEditorChange}
          onUserInputClear={handleUserInputClear}
          onUserInputPresenceChange={handleUserInputPresenceChange}
          onUserInputStart={handleUserInputStart}
          onFocus={handleEditorFocus}
          onSubmit={handleEditorSubmit}
          onWhiteboardMentionSelected={attachmentsApi.handleWhiteboardMentionSelected}
          onPaste={attachmentsApi.handlePaste}
        />
        {attachmentsApi.attachmentError ? (
          <p className="flex items-start gap-2 p-3 text-ui-base text-warning">
            <InfoIcon className="mt-0.5 size-4 shrink-0" />
            <span>{attachmentsApi.attachmentError}</span>
          </p>
        ) : null}
      </div>
      <ImagePreviewDialog
        initialIndex={attachmentPreviewIndex}
        items={composerMediaPreviewItems}
        onOpenChange={setAttachmentPreviewOpen}
        open={attachmentPreviewOpen}
      />
      <ChatMediaAttachmentPreviewDialog
        attachment={pdfAttachmentPreview}
        open={pdfAttachmentPreviewOpen}
        onOpenChange={(open) => {
          setPdfAttachmentPreviewOpen(open);
          if (!open) setPdfAttachmentPreview(null);
        }}
      />
      <Dialog
        open={heldQueueConfirmation !== null}
        onOpenChange={(open) => {
          if (!open && !pendingRef.current) {
            if (heldQueueConfirmation?.telemetrySeed.localTtft)
              getLocalTtftObserver()?.exclude(
                heldQueueConfirmation.telemetrySeed.localTtft,
                "cancelled",
              );
            setHeldQueueConfirmation(null);
          }
        }}
      >
        <DialogContent
          data-testid={TID_V4_PAUSED_QUEUE_SEND_DIALOG}
          showCloseButton={false}
          className="max-w-xl gap-6 p-6 sm:p-8"
        >
          <DialogClose asChild>
            <Button
              type="button"
              variant="ghost"
              size="icon-md"
              disabled={pending}
              aria-label={intl.formatMessage({ id: "common.close" })}
              className="absolute top-4 right-4"
            >
              <XIcon className="size-5" />
            </Button>
          </DialogClose>
          <DialogHeader className="gap-3 pr-8">
            <DialogTitle className="text-xl font-semibold sm:text-2xl">
              {intl.formatMessage({ id: "chat.queue.sendConfirm.title" })}
            </DialogTitle>
            <DialogDescription className="text-ui-base sm:text-ui-lg">
              {intl.formatMessage(
                { id: "chat.queue.sendConfirm.description" },
                {
                  count: String(heldQueueConfirmation?.queueItemIds.length ?? 0),
                },
              )}
            </DialogDescription>
          </DialogHeader>
          <DialogFooter className="gap-3 sm:gap-3">
            <Button
              type="button"
              variant="destructive"
              size="lg"
              data-testid={TID_V4_COMPOSER_CLEAR_QUEUE_SEND}
              disabled={pending}
              className="min-w-32 rounded-full"
              onClick={handleClearQueueSend}
            >
              {intl.formatMessage({ id: "chat.queue.sendConfirm.clear" })}
            </Button>
            <Button
              type="button"
              size="lg"
              data-testid={TID_V4_COMPOSER_KEEP_QUEUE_SEND}
              disabled={pending}
              className="min-w-32 rounded-full"
              onClick={handleKeepQueueSend}
            >
              {pending ? <Spinner className="size-4" /> : null}
              {intl.formatMessage({ id: "chat.queue.sendConfirm.keep" })}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </div>
  );
}

export const ConversationComposer = memo(ConversationComposerImpl);
