import { useCallback, useEffect, useRef, useState } from "react";
import { CodeBlock, CodeBlockHeader } from "@/components/ai-elements/code-block.js";
import { useSparkStoreWithDefault } from "@/store/StoreProvider.js";
import { DEFAULT_CODE_PREVIEW_SETTINGS } from "@/lib/codePreviewSettings.js";
import { resolveTheme, type Theme } from "@/useTheme.js";
import { Checkbox } from "@/components/ui/checkbox.js";
import { XIcon, TriangleAlertIcon, FolderIcon, SquareTerminalIcon, GlobeIcon } from "lucide-react";
import {
  AlertDialog,
  AlertDialogContent,
  AlertDialogHeader,
  AlertDialogTitle,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogCancel,
  AlertDialogAction,
} from "@/components/ui/alert-dialog.js";
import { TID_CONFIRM_DIALOG_CONFIRM } from "@spark/shared/test-ids";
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
import { useSparkIntl } from "@/i18n/IntlProvider.js";
import { useConfirmDialogStore } from "@/store/confirmDialogStore.js";
import { cn } from "@/components/lib/utils.js";
import {
  AUTOMATION_CONFIRM_DIALOG_CONTENT_CLASS,
  AUTOMATION_CONFIRM_DIALOG_DESCRIPTION_CLASS,
} from "@/settings/automationConfirmDialogPresentation.js";
import { SourceServerBoundaryDialogContent } from "@/remote/SourceServerBoundaryDialogContent.js";

