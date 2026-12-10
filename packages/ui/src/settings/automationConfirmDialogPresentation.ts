/** Automation fixes only the outer size of the shared ConfirmDialog, and the inner styles continue to be maintained by the shared component. */
export const AUTOMATION_CONFIRM_DIALOG_CONTENT_CLASS =
  "min-h-[180px] w-[min(448px,calc(100vw-2rem))] max-w-none";

// Merge reason: the remote added long-text protection, but it should not also overwrite the locally confirmed inner visual style of the dialog.
export const AUTOMATION_CONFIRM_DIALOG_DESCRIPTION_CLASS =
  "line-clamp-3 break-words whitespace-pre-line";
