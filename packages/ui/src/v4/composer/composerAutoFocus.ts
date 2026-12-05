/**
 * Composer auto-focus decision (a pure function, detached from React/DOM for easy unit testing).
 *
 * Creating a new task (startDraft increments draftFocusVersion) / switching sessions (sessionId -> scope changes) / mounting
 * all request that the cursor be handed back to the composer, but whether it actually focuses depends on three states:
 * - `skip`: not enabled (a vertically-split background pane, autoFocusEnabled=false) or a mobile viewport
 *   (auto-focus would pop up the soft keyboard, which is rather disruptive) - do not focus, and do not stage the intent.
 * - `defer`: enabled but the composer is temporarily not editable (briefly disabled when switching to a connecting session) - the focus intent
 *   is staged, and honored once after disabled -> false makes it editable.
 * - `focus-now`: enabled and editable, focus immediately.
 */
export type ComposerAutoFocusDecision = "focus-now" | "defer" | "skip";

export interface ComposerAutoFocusOptions {
  /** Host gate (SessionPane.focused): only the focused pane auto-focuses. */
  autoFocusEnabled: boolean;
  /** Whether the composer is not editable (v4: sessionId connecting). */
  disabled: boolean;
  /** Whether this is a mobile text-input viewport. */
  isMobileViewport: boolean;
}

export function resolveComposerAutoFocus({
  autoFocusEnabled,
  disabled,
  isMobileViewport,
}: ComposerAutoFocusOptions): ComposerAutoFocusDecision {
  if (!autoFocusEnabled || isMobileViewport) return "skip";
  if (disabled) return "defer";
  return "focus-now";
}
