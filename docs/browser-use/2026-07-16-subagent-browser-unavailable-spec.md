# Subagent Browser Use Session Boundaries

> Since 2026-10-09, subagents can use Browser Use; the previous restriction that "subagents always fail closed with the unified
> `Browser is not available in subagent` error" has been removed. This file keeps its original path, and its content now describes the current actual behavior.

## Background

The host `node_repl` MCP is a generic JavaScript kernel process shared by the main agent and subagents as this single MCP process.
Browser Use needs host control of a desktop window or the CLI managed headless runtime, so tab ownership, workspace
and clientMode must all be traceable to a session the client knows.

The desktop judges tab ownership and picks which conversation to expand the browser panel in from the `sessionId` in the request, specifically
`sessionId === the ownerTaskId of the current conversation`; see `packages/ui/src/lib/workspaceSidePane.ts`
(`applyBrowserUseSidePaneEvent`). The desktop does not know the child session id of a subagent. If a tab is opened with a child session id,
the panel does not expand and the tab appears in no conversation, becoming an invisible orphan. So browser requests from a core `Agent` subagent
must be owned by **the current conversation (the parent session)**.

## Scope

- core `Agent` subagents: `taskType: "subagent_child"`, `runtimeScope: "subagent"`; the subject of this document.
- dynamic workflow (dwf) subagents: `taskType: "workflow_child"`; they still use tabs of their own child session, closed together with the tabs
  when the run is disposed. See "Subagent sessions" in `apps/spark-cli/packages/dynamic-workflow/docs/execution-engine.md`
  and contract 4 of `docs/forge-protocol-model-backed-control-requests.md`.

## Target Semantics

- The main agent Browser Use behavior is unchanged.
- A subagent can initialize, discover, read docs and operate Browser Use with the same API as the main agent.
- A subagent shares the same tab set with the current conversation:
  - `tabs.list()` and `user.openTabs()` show every browser tab in the current conversation, including tabs opened by the main agent and by the user.
  - A tab opened or selected by the subagent auto-expands in the browser panel of the current conversation, same as when the main agent opens a tab.
- workspace (`workspaceIdentity` / `workspacePath` / `remoteSessionId`) and `clientMode` both come from the parent session,
  so the desktop continuous and mobile replayable boundaries match the parent session.
- A subagent never closes tabs on its own:
  - when a subagent turn ends or the run ends (completed, failed or cancelled), it sends the desktop no `turnEnded` / `closeSession`;
  - tabs are left to the parent session lifecycle (the parent session turnEnded releases control; the tab is not closed);
  - the end of a subagent run only revokes the child-session registration; a later Browser request with that child session id is rejected as if never registered.
- A later `SendMessage` resuming the same subagent registers again and can see the tabs still left in the conversation.

## Call Chain

```text
parent runtime                  shared node_repl MCP        bootstrap broker (one state per server context)     Desktop
  | Agent tool → spawn child          |                             |                                          |
  | forChildSession(child, parent,    |                             |                                          |
  |   tabOwner:"parent") ------------------------------------------>| childSessionParents[child]=parent        |
  |                                   |                             | parentTabOwnerChildren += child          |
child runtime                         |                             |                                          |
  | js(session_id=child,              |                             |                                          |
  |    runtime_scope=subagent) ------>| bridge only checks the binding is unexpired |                                          |
  |                                   | list/execute(child) ------->| requireSession(parent) → workspace/mode  |
  |                                   |                             | send sessionId=parent (tab ownership) ------->| conversation tab; panel expands by
  |                                   |                             | connection recorded under the parent        | ownerTaskId=parent
child turn / run end                  |                             |                                          |
  | child-port turnEnded / closeSession -------------------------------->| no lifecycle occurs; closeSession only revokes the registration |
parent turn ends                      |                             |                                          |
  | turnEnded(parent) --------------------------------------------->| to the browsers the parent used (including child-used) ->| release control, tab kept
```

## Implementation Constraints

- The `node_repl` browser bridge and the bootstrap node_repl broker no longer reject requests by `runtime_scope`. The broker
  still verifies the private socket token first; the authoritative sessionId check is left to `requireSession` of `BrowserControlPort`.
- The ownership mode is declared in `BrowserControlPort.forChildSession({ childSessionId, parentSessionId, tabOwner })`:
  in `tabOwner`: `"parent"` for core Agent subagents, `"child"` (default) for dwf subagents. Whether a child session resolves
  depends only on whether the parent runtime has called `forChildSession`; the parent session is never guessed from the shape of a session id.
- In `tabOwner: "parent"` mode, the broker records the connection under the parent session, so browsers used by the subagent also receive
  the parent session turnEnded / closeSession.
- When the port has no `forChildSession` (CLI headless CDP), the subagent uses the parent port directly and the tab lands in the child session's own scope;
  when the subagent ends, the session of that child session is closed. Headless has no UI panel.
- A cleanup failure only logs a warn and does not block the subagent result from returning to the parent agent.
- A background subagent and the parent session may operate the same tab set at the same time; this matches the "shared conversation tabs" semantics, and no extra lock is added.
- The Computer Use subagent restriction is unchanged (`docs/cua/2026-08-18-subagent-computer-use-unavailable-spec.md`).

## Acceptance

- Calling the Browser bridge under subagent scope no longer throws; the initialization entry is usable.
- After `forChildSession` registers with `tabOwner: "parent"`, the child session list/execute sends the parent session's sessionId,
  and workspace and clientMode both come from the parent session; the child port's turnEnded / closeSession sends no desktop request; after the registration is revoked,
  child-session requests are rejected; the parent session's turnEnded reaches the browsers the subagent used.
- The parent runtime calls `forChildSession({ childSessionId, parentSessionId, tabOwner: "parent" })` for the subagent,
  and calls closeSession on the child port after the subagent ends (registration revoked only).
- Desktop E2E (BAB01 / BU-E2E-012):
  - the child can list the main agent's tabs, and a newly opened tab is visible in the current conversation panel;
  - back in the main agent, the original tab state is still `parent-before`, and the child-opened tab is still in `tabs.list()`.
