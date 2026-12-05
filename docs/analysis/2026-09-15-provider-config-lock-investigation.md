# ZCT-2099792881319157760: Provider file lock and disappearing config investigation

- Investigation date: 2026-09-15.
- Main incident: 2026-09-13, Windows desktop 3.12.1, release build `dfc10615`.
- Material: feedback attachment `284720`, `zcode-logs-full-20260915-173012.zip`. Six Desktop / CLI run logs from September 13-15 were reviewed, 58,443 lines in total.
- Scope: the September 13 config file lock failures, personal Provider disappearance and recovery behavior. The September 15 config validation failure was confirmed by the feedback follow-up to be the user manually corrupting the config, and is handled as a separate issue.
- Status: investigation report, no fix implemented. The config degradation and recovery defects are confirmed; the concrete trigger of the repeated on-site lock timeouts is not settled.

Conclusion: multiple processes poll the same personal Provider config exclusively, so there is constant reader contention. In some on-site windows, lock acquisition timed out; the read layer converted the exception into an empty personal config, which made the Provider disappear from the available state and could block later message execution. After reads recovered, the recovery notification could also be missed because the on-disk content version had not changed. The abnormal Sunday operation latency correlates with frequent minimizing, but the current material cannot determine whether the latency came from system scheduling, I/O, game load or the lock screen.

## 1. Full reconstruction of the problem path

### 1.1 Files and state involved

| Object                                   | Role                                          | Relation to this problem                                                         |
| ---------------------------------------- | --------------------------------------------- | -------------------------------------------------------------------------------- |
| `provider_config.json`                   | Stores personal Providers, model rules and other config | The target file whose reads failed                                   |
| `provider_config.json.lock/owner-*.json` | Implements the cross-process exclusive lock with a directory and owner files | Even pure polling creates, writes and deletes this lock metadata |
| In-memory Provider Registry              | Provides available Providers for model settings, model selection and the runtime | May receive the empty personal config and keep the degraded state after the failure recovers |
| `setting.json` and its own file lock     | Stores app preferences, the last workspace and similar | Repeated saving is a side finding; it does not directly hold the Provider file's lock |
| SQLite session database                  | Stores sessions and related data               | A different mechanism from the JSON file directory locks above; no evidence that a migration failure directly triggered this incident |

### 1.2 The full chain

```text
The Host and several Agents use the same Personal Provider config path
Each Repository schedules a poll about every 1 second by default
                         ↓
Reads and updates use the same exclusive lock, so readers wait on each other too
Every successful lock acquisition creates the directory, writes the owner and rechecks ownership
                         ↓
In some windows operations completed noticeably slower, possibly amplifying lock contention
[inference: which PID and which step slowed down on-site is not confirmed]
                         ↓
Some requests still fail within the lock-acquisition wait budget and report lock timeout
                         ↓
The poll failure emits poll-error, triggering an upper-layer refresh and a new read
                         ↓
The new read() also fails, and the caught exception successfully returns an empty Personal Overlay
                         ↓
The Registry publishes a new available state from this empty personal config
The personal Provider / models disappear, and later messages may fail to create a model
                         ↓
A later poll succeeds and reads the original on-disk content version R1
The Repository still remembers R1, considers the content unchanged and sends no change
                         ↓
Downstream may keep the degraded view until another refresh or a restart
```

The default 8 seconds is the wall-clock wait budget for one cross-process lock acquisition; it does not include the earlier in-process FIFO queueing, and it is neither a single `readFile` timeout nor a limit on holding the lock. A timeout does not mean another process held the lock for 8 consecutive seconds; it can also be repeated contention, retries or accumulated completion delay exhausting the budget.

The next poll is scheduled only after the current one completes; the default 1-second interval cannot be converted into a strict fixed number of executions per second during the abnormal period. A plain `read()` also includes legacy config import and normalization write-back; pure polling does not modify the config body but takes the same lock.

### 1.3 Timeline

The table uses the Host message inner timestamps. The outer timestamps in the Desktop log are when Main received and forwarded, and the two can differ by a delay.

| Time                         | Log fact                                                                         |
| ---------------------------- | -------------------------------------------------------------------------------- |
| 15:44                        | Loaded normally after upgrading to 3.12.1, Host Registry `providerCount=8`       |
| 18:07:56-58                  | Host 30660 loaded the config normally; then four Agents finished the database migration check |
| 18:38:10-19:08:02            | First round: 11 poll warnings, 16 read degradations, 26 lock timeouts and 1 `mkdir EPERM` in total |
| 19:10:10                     | New Host 31780 loaded normally, back to 8 Providers, personal config content version same as the earlier normal startup |
| 19:23:51-19:27:06            | Second round: 1 poll warning, 5 read degradations, all lock timeouts             |
| 19:28:59                     | New Host 25264 loaded normally, again back to 8 Providers, same personal config content version |
| 20:24:48-20:28:50            | Third round: 4 poll warnings, 4 read degradations, all lock timeouts             |
| 20:34:49, 20:35:03, 20:35:12 | The same task accepted three short inputs in a row, all failed at model creation with `provider_not_found` |
| 21:40, 22:11                 | Later startups still loaded 8 Providers normally, same personal config content version |
| 22:13-22:14                  | 1 delete-Provider and 2 save-Provider-Overlay successful RPCs appear             |
| 22:15                        | Host startup loaded 7 Providers, personal config content version changed         |

