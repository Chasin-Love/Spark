// The test-side resend switch for a draft generation's first send failing ("草稿会话已切换，请重新发送" (draft session switched, please resend); the product race is scheduled separately).
// Takes effect only for the single sendV4Prompt immediately after.
// Fix reason: the switch originally lived in a v4-conversation module variable, and after arming, when this case did not send, it leaked into
// the next case of the same worker; wdio beforeTest calls reset at each case start to clear it.
let armed = false;

/** Called by the restart preparation helper; takes effect only for the single sendV4Prompt immediately after. */
export function armDraftRegenerationResendOnce(): void {
  armed = true;
}

/** sendV4Prompt reads and clears the switch. */
export function consumeDraftRegenerationResend(): boolean {
  const value = armed;
  armed = false;
  return value;
}

/** Cleared at each case start; a switch armed but never sent is not left for the next case. */
export function resetDraftRegenerationResend(): void {
  armed = false;
}
