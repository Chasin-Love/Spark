export function resolveConversationSelectionTooltipEnabled({
  selectionActionsEnabled,
  partialShareActive,
}: {
  selectionActionsEnabled: boolean;
  partialShareActive: boolean;
}): boolean {
  // While the share popover is open, turn off the global Selection toolbar, to avoid cross-feature interactions grabbing focus.
  return selectionActionsEnabled && !partialShareActive;
}
