/* oxlint-disable eslint(max-lines) -- The input shell consolidates Lexical sync, drag and drop, and toolbar slots at once, and is not split into components for now. */
// Input display shell: a pure-props component with no store/protocol dependency; the mention panel is passed through via enableMentionPanel.
import type {
  KeyboardEventHandler,
  DragEventHandler,
  FormEventHandler,
  MutableRefObject,
  ReactNode,
} from "react";
import { useCallback, useEffect, useRef, useState } from "react";
import { TID_CHAT_SEND_BUTTON } from "@spark/shared/test-ids";
import { ArrowUpIcon, Hand, XIcon } from "lucide-react";
import { ControlHintTooltip } from "@/ControlHintTooltip.js";
import { Button } from "@/components/ui/button.js";
import { Spinner } from "@/components/ui/spinner.js";
import { cn } from "@/components/lib/utils.js";
import {
  LexicalChatInput,
  type ChatComposerPasteEvent,
  type LexicalChatInputHandle,
  type UserInputPresence,
} from "@/LexicalChatInput.js";
import { useSparkIntl } from "@/i18n/IntlProvider.js";
import type { AppSlashCommand } from "@/slashCommandHelpers.js";
import {
  hasWorkspaceFileDragPayload,
  readWorkspaceFileDragPayload,
} from "@/lib/workspaceFileDrag.js";
import { appendWorkspaceFileMentionToComposer } from "@/lib/workspaceFileComposer.js";
import { usePromptEditorDragState } from "@/prompt-editor/usePromptEditorDragState.js";
import { ChatPromptActionMenu } from "@/prompt-editor/ChatPromptActionMenu.js";
import { useComposerToolbarFit } from "@/prompt-editor/useComposerToolbarFit.js";

function runAfterFrame(callback: () => void) {
  if (typeof requestAnimationFrame === "function") {
    requestAnimationFrame(callback);
    return;
  }
  callback();
}

