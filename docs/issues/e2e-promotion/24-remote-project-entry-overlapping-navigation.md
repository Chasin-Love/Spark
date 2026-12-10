# Creating a Task Immediately After Remote Project Creation: Connection Completes but Returns to the Local Draft

Status: needs-triage

## Reproduction Evidence

Baseline `52cd1bc1d3`, case `conversation-session-r3-project-entry.test.ts`:
isolated replay `r3-server-pending-52cd-a-isolated-projectentry` passes;
default replay `r3-server-pending-52cd-a-default-projectentry` times out waiting for the target remote tab, not promoted.

The default replay's `runtime-logs/0-0/desktop/2026-10-20.log` shows:

- 15:39:37.457 the project saved successfully; 37.504 the first `project.prepareSession` completed.
- 37.735 renderer attachment ready; 37.768 bound `/home/dev/r3-workspace-a`.
- 37.805 the second `project.prepareSession` completed.
- 37.818 detach attachment；37.819 `remote-session-disposed`。
- WebDriver then kept reading the local active path, with the remote tab/session empty.

The recording's final frame `failures/0-0/5fd30b6a94606146/attempt-0/frames/captured-000477.png`
shows the remote project already in the sidebar with Connected state, while the body is still the local draft.
This round did not show Issue 04's "no usable renderer attachment yet", so it cannot be filed under the same cause.

## Boundary to Confirm

Currently `ProjectCreation.saved` calls `onCreateTask` for a still-valid empty draft.
The E2E's `selectSSHRemoteDirectory`, after finding the new project row, also clicks that row's new-task button;
the two prepares in the run log match these two entries.

```mermaid
sequenceDiagram
    participant T as E2E
    participant P as project creation
    participant H as remote session
    T->>P: save the project and confirm trust
    P->>H: auto-select the new project draft
    T->>P: click new task after the project row appears
    P->>H: prepare the project task again
    H-->>P: attachment ready, directory bound
    H-->>P: session released
```

The test's second click is a redundant operation for the normal "auto-selected after save" path;
but it is also a valid action a user can perform, so the session-release problem cannot be declared fixed by deleting it.
The runtime correlation between the releasing caller and the navigation generation has not been captured yet, so a specific cancellation branch cannot be asserted as the root cause.
That correlation evidence should be added first, then single auto-selection and overlapping new-task intent verified separately.
Keep the current failure and original assertions, adding no delay or retry; the business implementation is unchanged this round.

## Concurrency-boundary Verification of the Existing Function

Using the original [attachRemoteProjectWorkspace](../../../packages/ui/src/project-sidebar/remote-navigation.ts)
with injected Host join/cancel ports, a Promise barrier constructs a window where two calls share the same session and no workspace identity is registered yet:

1. Both `findSession(identity)` calls return empty, and both connects return `shared-session`.
2. The second navigation is still valid; the first navigation is already stale.
3. Releasing the first bind, it fails because the old navigation is stale.
4. The real function's catch executes cancel based on `!existing` from call start, releasing the shared session.
5. The second bind fails because of that release.

Results are recorded in this round's evidence directory `projectentry-ownership-probe.json`, with the probe source at
`projectentry-ownership-probe.mjs`. This probe has no waits, retries or business-source replacement.
It confirms an ownership-judgment defect in the business function: **connect returning a session does not mean this call exclusively created it**.
Existing unit tests only cover a shared session already registered before the call, not in-flight connect reuse.

This is a function verification over controlled ports, not impersonating a second round of real Electron reproduction.
The original E2E's release call stack is still not captured, so the concrete link between the original failure and this defect stays pending.
A fix should clarify the acquire/release responsibility of a shared connection; an old navigation must not cancel the session a new navigation is using;
business modification needs separate user authorization and cannot be solved by test serialization or repeated clicks.

## Same-kind Phenomenon in the Resource-settings Replay

`r3-server-pending-52cd-a-isolated-resource-mcp` failed in the first remote device's project-open phase,
never reaching the MCP settings. `waitForRemoteTab` kept reading the local draft and empty remote identity/session.
The same file's skill variant passed earlier, so the MCP save or isolation logic cannot be considered faulty from this.

The Desktop log shows two `remote-projects.connectHost` successes at `17:12:26.508` and `.792`,
corresponding to two connection requests; at `.835` the renderer attachment became ready, at `.842` the logical session was already released,
and connections/logicalSessions both became 0. The phenomenon resembles this ticket's overlapping navigation, with no
Issue 04 "no usable renderer attachment yet". The releasing caller's stack is still not captured; it is triaged as a same-kind navigation problem for now,
without treating similar timing as sole root-cause proof, and without promoting the file through retries.
