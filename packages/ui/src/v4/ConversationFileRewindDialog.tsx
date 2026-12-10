import type { ReactNode } from "react";
import { useEffect, useMemo, useState } from "react";
import { LoaderCircle, Undo2Icon } from "lucide-react";
import {
  TID_V4_EDIT_WORKSPACE_CONFLICT_CONVERSATION_ONLY,
  TID_V4_EDIT_WORKSPACE_CONFLICT_DIALOG,
  TID_V4_FILE_REWIND_CONFIRM_LOCKED,
} from "@spark/shared/test-ids";
import type {
  V4ConversationFileRewindCheckpoint,
  V4ConversationFileRewindPreviewResult,
} from "@spark/shared/zcode-protocol-v4";
import { Button } from "@/components/ui/button.js";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog.js";
import { ControlHintTooltip } from "@/ControlHintTooltip.js";
import { useSparkIntl } from "@/i18n/IntlProvider.js";

type FileRewindPreviewFile =
  | V4ConversationFileRewindPreviewResult["safeFiles"][number]
  | V4ConversationFileRewindPreviewResult["unsafeFiles"][number]
  | V4ConversationFileRewindPreviewResult["ignoredFiles"][number];

interface ConversationFileRewindDialogProps {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  preview: V4ConversationFileRewindPreviewResult | null;
  previewLoading: boolean;
  applying: boolean;
  error: string | null;
  onApply: () => void;
  /** v120: restore the workspace to just after one step of the turn (undo only the later actions). */
  onApplyAfterCheckpoint?: (checkpointId: string, rollbackConversation?: boolean) => void;
  /** File undo is locked by the session: the "Undo files" button is disabled and a hover hint gives the reason. */
  applyLocked?: boolean;
  variant?: "fileRewind" | "editConflict";
  onConversationOnly?: () => void;
}

function formatReason(reason: string, intl: ReturnType<typeof useSparkIntl>["intl"]) {
  const fallbackReasonKey = "chat.changeSummary.rewindDialog.reason.unsupportedCheckpoint";
  const keyByReason: Record<string, string> = {
    bash_ignored: "chat.changeSummary.rewindDialog.reason.bashIgnored",
    checkpoint_missing: "chat.changeSummary.rewindDialog.reason.checkpointMissing",
    checkpoint_unreadable: "chat.changeSummary.rewindDialog.reason.checkpointUnreadable",
    external_modified: "chat.changeSummary.rewindDialog.reason.externalModified",
    file_read_failed: "chat.changeSummary.rewindDialog.reason.fileReadFailed",
    unsupported_checkpoint: fallbackReasonKey,
  };
  return intl.formatMessage({ id: keyByReason[reason] ?? fallbackReasonKey });
}

function PreviewFileList({
  files,
  type,
}: {
  files: readonly FileRewindPreviewFile[];
  type: "safe" | "unsafe" | "ignored";
}) {
  const { intl } = useSparkIntl();
  if (files.length === 0) return null;
  return (
    <div className="grid gap-1">
      {files.map((file) => (
        <div
          key={`${type}:${file.path}`}
          className="flex items-center justify-between gap-3 rounded-md border border-border bg-input/30 px-2 py-1.5"
        >
          <span className="min-w-0 truncate font-mono text-ui-xs text-foreground">{file.path}</span>
          <span className="shrink-0 text-ui-xs text-foreground-subtle">
            {"reason" in file
              ? formatReason(file.reason, intl)
              : intl.formatMessage(
                  { id: "chat.changeSummary.rewindDialog.operationCount" },
                  { count: String(file.operationCount) },
                )}
          </span>
        </div>
      ))}
    </div>
  );
}

/** v120: one restorable step = one assistant message; parallel tool calls of the same step stay together. */
type RewindStep = { anchorCheckpointId: string; fileCount: number; messageId: string; toolNames: string[] };

function groupCheckpointsIntoSteps(
  checkpoints: readonly V4ConversationFileRewindCheckpoint[],
): RewindStep[] {
  const steps: RewindStep[] = [];
  for (const checkpoint of checkpoints) {
    const last = steps[steps.length - 1];
    if (last && last.messageId === checkpoint.messageId) {
      last.anchorCheckpointId = checkpoint.checkpointId;
      last.fileCount += checkpoint.fileCount;
      if (!last.toolNames.includes(checkpoint.toolName)) last.toolNames.push(checkpoint.toolName);
    } else {
      steps.push({
        anchorCheckpointId: checkpoint.checkpointId,
        fileCount: checkpoint.fileCount,
        messageId: checkpoint.messageId,
        toolNames: [checkpoint.toolName],
      });
    }
  }
  return steps;
}

