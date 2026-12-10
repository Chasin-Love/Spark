# Desktop Remote Workspace Renderer Reattach

Current spec. Applies to renderer reload / ErrorBoundary recovery of the same BrowserWindow, and project attachment reattachment after a Source comes online.
SSH/WSL/Docker are uniformly managed by the window Local Host, no longer using the standalone/pooled Remote Host process model.
Ownership of project entries and cache follows the [virtual project design](../superpowers/specs/2026-09-09-virtual-project-design.md).

## Authority and Delivery Order

| Fact                                                              | Sole owner                                                         |
| ----------------------------------------------------------------- | ------------------------------------------------------------------ |
| Source physical connection and recovery                           | Window Host `SourceServerConnectionManager`                        |
| logical session、remoteSessionId、generation、workspace readiness | Window Host `WindowRemoteConnectionRegistry`                       |
| Window routing and Renderer port delivery                         | `routesBySessionId` of Main `desktopRemoteSessions.ts`             |
| Renderer services registration and gating                         | Renderer service store; the sessionId in a tab is not ready evidence |
| Project identity                                                  | `workspaceIdentity?.trim() \|\| workspacePath`, separate from the actual execution path |

```text
Same-window renderer ready → Main enumerates routes with attachmentState=attachable
  → requests the attachment from the existing Window Host → delivers RemoteServicePort
  → Renderer registers scoped services / ready ACK → workspace RPC allowed
Source generation change → Registry swaps session/generation → Main swaps route → attachment re-established
```

- Only reattach routes of this window still attachable; pending, disposed and stale generations are not delivered.
- Reattach swaps the port and attachment, not destroying the shared Window Host, physical Source or remote task.
- A remote port arriving earlier than the base ServicePort is buffered first and flushed after base ready; ports must not be dropped.
- Concurrent connects of the same workspace may return the same sessionId; Main joins the existing route/attachment, not overwriting a healthy route.
- A route's first-connect phase (first Provisioning unfinished, first renderer attachment not yet delivered) can also be joined:
  join waits for the same first-connect result, succeeding and failing with the initiator; it must not be rejected immediately for "no attachment yet".
- A late ready, port or old timer cannot reclaim a new generation; failure releases exactly this attachment.
- A ready ACK received after Main has deleted the route (for example reclaiming the generation session after a Source generation-change ready timeout) means the Renderer
  registered this attachment only after the abandonment. Main sends that window a release notice; the Renderer unregisters the session only if the current registration is still this attachment,
  without changing the tab. The release notice is triggered by the ACK, which is sent after registration, so release always comes after registration.
  A late ACK while the route still exists is only ignored.
- Desktop stays continuous; phone keeps sharing the existing Host's replayable attachment, and Main/relay holds no business snapshot.

## Cold-Start Selection and Existing Renderer Reattachment

[Virtual Project F5](../superpowers/specs/2026-09-09-virtual-project-design.md) is the new persistence authority:
cold start restores the active execution directory only from `lastActiveWorkspace`; other project entries are read from Host SQLite, with the attachment created
when the user opens them. `lastWorkspaceSession` is a downgrade-compatibility projection, not the new open set; having A/B in it must not
require cold start to generate all A/B tabs. Old settings without the new fields still follow the one-time import and active-first backfill.
"All open projects" below refers only to the disconnected tabs the current Renderer actually keeps, not all directories in the old fields.

```text
Cold start: Host-saved connections → Source online
        lastActiveWorkspace → active tab → attachment
        Host project entries → user opens another project → that directory's attachment
Same-window disconnect recovery: current existing tabs → Source online → reattach one by one, without stealing focus
```

## Two-Level Recovery Gates

1. Host cold start tries each saved connection once, ordered by most recent online time, no longer filtered by 7 days; only credentials silently obtainable by the default Profile are used, and the global auto-reconnect-off switch is respected. Legacy and candidates needing interactive/upgrade/migration confirmation stay manual.
2. The Renderer only restores the current window's open, disconnected, stable-identity projects under that Source after Management observes Source online; no longer filtered by workspace age or last connected state.
3. Directory validity is checked by Host admission; one project's failure does not block the others. The remote conversation UI is retired, and its historical entries do not enter recovery candidates.
4. Dedup per cycle; after a terminal close without observing offline, do not self-recover immediately. Siblings after active-first are checked by workspace key and must not be swallowed by the Source-level attempted mark.

