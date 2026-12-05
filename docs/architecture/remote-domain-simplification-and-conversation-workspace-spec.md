# Remote Workspace Projection and Persistence Compatibility

Current spec. The remote project-less chat UI is retired; project entries, directory selection, disconnect and navigation restore are defined by the
[project navigation spec](../remote/project-first-remote-navigation-spec.md).
This page keeps compatibility reads and persistence constraints, and no longer contains the connect-and-chat design or the completed implementation phases.
The original plan, RCONV scenarios and review basis can be queried with `git show a17a875588b8d66c2bee49236292e174df651363:docs/architecture/remote-domain-simplification-and-conversation-workspace-spec.md`.

## Domain and State Ownership

- Source identity, Profile, canonical key and migration follow [R3 Main Spec](r3-source-server-remote-architecture.md) §3 and §9.
- The device physical connection belongs to the Manager of the Window Host; workspace attachment belongs to the Registry. A device online does not mean a project is ready.
- The read-only join for the UI is provided by `RemoteWorkspaceProjection`; the five display states are in the [UX spec](remote-device-connection-ux-spec.md).
- `openWorkspaces` only contains remote workspaces; `executionContexts` may contain local and remote. Never inject Source fields into a local tab.
- The workspace key uses `workspaceIdentity?.trim() || workspacePath`; path is for I/O, and name and connection method take no part in identity comparison.
- Settings, Dialog and Sidebar reuse the same join, filtering only by surface, never computing Source/attachment readiness on their own.
- command/controller reuse the existing Service/Manager/Registry; the current project connection intent is in the navigation spec, and the legacy `open-conversation` UI is not restored.
- Main/relay hold no task/session/stream truth; desktop continuous and mobile replayable keep their own recovery boundaries.

```text
Source Directory + Host Manager/Registry + TabStore
  → RemoteWorkspaceProjection → settings / wizard / project navigation
explicit user action → existing Controller → Host authoritative services
```

## Navigation Selection and Compatibility Projection

- The new version only restores and writes back `lastActiveWorkspace`, using null for clearing; project/connection membership belongs to Host SQLite.
- `lastWorkspaceSession`, `recentProjects` and `lastActiveTabIndex` are degraded compatibility projections derived by the Host from committed membership, and cannot serve as the new-version cold-start open set.
- Only legacy settings imports missing `lastActiveWorkspace` read the legacy lists; the deferred backfill of legacy active-first must still prevent revival after close and failure-recovery overwriting persistence.
- The live/disconnected tabs of the current Renderer are a runtime navigation cache. A Source coming online only reattaches the tabs already present; it does not recreate attachments for all directories from legacy compatibility fields.
- An explicit close only releases the attachment of that window; it does not delete the device, Profile, project membership, backing directory or remote task, and does not implicitly disconnect the whole device.
- Credential references in historical snapshots do not transfer ownership. Historical updates, capacity pruning and removal may only produce cleanup intents for credentials owned by `remote-workspace:`; `connection-profile:` credentials are managed by the Source Directory and must not be deleted even if a re-projection removes the reference.
- Legacy fallback credentials are kept on rekey/recovery; an explicit close may only clean up legacy credentials that are exclusive and not referenced by other owners.
- The current persistence fact source is [Virtual Project F5](../superpowers/specs/2026-09-09-virtual-project-design.md); device and window recovery is in [Renderer Reattach](../remote/desktop-remote-session-renderer-reattach.md).

## 5. Persistence Design

### 5.1 Near-Term Compatibility Plan

Keep `lastWorkspaceSession` as a Host-derived degraded compatibility projection:

- remote entries gain `workspacePurpose?: WorkspacePurpose`, defaulting to `project`;
- new-version recovery only reads `lastActiveWorkspace`; legacy fields do not back-overwrite Host project entries, and Renderer and Web/Mobile do not write that membership projection;
- `sourceServerWorkspaceHistory` only means known **project** history;
- historical conversation backing workspace data is kept, but remote conversation entries no longer enter UI navigation or auto-recovery;
- target/credential keep the legacy fields for compatibility with old versions, and the new controller prefers resolving through Profile.

The entry schema of `lastWorkspaceSession` is a non-strict object, and old versions strip the unknown optional purpose,
so the field can evolve safely; an old version reading a remote entry without purpose still treats it as `project`.

### 5.2 Source History Rules

`SourceServerWorkspaceHistoryEntry` does **not** gain `workspacePurpose`. The existing schema is `.strict()`;
if a new version writes the new field, rolling back to an old version fails validation of that history entry and degrades the whole AppSettings to defaults;
any later settings update of the old version could then overwrite the original settings.

- project: keeps writing `sourceServerWorkspaceHistory`, and may appear in recent projects, project count and the project selector;
- conversation: must not be written into project history through the ordinary `recordWorkspaceOpen`.

The AppSettings top-level field keeps the resolved canonical conversation path of each device as retained compatibility data:

```ts
interface RemoteConversationWorkspaceRecord {
  workspacePath: string;
  lastResolvedAt: number;
}

interface AppSettings {
  remoteConversationWorkspaceBySourceServerId?: Record<
    string, // sourceServerId
    RemoteConversationWorkspaceRecord
  >;
}
```

This field must sit at the non-strict AppSettings top level; old versions safely ignore the whole unknown field, and it must not be embedded in
strict schemas like `SourceServerRecord`, `ConnectionProfile` or `SourceServerWorkspaceHistoryEntry`.
When using this record, `workspacePath` is only for remote IO/display; `workspaceIdentity` must keep being derived through the unified
`buildServerRemoteWorkspaceIdentity({ sourceServerId, workspacePath })`, never treating a map key or path suffix as identity.
Once an old version writes back settings it may drop this new field; a new version must be able to rebuild it idempotently after connecting the Source again,
and must not treat it as remote data authority or an unrecoverable record. When a device is explicitly deleted, clean up the corresponding map entry; a plain disconnect does not clean up.

Guessing purpose from path prefixes like `.spark/workspace/default` is not allowed.

### 5.3 Long-Term R4 Simplification

After the old-version rollback window ends, converge the open set into a reference-oriented structure:

```text
openWorkspaceSet:
  ordered workspaceKey[]
  activeWorkspaceKey
  per-key purpose
```

Device, line, known workspace and runtime target are no longer redundantly embedded in the open set; they are resolved by Source Directory + Profile.
This implementation does no destructive replacement, only establishing the compatibility adapter first.

## Historical Conversation Compatibility and Remaining Migration

- A missing purpose defaults to `project`; only an exact match between the Source canonical record and the path may correct a historical purpose, never guessed by directory prefix.
- Retiring the UI does not delete the underlying capability, canonical path map, remote sessions or task data; the UI is no longer auto-restored from historical conversation open entries.
- The R4 reference-oriented open set and the target/credential duplicate-field cleanup still wait for the rollback window to end; the legacy reader is kept and cannot be implemented along with document cleanup.
- The idle TTL of an idle Source is still an open product item, see R3-ISSUE-026.

## Acceptance Boundaries

Keep the active-first, explicit close, rekey, partial-load write-back and non-owner/failure recovery protections of RCONV-08/12/13/14/15;
legacy connect-and-chat UI scenarios like RCONV-01–05 are historical contracts and no longer used for new product acceptance.
Identity and multi-window isolation are still covered by R3 regression; stable IDs and evidence are in the
[case catalog](../conversation-session-case-catalog.md) and the [coverage matrix](../testing/conversation-session-e2e-coverage-matrix.md).
The document cleanup did not rerun or upgrade any test status.
