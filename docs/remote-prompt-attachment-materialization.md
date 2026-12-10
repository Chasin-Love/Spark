# Remote prompt attachment materialization

> **Current status**: the first `forgeTaskService.sendPrompt` description below is kept as the pre-V4 failure background;
> the current implementation follows the "V4 eager staging" section and `IPromptAttachmentTransferService`.

## Background

In a WSL/SSH/Docker remote workspace, the desktop renderer and host still run on the local machine, while the Spark Agent runtime runs remotely. `ForgePromptAttachment.localPath` used to only express "a local path", without saying whether the path belongs to the desktop host or the remote runtime.

This breaks the following paths under WSL remote:

- When a long pasted text exceeds the threshold, desktop main first writes it to the Windows-side `.spark/tmp/paste-attachments/...`, then sends the Windows `localPath` as a file attachment.
- Desktop file picking, dragged files and large images also prefer sending `localPath` to avoid base64 amplification.
- If an image attachment with a local cache path enters the remote runtime, later tools reading that path access the wrong machine's filesystem.

After the remote agent receives these attachments, it `stat/read`s the `localPath` in the remote runtime's filesystem. Reading `C:\Users\...` or other host paths fails under WSL, so the pasted content/attachments appear unreadable.

## Constraints

- The agent/core runtime must not understand Windows paths; core should only read paths accessible on its own machine.
- Do not push large files and long text back to inline/base64, avoiding re-amplifying the RPC payload and prompt context.
- Desktop local workspaces keep using `localPath` as before.
- A remote workspace finishes attachment materialization before crossing the host -> remote boundary, keeping the web remote shared-host path from starting another runtime.

## Approach

When the desktop host wraps the remote `forgeTaskService.sendPrompt`, it materializes prompt attachments:

1. Scan `attachments` for attachments with a `localPath`.
2. Upload host-readable attachments to a user-private temp directory the remote runtime can read: `~/.spark/tmp/prompt-attachments/<trace>/<random>/...`.
3. Replace the attachment `localPath` with the uploaded remote path, then call the remote `sendPrompt`.
4. Keep `sourceKind: "clipboard-text"`; long pasted text stays a deferred file reference and is not stuffed into the prompt body early.
5. If the prompt body contains a replaced attachment path, replace it with the remote path too, so cached-image scenarios do not prompt the model to read a host path.

This is only a boundary fix. A more complete long-term protocol semantic could add an attachment locality field, explicitly encoding the three source kinds: host-local, runtime-local and inline.

## V4 eager staging

The V4 composer no longer waits until send is clicked to materialize. After a host-local attachment is chosen, the renderer immediately requests, through
`IPromptAttachmentTransferService`, staging by the Local/Remote Host carrying the current workspace scope; the service publishes connection-level progress
by operation id and supports cancel/cleanup.

```text
renderer composer（Desktop continuous / Mobile shared-host replayable）
  -> the current window already has a Host attachment
     ├─ local: local transfer, localPath zero-copy, staged=false
     ├─ SSH/WSL/Docker：attachment-scoped transfer
     │    -> SourceServerConnectionManager current-generation file transfer capability
     │    -> same Transport Adapter / backend's exec + upload(progress, signal)
     │    -> Source user-private ~/.spark/tmp/prompt-attachments/..., staged=true
     └─ Server dev direct: keep the original Source service; desktop localPath staging not offered

attachment close / Source generation change -> abort unfinished operations + cleanup un-adopted files
already adopted -> the CLI-accepted ref lifecycle, not deleted on attachment close
```

### R3 wiring and lifecycle (2026-09-16)

Root cause: when R3 removed the old mixed service factory, it also removed cross-machine staging; all forwarding pointed to the Source's
`createLocalPromptAttachmentTransferService`, which only returns the original `localPath` with `staged:false`.
This is a missing filesystem boundary conversion, and cannot be fixed by restoring a local JWT, deleting composer protections or faking staged.

Cross-machine staging is managed by the current Window Host's owning attachment; it is not an ordinary
business RPC the Source Core can execute directly. The Host overrides `IPromptAttachmentTransferService` when exposing an attachment; the
Source service in the RPC contract is kept for Source-local path semantics. Only SSH/WSL/Docker attachments provide the cross-machine capability.
The Transport Adapter only exposes narrow `exec/upload` capabilities, reusing the established backend; the Manager binds the capability to the current
online connection, and new operations on an old generation fail closed, without creating new SSH/WSL/Docker connections or Agents.
The Source's Provider, JWT and file/session state stay self-owned remotely, not changed back to the old mixed authority.

