# Phone remote workspace project channel still overridden by the local service

Status: ready-for-human

## 2026-11-11: reproduction target description

Prepare local projects A, B and remote projects C, D under the same SSH Source; only C is added to the window.
The phone sidebar showing A/B/C and not D is expected behavior. After clicking new task on C, the test reads the Source directory
through the current workspace's `projectService.readProjects()`: expected C/D, got A/B/default project.
The same service reads C/D once a remote hostId is passed explicitly, so this is not a sidebar visibility requirement and not missing remote data.
This step is an interface-level E2E check and cannot be reproduced by just eyeballing the sidebar; downstream UI like file/session mentions is not yet item-by-item verified.

## Reproduction and evidence

After `conversation-session-web-remote-project-directory.test.ts` switches the phone page from a local project into a real
SSH project, it reads the current remote service's `projectService.readProjects()`. Expected: only that Source's
projects, including remote projects not added to the window sidebar; got local projects, without the expected remote IDs.

First reproduced by `local-docker-20261110112023-af88b8` on 2026-11-10.
Then, with other GUI tests stopped, `local-docker-20261110113745-3e7147` reproduced it again in a single window.
In the latter's `MRO02-directory.json`, the `wide-source-projection` records:

- `plain` holds the IDs of the local pinned project, local projects and the default project, matching `wide-local`'s local rows.
- With the remote `hostId` passed explicitly to the same service, `explicit` returns the two remote projects, added and hidden.
- So the remote data exists; the problem is not the SSH environment, uncreated data or parallel-window interference.

## Cause and boundary

`packages/desktop/src/host/index.ts` kept old logic for `web-remote-replayable`'s remote attachment:
overriding `IProjectService` with `activeServices`' local project service.
The current implementation separately publishes the full `WindowProject` channel group for the sidebar;
`RemoteServicesAccessor` and `windowHostAttachmentRpcPolicy` also explicitly agree the original project channel keeps
Source semantics. The old override mixes these two interfaces back together, and the default query lands on the local store.

```mermaid
flowchart LR
  A[phone remote projectService] --> B[old attachment override]
  B --> C[local project service default query]
  C --> D[returns local projects]
  A -. diagnostic query with explicit hostId .-> E[remote Source projects]
  F[WindowProject channel group] --> C
```

The fix should check and remove the old override duplicated by the new window channel group, keeping Source project semantics separate from window sidebar semantics.
The user asked not to change the product this time; not implemented. The original assertions and pending stay; the temporary diagnostic code was removed.
Acceptance must redo all follow-up steps: wide/narrow switching, refresh, project updates, hidden-project isolation and returning local.
