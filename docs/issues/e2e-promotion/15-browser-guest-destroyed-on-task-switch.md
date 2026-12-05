# Embedded Browser Guest Destroyed When Switching to a New Draft

Status: needs-triage

Recorded during the 2026-10-17 batch E2E promotion. This round did not change business logic.

- Spec: [conversation switching and background keep-alive](../../browser-use/2026-07-14-browser-tab-conversation-isolation-spec.md#24-对话切换时的可见性与后台保活) requires the switch itself not to unload the guest. Residency suspension only applies beyond 32 background guests; this case has only one.
- Regression: [BU-E2E full chain](../../../packages/desktop/test/e2e/conversation-session/browser-use/manual-review/pending/conversation-session-browser-use-iab-full-chain.test.ts). Real Node REPL browser input, submit, screenshot and gallery all completed, then it switched from the session with a browser to a new draft.
- Runtime evidence: `packages/desktop/.e2e-artifacts/pending-promotion-repair-browser-final-1-4-20261016-02001f1247/`. After clicking new, the original webContentsId is not among the mounted webviews; Main logs from the same period record `Object has been destroyed`, `reason=guest-destroyed`, a re-attach and `guest rebind restore complete`.
- This differs from a normal end-of-turn CDP release: a normal detach does not destroy the guest and needs no re-navigation. The old false failure from normal idle DPR recovery is fixed; this failure happens at the keep-alive identity check.
- The component boundary triggering the webview remount still needs locating. No identity or page state assertions were removed; the follow-up switch-back, zoom and cold recovery steps have not passed.

Acceptance: switching tasks alone keeps the original guest and page state; it hides in the background and expands back on return; only window close and explicit tab close destroy the page, and budget suspension is handled under its own contract.

## 2026-10-20 Rerun Evidence (staging 52cd1bc1d3)

`pending-resume-52cd-extra-a-903-pending-20261019` again found the original webContents missing from the webview list after creating a new draft. Log `00:17:00.555` records Object has been destroyed and guest-destroyed; `.805` completes the guest rebuild. The original browser input, submit and gallery steps passed; the failure is the guest identity being destroyed on task switch.
