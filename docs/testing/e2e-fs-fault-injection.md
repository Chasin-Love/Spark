# E2E FS Fault Injection

Goal: provide stable, reproducible filesystem error injection for environment faults outside the conversation area, so cases like `ENOSPC`, `EACCES`, corrupt snapshots, and log write failures can be reproduced locally, in CI, and in Docker with the same protocol, instead of relying on a real disk filling up or manual permission changes.

Related cases:

- `D01`: session history write `ENOSPC`
- `D02`: workspace file write `ENOSPC`
- `D03`: provider/settings save `EACCES`
- `D04`: startup-restored session snapshot corruption
- `D05`: log/artifact write failure

## Injection boundary

Filesystem faults can only be enabled in test run state. By default only injection configs under `SPARK_ENV=test` are accepted; if a special debug build ever needs it, `SPARK_E2E_FS_FAULTS_ALLOW=1` must be set explicitly, preventing a user production environment from getting errors injected due to leftover environment variables.

The first stage provides a standalone helper and first hooks into atomic config write entries like `atomicWriteText`. The follow-up integration order:

1. provider `config.json` atomic write: integrated, covering `D03`'s core save path.
2. settings `setting.json` direct write: integrated, covering `D03`'s app settings save path.
3. provider display order direct write: integrated, covering provider preference save failure.
4. SQLite session DB open: integrated, covering the database failing to open at startup/recovery, serving `D04`.
5. SQLite session history write: `sqliteRun` integrated, covering write failures in `saveMessage` / `savePart` / `createSession`, serving `D01` and compact marker writes.
6. workspace tool file write: integrate the `createParents`, non-atomic direct write, and delete boundaries of `NodeFileSystemAdapter.writeTextFile`, serving `D02`; the default `atomic: true` temp write, chmod, sync, rename, and fallback do not hook the fault injector.
7. tool artifact sink: integrate `NodeToolArtifactStore`'s directory creation and text/binary artifact writes, serving `D05`'s artifact branch.
8. CLI log sink: integrate `NodeLoggerFactory`'s log directory creation and JSONL append, covering `D05`'s CLI log write branch.
9. desktop main log sink: integrate the appends of the main process's ordinary logs and the web remote control dedicated log, covering `D05`'s desktop main-process log write branch. A startup-time log directory creation failure keeps the existing behavior; changing that to full error swallowing would need the product expectation confirmed separately.

### Workspace atomic write notes

The default `atomic: true` path of `NodeFileSystemAdapter.writeTextFile`: write a temp file, copy the original file's permissions, sync, rename; if that atomic path fails, the temp file is cleaned up and it falls back to an `O_TRUNC` non-atomic write of the target file. Under exceptional disk errors like `ENOSPC` / `EIO`, this fallback may truncate an existing target file; the current file tools permission regression temporarily accepts this behavior.

To keep the test-only `SPARK_E2E_FS_FAULTS` from polluting this prod logic, the workspace default atomic temp write / rename gets no fault hook. If `D02` needs to simulate a workspace write failure stably, it should use the `atomic: false` direct write, parent-directory creation, deletion, or another already-integrated storage boundary; whether to reintroduce a dedicated test seam for the default atomic path needs the product semantics confirmed separately first.

## Configuration format

Environment variable: `SPARK_E2E_FS_FAULTS`

The value is a JSON array, each rule describing one fault equivalence class:

```json
[
  {
    "id": "D01-session-history-enospc",
    "code": "ENOSPC",
    "operations": ["writeFile", "rename"],
    "pathIncludes": "/.spark/",
    "maxMatches": 1,
    "message": "Injected ENOSPC while persisting session history"
  }
]
```

Field meanings:

| Field | Meaning |
| --- | --- |
| `id` | stable case id or fixture id, must be non-empty |
| `code` | Node-style error code, e.g. `ENOSPC`, `EACCES`, `EPERM` |
| `operations` | matched fs / storage operations; supports `mkdir`, `writeFile`, `appendFile`, `rename`, `rm`, `sqliteOpen`, `sqliteRun`, `any` |
| `pathIncludes` | path-substring match; paths are uniformly normalized from `\` to `/` |
| `pathEndsWith` | path suffix match |
| `pathRegex` | regex match on the normalized path |
| `maxMatches` | maximum hit count; default `1`; `0` means unlimited hits |
| `message` | a readable description of the injected error |

Matching rules:

- A missing `operations` is equivalent to `["any"]`.
- When `pathIncludes` / `pathEndsWith` / `pathRegex` are all missing, all paths match.
- When multiple path conditions are present, all must be satisfied.
- `maxMatches` triggers only once by default, preventing one fault case from accidentally polluting later unrelated writes.

## Error objects

The errors thrown by the injector must keep the Node `ErrnoException` shape:

```ts
{
  code: "ENOSPC",
  syscall: "writeFile",
  path: "/tmp/workspace/.spark/session.json",
  sparkFsFaultId: "D01-session-history-enospc"
}
```

This way the product layer can handle them by real error code, and the E2E artifact can locate the rule that hit.

## Acceptance evidence

Every storage fault E2E keeps at least this evidence:

| Layer | Evidence |
| --- | --- |
| UI | user-visible error, button states, whether queue/runtime match product expectations |
| Runtime | `activeInputId`、queue、session status、compact marker |
| Files | whether the target file is missing, partially written, corrupted, or recovered |
| Log | error code and recovery logs for the same `sessionId` / `inputId` |
| Fault artifact | the hit `id`, `operation`, `path`, `code`, and hit count |

## Current status

The first stage has frozen the injection protocol and the helper unit tests, and hooked the injection points into `atomicWriteText` used by provider/config, `setting.json` direct write, provider display order write, SQLite session DB open, SQLite session history write, workspace tool parent-directory creation / non-atomic direct write / deletion, tool artifact write, CLI JSONL log write, and desktop main log append; `D01-D05` remain `decision-needed`, and having injection capability does not count as product case coverage. Only when a business write point is hooked into the helper and the corresponding case has an explicit setup/action/assert can it be marked `covered` in the coverage matrix.
