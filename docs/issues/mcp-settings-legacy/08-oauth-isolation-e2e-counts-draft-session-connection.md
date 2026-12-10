# 08 — MO01 expects only one post-authorization initialize, but the draft session connects too

Status: needs-triage

## Symptom

- E2E `conversation-session-mcp-oauth-status-isolation`'s MO01/MO03 assert `authorizedInitializeCount: 1` after the settings page finishes the plugin OAuth authorization; the actual value is 2, and the case fails.
- The extra one comes from the draft session prewarmed at app launch (default project `ForgeProject`): it connects all MCP servers at `session/create`, including the plugin's authorization-code HTTP server.

## Timeline (Agent log of the release-baseline run `desktop-e2e-20261026-214541-765`)

```
time(ms)   draft session lease                          settings page lease
0         session/create (draft prewarmed at app launch)
+263      connect to the plugin OAuth server → 401 → initiate authorization
+709                                                     connect → 401 → "already in progress elsewhere", follow
          the user clicks authorize on the settings page → callback completes
+4762     credential published
+4771     initialize (authorized) #1 → connected
+4986                                                    initialize (authorized) #2 → connected
```

Who initiates the authorization depends on timing: on the release baseline the draft session initiates and the settings page follows; on the current branch the settings page initiates and the draft session follows. Either way, both leases initialize once each with the new credential.

## Evidence

- An independent worktree at release baseline `2a04205f08`: `desktop-e2e-20261026-214541-765`, the same assertion fails (expected 1, actual 2). Agent log: `session_87dd…` records `MCP OAuth authorization required` 260 ms after `session/create`, the settings page lease records `already in progress elsewhere`, and both then show `MCP server connected`.
- Current branch worktree: `desktop-e2e-20261026-212859-631`, `desktop-e2e-20261026-213109-679` (the latter with the helper switched back to the HEAD version), failing the same way.
- Branch HEAD `2e67d50cc3` cannot be used for comparison: the settings page `mcp-sync.listWorkspaceMcpServerStatuses` fails on the protocol schema `unrecognized_keys`, failing the case at an earlier step (`desktop-e2e-20261026-214202-827`).

## Impact

- This E2E already fails on the release baseline, so it cannot serve as regression evidence.
- Product side: the prewarmed draft session the user has not used also participates in OAuth authorization (initiating or following). Whether it should needs confirmation.

## Possible directions (undecided)

- Change only the case: count per lease, or exclude the draft session's connection before asserting; or
- Change the product: the prewarmed draft session never initiates an interactive authorization, entering the authorization flow only after a real send.

## Source

Found on 2026-10-27 while regressing MO01 on the dynamic MCP branch. It already exists on the release baseline, so this branch did not introduce it; this branch does not fix it.

## Comments

- 2026-10-27: the user decided to change only the case assertions, not the product. MO01 now reads: authorize, register and token exchange once each; initialize with the new credential 1-2 times (the settings page lease, plus the prewarmed draft session lease); no further increase within two status poll cycles afterwards. Run `desktop-e2e-20261027-035558-255` passed these assertions.
- The same run found the case's second half also stale: after returning to the workspace it waits for `TID_CHAT_VIEW`, but this test id was removed with the old ChatView orchestration layer in `ac897fb5f69` (2026-07-05, earlier than the release baseline), so the case stalls at "the workspace has not recovered before the MCP config read failure is manufactured". The second half still uses the old ChatView helpers (`startNewTask`, `sendPrompt`, `waitForChatState`) and needs a wholesale migration to the v4 helpers. Unhandled; this Issue stays `needs-triage`.