export function ConfirmDialogHost() {
  const { intl } = useSparkIntl();
  const theme = useSparkStoreWithDefault<Theme>((state) => state.theme, "system");
  const codeSettings = useSparkStoreWithDefault(
    (state) => state.codePreviewSettings,
    DEFAULT_CODE_PREVIEW_SETTINGS,
  );
  const pendingRequest = useConfirmDialogStore((state) => state.pendingRequest);
  const settleConfirmation = useConfirmDialogStore((state) => state.settleConfirmation);
  const startPreparation = useConfirmDialogStore((state) => state.startPreparation);
  const requestIdentity = pendingRequest?.resolve;
  const prepareMountedContent = useCallback(
    (content: HTMLDivElement | null) => {
      // It used to scan the whole session batch before popping the dialog; the outer effect also ran before the Radix Portal's content mounted.
      // Let the actual dialog DOM start the check, ensuring the user first sees a cancelable checking state.
      if (content && requestIdentity) startPreparation(requestIdentity);
    },
    [requestIdentity, startPreparation],
  );

  const settleChoice = useConfirmDialogStore((state) => state.settleChoice);

  const displayedRequestRef = useRef(pendingRequest);
  if (pendingRequest) {
    // After the Promise settles, the store clears pendingRequest immediately, but the Radix close animation keeps the content layer for one more frame.
    // Reading pendingRequest directly here would empty the title/description during the exit animation, leaving only the "Confirm / Cancel" buttons flashing.
    // So keep the last visible content until close completes, letting only the open state drive the dialog's exit.
    displayedRequestRef.current = pendingRequest;
  }
  const displayedRequest = pendingRequest ?? displayedRequestRef.current;
  const [checkboxSelection, setCheckboxSelection] = useState<{
    request: typeof displayedRequest;
    checked: boolean;
  }>({ request: undefined, checked: false });
  // The checkbox belongs only to this request; reopening after close must not carry over the last risk confirmation.
  const checkboxChecked =
    checkboxSelection.request === displayedRequest && checkboxSelection.checked;
  const open = Boolean(pendingRequest);
  const isAutomationConfirmation = displayedRequest?.presentation === "automation-confirmation";
  const isSourceServerBoundary = displayedRequest?.presentation === "source-server-boundary";
  const isYoloConfirmation = displayedRequest?.presentation === "yolo-confirmation";
  const isUpdateConfirmation = displayedRequest?.presentation === "update-confirmation";
  const confirmLabel =
    displayedRequest?.confirmLabel ?? intl.formatMessage({ id: "common.confirm" });
  const cancelLabel = displayedRequest?.cancelLabel ?? intl.formatMessage({ id: "common.cancel" });
  const compact = displayedRequest?.compact === true;
  const destructive = displayedRequest?.confirmVariant === "destructive";
  const cancelRef = useRef<HTMLButtonElement>(null);
  const requiredAcknowledgement = displayedRequest?.requiredAcknowledgement === true;

  const handleOpenChange = useCallback(
    (nextOpen: boolean) => {
      // Bugfix: Radix only calls back onOpenChange(false) on overlay click or Esc.
      // A choice dialog keeps dismiss and cancel distinct; a required acknowledgement must stay open, avoiding an unconfirmed read recorded as read.
      if (!nextOpen && !requiredAcknowledgement) {
        settleChoice("dismiss");
      }
    },
    [requiredAcknowledgement, settleChoice],
  );

  const handleConfirm = useCallback(() => {
    settleConfirmation(true);
  }, [settleConfirmation]);

  useEffect(() => {
    if (!open || destructive || isYoloConfirmation) {
      return;
    }

    function handleKeyDown(event: KeyboardEvent) {
      if (event.key !== "Enter") {
        return;
      }

      // The checkbox and code actions keep button keyboard semantics, avoiding a copy-JSON Enter also submitting trust.
      if (
        (displayedRequest?.checkbox || displayedRequest?.codeBlock) &&
        event.target instanceof HTMLElement &&
        event.target.closest("button,input")
      )
        return;
      // In a double-confirmation scenario, without Enter support keyboard users would have to tab to the button to fire,
      // inconsistent with desktop confirmation dialogs. Here Enter is uniformly caught while the dialog is open, keeping a predictable confirm gesture.
      event.preventDefault();
      event.stopPropagation();
      settleConfirmation(true);
    }

    window.addEventListener("keydown", handleKeyDown, true);
    return () => {
      window.removeEventListener("keydown", handleKeyDown, true);
    };
  }, [open, destructive, isYoloConfirmation, settleConfirmation, displayedRequest]);

  if (isYoloConfirmation) {
    return (
      <AlertDialog open={open} onOpenChange={handleOpenChange}>
        <AlertDialogContent
          ref={prepareMountedContent}
          data-testid="yolo-confirmation-dialog"
          className="max-h-[calc(100dvh-2rem)] gap-4 overflow-y-auto bg-popover p-4 shadow-md sm:p-5"
          onOpenAutoFocus={(event) => {
            event.preventDefault();
            cancelRef.current?.focus();
          }}
        >
          <AlertDialogHeader className="gap-2">
            <AlertDialogTitle className="flex items-center gap-3">
              <TriangleAlertIcon className="size-5 shrink-0" aria-hidden="true" />
              {displayedRequest?.title}
            </AlertDialogTitle>
            <AlertDialogDescription className="leading-relaxed sm:leading-6">
              {intl.formatMessage({ id: "mode.yoloConfirmation.description" })}
            </AlertDialogDescription>
          </AlertDialogHeader>
          <ul className="divide-y divide-border rounded-xl bg-surface px-3">
            {(
              [
                ["files", FolderIcon, "text-icon-blue"],
                ["commands", SquareTerminalIcon, "text-foreground-subtle"],
                ["network", GlobeIcon, "text-icon-blue"],
              ] as const
            ).map(([category, Icon, iconColor]) => (
              <li key={category} className="flex items-center gap-3 py-2">
                <Icon className={cn("size-5 shrink-0", iconColor)} aria-hidden="true" />
                <div className="min-w-0 space-y-0.5">
                  <p className="text-ui-base font-semibold">
                    {intl.formatMessage({ id: `mode.yoloConfirmation.${category}` })}
                  </p>
                  <p className="text-ui-base text-foreground-subtle sm:text-ui-sm">
                    {intl.formatMessage({ id: `mode.yoloConfirmation.${category}.description` })}
                  </p>
                </div>
              </li>
            ))}
          </ul>
          <p className="text-ui-base leading-relaxed text-foreground-subtle sm:text-ui-sm sm:leading-5">
            {intl.formatMessage({ id: "mode.yoloConfirmation.risk" })}
          </p>
          <label className="flex cursor-pointer items-start gap-2 text-ui-base leading-relaxed text-foreground">
            <Checkbox
              data-testid="yolo-confirmation-risk"
              className="mt-1"
              checked={checkboxChecked}
              onCheckedChange={(value) =>
                setCheckboxSelection({ request: displayedRequest, checked: value === true })
              }
            />
            <span>{intl.formatMessage({ id: "mode.yoloConfirmation.acknowledgement" })}</span>
          </label>
          {/* Phones keep the equal-width touch buttons of the switch-account dialog; desktop keeps a compact action area sized to its content. */}
          <AlertDialogFooter className="grid grid-cols-2 gap-3 sm:flex sm:gap-2">
            <AlertDialogCancel
              ref={cancelRef}
              variant="secondary"
              size="lg"
              className="h-auto min-h-11 whitespace-normal px-4 sm:h-9 sm:min-h-0 sm:whitespace-nowrap"
              data-testid="yolo-confirmation-cancel"
              onClick={() => settleConfirmation(false)}
            >
              {intl.formatMessage({ id: "common.cancel" })}
            </AlertDialogCancel>
            <AlertDialogAction
              variant="destructive"
              size="lg"
              className="h-auto min-h-11 whitespace-normal px-4 sm:h-9 sm:min-h-0 sm:whitespace-nowrap"
              data-testid="yolo-confirmation-confirm"
              disabled={!checkboxChecked}
              onClick={handleConfirm}
            >
              {intl.formatMessage({ id: "mode.yoloConfirmation.confirm" })}
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    );
  }

  if (isSourceServerBoundary) {
    return (
      <Dialog open={open} onOpenChange={handleOpenChange}>
        <DialogContent
          ref={prepareMountedContent}
          data-confirm-intent={displayedRequest?.intent}
          data-testid="source-server-boundary-dialog"
          showCloseButton={false}
          // Bug cause: the continuity dialog used to splice alpha at component level with bg-popover/98, so theme surface tokens could not be maintained uniformly.
          // Use the complete popover surface directly, keeping the dialog's layer and the dedicated continuity panel.
          className="gap-0 overflow-hidden rounded-2xl border-none bg-popover p-0 ring-border shadow-2xl sm:max-w-xl"
        >
          <SourceServerBoundaryDialogContent
            title={displayedRequest?.title}
            description={displayedRequest?.description}
            confirmLabel={confirmLabel}
            onConfirm={handleConfirm}
          />
        </DialogContent>
      </Dialog>
    );
  }

  return (
    <Dialog open={open} onOpenChange={handleOpenChange}>
      <DialogContent
        ref={prepareMountedContent}
        data-confirm-intent={displayedRequest?.intent}
        data-testid={displayedRequest?.testId}
        onOpenAutoFocus={(event) => {
          if (destructive) {
            event.preventDefault();
            cancelRef.current?.focus();
          }
        }}
        showCloseButton={false}
        overlayClassName={
          compact ? "bg-black/20 supports-backdrop-filter:backdrop-blur-[2px]" : undefined
        }
        className={cn(
          "gap-5 rounded-2xl border-none bg-popover/98 p-5 ring-border shadow-2xl",
          // Depending only on the shared dialog's responsive max-width would let different entries' viewports make
          // the same delete-confirmation look sized inconsistently. Scheduled-task deletion is fixed to one presentation by design.
          isAutomationConfirmation ? AUTOMATION_CONFIRM_DIALOG_CONTENT_CLASS : "sm:max-w-md",
          isUpdateConfirmation && "w-[calc(100%-2rem)] max-w-md gap-4 bg-popover",
          displayedRequest?.compact && "top-[44%] min-h-[161px] gap-4 sm:max-w-[400px]",
          displayedRequest?.codeBlock &&
            "max-h-[calc(100dvh-2rem)] min-w-0 grid-rows-[auto_minmax(0,1fr)_auto] sm:max-w-2xl",
        )}
      >
        <DialogHeader className="min-w-0 gap-2">
          <DialogTitle
            className={cn(
              "text-ui-lg font-semibold text-foreground",
              isUpdateConfirmation && "text-ui-base font-medium",
            )}
          >
            {displayedRequest?.title}
          </DialogTitle>
          {displayedRequest?.description ? (
            <DialogDescription
              className={cn(
                "whitespace-pre-line pt-0.5 text-ui-base leading-6 text-foreground-subtle",
                isAutomationConfirmation && AUTOMATION_CONFIRM_DIALOG_DESCRIPTION_CLASS,
                isUpdateConfirmation && "pt-0 text-ui-sm leading-relaxed",
                displayedRequest.scrollableDescription &&
                  "max-h-96 overflow-y-auto overscroll-contain break-words",
                displayedRequest.codeBlock && "max-h-32",
              )}
            >
              {displayedRequest.description}
            </DialogDescription>
          ) : null}
        </DialogHeader>
        {displayedRequest?.codeBlock ? (
          <CodeBlock
            {...displayedRequest.codeBlock}
            data-testid="confirm-dialog-code"
            theme={
              resolveTheme(theme) === "dark" ? codeSettings.darkTheme : codeSettings.lightTheme
            }
            fontSizePx={codeSettings.fontSizePx}
            showLineNumbers
            wrapLongLines
            className="flex min-h-0 min-w-0 flex-col border border-border bg-card"
            contentClassName="min-h-0 overflow-auto overscroll-contain"
          >
            <CodeBlockHeader
              language={displayedRequest.codeBlock.language}
              showWrapButton={false}
              className="shrink-0 px-3 pt-2"
            />
          </CodeBlock>
        ) : null}
        <DialogFooter
          className={cn(
            "gap-2 sm:justify-end",
            // The update window is only 512px, and the viewport's sm breakpoint would wrongly use the full-width vertical layout; override only the update confirmation's layout.
            isUpdateConfirmation && "flex-row flex-wrap justify-end",
            displayedRequest?.checkbox && "flex-row flex-wrap items-center",
            // The Automation dialog's min-height stretches the Grid footer row, leaving buttons at the row top with visual bottom padding over 20px.
            isAutomationConfirmation && "mt-auto",
          )}
        >
          {displayedRequest?.checkbox ? (
            <label className="mr-auto flex min-w-0 items-center gap-2 text-ui-base text-foreground-subtle">
              <Checkbox
                checked={checkboxChecked}
                onCheckedChange={(value) => {
                  setCheckboxSelection({ request: displayedRequest, checked: value === true });
                  displayedRequest.checkbox?.onCheckedChange(value === true);
                }}
              />
              {displayedRequest.checkbox.label}
            </label>
          ) : null}
          <div
            className={displayedRequest?.checkbox ? "ml-auto flex items-center gap-2" : "contents"}
          >
            {requiredAcknowledgement ? null : (
              <Button
                type="button"
                ref={cancelRef}
                variant={compact ? "outline" : "secondary"}
                size={"lg"}
                onClick={() => settleConfirmation(false)}
                className={cn(
                  isUpdateConfirmation ? "gap-1 px-2.5" : "h-9 gap-3 px-4",
                  displayedRequest?.showKeyboardHints !== false && "justify-between sm:min-w-28",
                )}
              >
                <span>{cancelLabel}</span>
                {displayedRequest?.showKeyboardHints !== false ? (
                  <span className="font-mono text-ui-base text-foreground-subtle">esc</span>
                ) : null}
              </Button>
            )}
            <Button
              type="button"
              autoFocus={!destructive}
              // Ordinary confirmations keep the primary button; only explicitly destructive unrecoverable actions use the danger color.
              variant={displayedRequest?.confirmVariant ?? "default"}
              size={"lg"}
              disabled={displayedRequest?.confirmDisabled}
              data-testid={TID_CONFIRM_DIALOG_CONFIRM}
              onClick={handleConfirm}
              className={cn(
                isUpdateConfirmation ? "gap-1 px-2.5" : "h-9 gap-3 px-4",
                displayedRequest?.showKeyboardHints !== false && "justify-between sm:min-w-32",
              )}
            >
              <span>{confirmLabel}</span>
              {!destructive && displayedRequest?.showKeyboardHints !== false ? (
                <span
                  className={
                    displayedRequest?.confirmVariant === "destructive"
                      ? "text-ui-base text-destructive-foreground/60"
                      : "text-ui-base text-primary-foreground/60"
                  }
                >
                  ⏎
                </span>
              ) : null}
            </Button>
          </div>
        </DialogFooter>
        {displayedRequest?.showCloseButton && !requiredAcknowledgement ? (
          <DialogClose asChild>
            <Button
              type="button"
              variant="ghost"
              size="icon-sm"
              aria-label={intl.formatMessage({ id: "common.close" })}
              className="absolute right-5 top-5 z-20 text-foreground-subtle hover:bg-surface-hover hover:text-foreground [app-region:no-drag]"
            >
              <XIcon className="size-4" strokeWidth={4 / 3} />
            </Button>
          </DialogClose>
        ) : null}
      </DialogContent>
    </Dialog>
  );
}