export function ChatPromptEditor({
  workspacePath,
  workspaceIdentity,
  taskId,
  skillCatalogSessionId,
  initialValue,
  syncInitialValueOnMount = true,
  placeholder,
  disabled = false,
  disabledReason,
  submitting = false,
  submitDisabled = false,
  allowSubmitWhenEmpty = false,
  enterSubmits = true,
  submitLabel,
  cancelLabel,
  showMentionButton = false,
  showSlashButton = false,
  enableWorkspaceFileDrop = false,
  enableExternalFileDrop = false,
  isDraggingOver = false,
  dragAttachmentHint,
  topContent,
  inputLeadingContent,
  leadingActions,
  attachmentAction,
  betweenCancelAndSubmitAction,
  submitControl,
  inputTestId,
  submitTestId,
  cancelTestId,
  inputApiRef,
  onModeSwitchContainerChange,
  triggerPanelContainer,
  promptHistory,
  className,
  shellClassName,
  avoidIosInputFocusZoom = false,
  compactPlaceholder = false,
  layout = "stacked",
  onChange,
  onUserInputClear,
  onUserInputPresenceChange,
  onUserInputStart,
  onSubmit,
  onModifiedSubmit,
  onCancel,
  onFocus,
  onWhiteboardMentionSelected,
  onPaste,
  onDragOver,
  onDragLeave,
  onDrop,
  excludedSlashCommandNames,
  appSlashCommands,
  extraPlugins,
  enableMentionPanel,
}: {
  workspacePath: string;
  workspaceIdentity?: string;
  taskId: string | null;
  /** For the Composer Skill catalog only; may be the draft's prewarm Session. */
  skillCatalogSessionId?: string | null;
  initialValue?: string;
  syncInitialValueOnMount?: boolean;
  placeholder?: string;
  disabled?: boolean;
  disabledReason?: string;
  submitting?: boolean;
  submitDisabled?: boolean;
  allowSubmitWhenEmpty?: boolean;
  enterSubmits?: boolean;
  submitLabel: string;
  cancelLabel?: string;
  showMentionButton?: boolean;
  showSlashButton?: boolean;
  enableWorkspaceFileDrop?: boolean;
  enableExternalFileDrop?: boolean;
  isDraggingOver?: boolean;
  dragAttachmentHint?: string;
  topContent?: ReactNode;
  /** Leading content on the same row as the input body; Highspeed uses a compact Fast label. */
  inputLeadingContent?: ReactNode;
  leadingActions?: ReactNode;
  attachmentAction?: {
    label: string;
    onSelect: () => void;
    testId?: string;
    menuItemTestId?: string;
  };
  /** For inline editing only: a second action fixed between Cancel and the primary submit. */
  betweenCancelAndSubmitAction?: ReactNode;
  submitControl?: ReactNode;
  inputTestId?: string;
  submitTestId?: string;
  cancelTestId?: string;
  inputApiRef?: MutableRefObject<LexicalChatInputHandle | null>;
  onModeSwitchContainerChange?: (container: HTMLSpanElement | null) => void;
  triggerPanelContainer?: HTMLElement | null;
  promptHistory?: readonly string[];
  className?: string;
  shellClassName?: string;
  avoidIosInputFocusZoom?: boolean;
  compactPlaceholder?: boolean;
  /**
   * stacked: input area on top, toolbar below; inline: [+] input area [controls][send] laid out in one row, with controls showing only icons
   * (the Side Pane full-view floating window, docs/ui/side-pane-full-view.md). The two layouts share the same DOM tree,
   * so the editor does not remount when switching.
   */
  layout?: "stacked" | "inline";
  onChange?: (value: string) => void;
  onUserInputClear?: () => void;
  onUserInputPresenceChange?: (presence: UserInputPresence) => void;
  onUserInputStart?: () => void;
  // Adaptation: returning false means the business layer rejects/defers this submit, and Lexical does not reset by itself (the draft is kept).
  onSubmit: (value: string) => boolean | void;
  onModifiedSubmit?: (value: string) => boolean | void;
  onCancel?: () => void;
  onFocus?: () => void;
  onWhiteboardMentionSelected?: (boardId: string) => void | Promise<void>;
  onPaste?: (event: ChatComposerPasteEvent) => void;
  onDragOver?: DragEventHandler<HTMLDivElement>;
  onDragLeave?: DragEventHandler<HTMLDivElement>;
  onDrop?: DragEventHandler<HTMLDivElement>;
  excludedSlashCommandNames?: readonly string[];
  /** App-layer local slash commands (passed through to LexicalChatInput). */
  appSlashCommands?: readonly AppSlashCommand[];
  /** The mention panel switch (passed through to LexicalChatInput). */
  enableMentionPanel?: boolean;
  /** Extra Lexical plugins mounted into the editor (passed through to LexicalChatInput). */
  extraPlugins?: ReactNode;
}) {
  const { intl } = useSparkIntl();
  const isInline = layout === "inline";
  const toolbarRef = useComposerToolbarFit({ iconOnly: isInline });
  const internalInputApiRef = useRef<LexicalChatInputHandle | null>(null);
  const resolvedInputApiRef = inputApiRef ?? internalInputApiRef;
  const [internalTriggerPanelContainer, setInternalTriggerPanelContainer] =
    useState<HTMLDivElement | null>(null);
  const resolvedTriggerPanelContainer = triggerPanelContainer ?? internalTriggerPanelContainer;
  const latestTextRef = useRef(initialValue ?? "");
  const hasSyncedInitialValueRef = useRef(false);
  const {
    externalFileDragging,
    internalDragging,
    setExternalFileDragging,
    setInternalDragging,
    setWorkspaceFileDragging,
    workspaceFileDragging,
  } = usePromptEditorDragState({
    enableExternalFileDrop,
    enableWorkspaceFileDrop,
  });
  const actionMenuTitle = intl.formatMessage({
    id: "chat.composer.actionMenu",
  });
  const workspaceFileDragHint = intl.formatMessage({
    id: "chat.composer.workspaceFileDragHint",
  });
  const hasActionMenu = Boolean(attachmentAction) || showMentionButton || showSlashButton;

  useEffect(() => {
    if (!syncInitialValueOnMount) {
      return;
    }
    if (initialValue === undefined) {
      return;
    }
    if (hasSyncedInitialValueRef.current) {
      return;
    }
    hasSyncedInitialValueRef.current = true;

    latestTextRef.current = initialValue;
    runAfterFrame(() => {
      // When a task draft is restored the outer input state has already updated, but Lexical's internal text does not follow props automatically.
      // Ordinary typing also updates the input prop, so the current editor text must be compared first, to avoid programmatically rewriting the editor on every character.
      if (resolvedInputApiRef.current?.getMarkdown() === initialValue) {
        return;
      }
      resolvedInputApiRef.current?.setText(initialValue);
    });
  }, [initialValue, resolvedInputApiRef, syncInitialValueOnMount]);

  const handleTextChange = useCallback(
    (value: string) => {
      latestTextRef.current = value;
      onChange?.(value);
    },
    [onChange],
  );

  const handleSubmit: FormEventHandler<HTMLFormElement> = useCallback(
    (event) => {
      event.preventDefault();
      onSubmit(resolvedInputApiRef.current?.getMarkdown() ?? latestTextRef.current);
    },
    [onSubmit, resolvedInputApiRef],
  );

  const handleKeyDown: KeyboardEventHandler<HTMLFormElement> = useCallback(
    (event) => {
      if (event.key !== "Escape" || !onCancel || submitting) {
        return;
      }

      // When a Dialog is mounted through a React Portal, the Esc event that closes the dialog still bubbles up along the component tree
      // to the inline-edit form; the dialog has already consumed this interaction, and must not cancel the message edit along with it.
      if (
        event.defaultPrevented ||
        (event.target instanceof Element && event.target.closest('[role="dialog"]'))
      ) {
        return;
      }

      // Interaction note: a user message edit is a temporary edit state, and Esc should be equivalent to clicking Cancel, so keyboard flows can exit quickly.
      event.preventDefault();
      onCancel();
    },
    [onCancel, submitting],
  );

  const handleEditorSubmit = useCallback(
    // Adaptation: pass through the business layer's return value (false = do not reset the editor, keep the draft),
    // and swallowing the return value would make the Enter path always clear.
    (value: string) => onSubmit(value),
    [onSubmit],
  );

  const handleDragOver: DragEventHandler<HTMLDivElement> = useCallback(
    (event) => {
      const hasWorkspaceFilePayload =
        enableWorkspaceFileDrop && hasWorkspaceFileDragPayload(event.dataTransfer);
      if (hasWorkspaceFilePayload) {
        // During dragover the browser usually exposes only dataTransfer.types, and does not guarantee getData content can be read.
        // It used to judge by the full payload, so dropping into the edit input worked but the hover state did not light up.
        event.preventDefault();
        event.dataTransfer.dropEffect = "copy";
        setWorkspaceFileDragging(true);
        setInternalDragging(true);
        return;
      }
      if (enableExternalFileDrop && Array.from(event.dataTransfer.types).includes("Files")) {
        setExternalFileDragging(true);
      }

      onDragOver?.(event);
    },
    [enableExternalFileDrop, enableWorkspaceFileDrop, onDragOver],
  );

  const handleDragLeave: DragEventHandler<HTMLDivElement> = useCallback(
    (event) => {
      const nextTarget = event.relatedTarget;
      if (nextTarget instanceof Node && event.currentTarget.contains(nextTarget)) {
        return;
      }

      setInternalDragging(false);
      onDragLeave?.(event);
    },
    [onDragLeave],
  );

  const handleDrop: DragEventHandler<HTMLDivElement> = useCallback(
    (event) => {
      const workspaceFilePayload = enableWorkspaceFileDrop
        ? readWorkspaceFileDragPayload(event.dataTransfer)
        : null;
      if (workspaceFilePayload) {
        // A file tree drag is not a system file and must not take the attachment branch;
        // here it is uniformly converted into a mention consistent with @ files, to avoid contenteditable inserting plain text.
        event.preventDefault();
        // The user message editor is nested inside the ChatView drop target; after consuming, bubbling must be stopped,
        // otherwise the same mention would be received again by the main input box at the bottom.
        event.stopPropagation();
        setInternalDragging(false);
        setWorkspaceFileDragging(false);
        const currentMarkdown = resolvedInputApiRef.current?.getMarkdown() ?? latestTextRef.current;
        appendWorkspaceFileMentionToComposer({
          inputApiRef: resolvedInputApiRef,
          currentMarkdown,
          payload: workspaceFilePayload,
          workspacePath,
          workspaceIdentity,
          onTextChange: handleTextChange,
        });
        return;
      }

      setInternalDragging(false);
      setWorkspaceFileDragging(false);
      setExternalFileDragging(false);
      onDrop?.(event);
    },
    [
      enableWorkspaceFileDrop,
      handleTextChange,
      onDrop,
      resolvedInputApiRef,
      workspaceIdentity,
      workspacePath,
    ],
  );

  // When a file tree is dragged into the edit box it goes through mention insertion, not attachment upload.
  // Here the workspace file copy is used separately, and the droppable state lights up from the drag start event, so feedback does not require hovering over the input box.
  const isWorkspaceFileDropActive = workspaceFileDragging || internalDragging;
  const isExternalFileDropActive = externalFileDragging || isDraggingOver;
  const draggingOverlayHint = isWorkspaceFileDropActive
    ? workspaceFileDragHint
    : isExternalFileDropActive
      ? dragAttachmentHint
      : undefined;

  const editorNode = (
    // In single-row mode the input area takes at least half the width, with top and bottom spacing aligned to the h-7 controls; in the two-row layout contents does not change the original layout.
    <div className={isInline ? "min-w-1/2 flex-1 py-1 [&_[contenteditable]]:min-h-5" : "contents"}>
      <LexicalChatInput
        extraPlugins={extraPlugins}
        placeholder={placeholder}
        disabled={disabled}
        submitDisabled={submitDisabled}
        allowSubmitWhenEmpty={allowSubmitWhenEmpty}
        enterSubmits={enterSubmits}
        onSubmit={handleEditorSubmit}
        onModifiedSubmit={onModifiedSubmit}
        onChange={handleTextChange}
        onUserInputClear={onUserInputClear}
        onUserInputPresenceChange={onUserInputPresenceChange}
        onUserInputStart={onUserInputStart}
        onFocus={onFocus}
        triggerPanelContainer={resolvedTriggerPanelContainer}
        workspacePath={workspacePath}
        workspaceIdentity={workspaceIdentity}
        taskId={taskId}
        skillCatalogSessionId={skillCatalogSessionId}
        inputTestId={inputTestId}
        editorApiRef={resolvedInputApiRef}
        promptHistory={promptHistory}
        avoidIosInputFocusZoom={avoidIosInputFocusZoom}
        compactPlaceholder={compactPlaceholder}
        onWhiteboardMentionSelected={onWhiteboardMentionSelected}
        onPaste={onPaste}
        excludedSlashCommandNames={excludedSlashCommandNames}
        appSlashCommands={appSlashCommands}
        enableMentionPanel={enableMentionPanel}
      />
    </div>
  );
  const actionMenuNode = hasActionMenu ? (
    <span data-composer-action-menu className="flex shrink-0 items-center">
      <ChatPromptActionMenu
        actionMenuTitle={actionMenuTitle}
        excludedSlashCommandNames={excludedSlashCommandNames}
        attachmentAction={attachmentAction}
        disabled={disabled}
        disabledReason={disabledReason}
        inputApiRef={resolvedInputApiRef}
        workspacePath={workspacePath}
        workspaceIdentity={workspaceIdentity}
        sessionId={taskId}
        container={resolvedTriggerPanelContainer}
        showPlugins={enableMentionPanel !== false}
      />
    </span>
  ) : null;

  return (
    <form onSubmit={handleSubmit} onKeyDown={handleKeyDown} className={cn("relative", className)}>
      {triggerPanelContainer ? null : (
        <div
          ref={setInternalTriggerPanelContainer}
          className="absolute inset-x-0 bottom-full z-20"
        />
      )}
      <div
        data-composer-layout={layout}
        onDragOver={handleDragOver}
        onDragLeave={handleDragLeave}
        onDrop={handleDrop}
        className={cn(
          "relative flex flex-col gap-3 overflow-hidden rounded-2xl border-[0.5px] border-input-border bg-input p-3 shadow-(--shadow-composer-soft) transition-colors hover:border-input-border-hover focus-within:!border-input-border-focused focus-within:bg-input-focused",
          isInline && "flex-row flex-wrap items-end gap-2 p-2",
          (isWorkspaceFileDropActive || isExternalFileDropActive) &&
            "border-brand bg-input-focused ring-1 ring-brand/30",
          shellClassName,
        )}
      >
        {draggingOverlayHint ? (
          <div className="pointer-events-none absolute inset-0 z-10 flex items-center justify-center rounded-2xl bg-accent/55 backdrop-blur-sm">
            <div className="flex items-center gap-2 rounded-full border border-border bg-accent px-4 py-2 text-ui-base text-foreground shadow-sm">
              <Hand className="size-4 text-foreground" />
              <span>{draggingOverlayHint}</span>
            </div>
          </div>
        ) : null}

        {topContent ? (
          // In the single-row layout, attachments and other content take a whole row above the input row by themselves.
          <div className={isInline ? "basis-full" : "contents"}>{topContent}</div>
        ) : null}
        {/* The single-line layout puts the "+" on the left of the input area; only the menu button is remounted in its new position, and the editor position does not change. */}
        {isInline ? actionMenuNode : null}
        {inputLeadingContent ? (
          <div className={cn("flex min-w-0 items-start gap-2", isInline && "flex-1")}>
            <div className="shrink-0">{inputLeadingContent}</div>
            <div className="min-w-0 flex-1">{editorNode}</div>
          </div>
        ) : (
          editorNode
        )}
        <div
          ref={toolbarRef}
          className={cn("group/toolbar flex items-end gap-3", isInline && "shrink-0 gap-1.5")}
        >
          <div className="flex min-w-0 flex-1 items-center" data-composer-leading-actions>
            <div className="flex shrink-0 items-center gap-1" data-composer-leading-content>
              {isInline ? null : actionMenuNode}
              {/* Bugfix: the permission/mode selection used to be rendered as leadingActions before the action menu, making the permanent order opposite to the product spec. */}
              {leadingActions}
              {onModeSwitchContainerChange ? (
                <span ref={onModeSwitchContainerChange} className="flex shrink-0 items-center" />
              ) : null}
            </div>
          </div>
          <div
            className="ml-auto flex shrink-0 items-center justify-end gap-1.5"
            data-composer-trailing-actions
          >
            {onCancel && cancelLabel ? (
              <ControlHintTooltip title={cancelLabel} shortcut="Esc">
                <Button
                  type="button"
                  variant="ghost"
                  size="icon-lg"
                  onClick={onCancel}
                  disabled={submitting}
                  data-testid={cancelTestId}
                  aria-label={cancelLabel}
                >
                  <XIcon className="size-4" />
                  <span className="sr-only">{cancelLabel}</span>
                </Button>
              </ControlHintTooltip>
            ) : null}
            {betweenCancelAndSubmitAction}
            {submitControl ?? (
              <ControlHintTooltip title={submitLabel} shortcut={enterSubmits ? "Enter" : undefined}>
                <Button
                  type="submit"
                  size="icon-md"
                  disabled={submitDisabled}
                  data-testid={submitTestId ?? TID_CHAT_SEND_BUTTON}
                  aria-label={submitLabel}
                  className="gap-1 rounded-full bg-brand text-ui-base text-foreground-inverse hover:bg-brand/80"
                >
                  {submitting ? <Spinner className="size-4" /> : <ArrowUpIcon className="size-4" />}
                  <span className="sr-only">{submitLabel}</span>
                </Button>
              </ControlHintTooltip>
            )}
          </div>
        </div>
      </div>
    </form>
  );
}
