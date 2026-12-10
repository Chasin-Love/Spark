/**
 * The supply gate of the Resume callback in the session context.
 *
 * Pressing Resume really starts an engine, so when the gray release is not hit, no path that starts an engine may be left. The tool card footer
 * (the create-workflow renderer) and the end-of-turn digest card (ConversationWorkflowDigests) both gate the button on
 * "whether the callback is present", so cutting it off at this one supply point in the session context makes both buttons disappear together - there is no need to pass the gray release
 * down into each leaf component. The run detail panel goes through its own sendCommand, and has a separate gate of the same meaning.
 *
 * Read-only sessions (a shared read-only timeline) never offered Resume to begin with, and this rule stays unchanged.
 *
 * Runs that already exist render as usual: cards, digests, run panel and artifacts all remain, they just cannot be pressed.
 */
export function resolveWorkflowResumeHandler<THandler>(options: {
  readOnly: boolean | undefined;
  /** Pass false when the gray-release snapshot is not ready: unknown means not provided (fail-closed). */
  dynamicWorkflowEnabled: boolean;
  handler: THandler;
}): THandler | undefined {
  if (options.readOnly === true) return undefined;
  if (!options.dynamicWorkflowEnabled) return undefined;
  return options.handler;
}