- Operation records exist in exactly one copy inside the attachment, and the Host's trusted-scope check verifies workspaceIdentity, workspacePath and
  remoteSessionId, rejecting cross-scope stage. Main/relay do not store progress, tasks, queues or copies.
- A retry with the same operationId first invalidates the old record and aborts it; a late result may only clean up itself, not delete the new record.
- cancel/cleanup/dispose first synchronously detach the record and abort; an upload that succeeds late must not publish ready and must recycle the file.
- attachment close performs the above closeout for all un-adopted operations; adopt removes the staged record and keeps the CLI-accepted reference.
  On network loss cleanup is best-effort, and leftover files keep being cleaned by the 24-hour janitor; do not reconnect or switch lines for cleanup.
- Desktop uses continuous, and the phone still only attaches to an existing Host; pasted temp files follow the same staging contract;
  inline bytes keep going through the existing V4 attachment transaction. staging does not change stream/queue/replay semantics.

- Identity isolation uses `workspaceKey = workspaceIdentity?.trim() || workspacePath`; remote connection routing keeps passing `remoteSessionId`.
- When the composer judges whether an attachment must be remotely materialized, any non-empty `workspaceIdentity` is treated as a remote target,
  failing closed without requiring the identity to be recognizable by the current parser; `remoteSessionId` also directly proves the target is remote.
  When the identity is established but the session id is not yet injected, host-local attachments must stay in `waitingSession`, staging only after the
  session is ready; non-canonical/new-format identities are forbidden from degrading to a local `localPath` zero-copy during the injection window.
- The session service accessor of an SSH/WSL/Docker workspace must explicitly use the remote
  `promptAttachmentTransferService`. It must not inherit this service from local `baseServices`, otherwise eager stage
  completes on the desktop machine and hands host paths like `/Users/...`, `C:\Users\...` to the remote CLI as-is.
- After a remote host-local attachment calls `stage`, it must get `staged: true`. `staged: false` means the transfer service
  did not cross the host -> remote filesystem boundary, and the composer must fail closed and keep the send gate, not wrap the returned
  host path into a ready `AttachmentRef`.
- In-flight staging records are owned by the Local/Remote Host carrying that workspace scope; relay/main maintain no mirror.
- After a successful send, mark the staged file as adopted for the runtime to read in the current session/queue; delete or cancel before send cleans it up immediately.
- Eager stages not explicitly cleaned up are recycled by the 24-hour janitor, avoiding leftover files from renderer crashes/disconnects.
- When SSH SFTP fails and falls back to an exec pipe, keep the same operation id and do not regress progress; WSL/Docker use the same progress/cancel contract.
- Uncommitted refs after a runtime generation change are considered invalid, and the renderer re-stages per the attachment retry budget; an `AttachmentRef` already in the CLI queue/transcript is still managed by the CLI authoritative state.

Regression tests must inject different transfer service instances for the local and remote accessors, and assert:

- A local workspace picks the window Local Host instance, `stage` returns `staged: false` and keeps the local `localPath`,
  without calling `IRemoteBackend.upload`.
- An ordinary remote workspace picks the remote instance, triggering `IRemoteBackend.upload`.
- A server remote workspace keeps the server-authoritative accessor, with all services provided by the remote side.
- When a remote identity (including non-canonical/new-format identities the current parser does not recognize yet) is known but `remoteSessionId`
  is temporarily missing, host-local files stay waiting; after the id is injected, only the remote `stage` is called, without going through the local
  `attachmentPut`/zero-copy path.
- When the remote `stage` returns `staged: false`, the attachment enters permanent failed and `prepareForSend` returns null.

## State and multi-platform boundary

```text
desktop remote composer（renderer-local draft）
  | workspaceIdentity=remote:*, remoteSessionId missing
  v
waitingSession --remoteSessionId ready--> queued/uploading
  |                                      |
  |                                      v
  |                              remote transfer stage
  |                                      |
  |                         staged:true  |  staged:false
  |                              ready <-+-> permanent failed
  |                                           |
  +-------------------------------------------+-> sendText admission forbidden

mobile /remote
  -> continue attachment to the desktop's existing shared host
  -> do not create a new runtime, do not store attachment state in relay/main
  -> replayable only restores admitted conversation intent, not renderer-local upload progress
```
