# A Single Workspace History Conflict Blocks the Whole Remote Project Picker

Status: ready-for-human

Business baseline `d31e735905cf744e75a0a93548a80acabe871ae5`, test patch 07.
Batch `r3-server-20261011125749338-152f05`'s `history-conflict`: the old program naturally generated two lineage histories,
and the test only injected a canonical/source task identity contradiction into directory A, then switched back to the current program to connect.
That original case ultimately failed after 880.0 seconds, exiting on the helper's "SSH deployment/connection did not complete".
The same batch's `history-conflict-sources` (an identity contradiction between two sources) also exited after 865.2 seconds on the same wait timeout;
its own failure recording likewise shows A's `SourceServerWorkspaceIdentityConflictError`, an empty project list and a disabled new button.
Both injections were blocked at the project selection stage of the normal first directory B, never reaching the later conflict-handling actions.

The test first asked to open the non-conflicting directory B. The read-only WebDriver probe during the real run confirmed after 21:46:
the SSH connection wizard had closed, and the "Add remote project" page showed
`SourceServerWorkspaceIdentityConflictError: Source Server workspace task identity conflict`，
the error pointing at A; the "New project" button was disabled, with no project selectable. So the case never reached A's conflict-handling page,
the retry or abandon-merge assertions, and never proved B could still be used independently.

```text
Only A's history injected with a conflict → Source connects successfully → reading the whole project tree
  → A's conflict fails the project tree request → project list empty, new disabled
  → the normal directory B cannot be opened first
```

The [R3 migration contract](../../architecture/r3-source-server-remote-architecture.md) requires failures to block opening at workspace
granularity without blocking the connection; the current project model still needs to provide an entry path for conflict-free projects.
After `RemoteProjectPicker`'s `service.readTree` fails wholesale it only shows the error and disables new; the boundary between
remote project tree reading and lazy history migration should be checked; usability must not be restored by ignoring conflicts or deleting old history.

This round did not change the business implementation. The test helper now reports the original cause immediately when the project page shows a clear error,
avoiding misreading a permanent disable as still loading and waiting 10 idle minutes. The patch 08 batch
`r3-server-20261011143037600-31012b` verified this optimization: the same `history-conflict` scenario ended in 328.2 seconds
with a clear report of the identity conflict above, versus 880.0 seconds in the original batch. Both runs kept the natural history generation and the conflict fixture,
and the business failure is still recorded as FAIL; the total-duration difference across batches is not equivalent to a performance comparison of a fixed install stage.
The same patch's `history-conflict-sources` took 304.8 seconds versus 865.2 in the original batch, also immediately reporting the same project page conflict.

Evidence: the above batch's `history-conflict` run log, `upgrade-history.json` and failure recording;
the read-only probe returned picker=true, disabled=true and the page text above.
