# Cold start fails after desktop settings and data directory change

Status: done

Business baseline `d31e735905cf744e75a0a93548a80acabe871ae5`, patch 09.
The `desktopauthority` of batch `r3-server-20261011150809016-2aeaba` failed at 203.1 seconds.

With a remote project active, hardware acceleration, the browser certificate policy and the local data directory are changed through the real settings page, saved, then a full restart follows immediately.
Checked before the restart: desktop fields are written locally only, the Source auto-archive reverse comparison is normal; the Source desktop fields are not polluted,
and the local canary has been copied into the new data directory. `settings-authority.json` stores the success facts of these stages.

The new Main did not enter the main UI, and instead showed "无法完成启动准备 / 数据准备进程意外退出或连接中断" (Unable to complete startup preparation / the data preparation process exited unexpectedly or the connection was interrupted).
The database startup attempt `6bae681b-502c-4a44-9231-634811d33575` ended after 2692ms with
`status=failed, errorCode=transport_closed`; after the Worker exit the Host log recorded
`Storage preparation failed: transport_closed`. Free disk space was still above 128GB.

```text
远程项目激活 → 桌面设置与数据目录保存、canary 复制成功
  → 正常退出旧进程 → 新 Main / Host 启动
  → 数据准备 Worker 连接关闭 → 启动失败页
```

This was not waiting on the wrong default project: this round waited only for an operable main UI, and the failure page kept showing.
The reason for the Worker exit is not yet uniquely located, and this combined scenario alone cannot establish that only the data directory or hardware acceleration caused it.
No business code was changed this round; the final assertion of reading the new local config after restart was not reached.

Evidence: the `settings-authority.json` of the above batch's `desktopauthority`, the failure recording and the Desktop logs.

## 2026-10-12 Continued locating (business implementation unchanged)

Comparing the incident stack `host/index.js:2:458` against the same-version test bundle not yet rebuilt, the position falls in
the Worker exit branch of `prepareSessionStorage`. So the exiting Worker is the **CLI session store preparation Worker**,
not the task index store Worker of `prepareHostStorage`; the outer `transport_closed` cannot serve as the database root cause.
That branch succeeds only on receiving storagePrepared, exiting normally and having no prior error; not receiving a completion frame or an abnormal exit can both produce the current error.
The existing code drains that Worker's stderr directly, and historical logs did not save the raw CLI error and exit code.

After a read-only inspection of the incident log, the real build entry of the same business version was invoked in an isolated temp directory: the task index Worker used
the retained copy of the old directory database, and both the default and the custom directory returned done, exit 0; the CLI session store Worker
under an explicit temp database path, using the Node and Electron Node runtimes respectively, returned
storagePrepared, exit 0 and empty stderr for both directory layouts.
These probes do not reproduce the full settings save and cold start, and did not use the new-directory database already cleaned up by the old case,
so they can only narrow the search and cannot rule out database state at copy time, the actual environment or other startup inputs.

Next valid check: before the restart of the original combined scenario, keep a copy of the new-directory database and the resolved storage path,
collect the CLI Worker's stderr, exit code and last control frame, then compare against a data directory change alone.
Hardware acceleration, the certificate policy and data copying have not been identified as the sole root cause; this round does not change those implementations.

## 2026-10-12 Worker forensics and confirmed root cause

This item is diagnosis only this round and does not change startup business logic. Batch `r3-server-20261012012923737-60d156`'s
`desktopauthority` still failed after 205.4 seconds; the business build is the same as the issue 11 recheck.
The test-only `storage-worker-diagnostics.mjs` observes the Worker via E2E preload, without replacing the storage entry,
control frames, exit code or recovery flow; stderr keeps at most 64 KiB and is written only to a 0600 file of this artifact.

| Moment         | Exit code | stderr                                                                   | Last control frame      |
| -------------- | ------ | ------------------------------------------------------------------------ | ----------------------- |
| Before changing the data directory | 0      | empty                                                                       | startup/storagePrepared |
| After save and cold restart | 1      | `--cwd path is not accessible: <new-data-root>/.spark/workspace/default` | none                      |

Checking the filesystem while the failure page was still up: the new data root and `.spark` exist, but `.spark/workspace`
and its `default` subdirectory both do not exist. This is a missing startup working directory, not an observed database corruption or hardware acceleration fault.

```text
远程项目为 lastActiveWorkspace + 新数据根
  → copyDataDirectory 只复制 .spark/v2
  → resolveStartupWindowBootstrap 远程活动分支返回 {}，未创建本机默认 cwd
  → Main 仍把新根下 default 作为 agentSpawnFallbackCwd
  → Host 无本地 warmup targets，选用该 cwd 准备会话库
  → CLI --cwd 校验失败，exit 1，尚未发送 storagePath
  → Host 丢弃 stderr，以 transport_closed 呈现
```