export function ConversationFileRewindDialog({
  open,
  onOpenChange,
  preview,
  previewLoading,
  applying,
  error,
  onApply,
  onApplyAfterCheckpoint,
  applyLocked = false,
  variant = "fileRewind",
  onConversationOnly,
}: ConversationFileRewindDialogProps) {
  const { intl } = useSparkIntl();
  const safeCount = preview?.safeFiles.length ?? 0;
  const unsafeCount = preview?.unsafeFiles.length ?? 0;
  const ignoredCount = preview?.ignoredFiles.length ?? 0;
  // v120: per-step restore. The last step has nothing after it, so it gets no button.
  const [confirmStep, setConfirmStep] = useState<number | null>(null);
  useEffect(() => {
    if (!open) setConfirmStep(null);
  }, [open]);
  const steps = useMemo(() => groupCheckpointsIntoSteps(preview?.checkpoints ?? []), [preview]);
  const showSteps = variant === "fileRewind" && steps.length >= 2 && Boolean(onApplyAfterCheckpoint);

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent
        className="max-w-lg"
        data-testid={variant === "editConflict" ? TID_V4_EDIT_WORKSPACE_CONFLICT_DIALOG : undefined}
      >
        <DialogHeader>
          <DialogTitle>
            {intl.formatMessage({
              id:
                variant === "editConflict"
                  ? "chat.edit.workspaceConflict.title"
                  : "chat.changeSummary.rewindDialog.title",
            })}
          </DialogTitle>
          <DialogDescription>
            {intl.formatMessage({
              id:
                variant === "editConflict"
                  ? "chat.edit.workspaceConflict.description"
                  : "chat.changeSummary.rewindDialog.description",
            })}
          </DialogDescription>
        </DialogHeader>
        <div className="grid max-h-[50vh] gap-3 overflow-y-auto pr-1">
          {previewLoading ? (
            <div className="flex items-center gap-2 text-ui-base text-foreground-subtle">
              <LoaderCircle className="size-3.5 animate-spin" />
              {intl.formatMessage({ id: "chat.changeSummary.rewindDialog.loading" })}
            </div>
          ) : preview ? (
            <>
              {variant === "fileRewind" ? (
                <section className="grid gap-1">
                  <h3 className="text-ui-base font-medium">
                    {intl.formatMessage(
                      { id: "chat.changeSummary.rewindDialog.safeTitle" },
                      { count: String(safeCount) },
                    )}
                  </h3>
                  <PreviewFileList files={preview.safeFiles} type="safe" />
                </section>
              ) : null}
              <section className="grid gap-1">
                <h3 className="text-ui-base font-medium">
                  {intl.formatMessage(
                    { id: "chat.changeSummary.rewindDialog.unsafeTitle" },
                    { count: String(unsafeCount) },
                  )}
                </h3>
                <PreviewFileList files={preview.unsafeFiles} type="unsafe" />
              </section>
              {ignoredCount > 0 ? (
                <section className="grid gap-1">
                  <h3 className="text-ui-base font-medium">
                    {intl.formatMessage(
                      { id: "chat.changeSummary.rewindDialog.ignoredTitle" },
                      { count: String(ignoredCount) },
                    )}
                  </h3>
                  <PreviewFileList files={preview.ignoredFiles} type="ignored" />
                </section>
              ) : null}
              {showSteps ? (
                <section className="grid gap-1" data-testid="spark-rewind-steps">
                  <h3 className="text-ui-base font-medium">Undo only the actions after one step</h3>
                  {confirmStep === null ? (
                    steps.slice(0, -1).map((step, index) => (
                      <div
                        key={step.anchorCheckpointId}
                        className="flex items-center justify-between gap-3 rounded-md border border-border bg-input/30 px-2 py-1.5"
                      >
                        <span className="min-w-0 truncate text-ui-xs text-foreground">
                          Step {index + 1} · {step.toolNames.join(", ")} · {step.fileCount}{" "}
                          {step.fileCount === 1 ? "file" : "files"}
                        </span>
                        <Button
                          type="button"
                          variant="ghost"
                          size="sm"
                          disabled={applying || applyLocked}
                          onClick={() => setConfirmStep(index)}
                        >
                          Undo after this step
                        </Button>
                      </div>
                    ))
                  ) : (
                    <div className="grid gap-2 rounded-md border border-border bg-input/30 px-2 py-1.5">
                      <p className="text-ui-xs text-foreground">
                        Undo every file action after step {confirmStep + 1}? Choose what to roll back.
                        Both choices restore the files those later actions wrote, and nothing is deleted
                        (replaced files go to the trash first). Restoring the chat too rolls the
                        conversation back to that step so the chat matches the files.
                      </p>
                      <div className="flex justify-end gap-2">
                        <Button
                          type="button"
                          variant="ghost"
                          size="sm"
                          disabled={applying}
                          onClick={() => setConfirmStep(null)}
                        >
                          Back
                        </Button>
                        <Button
                          type="button"
                          variant="secondary"
                          size="sm"
                          disabled={applying || applyLocked}
                          data-testid="spark-rewind-after-step-confirm"
                          onClick={() =>
                            onApplyAfterCheckpoint?.(steps[confirmStep]!.anchorCheckpointId, false)
                          }
                        >
                          {applying ? <LoaderCircle className="animate-spin" /> : <Undo2Icon />}
                          Restore files only
                        </Button>
                        <Button
                          type="button"
                          variant="destructive"
                          size="sm"
                          disabled={applying || applyLocked}
                          data-testid="spark-rewind-after-step-confirm-with-chat"
                          onClick={() =>
                            onApplyAfterCheckpoint?.(steps[confirmStep]!.anchorCheckpointId, true)
                          }
                        >
                          {applying ? <LoaderCircle className="animate-spin" /> : <Undo2Icon />}
                          Restore files and chat
                        </Button>
                      </div>
                    </div>
                  )}
                </section>
              ) : null}
            </>
          ) : (
            <p className="text-ui-base text-foreground-subtle">
              {intl.formatMessage({ id: "chat.changeSummary.rewindDialog.noPreview" })}
            </p>
          )}
          {error ? <p className="text-ui-base text-danger">{error}</p> : null}
          {variant === "fileRewind" && preview && !preview.canApply ? (
            <p className="text-ui-base text-foreground-subtle">
              {intl.formatMessage({ id: "chat.changeSummary.rewindDialog.cannotApply" })}
            </p>
          ) : null}
        </div>
        <DialogFooter>
          {variant === "editConflict" ? (
            <>
              <Button
                type="button"
                variant="ghost"
                disabled={applying}
                onClick={() => onOpenChange(false)}
              >
                {intl.formatMessage({ id: "common.cancel" })}
              </Button>
              <Button
                type="button"
                disabled={applying || previewLoading}
                data-testid={TID_V4_EDIT_WORKSPACE_CONFLICT_CONVERSATION_ONLY}
                onClick={onConversationOnly}
              >
                {applying ? <LoaderCircle className="animate-spin" /> : null}
                {intl.formatMessage({ id: "chat.edit.workspaceConflict.conversationOnly" })}
              </Button>
            </>
          ) : (
            <FileRewindLockedHint
              // When some files cannot be safely undone, undo is still impossible after unlocking, so no lock reason is shown.
              locked={applyLocked && preview?.canApply === true}
              triggerTestId={TID_V4_FILE_REWIND_CONFIRM_LOCKED}
            >
              <Button
                type="button"
                variant="destructive"
                // Bug cause: when the session is locked after the dialog opens, the pane removes the apply callback, but the button is still clickable per the preview
                // result, and clicking does nothing silently. Disable it synchronously while locked, and recover automatically when the lock is released.
                disabled={!preview?.canApply || applying || previewLoading || applyLocked}
                onClick={onApply}
              >
                {applying ? <LoaderCircle className="animate-spin" /> : <Undo2Icon />}
                {intl.formatMessage({ id: "chat.changeSummary.rewindDialog.confirm" })}
              </Button>
            </FileRewindLockedHint>
          )}
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

/**
 * Hover hint when file undo is disabled by the session lock; the file summary card and the undo dialog share the same fixed copy.
 * A disabled Button has pointer-events-none and cannot receive hover, so the outer span takes it; rendered as is when not locked.
 */
export function FileRewindLockedHint({
  locked,
  triggerTestId,
  children,
}: {
  locked: boolean;
  triggerTestId: string;
  children: ReactNode;
}) {
  const { intl } = useSparkIntl();
  if (!locked) return <>{children}</>;
  return (
    <ControlHintTooltip title={intl.formatMessage({ id: "chat.changeSummary.rewindLocked" })}>
      <span
        className="inline-flex"
        data-disabled-tooltip-trigger="true"
        data-testid={triggerTestId}
      >
        {children}
      </span>
    </ControlHintTooltip>
  );
}
