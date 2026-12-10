# Opening old-version project history: test interaction fix

Status: done

## Patch 08 re-verification progress

In batch `r3-server-20261011143037600-31012b`, `history-single` and `history-merge`, after using real pointer
actions on the visible rows inside the project, opened and continued 1 / 2 original taskIds respectively. The navigation snapshot's canonical identity, active pane
match the original taskIds; the multi-line path also passed the completed ledger and backup assertions. So the original suspicion is no longer listed as a confirmed business defect.
No business code was modified. After the test entry for the old-version fallback was fixed, patch 09, batch `r3-server-20261011150809016-2aeaba`,
passed both cases fully: single in 275.9 seconds, merge in 310.0 seconds. They cover original-history continuation and real old-program fallback; the multi-line path also
verified that after both old lines were actually read, the merged data was still kept. The whole history case group now counts as PASS.

## Initial suspicion

The current business baseline is `d31e735905cf744e75a0a93548a80acabe871ae5`, and the old-version fixture is
`7a6e2eb3f1946aba9155155178e86cd947cee655`. Test patch 07, batch
`r3-server-20261011125749338-152f05`: `history-single` failed at 258.3 seconds,
`history-merge` failed at 281.5 seconds.

After the old real program generated tasks, it was upgraded to the current version, and the migrated original projectId was added from the project list.
The task project_id, project and original root in the remote database were all verified; no same-directory "(2)" project was created to replace the old one.
The task rows appeared, but within 30 seconds of clicking an original task, no corresponding session pane showed. The single-line recording stalled at "connecting / device not connected",
and the multi-line path stayed an empty draft. In the logs, the single line's new Main received a workspace-context-bound
ready at 21:42:00, but there was no new subscription record for the original task. Source connectivity cannot be taken directly as the old workspace and tasks having restored successfully.

```text
old program naturally generates history → current program connects and migrates → add the original project
  → old task rows visible → click → the original task pane does not appear
```

The first result could not locate which of identity re-keying, attachment publishing or task navigation failed, nor prove data loss.
At that point, the later old-task continuation and old-program fallback had not arrived yet. The test gained real pointer actions on the visible rows inside the project, recording
project identity, connection state, navigation cache and visible panes before and after the click; the business implementation stayed unchanged.

Evidence sits in the above batch's `history-single` / `history-merge` case directories, including `upgrade-history.json`,
failure recordings and Desktop logs. The business failure of [Renderer reload task navigation](14-renderer-reload-task-navigation.md) is still tracked independently.
