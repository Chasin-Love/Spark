# Feedback service boundary design for SSH disconnect scenarios

## Background

The feedback center is a desktop app-level capability. Creating tickets, reading device information, uploading screenshots, and packaging diagnostic logs are all done by the `feedbackService` provided by the desktop local host process, independent of the current workspace's filesystem, Agent runtime, or SSH connection.

Today `FeedbackHost` reads `feedbackService` from the workspace-scoped `services`. When an SSH workspace is connected normally, the renderer merges base services with remote services, and `feedbackService` happens to still come from the local base services; but when the remote session is not yet bound or has disconnected, the workspace service resolver returns a disconnected proxy. The first `getDeviceSnapshot()` call of a feedback submission therefore throws `SPARK_REMOTE_WORKSPACE_DISCONNECTED` right inside the renderer, before the request ever reaches the feedback API.

## Goals

- The feedback center always explicitly uses the base `feedbackService` registered at desktop startup.
- Feedback can be submitted while SSH is connected, connecting, or disconnected.
- Keep existing feedback behavior for local workspaces and normally connected SSH unchanged.
- Do not change workspace routing of the remote file, terminal, Git, Agent, task, and session services.
- Do not change desktop `desktop-continuous`, mobile `web-remote-replayable`, snapshot, queue, or owner/lease semantics.
- Web remote control keeps using the existing unsupported feedback fallback; this change adds no feedback capability to Web.

## Non-goals

- Do not modify the `SPARK_REMOTE_WORKSPACE_DISCONNECTED` disconnected proxy's protection rules.
- Do not make workspace-scoped services generally fall back to local services after disconnect.
- Do not adjust the feedback form, screenshots, log archiving, attachment upload, or the feedback API protocol.
- Do not address SSH auto-reconnect or remote session lifecycle issues.

## Plan

`Root` already holds the base `IServiceAccessor` injected when the desktop renderer starts. It passes the `feedbackService` from it as an independent dependency to the workspace UI, which finally hands it to `FeedbackHost`.

`App` keeps receiving the workspace-scoped `services` for workspace capabilities like files, tasks, and terminals; the feedback center no longer reads `feedbackService` from that object. This makes the dependency boundary explicit:

- workspace capabilities depend on `workspaceScopedServices`;
- the app-level feedback capability depends on `baseFeedbackService`.

The feedback center's mount point, store, dialog lifecycle, and how the current task/model context is read all stay unchanged, avoiding a wider UI behavior change.

## Data flow

1. The desktop renderer receives the local host service port and creates the base services.
2. `Root` receives the base services and passes `baseServices.feedbackService` down as an independent prop.
3. An SSH tab keeps resolving workspace-scoped services by connection state: merged services when connected, the disconnected proxy when not.
4. `FeedbackHost` calls the base feedback service passed in at step 2 regardless of the current workspace state.
5. Device snapshots, ticket creation, screenshot upload, and log archiving continue to be done in the local host.

## Error handling

- SSH disconnect is no longer a source of feedback submission errors.
- Real errors from the feedback API, attachment upload, or local log archiving keep surfacing through the existing flow, with no new error swallowing or retry.
- Other service calls of a remote workspace still get `SPARK_REMOTE_WORKSPACE_DISCONNECTED` from the disconnected proxy, preventing remote paths from being misrouted locally.

## Compatibility

- Desktop local workspace: the passed instance is the same base feedback service actually used today.
- Desktop SSH connected: the feedback instance in today's merged services already comes from the base services, so the called object does not change.
- Desktop SSH connecting/disconnected: switched from the disconnected proxy to the base feedback service; this is the only intended behavior change.
- Mobile Web remote control: keeps using the unsupported feedback service injected at the entry, adds no remote business state, and does not bypass the replayable recovery boundary.
- macOS, Windows, Linux: only the dependency selection changes; no platform branch is introduced.

## Test design

Add regression tests verifying that feedback service selection does not depend on workspace-scoped services:

| Scenario | workspace services | feedback service | Expected |
| --- | --- | --- | --- |
| Local workspace | base services | base feedback | Behavior unchanged |
| SSH connected | merged remote services | base feedback | Behavior unchanged |
| SSH session not yet bound | disconnected proxy | base feedback | Submittable, no disconnect error thrown |
| SSH disconnected | disconnected proxy | base feedback | Submittable, no disconnect error thrown |

The tests should directly assert that `FeedbackHost` receives the explicit base feedback service, avoiding reliance on object spreading happening to keep that field. Existing feedback submission tests keep covering `getDeviceSnapshot`, ticket creation, attachments, and the log flow.

## Verification

- Run the new and related UI unit tests.
- Run `pnpm typecheck`.
- Run `pnpm lint`.
- Check that no extra diff appears at the desktop local vs SSH service boundary.