The day totals 16 poll warnings and 25 read degradations, i.e. 40 lock timeouts and 1 lock-directory creation failure. The whole day's count must not be attributed entirely to the first round. Provider counts compare only the Host's `Provider Registry ready` events, not `providerCount` from other layers.

This timeline supports that mainly an in-memory config degradation happened during the incident, while the original on-disk config could still be read back after a restart. This round's `read()` returning an empty config does not itself overwrite the disk; `update()` rereads the disk inside the lock before modifying, so "any save after degradation writes the disk empty" cannot be derived.

### 1.4 Impact and recovery boundary

- During the first round there were still 31 model network completion records from different requests, 24 using the original custom provider model and 7 using account models. A running task and the config list can be in different states; a task continuing to output does not prove the config view is healthy.
- The three `provider_not_found` at 20:34-20:35 show that later messages can indeed fail to execute. The Host's send RPC returning `OK` only means the request was accepted, not that the later task executed successfully.
- The same Host's poll warnings reappeared multiple times, while the code only warns on the first of consecutive failures and resets after a successful read. So there were successful polls in between, and it cannot be assumed the whole evening was blocked by one residual lock.
- Of the 40 timeouts, 33 carry a nested cause with the native `mkdir EEXIST` fields, and 7 carry only `code=EEXIST`. The latter strongly points to the ownership recheck branch after lock creation, but without the original message/stack the concrete failing sub-condition cannot be confirmed.
- Existing isolation probes verified the mechanism "after a read failure the Registry becomes empty, the disk recovers reads but the Registry does not recover automatically, and an explicit refresh recovers". Fault injection of lock delay or delete failure only proves the defect can happen, not that the on-site case experienced the same injection conditions.

## 2. What was special about the system environment then

### 2.1 Sunday versus Monday and Tuesday

| Metric                              | Sep 13, Sunday | Sep 14, Monday | Sep 15, Tuesday |
| ----------------------------------- | -------------: | -------------: | --------------: |
| Minimize commands                   |             21 |              5 |               2 |
| Settings save-phase pairs           |            264 |            211 |             265 |
| Median settings save-phase duration |           7ms  |           5ms  |            5ms  |
| Max settings save-phase duration    |      16,626ms  |          26ms  |           36ms  |
| Settings save phases over 1 second  |              3 |              0 |               0 |
| Provider file lock timeouts         |             40 |              0 |               0 |

Save phases are paired by the same Host's `writing settings` / `write done` inner timestamps, with no unpaired records. This duration covers directory operations, compatibility-field reads, locking, writing, replacement retries and execution scheduling; it is not the physical disk write time and does not cover the whole `setting.update` RPC.

Monday and Tuesday still ran 3.12.1 with the same custom Provider; the problem was not removed by a fixing upgrade. Most Monday startups still had four Agents, with one extra subproject Agent in some windows; the main Tuesday usage windows also had four Agents. Both days had real config changes and task execution, with 159 and 149 model network completion requests respectively.

Monday had other model parameter, upstream response and network errors, but no Provider config load degradation. The config validation failure from Tuesday 17:20 on is the confirmed manual corruption and cannot be merged with the Sunday file-lock problem. The Tuesday attachment only covers up to 17:30; later degraded-version results are not directly proven by that attachment.

### 2.2 Minimizing is a related clue, not sufficient on its own

The third round's time correlation is fairly concentrated:

| Minimize | Next Provider poll warning | Interval |
| -------- | -------------------------- | -------: |
| 20:24:30 | 20:24:48                   | ~18 s    |
| 20:25:04 | 20:25:18                   | ~14 s    |
| 20:26:03 | 20:26:18                   | ~15 s    |
| 20:27:40 | 20:27:51                   | ~12 s    |

But minimizing was normal several times earlier on Sunday, and no lock warning appeared after the 20:35 one either. Monday 09:31, 14:44 and Tuesday 12:47 likewise had minimizing while tasks ran, and later tasks completed with no lock timeout. So "multiple Agents + minimizing" is not a sufficient trigger condition.

