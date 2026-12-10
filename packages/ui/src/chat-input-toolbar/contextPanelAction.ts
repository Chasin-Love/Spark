export function runContextPanelActionWithClose({
  action,
  close,
}: {
  action?: () => void;
  close: () => void;
}) {
  // A button click inside the HoverCard does not close the panel automatically the way an outside hover leave does.
  // The entry action switches to the settings page or usage details, so the context panel must collapse first, avoiding a stale overlay lingering.
  close();
  action?.();
}
