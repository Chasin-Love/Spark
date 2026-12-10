# ARMS reporting of Spark data directory usage

## Conclusion

Desktop collects and reports the logical byte count of the local Spark data root directory
`getZCodeDataRootDir()` at most once per 24 hours per device. Collection prefers a low-interference window when the system is idle,
Spark has no running tasks, and windows are in the background; the actual directory traversal runs on a Worker thread, while Electron main only schedules and performs the final
ARMS `sendCustom`.

The old `perf_resource_disk_space` measured Electron `userData` and the install directory, which is not equivalent to the user's
Spark data directory. This feature uses a separate event, `perf_resource_zcode_data_size`, to avoid mixing old and new definitions;
new versions no longer send the old event from the generic resource window.

```text
app/ARMS ready
      |
      v
read persisted state ---- failed ----> fail closed, retry state read after 6h
      |
      +-- missing -------------------> first startup schedule
      |
      +-- recent success/reservation -> wait until 24h due time + device jitter
      |
     due / no history
      v
wait 2..10min startup jitter / poll every 5min
      |
      +-- system idle >= 5min
      +-- no Agent task running
      +-- app is background
      |
      v
Worker scans getZCodeDataRootDir()
      |
      +-- activity resumes before 6h fallback --> abort, retry after 30min
      +-- scan failure ------------------------> retry after 6h
      +-- complete / partial -----------------> persist report reservation
                                                   |
                                                   +-- persist failure --> do not send
                                                   |
                                                   v
                                             main sendCustom
                                                   |
                                                   v
                                         confirm lastReportedAt
```

After a full 6 hours of waiting for a low-interference window, only the system-input-idle and window-background requirements are relaxed; running concurrently
with Spark tasks remains forbidden. This keeps always-active devices from being permanently unsampled without competing with model generation, commands, or automations
for disk.

## Metric contract

Event: `perf_resource_zcode_data_size`, `group=resource`.

| Field | Definition |
| --------------------- | ---------------------------------------------------- |
| `value` | `zcode_data_bytes` measured this run |
| `metric_kind` | Fixed `zcode_data_bytes` |
| `zcode_data_bytes` | Sum of regular-file `stat.size` |
| `scan_status`         | `complete` / `partial`                               |
| `partial_reason` | `time_limit` / `file_limit` / `io_error`; omitted when complete |
| `scan_duration_ms` | Worker scan wall-clock duration |
| `files_scanned` | Number of regular files counted |
| `directories_scanned` | Directories successfully opened |
| `scan_error_count` | Permission-denied, vanished-file, or other local IO errors |
| `data_root_kind`      | `default` / `custom`                                 |
| `schema_version` | Fixed `1` |

Common dimensions continue to be written by Desktop main: `device_mid`, `platform`, `app_version`, `arms_env`,
`event_name`, and `metric_value`. Reporting the data root's absolute path, file/directory names, usernames, project paths,
workspace/session/task ids, remote targets, or credentials is forbidden.

`zcode_data_bytes` is a cross-platform-consistent logical file size, not filesystem allocation blocks. Symlinks are
not followed, avoiding cycles and escaping the data root. Directories may still change during the scan, so the result is a low-frequency approximate snapshot
and does not promise filesystem transactional consistency.

## Scheduling and state

- Atomically write `reportReservedAt` as the rate-limit reservation before sending; if the reservation write fails, do not
  send. After a successful send, remove the reservation and write the actual `lastReportedAt`; on send failure restore the prior state
  and retry after 6 hours. If the process exits between reservation and send, conservatively treat it as sent on startup,
  preferring one fewer sample over a duplicate report.
- Only when the state file is explicitly absent is it treated as having no historical state. When state read, parse, or format validation fails, it must
  fail closed: no scan or report starts, and state is re-read after 6 hours; first-start scheduling must not be entered before a retry succeeds.
  State-read retries reuse the scheduler's single timer; duplicate timers must not accumulate.