The user behavior looks more like repeatedly checking the app during long-running tasks, then checking settings and trying recovery after the incident: concentrated settings and Provider view reads at 18:42-18:44, opening Spark's built-in resource manager at 18:59, and after the 19:10 and 19:29 restarts resuming the original task and continuing to type. Some RPCs are automatic queries and cannot be read click-by-click; without a full focus/restore trace, each background dwell duration cannot be reconstructed either.

### 2.3 Current judgment and what cannot be concluded

The currently better-supported direction is: in some Sunday windows, abnormal execution latency appeared and amplified the multi-process exclusive polling contention; Monday and Tuesday did not show the same behavior again. Where exactly the latency came from is still to be confirmed.

- There are no on-site records of game processes, other foreground apps or whole-machine resource load, so it cannot be asserted that the user was gaming or that resources were exhausted.
- 3.12.1 does not record lock-screen, unlock, system sleep or wake events, so these behaviors cannot be ruled out from the absence of logs. Lock screen is not system sleep, and the run logs also do not support the whole incident window being in traditional system sleep.
- "Keep the computer running" was off in all three days' records, but the system's actual sleep cannot be derived from that.
- The logs have no `ENOSPC`, `SQLITE_FULL` or other disk-full errors, and no free-space data from the incident time; a full disk can neither be asserted nor claimed to be fully excluded.
- The last database migration check completed at 18:07:58, and the first Provider error was at 18:38; no evidence that a migration failure directly triggered this lock incident was found.

