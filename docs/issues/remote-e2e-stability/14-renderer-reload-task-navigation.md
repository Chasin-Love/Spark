# A ready remote task cannot be switched to after a Renderer reload

Status: ready-for-human

## Real-pointer re-verification

The business baseline is unchanged, test patch 07; the `renderer` of batch `r3-server-20261011125749338-152f05`
failed after 143.5 seconds. This time the task row was scoped by project identity and clicked with a real WebDriver pointer after becoming visible.
Main still recorded one valid reload ready ACK for each of the two original sessions A/B, and the Renderer was operable after 2026ms.

`beforeSelectingA` shows the current page is B and the navigation cache lacks A; after really clicking A, the cache still lacks A and active is still B.
`afterSelectingA.panes` has only one visible pane, with B's sessionId
`session_18e17db7fc3de951f1952295a7f6d8cd`. So this failure is not merely clicking a hidden old row,
nor a probe reading a hidden pane first; the actually visible page did not switch.

The current task navigation chain first calls `ensureTaskNavigationWorkspace` / `activateTabByPath`; a missing remote tab
has a rejection branch. That matches the facts "attachment ready, navigation cache missing the entry, click ineffective", but there is not enough
logging to pin the sole root cause on that branch. The fix must check the actual handoff between attachment and the navigation entry, not just add a fake tab without a port.
This round keeps the business code and the failing assertions.

```text
Renderer reload → A/B original attachments ready
  → currently B, cache missing A
  → real click on project A's original task
  → B still the only visible pane (fails after 30s)
```

Evidence directory: `packages/desktop/.e2e-artifacts/r3-server-20261011125749338-152f05-renderer/`.

## First discovery and exclusions

Business baseline `d31e735905cf744e75a0a93548a80acabe871ae5`, test patch 06.
Targeted batch `r3-server-20261011123601821-eca14c`, `renderer`, failed at 184.6 seconds.

The Renderer was operable 2232ms after reload; Main wrote a valid
`renderer-reload` ready ACK for each of the two original remoteSessionIds, so this result can no longer be attributed to the two attachments not being restored.
The case opened A from the sidebar successfully, then triggered a DOM click via task B's test id; 30 seconds later the primary pane was still A.
The failure video's last frame shows A's title and first-turn body, so a cache probe alone cannot explain it as the UI having switched while detection erred.

B's task is `session_bcb5ecb4a2c7bc043954b54e1f376f6c`. Desktop logs confirm B's
conversation subscription succeeded at reload; after switching to A, B released its subscription and no re-subscription to B was seen. The direct cause of the non-switch is not yet confirmed.
Code reading found a task-navigation branch that gates remote admission on the tab activation result, but this run's logs do not clearly prove that branch was hit,
so it is not written down as the root cause.

```text
Renderer reload → A/B original attachments both ready
  → sidebar selects A → A visible
  → DOM selects B → A still visible (failure)
  → next step: real pointer click scoped to the project + record before/after tab / visible pane
```

The DOM-operation suspicion above was ruled out by the real-pointer re-verification at the top of this page. Creating a new session was not used to replace the original task restore.

Evidence directory: `packages/desktop/.e2e-artifacts/r3-server-20261011123601821-eca14c-renderer/`,
containing `renderer-reload.json`, the failure video and Desktop logs.