- With no historical state, delay 2-10 minutes by stable device hash after ARMS ready.
- With historical state, the 24-hour due point adds a stable 0-60 minute jitter computed from `device_mid + due bucket`;
  on startup recovery the actual due point including jitter must be computed first, rather than taking the base 24-hour expiry
  and then switching to startup jitter. Devices must not all be pinned to the same clock hour.
- When due but low-interference conditions are unmet, check every 5 minutes.
- After a full 6 hours of low-interference waiting, only Spark having no running tasks is required to collect.
- If low-interference conditions break during the scan, terminate the Worker and retry after 30 minutes; the 6-hour fallback scan is terminated only when
  a new Spark task starts. Both after the Worker returns and after the reservation write, eligibility must be synchronously
  re-checked before sending, closing the race window between activity polls.
- A failed scan or Worker sends no 0 value, does not update success state, and retries after 6 hours.
- Both `complete` and `partial` are successfully delivered samples and update `lastReportedAt`; dashboards needing precise statistics must
  filter `scan_status=complete`; partial only represents a lower bound.
- On app exit, clear timers and terminate the Worker without waiting for the scan to finish.

Scheduler state persists in a dedicated state file under Electron `userData`, not reusing
`~/.spark/v2/telemetry-state.json`, to avoid competing with the `/report` telemetry state's process lock and write semantics,
and to avoid the state file changing the measured directory's size.

## Scan protections

Default protection values:

- Max wall-clock time: 30 seconds;
- Max regular files: 200,000;
- A single Worker;
- Do not follow symlinks;
- Local IO errors continue the scan and mark the result `partial/io_error`;
- Hitting the time or file limit ends the scan immediately and marks it `partial`.

The old synchronous scan counted at most 50,000 regular files without exposing that the result was incomplete. This implementation removes that main-
process synchronous traversal; the limits serve only as the Worker's resource protection and cannot masquerade as complete values.

## Feature Impact Brief

| Field            | Value                                                                    |
| ---------------- | ------------------------------------------------------------------------ |
| Developer intent | Low-interference, low-frequency reporting of local Spark data directory usage |
| Capability       | `capability.zcode-data-size-telemetry` / `capability.data-observability` |
| Change layer     | `commit-effect` + `persistence`                                          |
| Operating mode   | planning                                                                 |
| Primary seeds    | `getZCodeDataRootDir`, directory-scan Worker, idle scheduler, ARMS reporter |
| Out of scope     | UI, remote-machine `~/.spark`, free disk space, directory cleanup, conversation delivery |

### UI Surface Matrix

| User scenario            | UI entry | Shared implementation           | Display/draft owner | Default/inherit source  | Validation/gating         | Commit action     | Authority/persistence                   | Mode boundary           | Must remain isolated from                         |
| ------------------------ | -------- | ------------------------------- | ------------------- | ----------------------- | ------------------------- | ----------------- | --------------------------------------- | ----------------------- | ------------------------------------------------- |
| Desktop local data-usage telemetry | none | Desktop main scheduler + Worker | none | `getZCodeDataRootDir()` | due/idle/task/scan limits | ARMS `sendCustom` | Worker snapshot + local scheduler state | desktop app-global only | renderer, remote host, mobile replay, task stream |

### Shared And Divergent Behavior

| Concern   | Shared across surfaces         | Deliberately different                            | Why it matters for this change          |
| --------- | ------------------------------ | ------------------------------------------------- | --------------------------------------- |
| Data root | services path source of truth  | default/custom root only changes `data_root_kind` | Electron userData must not be treated as the business data root |
| Timing    | one app-global scheduler       | each device has stable jitter                     | Prevents concentrated IO and report peaks |
| Runtime   | main dispatches and reports    | Worker owns traversal                             | Avoids blocking Electron main |
| Delivery  | existing ARMS resource channel | remote/mobile receive nothing                     | Does not pollute continuous/replayable state |

### Feature Relationships

