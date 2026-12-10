/**
 * Whether a review has just ended (the transition "has review -> no review").
 *
 * The Runtime's Trust mutation may come from another capable attachment; when a review settles,
 * the store clears the binding, so this transition can be used to add one static Trust snapshot refresh.
 *
 * It cannot just check "no review right now": that is also true on first mount, and would trigger one
 * redundant load right after initialize and race with it.
 */
export function didWorkspaceHookReviewSettle(input: {
  previousInteractionId: string | undefined;
  currentInteractionId: string | undefined;
}): boolean {
  return input.previousInteractionId !== undefined && input.currentInteractionId === undefined;
}

/**
 * reasonCode -> i18n key mapping.
 *
 * When a command is rejected, inline Trust/revoke renders the raw reasonCode directly to the user
 * (such as workspace_hooks_review_superseded) - unreadable to both Chinese and English users.
 * A missing key would render the raw id in the UI. They are mapped centrally here, and unknown codes fall back to the
 * generic "Operation rejected" instead of the raw id, to avoid leaking internal enum literals.
 */
const WORKSPACE_HOOK_REASON_CODE_MESSAGE_IDS: Record<string, string> = {
  workspace_hooks_review_superseded: "settings.hooks.review.reason.review_superseded",
  workspace_hooks_snapshot_mismatch: "settings.hooks.review.reason.snapshot_mismatch",
  workspace_hooks_bundle_changed: "settings.hooks.review.reason.bundle_changed",
  workspace_hooks_config_unreadable: "settings.hooks.review.reason.config_unreadable",
  workspace_hooks_config_write_failed: "settings.hooks.review.reason.config_write_failed",
  workspace_hooks_config_rebuild_failed: "settings.hooks.review.reason.config_rebuild_failed",
  workspace_hooks_trust_store_corrupt: "settings.hooks.review.reason.trust_store_corrupt",
  workspace_hooks_blocked_by_policy: "settings.hooks.review.reason.blocked_by_policy",
  workspace_hooks_policy_requires_pretrust: "settings.hooks.review.reason.policy_requires_pretrust",
  workspace_hooks_interaction_timeout: "settings.hooks.review.reason.interaction_timeout",
  workspace_hooks_require_trust_capable_host: "settings.hooks.review.reason.host_unavailable",
  workspace_hook_script_unavailable: "settings.hooks.review.scriptUnavailable",
};

const WORKSPACE_HOOK_REASON_CODE_FALLBACK_ID = "settings.hooks.review.reason.rejected";

export function resolveWorkspaceHookReasonCodeMessageId(reasonCode: string | undefined): string {
  if (!reasonCode) return WORKSPACE_HOOK_REASON_CODE_FALLBACK_ID;
  return (
    WORKSPACE_HOOK_REASON_CODE_MESSAGE_IDS[reasonCode] ?? WORKSPACE_HOOK_REASON_CODE_FALLBACK_ID
  );
}

/**
 * Decide whether a rejected command should converge silently (without showing an error to the user).
 *
 * When the inline Trust button is double-clicked, each click produces a new commandId.
 * The first click succeeds and the review flow ends (the store clears the binding); the second click's commandId
 * is verified as a flow that already ended, and returns workspace_hooks_review_superseded. The panel must not show it
 * to the user as a real error - the user's intent has already succeeded, the error text is confusing, and it trains distrust of
 * real superseded errors.
 *
 * Decision rule: stay silent only when the rejection is of the superseded kind **and** there is no live pending binding locally
 * (that is, the review has ended and the binding has been cleared/advanced). A real superseded (the
 * bundle changed during review, the binding is still pending, the user needs to review again) must be shown - when hasLivePendingBinding
 * is true, do not stay silent.
 *
 * This function is pure and does not read the store - hasLivePendingBinding is extracted by the caller from the store's
 * current snapshot after await completes (see useWorkspaceHookInlineTrust).
 */
export function shouldSilenceStaleRejection(input: {
  reasonCode: string | undefined;
  hasLivePendingBinding: boolean;
}): boolean {
  if (input.reasonCode !== "workspace_hooks_review_superseded") return false;
  return !input.hasLivePendingBinding;
}
