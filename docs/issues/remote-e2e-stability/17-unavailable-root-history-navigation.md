# Original task history cannot be opened after the remote home directory becomes unavailable

Status: ready-for-human

Business baseline `d31e735905cf744e75a0a93548a80acabe871ae5`, test patch 07.
In batch `r3-server-20261011125749338-152f05`, `directory-missing`, `directory-file`, and
`directory-denied` failed at 188.4, 191.2, and 190.0 seconds respectively, all stuck opening the original task of the invalidated directory A.

Patch 08, batch `r3-server-20261011143037600-31012b`, re-verified the three variants with the real pointer on the visible task row in the project.
All three `historyNavigation` records log expectedTaskId=A, but only one visible primary pane exists, still bound to B;
A's path/identity are kept while remoteSessionId is empty. The explanation that a global DOM click picked the wrong hidden row has been ruled out.

## Runtime facts

The three scenarios move the home directory away, replace it with a plain file, and revoke traverse permission on the exclusive parent directory. The permission scenario confirms
the unprivileged Core and the access probe actually get denied. After Source reconnects, B/C have recovered with new attachments and B resumed chatting successfully.
A's project entry and task row are kept, the new-task and file buttons are disabled, and the directory-unavailable hint is correct.

After clicking A's original task, the primary pane still shows B's first-turn and follow-up messages for 30 seconds straight. The final recording frame of missing
also shows B; in the snapshot A's identity/path are kept, but there is no remoteSessionId. The Desktop log does not provide enough
navigation events to name a single root cause, nor can we claim A's data is lost.

```text
A/B/C 在线 → 断开 Source → A 主目录失效 → 重连
  → B/C 恢复，B 可续聊
  → A 禁止新建/文件，任务行保留
  → 点击 A 原任务 → 页面仍为 B
```

The [主目录可用性合同](../../project-primary-root-availability.md) (Home directory availability contract) requires history reads not to depend on the directory existing
and forbids recreating the directory to read history. The current result does not meet this; the follow-up directory repair and original-task continuation were not reached.
Business code was not modified. The relationship with the [Renderer 重载导航问题](14-renderer-reload-task-navigation.md) (Renderer reload navigation issue) is not yet confirmed.

Evidence lives in the three `directory-*` case directories of the batches above, including `directory-resilience.json`, failure recordings, and logs.

## 2026-10-20 current staging re-verification

Business baseline `52cd1bc1d3478d51137a534e0214a685ca3eb93c`.
All three `r3-server-pending-52cd-a-pending-directory-{missing,file,denied}` replays failed,
still stuck at "original task of the invalidated directory not opened". This round changed neither the test nor business code.

- For all three failures, B/C reconnect, B resuming chat, A's project and task row kept, new-task/file buttons disabled, and the directory-reason hint all passed.
- `directory-resilience.json` records that after the real task-row click the expected taskId is A while the visible pane is still B;
  A's workspace identity/path are kept and remoteSessionId is empty. The recording's final frame matches the snapshot.
- The denied probe confirms both Core and the accessing user are unprivileged accounts, actually getting `INACCESSIBLE` and `READ_DENIED`;
  it cannot be attributed to root bypassing permissions or the fixture not taking effect.
- The missing Desktop log records at `17:05:25.848`
  `failed to prepare bound remote workspace`, after which the attachment is removed and the logical session is released.
  The error stack enters `prepareRemoteWorkspaceIdentity` and returns
  `Remote workspace directory is missing, is not a directory, or cannot be accessed`。
  This is a binding failure after an actual history click, not just the expected directory error on Source reconnect.

The current `packages/desktop/src/host/remoteWorkspacePreparation.ts` calls
`readdir(path + "/.")` before binding the identity, refusing to bind on `ENOENT/ENOTDIR/EACCES/EPERM/ELOOP`.
Runtime evidence shows history opening still passes through this directory gate; it cannot be solved by having tests recreate the directory, skipping the history assertion, or adding waits.
The continuation step after directory recovery is not yet verified, and no history data loss is asserted.