Responsibility boundary: `packages/desktop/src/main/startupWorkspace.ts:resolveStartupWindowBootstrap`
hands off with `agentSpawnFallbackCwd` of `index.ts`, and does not guarantee that the app-owned cwd passed to storage preparation exists.
`resolveForgeAgentSpawnCwd` keeps the original path when both the requested and the fallback directories are unavailable, so the CLI's rejection conforms to the path admission contract.

Counter-evidence and minimal probes:

- The current real bootstrap + cwd resolver, given a remote active selection and a new default directory, returns bootstrap={},
  cwdCreated=false, cwdExists=false; the original source was not rewritten.
- The same-version real CLI bundle, Electron Node runtime, same argv/environment/isolated database: when the cwd does not exist,
  exit=1, stderr same as the incident, frames=[]; after only creating that directory, exit=0, stderr empty and storagePrepared received.
  No hardware acceleration/certificate config was switched, no database modified and no retry added.
- The test observer itself was verified with a real Worker: the original exit=23 is unchanged, and stderr and the last frame are fully preserved.

Verdict: the issue stands, root cause confirmed, repair_ready=true; the original end-to-end reproduced, the boundary counterfactual verified.
The follow-up fix target is for the startup owner to ensure its app-owned cwd is available before Host storage preparation; it does not expand to rebuilding invalid user project directories.
Success after the full settings sequence is fixed is still unverified; this round does not record diagnostic success as a product case PASS.
Evidence: in the local `packages/desktop/.e2e-artifacts/issue15-20261012/`,
`worker-cwd-observation.json`、`worker-cwd-counterfactual.jsonl`、`bootstrap-probe.json`，
and the `storage-workers/*.json` of the above server case.

## 2026-10-12 Minimal fix implementation

Fix target `56ca74621f0da771728e310e36d967afd5259c6d`; the root-cause-related code is unchanged.
Before the remote-active branch with no local warm-up target returns, Main's `resolveStartupWindowBootstrap`
asynchronously creates the `conversationWorkspaceDir` already resolved from the data root, and hands off to Host only after the directory is ready.
The returned navigation/warm-up result stays empty: no user remote path is created, no local project is added, and remote focus is not preempted.
The existing mkdir contract for first launch and invalid local directories is reused; errors propagate directly, with no swallowing or new retry.

First verify the new active field, old list import, preservation of existing directory content and creation failure; then rerun the original desktopauthority
combined scenario (remote activation, hardware acceleration, certificate policy, data directory save, full cold restart). The E2E keeps the assertions that Source settings
are not polluted and that config is read after restart, and adds before/after existence evidence for the new root's default cwd.

Local verification: the three regressions for new/old remote-active settings and directory creation failure all failed before the fix and pass after it.
20 items passed across the three files `startupWorkspace`, `hostDatabaseStartup`, `storagePreparationWorker`;
17 affected test files with 219 items passed. Root typecheck, lint (207 existing warnings, 0 error), architecture (0 violation),
and fixture and changed-file format checks passed. The server original scenario and the cold-start regression both passed, see the table below.

### Final recheck

Implementation status: implemented; verification status: required in-plan verification passed.
Batch `r3-server-20261012013853643-f32109`, the same test deployment rebuilds the business package; the input is the fix starting point
plus this patch, full source manifest SHA-256:
`8a674355697c004b22a12bbe6e973df9adf75501652f43fbd2d8f01f8810a94a`。

| Scenario         | Result         | Confirmed behavior                                                                                              |
| ---------------- | -------------- | --------------------------------------------------------------------------------------------------------------- |
| desktopauthority | PASS, 107.7 s | Original settings combination and full restart kept; the new root's default cwd did not exist before the restart and exists after; desktop settings kept, Source not polluted, canary copied successfully |
| coldreconnect    | PASS, 150.0 s | Active remote task cold recovery, opening another project on demand, both sides continuing the chat, turning off auto-reconnect and manual recovery all passed                    |

The Worker observer recorded exit=0, empty stderr and last frame startup/storagePrepared both before and after the restart;
a same-scenario comparison against the pre-fix exit=1, inaccessible cwd and no control frame.
The CLI path validation and storage protocol were not changed, the directory copy scope was not expanded, and no recovery retry was added.
The E2E ran on a Linux server; the local focused tests cover macOS filesystem behavior and are not extrapolated to native Windows E2E.
Local evidence: `packages/desktop/.e2e-artifacts/issue25-fix-20261012/`'s `summary.json`,
`settings-authority.json` and `storage-workers/`. The queue, test containers and locks have been reclaimed.
Rollback only needs to undo the directory preparation of the remote-active branch; data inside an already-created directory is not deleted by rollback, and the original startup failure would be exposed again.
