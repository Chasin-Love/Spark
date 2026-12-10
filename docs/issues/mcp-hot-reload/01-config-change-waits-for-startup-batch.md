# 01 — While a session's MCP startup connections are still running, config changes queue behind them

Status: needs-triage

## Symptom

When a task has just opened and its MCP startup connections have not finished, a user editing the MCP config (e.g. adding a server) does not get the new server connected right away. The new config takes effect only after all startup connections finish (the slowest server connects, or the full 15 s elapses). During the queueing:

- The model searching tools in this task cannot find the new server's tools;
- The search results also give no hint that the new server is connecting, so the model assumes it does not exist.

Config changes made after the startup connections finish take effect immediately, unaffected.

## Timeline (`desktop-e2e-20261105102132133-p44915-45ddc399ec796406`, macOS, load about 33)

```
10:23:01.867  task B created, startup connections begin (the official forge-site plugin is very slow under high load)
10:23:04.620  the new config (adding shared09) reaches task B's config view
              → the session reconcile calls connectConfiguredServers
              → the workspace trust layer's mutate queue: queued behind the startup batch
10:23:05.719  task B's prompt; 10:23:06.142 ToolSearch returns
              "No matching deferred tools found. Some MCP servers are still connecting: plugin:forge-site:sites"
              (without shared09)
10:23:07.255  forge-site connects, the startup batch ends
10:23:07.346  task B only now starts connecting shared09
```

Another run (`desktop-e2e-20261105095819580-p47126-032d588975d5839a`): the startup batch had a stdio server stuck the whole time, and task A's config change waited the full 15.0 s (09:59:42.941 → 09:59:57.944).

## Evidence

- The queueing point: `mutate` in `apps/spark-cli/packages/bootstrap/src/workspace-mcp-trust/index.ts`. The whole `connectConfiguredServers` sits inside the queue, including the handshake wait of `raw.connectConfiguredServers`; the next change waits for the previous one to finish completely.
- The startup batch's wait cap: `MCP_SESSION_OAUTH_WAIT_MS` (15 s) in `apps/spark-cli/packages/core/src/runtime/agent-runtime.ts`; the adapter's `waitForSharedConnection` uses it to bound each server's wait.
- During queueing the new server has no pool lease, so `getToolSnapshot` lacks it, and ToolSearch can neither list it as pending nor find its tools.
- The config push itself is on time: in both runs each view received the new snapshot within 30 ms.

## Impact

Only config changes made during the "task just opened, MCP still connecting" window are affected. When an official plugin or a user server connects slowly (high load, slow network, stuck server), an added server becomes usable up to 15 s late, and the model cannot see it meanwhile.

## Possible directions (undecided)

- The queue protects only the admission-decision segment, with the handshake moved outside the queue; or
- As soon as a new config arrives, register the new server as connecting first so ToolSearch can list it.

Either way, first list the queue's writers, readers and invariants (the ordering of admission decision and connection, the races of revocation and reconnect).

## Source

Found on 2026-11-05 while re-verifying the MCPW09 E2E on the dynamic MCP branch. The queueing already exists on staging; "hot-updating config in an open task" is that branch's dynamic MCP feature. At forensics time the worktree also held a set of MCP hot-reload changes (plugin discovery reuse, later withdrawn); they never touched the files above, so branch commit `57ab975e37` shows the same behavior. MCPW09 was changed to wait for both sessions' startup connections to finish before editing config (it tests shared config listening); the edit-config-mid-startup scenario is tracked by this issue.
