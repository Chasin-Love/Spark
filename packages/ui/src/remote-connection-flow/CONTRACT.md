# Remote connection flow

The connection wizard's single hook owner; the controller holds form, current stage, requestId, and entryEpoch in one closure, maintaining no second copy of connection or project truth.

\`requestRemoteProjectConnection\` is the public entry for an existing project handing off to this owner on failure, keeping the original directory and the Host-confirmed upgrade \`profileId\` together. The wizard verifies the line against the latest snapshot and continues with actual connection parameters; it does not guess accounts from WSL's omitted user parameter. This entry moved from Root into this module, and the sidebar and Root both consume \`contract.ts\`.

The original project's async handoff saves a non-sensitive failedTarget, avoiding reading the latest Profile first and losing the old target or mixing in new credentials. Upgrade restore verifies the failed target's identity before using the latest Profile; both WSL install and upgrade use the Host's resolved identity. Update and force confirmation pass the same non-sensitive expectedTarget, re-validated and pinned by the Host at the execution entry; a same-ID re-address ends the old restore and offers retry, never following the new address.

A first install failure likewise keeps the Profile, pinning the actual WSL distro and user with the Host's \`resolvedWslTarget\`; an install preview read failure does not change that target. When the connection target is accepted the WSL form syncs, omitted items are cleared, and return config does not restore old input. The existing requestId/entryEpoch revocation rules also cover install waiting, late snapshots, and old confirmations.

```text
Explicit open -> connect/install/upgrade -> onConnectionReady -> project owner picks and saves the directory
                        ├-> device-management -> release exclusive attachment -> deliver to entry owner
                        ├-> explicit original project ID/directory -> onSelectProject -> restore original project
                        └-> existing directory step -> onSelectProject
Close/change entry -> increment entryEpoch -> late connection, confirmation, and directory results invalidated
```

A device-management create entry with no specified Profile/Source/Target goes straight to the default SSH category form. Discovery candidates within a type only fill config; connecting happens on explicit submit. Switching types or SSH targets clears old credentials, and late discovery results must not rewrite another type's selection. device-management's completion callback delivers only the Source identity; the add button reads "Add and connect". The original directory and old callers' default completion behavior are unchanged.

The Source manager still owns connections and identity; onConnectionReady taking over project creation does not prepare a session. Temporary attachment cancel and device connection lifecycle stay independent. Minimizing keeps the request, real close releases the intent; force-update's pending Promise completes as false on unmount.

index keeps the full hook, with call and side-effect order identical to the original implementation; flows are not split for line-count limits. Desktop continuous and phone replayable both reuse the original services; transport and persistence are not rewritten in this module.

## Background operations and explicit continue

```text
Root's single connection flow -> background visibility -> settings device card/unfinished items (read-only projection)
                         ├- failed/pending -> view the same flow, no reconnect
                         └- success -> one-time result -> explicit continue -> valid original owner
Cancel/entry replacement -> revoke entryEpoch -> old results, old continues, late confirmations all side-effect free
```

The project directory, existing projects, draft new devices, and chat all use Root's connection entry. Background completion calls no navigation or original owner; explicit continue consumes the current entryEpoch's result once. Settings only displays the same operation, keeping no connection or log copies. Background cancel notifies the original owner to release the hold without activating the original tab. Host connection facts, credentials, and continuous/replayable boundaries are unchanged.

An existing device's \`connect-device\` return intent keeps the original project tab, continuing directory or existing project selection after connection succeeds. Only the \`add-device\` return intent enters settings; both reuse Root's same flow. Snapshot read failures during explicit background continue must also validate entryEpoch; old failures after cancel or replacement must not reopen the dialog.

When an existing flow occupies the entry, Root only reopens that flow and accepts no second connection intent. A controlled \`open\` changing from closed to open must also enter the same background resume entry: in-flight requests drop the background mark, completed requests consume the completion action once; visibility alone must not change. Resume cards, completion notifications, and plain settings entries reuse the same result and entryEpoch, and repeat resume does not repeat connection or navigation.

The completion entry of a first successful active connection first shows the original always-on introduction, persists \`remoteBoundaryIntroAcknowledgedVersion: 1\` only after "Got it" is clicked, then continues the existing completion branch; background completion defers to explicit continue. entryEpoch is checked after every await, and stale intents cannot write read state or continue navigation. Directory and project forms no longer auto-mark read. A missing new marker (including old field version 2) uniformly shows it once more; the old field no longer judges read state, and existing version 3 is migrated by the settings owner.

When the first intro meets an existing confirmation dialog, the flow holds the completion action and re-enters after the dialog releases; confirm-close or entry change revokes that action. Reading read-state, waiting on confirmation, or collapsing during save all hand off to the same background completion entry, showing the intro or delivering the result only after explicit continue.

```text
Connection success -> existing confirmation occupied -> flow holds completion -> cancel closes -> intro -> original completion
                         └-> confirm close/entry change -> epoch invalid -> drop
Read/save intro -> collapse -> background hold -> explicit continue -> validate device -> original completion
```

The device completion callback may await the original owner's async eligibility check. The flow passes a deliverable predicate based on the current entryEpoch and minimizedRef; the returning side checks it before navigation, and collapsing in between only hands off to the existing background completion entry. Callback rejection follows connection error, retry, and cancel, and must not be converted to a cancel to unlock early. When collapsing again after an explicit background continue, late errors only update the same background operation without re-popping the dialog.

Explicit continue from the background completion notification or progress card first synchronously restores foreground visibility, then reads Source/membership. Root restores the initiating chat's submission gate through the original visibility notification; async validation must not leave a window where a send to an old target is possible. Cancel, re-collapse, and stale intents follow the original cleanup rules.