## Navigation Recovery and Reattach Gate (RDUX-09)

The main window restores the last active remote project and session selection; see [navigation spec §2.3](./project-first-remote-navigation-spec.md#23-重连与重启后回到原处rdux-09). The "Source online does not auto-activate" constraint here holds: the start position is decided by tab persistence, and background reattach does not rewrite focus. The Host still only prewarms local paths, and the Renderer may activate a remote placeholder first; before first ready it does not read/render remote content, and failure or unconnected keeps the original tab and banner. Loaded content stays read-only under the existing owner; phone replayable does not consume desktop navigation recovery.

## Manual Disconnect Boundary

A user-initiated disconnect is a termination intent within the current window, belonging to neither startup recovery nor abnormal-disconnect recovery. A Source state event only when entering
`online` may trigger startup recovery of historical workspaces; when an existing tab changes from a live session to a disconnected placeholder, only the
disconnected state is updated, recovery is not re-triggered. An active-first startup backfilling a newly disconnected tab may still trigger one candidate recomputation.

A Directory delta itself is still not a reconnect signal; but when it first completes the
`legacyWorkspaceIdentity -> remote:server:*` mapping, the Renderer must first synchronously re-project the already-restored in-memory sessions
and disconnected tabs. Whether to recover afterwards is still decided only by Source `online`, open membership, stable identity and the once-per-connection-cycle dedup gate; silent credentials and the global auto-reconnect switch are enforced at the Host startup reconnect.
Ordinary renames, line deletions, recording open projects or isolated `failed` history must not be enlarged into automatic recovery initiators; after the Source
flight is admitted, a failed open entry serves only as a recovery member of that flight.

The owner of automatic recovery is the online Source, not some workspace initiator. Source `online` only decides whether to allow starting
this Source flight; once the flight starts it must traverse all open and disconnected entries of that Source in the current window, not filtered by workspace age or last connected.
A member already live or in another recovery flight only settles that member; the whole group must not be marked skipped. A manually connected but not yet online
Source keeps reusing the Host's device-connection initiator/credential gate, not enlarged by this rule.

## Regression and Evidence Boundaries

| Stable ID         | Contract and original record state                                                                                                          |
| --------------- | ------------------------------------------------------------------------------------------------------------------------- |
| DRS-RR-01       | Same-window ready swapping attachment, reusing the session; originally unit covered.                                                             |
| DRS-RR-02/05    | pending not delivered; remote port buffered before base ready; the original Accepted Cases are planned and cannot be presumed passed from the candidate table.                       |
| DRS-RR-03/08    | Two-level recovery, legacy→stable re-projection; originally unit / real SSH covered, applying only to the recorded baseline.                                            |
| DRS-RR-04/06/07 | Phone boundary unchanged; unqualified startup candidates stay disconnected; active disconnect does not trigger self-recovery.                                                             |
| DRS-RR-09       | Admitted Source flight skips already-live members and continues siblings; the current UI only restores projects.                                                  |
| DRS-RR-10       | route/attachment join of duplicate connects; the original conversation scenario is unit + real SSH pending. The old UI scenario is not current navigation pass evidence. |
| DRS-RR-11       | join during first-connect Provisioning waits for the same first-connect result, sharing success/failure; unit + local Docker real SSH E2E covered (RPN-18 case).        |

The startup 10-second budget belongs only to the Host physical flight; on timeout, settle the stable error first, then abort and precisely cancel the transport.
The Renderer must not preemptively call connectProfile to enlarge the same recovery flight, and a late handshake must not register online.

Test files and execution evidence are in the [coverage matrix](../testing/conversation-session-e2e-coverage-matrix.md); the old candidate table,
Accepted Cases and historical limitations are fully preserved in `git show a17a875588b8d66c2bee49236292e174df651363:docs/remote/desktop-remote-session-renderer-reattach.md`.
This round only fixes the doc, without adding run results or changing formal/pending states.