| Rank           | From                    | Semantic edge               | To                         | Condition                   | Why inspect it               | Evidence          |
| -------------- | ----------------------- | --------------------------- | -------------------------- | --------------------------- | ---------------------------- | ----------------- |
| must-inspect   | scheduler               | resolves-root-through       | `getZCodeDataRootDir`      | after dataBaseDir bootstrap | Custom data directory must take effect | code/spec |
| must-inspect   | Worker                  | returns-bounded-snapshot-to | Desktop main               | due and eligible            | main does not traverse directories | code/test |
| must-inspect   | Desktop main            | reports-through             | ARMS RUM                   | complete/partial result     | Single owner for credentials and device dimensions | code/test |
| should-inspect | Host runtime task count | gates                       | scheduler                  | Agent running               | Does not compete with user tasks for disk | code/test |
| invariant-only | data-size event         | must-remain-isolated-from   | conversation/task realtime | all modes                   | Never enters continuous/replayable | architecture/spec |
| invariant-only | local data root         | must-not-inspect            | remote `~/.spark`          | SSH/WSL/Docker/server       | Never touches remote user files | spec |

### State Owners And Commit Sinks

| State/fact       | Draft/display owner | Authoritative owner        | Commit command/service | Persistence/cache             | Evidence  |
| ---------------- | ------------------- | -------------------------- | ---------------------- | ----------------------------- | --------- |
| data root        | none                | services path config       | `getZCodeDataRootDir`  | setting/dataBaseDir           | code      |
| due time         | none                | Desktop scheduler          | timer decision         | dedicated userData state file | spec/test |
| idle eligibility | none                | Electron main observations | scheduler decision     | none                          | code/test |
| scan result      | none                | one-shot Worker            | worker message         | none                          | code/test |
| final event      | none                | Desktop main               | `armsRum.sendCustom`   | ARMS                          | code/test |

### Must-Preserve Invariants

| Invariant                                  | Surfaces/modes           | Proof needed             | Evidence         |
| ------------------------------------------ | ------------------------ | ------------------------ | ---------------- |
| no synchronous directory traversal in main | desktop all platforms    | scanner runs in Worker   | unit/build       |
| no user path/name in payload               | default/custom data root | exact payload test       | unit             |
| at most one successful report per 24h      | restart/long-running app | persisted scheduler test | unit             |
| running Spark task always blocks scan      | normal/fallback window   | state-machine test       | unit             |
| partial is distinguishable from complete   | limit/error cases        | scanner + payload test   | unit             |
| remote/mobile delivery unchanged           | local/remote/mobile      | no protocol/schema edits | static invariant |

### Codegraph Evidence

This environment does not provide the codegraph tool; live `rg` caller scans are used instead:

| Seed                                | Query        | Direct callers / key path                           | Depth | Interpretation                 |
| ----------------------------------- | ------------ | --------------------------------------------------- | ----- | ------------------------------ |
| `configureDesktopResourceTelemetry` | callers      | Desktop main ARMS-ready bootstrap                   | 1     | Existing resource reporter owner |
| `hostRunningTaskCountMap`           | callers      | Host task reporter → main map → app lifecycle count | 2     | Reusable running-task fact, no new queue |
| `getZCodeDataRootDir`               | callers      | services path source + local data writers           | 1     | Authoritative path of the measured directory |
| `perf_resource_disk_space`          | text callers | resource flush + monitoring docs/tests              | 2     | Retirement scope of the old wrong metric |

### Graph Drift Candidates And Delta

- The existing graph only has the generic `capability.data-observability`, lacking local data-directory size, Worker owner,
  low-interference scheduling, and remote/mobile isolation relationships.
- This implementation adds the `capability.zcode-data-size-telemetry` node, spec/code seeds, and the invariants above.

### Unresolved Questions

None. Directory definition, logical bytes, 24-hour cadence, device jitter, idle gating, 6-hour fallback, scan
limits, partial semantics, privacy fields, and the local-only boundary have all been confirmed by the user.

## Case Planning

### Boundary Decisions