Microsoft documentation describes window visibility affecting the QoS of a process and its descendants, with minimized or fully occluded being Low; some power-saving policies carry a battery-power condition. This gives a system-scheduling investigation direction and does not prove the concrete latency source in this case. [Windows QoS](https://learn.microsoft.com/en-us/windows/win32/procthread/quality-of-service)

Electron's lock-screen, unlock, suspend and resume events can later fill in the state records without scanning the user's other apps. [Electron powerMonitor](https://www.electronjs.org/docs/latest/api/power-monitor)

## 3. The Provider's core design defects

### 3.1 High-frequency read-only access also uses the exclusive lock

Config changes need to sync between Host and Agents, so the purpose of periodic reads is reasonable. The current implementation has multiple processes polling the same file independently, with pure readers mutually exclusive, and lock metadata written and deleted around every successful read, creating constant contention that is sensitive to abnormal completion latency.

The improvement goal should be reducing repeated reads and unnecessary reader mutual exclusion, which is not the same as mandating "must switch to a read-write lock". A plain `read()` includes import and normalization write-back, so pure reads and read-modify-write operations must be separated first, and only then the cross-process consistency scheme chosen. Simply removing the lock from all reads or extending the timeout are both incomplete designs.

### 3.2 Treating a temporary read failure as a valid empty config

A lock timeout means the latest config was not obtained, not that the user deleted all personal Providers. Today `read()` catches the error and successfully returns an empty Personal Overlay, and the Registry therefore replaces the original state as if it were a legitimate config.

Constraints to maintain: a temporarily unreadable file must not masquerade as a real empty config; when a valid snapshot already exists, one temporary read failure must not clear it. First startup with no valid snapshot should also be expressed clearly as unavailable, not disguised as the user not having configured yet.

### 3.3 Failure recovery only looks at file content and does not cover downstream state

The Repository has recorded content version R1; after the read failure the Registry receives the empty config, but the Repository's observed version may still be R1. A later poll successfully reads R1 back and returns early because the version is the same, missing the recovery notification downstream needs.

```text
normal: disk R1, observed version R1, Registry normal
failure: disk R1, observed version R1, Registry degraded to empty
recovery: disk R1, version unchanged → no notification → Registry may still be empty
```

Constraints to maintain: unchanged file content does not mean unchanged service state; when reads recover from failure to success, the consumers must be able to return to a valid state. The UI is already subscribed to the Registry, so a missing upstream recovery event must not be misdiagnosed as the page not responding to Registry changes.

Fix priority: first guarantee a read failure cannot destroy the already usable config and that recovery updates correctly; then optimize reads and lock contention. A separate design and regression scenarios are needed before later implementation; this report does not mean the final lock scheme is settled.

## 4. Issues found along the way

### 4.1 setting.json is saved repeatedly even when workspace info is unchanged

The purpose of saving workspace info is to restore the last opened workspaces, their order and the active item on next launch. `TabStore` also stores workspace/settings tabs, the current active tab and sidebar expansion state; the persistence listener subscribes to the whole store, and only after a 300 ms debounce extracts `lastWorkspaceSession` and `lastActiveTabIndex`.

The listener layer does not compare the extraction result, and the service layer does not compare old and new settings after merging either. So effective changes like opening/closing/reordering workspaces are saved, and operations that do not change these two fields, like opening the settings page, collapsing a project or re-activating an existing workspace, may also be saved.

```text
open the settings page or collapse a project
          ↓
TabStore notification → 300 ms debounce
          ↓
the extracted workspace list and active index are the same as before
          ↓
setting.update is still called → full settings merged → temporary-file replacement write-back
```

The 300 ms debounce only merges dense events and is not responsible for content dedup; nor is it a fixed save every 300 ms. The minimize command itself only minimizes the window and does not save settings directly, so a save log after minimizing cannot be read as the minimize action necessarily writing to disk.

Of Sunday's 264 saved log objects, 261 of the 263 adjacent pairs are identical. That statistic is unaffected by the redaction placeholders, but the logs lack call arguments and stacks, so not all duplicate writes can be attributed to this one listener entry; actual writes also merge compatibility fields, and byte-identical writes every time are not claimed either.

It relates to the main problem on only two levels:

1. Repeated saving adds file operations, lock metadata and scheduling burden - reducible extra overhead.
2. Saving was abnormally slow in the same period, circumstantial evidence that the shared running environment had latency.

`setting.json.lock` is different from `provider_config.json.lock`; ordinary workspace settings saves do not directly hold the Provider lock. There is no proof the repeated saving caused this lock timeout; Monday and Tuesday still had many duplicate saves without the incident.

### 4.2 Low-level lock release failures are ignored, with insufficient diagnostics

Exceptions when deleting the owner file and the lock directory on release are ignored. If an owner file remains and its PID is still alive, later requests may keep treating it as a live lock, forming a continuous wait. This risk exists in the low-level utility, but it is not the confirmed on-site trigger this time; the only `EPERM` clearly happened at `mkdir` and cannot be read as a delete-on-release failure.

This is a common-utility problem found along the way; placing it in this section does not mean its potential impact is small. Release errors need to be made visible, and a slow request or a failed end should record the necessary summary: waiter and owner PIDs, liveness judgment, attempt counts, queue/acquire/hold/release durations, the ownership-recheck failure condition and the original error type. When necessary, read the hosting volume's free space asynchronously on failure.

These records should be limited to slow requests, exceptions and system state switches, not printed every round, and must not contain config bodies or API Keys. File operation completion durations still cannot be directly named physical disk latency.

### 4.3 Investigation basis and handover

The source code was compared against release build `dfc10615`; the following core files have no differences from the investigation-time workspace:

| Concern                        | Source entry                                                                                           |
| ------------------------------ | ------------------------------------------------------------------------------------------------------ |
| Personal config read, write, poll and degrade | `packages/provider-node/src/personal-provider-config-repository.ts`: `read`, `update`, `#pollOnce` |
| Config-layer forwarding and Registry publishing | `packages/provider/src/config-service.ts`, `packages/provider/src/registry-service.ts`         |
| In-process queueing and file-lock budget | `packages/shared/src/node/privateFilePersistence.ts`: `withFileLock`                                       |
| Cross-process ownership recheck and release | `packages/shared/src/node/atomicFileLock.ts`: `acquireFileLock`                                          |
| TabStore and persistence listener | `packages/ui/src/store/tabStore.ts`, `packages/ui/src/hooks/useTabPersistence.ts`                          |
| Workspace serialization fields  | `packages/ui/src/root/remoteWorkspaceSessionPersistence.ts`: `buildRemoteWorkspacePersistPatch`          |
| Settings update and actual disk write | `packages/services/src/setting/settingService.ts`: `update`, `writeSettings`                           |

The key locating points inside the original attachment are below; line numbers are counted after decoding the original files and contain no user config body:

| File                                    | Lines                      | Content                                      |
| --------------------------------------- | -------------------------- | -------------------------------------------- |
| `logs/2026-09-13.log`                   | 11184, 11187               | First poll lock failure and the following read degradations |
| `logs/2026-09-13.log`                   | 11965                      | `EPERM` creating the lock directory          |
| `logs/2026-09-13.log`                   | 14186, 14189               | The 16.626-second settings save phase        |
| `logs/2026-09-13.log`                   | 14652, 16404, 23497, 23872 | Later startups reloading the normal config   |
| `logs/2026-09-13.log`                   | 22729, 22733, 22734, 22735 | Minimize, the 12.314-second save and the same-period Provider lock warnings |
| `.spark/cli/log/zcode-2026-09-13.jsonl` | 5216, 5221, 5226           | Three later messages failing with `provider_not_found` |

A few bare redaction placeholders in the CLI exported logs can fail JSON parsing; during the investigation the placeholders were normalized in memory only before reading, the originals were not modified, and this was not taken as evidence of file corruption. The complete user logs are not committed to the repository with this report; later access should go through the feedback ticket attachments.
