# Auto-reconnect ran three times, but the project page shows no retry progress

Status: ready-for-human

Business baseline `d31e735905cf744e75a0a93548a80acabe871ae5`, test patch 07.
In batch `r3-server-20261011125749338-152f05`, `retry-budget` failed at 122.7 seconds.
A real TCP gate cut the connection and refused later connections; `retry-budget.json` records 3 refusals,
and the DOM MutationObserver saw no `1/3`, `2/3` or `3/3` during the entire retry period.
The project ended up offline, showing the connection error entry.

```text
Real disconnect → all three TCP reconnects refused → offline + error entry
  └─ Page observation: the progress counter stayed empty
```

[Connection display acceptance](../remote-connection-ux/12-sidebar-header-and-menus.md) requires showing "auto recovery 2/3"
such progress. The current `ProjectConnectionStatus` only receives connecting/error/logs and shows only a spinner while connecting;
`RemoteConversationBanner` does fetch the presentation but does not render the recovery count in it.
This only confirms the project/conversation pages lack the progress; it does not claim the settings page lacks it too, and it certainly does not misreport it as the background not retrying.

This round keeps the business implementation. The test moves this non-prerequisite display assertion to the end of the scenario, keeping the failure requirement, while continuing to verify
silent recovery and manual takeover after the network reopens. Patch 08's batch `r3-server-20261011143037600-31012b`
completed both segments: silent recovery and manual takeover each got a different new session and the Host count held; it still failed at the end because of
displayedAttempts=[] (276.8 seconds). So the remaining defect is the visible progress; the background recovery path already has independent passing evidence.

Evidence: the batch above's `retry-budget` `retry-budget.json`, run log and failure recording.

2026-10-15 progress: a connection progress area was added to the top of the project row remote identity details, reading `recoveryAttempt/Limit` from the state registry to show "auto recovery n/3".
`retry-budget` now opens the details while connecting and keeps them open to the terminal state; `hovercard-retry-20261015-r3` observed `displayedAttempts=[1,2,3]` and PASSed.
The project row itself, per the confirmed design, only shows "connecting" and keeps no permanent counter; the conversation banner still does not render the recovery count, and whether to add it awaits manual confirmation.