| Boundary  | Decision                                | Includes                     | Excludes / prunes                 | Source              |
| --------- | --------------------------------------- | ---------------------------- | --------------------------------- | ------------------- |
| data root | `getZCodeDataRootDir()`                 | default/custom local root    | Electron userData、remote root    | user + code         |
| schedule  | 24h + device jitter                     | startup and long-running app | fixed wall-clock batch            | user                |
| idle      | 5min OS idle + app background + no task | 6h fallback                  | system-wide external probes       | user + architecture |
| scan      | Worker, 30s/200k cap                    | regular file logical bytes   | symlink targets/allocation blocks | user                |
| payload   | one primary size + quality metadata     | complete/partial             | path/name/task/workspace          | user + privacy      |

### Dimensions And Pruning

| Dimension       | Values / equivalence classes                     | Include?                | Reason                                |
| --------------- | ------------------------------------------------ | ----------------------- | ------------------------------------- |
| root            | missing/default/custom/nested files              | yes                     | path source and scan behavior         |
| due             | fresh/due/overdue >6h                            | yes                     | timing and fallback                   |
| activity        | idle/background, active/foreground, task running | yes                     | eligibility guards differ             |
| result          | complete/time limit/file limit/io error/failure  | yes                     | payload and retry semantics differ    |
| platform        | macOS/Windows/Linux                              | representative + static | Worker uses Node fs; no shell command |
| client/delivery | desktop continuous/mobile replayable             | pruned by invariant     | event never enters delivery pipeline  |
| remote kind     | local/SSH/WSL/Docker                             | pruned by invariant     | only local app-global data root       |

### Accepted Cases

| Case ID       | Setup                             | Action            | Assertions                                 | Evidence layers      | E2E status |
| ------------- | --------------------------------- | ----------------- | ------------------------------------------ | -------------------- | ---------- |
| DATA-SIZE-001 | nested regular files              | scan              | exact byte/file/directory counts, complete | filesystem + unit    | not-needed |
| DATA-SIZE-002 | more files than limit             | scan              | partial/file_limit, value is lower bound   | filesystem + unit    | not-needed |
| DATA-SIZE-003 | zero time budget                  | scan              | partial/time_limit                         | filesystem + unit    | not-needed |
| DATA-SIZE-004 | due + idle + background + no task | scheduler check   | one scan/report, persist success           | state machine + unit | not-needed |
| DATA-SIZE-005 | due + user active before 6h       | scheduler check   | no scan, retry in 5min                     | state machine + unit | not-needed |
| DATA-SIZE-006 | overdue wait >=6h + no task       | scheduler check   | fallback scan despite foreground activity  | state machine + unit | not-needed |
| DATA-SIZE-007 | any due state + task running      | scheduler check   | no scan                                    | state machine + unit | not-needed |
| DATA-SIZE-008 | partial result                    | build/send event  | primary bytes + quality fields, no path    | payload + unit       | not-needed |
| DATA-SIZE-009 | recent persisted success          | restart scheduler | no report before 24h+jitter                | persistence + unit   | not-needed |
| DATA-SIZE-010 | report reservation write fails    | due collection    | scan may finish, but no event is sent      | state machine + unit | not-needed |
| DATA-SIZE-011 | task starts before final send     | finish scan       | abort without reporting                    | state machine + unit | not-needed |
| DATA-SIZE-012 | restart inside daily jitter       | restore scheduler | wait until effective due time              | persistence + unit   | not-needed |
| DATA-SIZE-013 | persisted state read/parse fails  | start scheduler   | no scan/report; retry state read after 6h  | persistence + unit   | not-needed |

### Planning Handoff

| Item             | Destination                   | Status     |
| ---------------- | ----------------------------- | ---------- |
| Spec update      | this file + performance docs  | complete   |
| Case catalog     | Accepted Cases above          | complete   |
| Coverage matrix  | non-UI/non-conversation       | not-needed |
| Decision backlog | none                          | complete   |
| E2E handoff      | bounded local worker behavior | not-needed |
