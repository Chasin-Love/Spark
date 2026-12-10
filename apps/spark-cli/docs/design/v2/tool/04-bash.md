# Bash Tool

## Current execution contract (2026-09-07)

This direct-write refactor follows the root `docs/bash-background-parity.md`: POSIX append/no-follow, Windows w,
stdout/stderr share one opened fd; a 5 GiB / 5 second soft threshold; settlement on root exit, without waiting for pipe EOF.
Foreground large output keeps the full file, reads the head 30,000 bytes by default (max 150,000) and returns the full file path; there is no longer a
64 MiB artifact truncation. Foreground small output and over-limit files keep the best-effort cleanup, and background keeps the file.
Progress tail-reads 4 KiB, extracts a 5/100 line preview, the byte count and the estimated total line count, and enters events and the `outputPreview`
V4 tool row. Desktop shows only the preview body, not the line count/byte count; the TUI is unchanged, and a running TaskOutput still reads the head while a terminal one reads the tail.
2026-09-08: an ordinary terminal Bash with partial output / a retained file gains a strict `bash_output` display, carrying a bounded head body, a real truncation flag and an optional canonical file path; Desktop shows a partial output hint and a file entry, and does not parse the model envelope.

## Positioning

`Bash` executes shell commands and returns the output. Although it is called Bash, it plays the role of a general shell execution tool.
The provider-visible output takes this document's "Model result mapping rules" as its baseline.

## Input contract

The `Bash` input is a strict object:

| Field | Type | Required | Description |
| --- | --- | --- | --- |
| `command` | `string` | Yes | The command to execute |
| `timeout` | `number` | No | Foreground wait budget in milliseconds, capped by a maximum; once the task is submitted to the background, the budget is void immediately |
| `description` | `string` | No | A human-readable active-voice description, used for the UI and permission descriptions |
| `run_in_background` | `boolean` | No | Whether to turn it into a background task. The start result returns the task ID and the output file path; after completion a short notice is injected to the model |
| `dangerouslyDisableSandbox` | `boolean` | No | Request to bypass the sandbox, subject to policy control |

`timeout`, `run_in_background` and `dangerouslyDisableSandbox` in the provider-facing JSON Schema
are still `number` / `boolean` respectively, but runtime validation accepts common semantic outputs, for example
`"30000"`、`"true"`、`"false"`、`"1"`、`"0"`。

`argv`, `cwd` and `env` are not model-visible input of the Bash tool. The model is only responsible for composing the shell command; the working directory
comes from the session cwd, the environment variables use the execution adapter's default inheritance policy, and the session context variables are set on top of it:
`CLAUDE_CODE_SESSION_ID`, `CLAUDE_SESSION_ID` and `SPARK_SESSION_ID` are the current session ID,
and `CLAUDE_PROJECT_DIR` and `SPARK_PROJECT_DIR` are the session workspace root (the working directory when the session was created, not changing with `cd`).
This set of variables is consistent with the hooks' plugin environment, and is relied on after a custom command `!` block is handed to Bash, and when a plugin script reads them in its
own process. `ExecutionPort` may keep
`argv/cwd/env` for hooks, internal runners or later non-model calls, but they must not be exposed to the model through the Bash tool schema.

Internal fields such as `_simulatedSedEdit` do not enter the model schema. If Spark supports internal extension fields, they must be kept separate from the model-visible schema, to prevent bypassing permissions or the sandbox.

## Output contract

Output:

| Field | Type | Description |
| --- | --- | --- |
| `stdout` | `string` | The stdout/stderr of the Bash command merged in the Node `data` callback order |
| `stderr` | `string` | execution framework errors, timeout/cancel information or a shell reset hint |
| `rawOutputPath` | `string?` | The raw path of large MCP output |
| `interrupted` | `boolean` | Whether it was interrupted |
| `isImage` | `boolean?` | Whether stdout is image data |
| `backgroundTaskId` | `string?` | Background task ID |
| `backgroundedByUser` | `boolean?` | Whether the user manually moved it to the background |
| `assistantAutoBackgrounded` | `boolean?` | Whether it was automatically moved to the background by assistant mode |
| `backgroundSessionCwd` | `string?` | When a command moved to the background would change directory, records the session cwd at that time (this execution's cwd); the model text uses it to say the session cwd is unchanged |
| `backgroundInSyncSubagent` | `boolean?` | The background command belongs to a synchronously started subagent (the parent session started it with a foreground Agent); the model text uses it to say there will be no notification after the final reply |
| `dangerouslyDisableSandbox` | `boolean?` | Whether a sandbox bypass was requested |
| `returnCodeInterpretation` | `string?` | Interpretation of a special return code |
| `noOutputExpected` | `boolean?` | Whether no output is expected on success |
| `structuredContent` | `any[]?` | Structured content blocks |
| `persistedOutputPath` | `string?` | Path where large output was written to disk |
| `persistedOutputSize` | `number?` | Original size of large output |
| `ghRateLimitHint` | `string?` | A system-reminder appended for the model when the raw stdout of a foreground `gh` result that did not fail hits a rate limit |

The model-visible result needs handling:

- `Bash` must implement a dedicated `formatModelContent`; the model-visible tool result is by default plain text of stdout/stderr joined together, and not a `BashOutput` JSON string.
- Bash asynchronously opens the canonical output before spawn, and stdout/stderr share the same fd; after spawn the parent process closes the fd.
  It does not go through the Node collector and does not append redirection to the user's command. On a POSIX host it uses append/no-follow/0600,
  Windows uses "w" (the same for Git Bash and CMD); switching between foreground and background does not reopen the file.
- An open failure is settled as spawn_error; a child process write failure is reflected by its exit result. On a terminal empty stdout, a non-zero exit and
  not 137, statfs is run on the output directory, keeping the existing space/inode output-loss diagnostics.
  persistOutput="always" keeps the identity of a zero-byte file; other small outputs are read back and the redundant file is deleted on a best-effort basis.
- The Windows append-only handle once triggered MSYS compatibility problems; after switching to the Windows "w" open mode
  and verifying it, ordinary Bash uniformly uses direct file output. Generic argv/Hook keep using the pipe/collector.
- On the success path, the `<claude-code-hint ... />` line must be stripped before the model-visible stdout; hint stripping comes before later handling such as image / stale read / gh rate-limit.
- Image output is turned into an image content block; if it cannot be recognized as a supported image block, it falls back to text. There are three recognition conditions: the type declared by the data URI must agree with the magic bytes detection result (only PNG, JPEG, GIF, WebP are accepted); the actual byte count of a WebP must not be smaller than the total file length declared by the RIFF header (length field + 8); when a resize adapter is configured (the production chain always injects one), the resize must succeed. Any resize failure (a decode failure, or a budget/request failure such as `too_large`, `invalid_request`, `unsupported`, `empty`) falls back to text. It cannot be let through on magic bytes alone: a truncated or corrupted image with an intact header, sent as an image block, would be rejected by the provider, and the bad image is replayed with the session history so that all later requests fail. The cost is that a few legitimate images that the resize adapter cannot decode also fall back to text. The type consistency check is needed for two reasons: the resize adapter passes WebP through unchanged without decoding; for other formats it decodes by content but returns the original bytes under the declared type. WebP is not decoded, so truncation is checked separately. These conditions can detect truncation (except when a GIF is missing only its trailing terminator byte), but cannot detect all corruption: WebP is not decoded; JPEG and GIF decoders are error tolerant, and a partly corrupted image is still sent as an image. When a stdout artifact exceeds 20MB only the inline preview is read, and the preview is already truncated: a PNG, JPEG or GIF decode failure, or a WebP that is too short, falls back to text.
- On interruption or user cancellation, `<error>Command was aborted before completion</error>` is appended after the stderr section, so the model can reliably recognize the unfinished state.
- A hard timeout (a foreground command whose first token is `sleep` reaches its budget, structured `status: "timed_out"`) is projected as a failure result, `is_error: true`, without the `<error>` marker above. The body is, in order, `Exit code <exitCode>` (fixed at 143 for the Bash direct-write output path, the same on all three operating systems), `Command timed out after <duration>`, and the collected output:

  ```text
  Exit code 143
  Command timed out after 1s
  ```

  The output is the same as a failure result, keeping leading blank lines: no hint line stripping, no image conversion, no gh rate limit hint, no `<persisted-output>`; when too long, head and tail are kept per the "failure result" entry below.

  The duration is formatted by the Bash projection from the timeout milliseconds actually in effect for this call, not the adapter's generic wording: under 1 minute it is whole seconds rounded down (0 is `0s`, under 1ms is `0.0s`, 50ms is `0s`, 1500ms is `1s`); at 1 minute and above it carries by rounded seconds, written as `Xm Ys`, `Xh Ym Zs` or `Xd Yh Zm` (120000ms is `2m 0s`, 600000ms is `10m 0s`, 3600000ms is `1h 0m 0s`). The wording for moving to the background on timeout is unchanged (see `timedOutAfterMs` below).
- The provider-neutral mapper itself writes `is_error` only from `interrupted`; Spark's production chain does not throw for a non-zero exit, so the provider-visible projection layer must mark an ordinary failure result as error and output `Exit code N` + stdout/stderr text. A semantic non-zero exit such as `grep` with no match, `diff` with differences, or a `test` condition being false is still not a provider error.
- A failure result does not go through `<persisted-output>`: the body is `Exit code N`, inline stdout (the first 30000 bytes, keeping leading blank lines and removing only trailing whitespace), and stderr joined by lines and trimmed, without background, stale read or gh rate limit hints. When the total length exceeds `10000 + 1024` characters the first 5000 and last 5000 characters are kept, with the middle replaced by `\n\n... [K characters truncated] ...\n\n` (K is the number of characters removed). This body is already bounded by characters, and Bash declares it with `isModelContentBounded`; the generic serializer no longer writes it to disk or truncates it by the 30000-byte `resultBudget`. stdout collects only the first 30000 bytes, so what the model sees is the head and tail within those 30000 bytes; the part beyond (including the true ending) is not visible and no file path is given. The head and tail body of multi-byte text (for example Chinese) may exceed 30000 bytes and is also inlined as is. A success result is still written to disk by the 30000-byte budget as before.
- `staleReadFileStateHint` is a stable model-facing hint and must be appended as a text segment; it must not be lost because the result is no longer JSON-ified.
- Large output of a success result is written to tool-results / the execution artifact (a failure result is not written to disk, see the previous item), and only a `<persisted-output>` style preview, the full path and the original size are given; the full JSON or large stdout is not fed back into the model context. Whether the persistence comes from the execution adapter's output artifact or from the generic serializer's `resultBudget` artifact, Bash must go through the same Bash-specific provider-visible projection.
- A background task returns the task ID and the output path, and the model-visible text should say the task is still running in the background and where the output is written.
- A background task start return must contain a canonical output path that can be `Read` immediately; even if the command has not yet written any
  byte, the adapter must create that file before spawn. A new Bash execution no longer generates a second stderr log file;
  the historical split-path fields are only for compatible reading and must not be exposed to the provider at the same time.
- When a background task is registered in the task registry, the original command text is stored separately. It is used when compaction restores a running background command, with the wording in the "background task state" of [rewind-compact](../rewind-compact.md).
- After a background task completes, fails, times out, is cancelled or stops on an output limit, the runtime needs to inject a short `<task-notification>` into the message history of the next model request. The notice contains only `task-id`, an optional `tool-use-id`, the status, a summary and the output file path, not the full stdout/stderr; when the model needs to read the log it keeps calling `Read`.
- Fields such as the structured `status`, `exitCode`, `stdoutBytes` and artifact path are kept in the structured output, events, UI, Spark app-server and debug; they should not become the main form of the model-visible result.
- App tool card (the V4 projection and the legacy snapshot path are the same): the failed notice of a background command overrides the start ACK and is written as a standard tool error. The Execute card shows the notice summary `Background command "<description or command>" failed with exit code <N>` (with `with exit code <N>` omitted when there is no exit code), and no longer shows the command output or the start ACK; the output is still in the output file.

### Model result mapping rules

The rules below are the basis for mapping the model-visible result, and the Spark tests need to cover the following cases:

- When `structuredContent` is non-empty it is returned directly as the tool result content, with higher priority than `isImage`, stdout, stderr, the background text and the hint fields.
- When `isImage=true`, an image content block is returned only when stdout is a recognizable `data:image/*;base64,...` and the image type is supported; otherwise it falls back to the plain text path. The handler sets `isImage=true` only when the declared type agrees with the magic bytes, the actual byte count of a WebP is not smaller than the total file length declared by the RIFF header (length field + 8), and the resize succeeded (when a resize adapter is configured); on a resize failure (including a decode failure), a type mismatch or a truncated WebP, `isImage=false` and stdout keeps the original data URI text.
- Plain text stdout first runs `replace(/^(\s*\n)+/, "")` to remove leading blank lines, then `trimEnd()` to remove trailing whitespace; stderr uses `trim()`.
- `persistedOutputPath` generates the `<persisted-output>` text only in a non-background text result. The preview takes the first 2000 characters of the normalized stdout, truncating where possible at the last newline after the first half; the size text uses base-1024, space-free `bytes` / `KB` / `MB` / `GB`, for example `2KB`. When the serializer additionally writes an artifact because of `resultBudget`, it must also call the Bash-specific persisted projection and not the generic tool output text; but if the over-budget content comes from `structuredContent`, the projection must not pass the full structured blocks through again, and should keep the artifact preview.
- When `interrupted=true`, `<error>Command was aborted before completion</error>` is appended after the stderr section and the mapper marks it as error; a hard timeout is the exception, going through the failure result projection without this marker. An ordinary failed command and a hard timeout are alike provider-visible error results; Spark generates this result in the projection layer and does not rely on the mapper's `exitCode` judgment.
- `backgroundTaskId` produces three wordings: ordinary background, user-initiated backgrounding and assistant-mode auto-backgrounding. The ordinary background wording must contain "still running / you will be notified on completion / use Read to view the output file"; the assistant-mode auto-backgrounding wording must contain the 15s blocking budget and a suggestion to use a subagent or `run_in_background` for long tasks.
- When a foreground command is moved to the background after reaching its timeout budget (structured field `timedOutAfterMs`, the timeout in milliseconds actually in effect, possibly fractional), the first sentence of the ordinary background wording changes to `Command did not complete within its <N>s timeout and was moved to the background (ID: <id>).`, where N is the rounded number of seconds (at least 1); the output path, completion notice and Read hint after it are unchanged. When an old version reads `timedOutAfterMs`, the strict `BashOutputSchema` fails to parse and the tool card falls back to JSON text display without an error (session-persistence.md "Old versions reading new data").
- In a result that did not fail, `staleReadFileStateHint` and `ghRateLimitHint` are both appended at the end as separate text segments, and must not be lost because the Bash result is no longer JSON-ified; `ghRateLimitHint` is computed only in foreground results from the raw stdout. The provider-visible error text of a failure result does not append these two segments.
- For a command moved to the background inside a synchronous subagent (`backgroundInSyncSubagent: true`), the `You will be notified when it completes.` in the background text is replaced with: `If it exits while you are still working you will be notified, but it is terminated when you give your final response and no notification can follow that — so do not end your turn to wait for it; if you need its result, wait for it before giving your final response.`. It applies to both explicit backgrounding and timeout-to-background, and the other sentences are unchanged. "Synchronous" is decided when the subagent starts: for a subagent the parent session started with a foreground Agent, all its background commands use this sentence, including after a mid-run switch to the background (sent immediately, foreground timeout); a subagent started in the background or resumed by SendMessage uses the ordinary text. The part of this sentence that holds for Spark: a subagent seals its own background notifications when it ends, and there is no notification after the final reply (`07-subagent.md`); Spark does not terminate these processes when a subagent ends normally, and they keep running until they finish or until the subagent background Bash maximum run time. The main session does not add this sentence.
- When a command moved to the background will change directory (`backgroundSessionCwd` has a value), one sentence is appended after a line break at the end of the background text: `Session cwd remains <cwd>; directory changes made by the backgrounded command do not apply to subsequent commands.`. It applies to both explicit backgrounding and timeout-to-background. Decision: any simple command name after command parsing (with the `command`, `builtin`, `noglob` prefixes removed) is `cd`, `pushd`, `popd` or `chdir`; the inside of a subshell `( … )`, `{ …; }` and control structures is not expanded. It is not added when the command exceeds the parse length limit or parsing throws; when only some statements fail to parse, the decision uses the commands that were parsed. This sentence holds for Spark: a background command does not write back the session cwd when it ends (only foreground successful commands write back on the main thread). When an old version reads `backgroundSessionCwd` it is the same as `timedOutAfterMs`: strict schema parsing fails and the tool card falls back to JSON text display.
- Even if a background result carries `persistedOutputPath`, the model-visible content uses only the background description text and does not generate `<persisted-output>`.
- `bash_progress` / tool JSX update, the user-initiated backgrounding entry and `_simulatedSedEdit` belong to the runtime / UI / internal surface; the provider-visible conformance suite covers only the final tool result content, and end-to-end event capabilities should live in a separate runtime suite.

## Behavior semantics

Core flow:

1. Validate the input schema; then `validateInput` intercepts a foreground long sleep (see "Foreground sleep interception" below), before hooks and permissions.
2. Dynamically decide whether it is read-only. Only a command that passes readonly command validation is concurrency-safe.
3. Parse the command for permission matching. A complex, unparseable or suspicious command goes to ask by default.
4. Decide whether to sandbox from the sandbox config, exclusion rules and `dangerouslyDisableSandbox`.
5. Normalize the session cwd to an absolute path and use it as the command working directory; the Bash tool input does not accept a custom `cwd`.
   After the command ends, if the captured cwd is inside the workspace, it is written back to the session cwd as the workspace root's spelling plus a relative path; when it leaves the workspace, the workspace root is written back as is. Different spellings of the same directory (symlink, `/private` alias, drive letter case) are written back with the same spelling as the root, so the environment announcement does not treat it as a directory change.
6. Call the unified shell adapter and execute `command` in shell mode.
7. The default foreground wait budget follows the configuration; the input may override it but cannot exceed the maximum; after a background submission the budget must be cleared.
8. After the progress threshold is exceeded, the progress stream starts.
9. Support `run_in_background` and record a background task.
10. Support the user or the assistant automatically moving a long task to the background.
11. After the command completes, interpret special return codes, and track git operations and code indexing use.
12. Handle stdout/stderr, sandbox violation annotations, image output and large output written to disk.
13. Return the structured output.

### Foreground sleep interception

Waiting a fixed duration in the foreground holds up the whole turn, and the model cannot see changes in the meantime. To wait for a condition it should use a background until loop, and to wait for an already started command it should use
`run_in_background`; both notify the model when they finish. So the `validateInput` of Bash rejects a foreground command that starts with a long sleep:

- Only the first top-level element is looked at. The command is parsed by unbash, expanding the top-level `;`, newline, `&`, `&&`, `||`, `|`, `|&`, and the first element is the sub-command to look at.
  A simple command has its redirections removed (`sleep 30 > /dev/null` is judged as `sleep 30`), and keeps leading assignments (`FOO=1 sleep 30` is let through);
  a subshell, `{ …; }`, a control structure and a pipeline with `!` or `time` (`! sleep 30`, `time sleep 30`) are judged by their original text,
  so they do not match. When the command exceeds 10,000 characters or has parse errors, the whole command is judged.
- After trimming leading and trailing whitespace the first element matches `^sleep\s+(\d+(?:\.\d*)?)\s*$`, the number is taken by `parseFloat`, and it is rejected when `>= 25`.
  `sleep 25s`, `sleep .5`, `/bin/sleep 30`, `timeout 40 sleep 30` and `echo a; sleep 30` are all let through.
- There are only two rejection reasons: when this is the only element it is `standalone sleep N`; when other elements follow it is `sleep N followed by: <remaining elements>`,
  with the remaining elements each trimmed and joined by a single space (operators are not kept). N is output by `parseFloat`, and `sleep 25.0` is shown as `25`.
- Skipped: `run_in_background: true`; the execution port does not support the Bash background lifecycle (when background is unavailable there is no alternative to point to);
  the shell is `cmd` or `legacy-shell` (the command is not Bash syntax, the Bash AST cannot judge it, and the until loop in the rejection text is not usable either;
  an uninitialized shell choice is treated as posix, the same as the guarded match). The main session, subagents and headless are all intercepted.
- The result is a handler failure, errorCode 10, wrapped by the executor in `<tool_use_error>…</tool_use_error>` with `is_error`:

```text
Blocked: standalone sleep 25. To wait for a condition, run an until-loop with run_in_background: true (e.g. `until <check>; do sleep 2; done`); you are notified when it exits. To wait for a command you started, use run_in_background: true. Do not chain shorter sleeps to work around this block.
```

- A rejected command does not run the PreToolUse hook, does not request permission and does not start a process (the `validateInput` boundary of the executor, see
  "Wrapping and wording of tool errors" in 00-tool-change-chain.md). After a PreToolUse hook rewrites the input, the executor only re-validates against the schema
  and no longer runs `validateInput`, so a long sleep produced by a hook rewrite is not intercepted.
- Not affected: a foreground sleep shorter than 25 seconds, timeout-to-background (a command whose first raw token is `sleep` still does not enter timeout-to-background, see the root
  `docs/bash-background-parity.md`), hard timeout, and background commands.

## Prompt constraints

The Bash prompt has several kinds of strong constraints on the model:

- The main agent does not get `Glob/Grep` directly; searching repository file names or content is preferably delegated to `Agent(subagent_type=Explore)`.
- `Glob/Grep` are available only inside the Explore child runtime; the main Bash prompt must not ask the model to call a search tool that does not exist.
- Prefer `Read` for reading files, and do not read files or images through `cat/head/tail/base64/file`.
- Prefer `Edit` for editing files, and do not use `sed/awk/perl -pi` to modify files.
- Prefer `Write` for writing files, and do not create files with a shell heredoc, `echo >` or redirection.
- To explain something to the user, reply directly with text; do not use `echo/printf` in place of a natural language answer.
- Bash is mainly for running tests, builds, package managers, git/gh, system commands, scripts and shell operations not covered by a dedicated tool.
- Multiple independent commands may be issued as parallel Bash tool calls.
- Use `&&` only for commands with dependencies.
- Avoid unnecessary sleep: wait for a condition with a background until loop, wait for an already started command with `run_in_background`; a foreground sleep of 25 seconds or more is rejected by
  `validateInput` ("Foreground sleep interception").
- A git destructive operation must have an explicit user instruction.
- Do not skip hooks or signing unless the user explicitly asks.
- In sandbox mode use `$TMPDIR` for temporary files, and do not write to `/tmp` directly.

The Spark prompt may be shorter, but these constraints should become tool policy and tests, and not rely on the prompt alone.

The provider-visible description includes "Command output is displayed to you, not reliably to the user.",
the `timeout` line and "max 600000 for a foreground command" in the parameter description (a background submission clears the foreground deadline, and the limit constrains only the foreground),
and the paragraph "Say what the command does in plain words…" in the `description` parameter. The Git section does not require
appending a signature line at the end of a commit/PR: Spark does not emit a signature line.

There are three more fixed pieces of wording in the description (2026-11-15):

- The cd line states the carry-over rule (behavior is in step 5 of "Behavior semantics" above, unchanged):
  "- \`cd\` carries to the next call only in the main session, if the command succeeds and ends inside the working
  directories. Outside them the shell returns to the start folder; otherwise it stays where it was. Prefer absolute
  paths — \`cd\` in a compound command can trigger a permission prompt. Shell state (env vars, functions) does not
  persist; the shell is initialized from the user's profile."
- One sentence is added at the end of the `run_in_background` line: "Foreground \`sleep\` of 25 seconds or more is blocked; to wait on a condition,
  run an until-loop with \`run_in_background\`." ("Foreground sleep interception").
- The Git section adds a line after the `gh` line and before "Commit or push only…": "- GitHub notifies the owner of any \`@name\` written
  in a PR, issue, or comment. Write a bare \`@name\` only for a real login you mean to notify. Put roles,
  placeholders, and code (\`@human\`, \`@reviewer\`, \`@types/node\`) in backticks or drop the \`@\`, even when copied
  from project files."

The three are the same in the main session and subagents, and do not vary by model or by whether `gh` is available (they are folded by line above, and in practice each is a single line).

## Permission model

`Bash` is a dynamic permission tool:

- `isReadOnly(input)` is decided by command parsing and readonly validation.
- `isConcurrencySafe(input)` equals the read-only decision.
- command permission supports exact, prefix and wildcard.
- A compound command must be split into sub-commands, and a hook or deny rule matching any sub-command must trigger.
- When it cannot be parsed safely, is too complex or contains dangerous semantics, it fails closed to ask.
- A deny rule must not be downgraded to ask by a complex command.
- The sandbox is an independent boundary and is not the same as WebFetch's pre-authorized domains.
- `dangerouslyDisableSandbox` takes effect only when policy allows it and the user approves.

Spark should split shell permission into three layers:

- `ShellParserPort`: cross-platform parsing of shell commands and extraction of the argv view needed for audit/permissions.
- `ShellPermissionPolicy`: rule matching, dangerous semantics and the readonly decision.
- `ExecutionPort`: actually runs the command and handles timeout, cancel, stream and sandbox.

### Direct adb execution admission

Direct adb is permitted without Android MCP. The security boundary is the
workspace executable path, not the adb name or plugin availability.

Before starting any foreground/background process, Bash finds statically known
adb command words with the parser of the selected dialect: POSIX/Git Bash or
CMD. `legacy-shell` is only the POSIX `/bin/sh` fallback (Windows no longer
produces it), so it uses the POSIX parser only. Quoted arguments, heredoc bodies
and other argument text are never treated as adb command words and are not
rewritten.

The execution adapter resolves each word asynchronously. Explicit paths are resolved against
the invocation cwd; bare names search configured/default Android SDK locations
before absolute PATH entries. Empty, relative, and workspace PATH entries are
skipped; no `where`, `which`, or workspace executable is run during discovery.
Both the lexical candidate and its canonical real path must be outside the
workspace root (including its real path). A workspace symlink to an external SDK
is still workspace-controlled and is rejected; an external symlink into the
workspace is rejected too.

Bash substitutes only the executable word with the checked, quoted canonical
absolute path. This pins the check and execution to the same target, including
bare adb on CMD, where a second search would otherwise select cwd first. All
identified invocations are checked before any segment of a compound command runs.
SDK/PATH lookup uses the execution adapter environment; it does not run shell
startup files to discover dependencies. A shell-only PATH change can be handled
by using the installed SDK's absolute path. Relative paths are pinned to the
invocation cwd, not guessed from preceding shell `cd` or wrapper state changes.

```text
Bash input → existing permission flow → identify direct adb words
  → execution adapter resolves paths and checks workspace ownership
    ├─ workspace path → PermissionDenied (workspace-adb-blocked), no process
    ├─ external executable → substitute its canonical absolute path → execute
    └─ missing executable → actionable SDK/PATH error, no workspace fallback
```

Approval cannot bypass workspace rejection. Foreground and background share the
same preparation. CMD `@` prefixes and `call`, POSIX `command`/`exec`, and already
supported transparent wrappers retain their parsing behavior. Source spans keep
CMD syntax prefixes separate from quoted literal `@` file names. Arguments,
redirections, command order, normal build commands and project scripts are not
rewritten. Lookup-only `command -v/-V adb` and ordinary mentions of adb remain
unchanged. Paths that cannot be safely represented in CMD return an explicit
configuration error instead of allowing command expansion to change the target.

This remains a bounded check for literal direct invocations. Script bodies,
interpreter programs, dynamic expansion and unsupported shell syntax are not
inspected; permitted project scripts retain their existing capabilities. It is
not a subprocess sandbox. Android MCP keeps its independent SDK/PATH hardening
and is optional. iOS is unchanged.

Regression covers workspace relative/absolute adb, CMD prefixes, compound
commands, external SDK paths and bare names, symlinks in both directions,
workspace/relative PATH entries, missing SDK, all approval modes, and both
execution paths. Real-process fixtures first prove the fake binary's marker
works, then prove denied calls never create it, allowed SDK calls succeed, and
normal Node scripts and a TypeScript build still run. Windows fixtures use native
executables and cover CMD plus Git Bash when installed. Portable CMD parsing
checks do not count as native Windows acceptance.

Run `pnpm --filter @spark/core exec vitest run tests/bash-adb-admission.test.ts`
after building the CLI dependencies. The build fixture is a project build script,
not a complete Android Gradle build. This change narrows the original all-adb product rule without reverting the
MCP resolver fix or allowing project-controlled adb binaries.

### read-only Bash allowlist

When the runtime selects `cmd` or `legacy-shell`, **the Bash AST must not be used to decide read-only**: for example
`type # & python script.py` leaves only `type` in the Bash AST, while CMD still runs the Python after it.
These two shells do not use the Bash AST to derive read-only or prefix/wildcard allow; the suggested authorization saves only the full command.
Full-command and tool-level explicit authorization, yolo/guarded, and existing deny/ask matches are kept; guarded's dangerous command decision comes before the read-only decision.
CMD sub-command deny matching keeps its original syntax boundary; POSIX/Git Bash and old internal calls that pass no selection are unchanged.

Read-only is now decided conservatively by `bash-cmd-readonly-policy.ts` under **CMD syntax** (2026-11-13), better to miss a pass than to wrongly allow:

- **Applies only when the actual executor is cmd.exe**: on Windows `dialect=cmd` and `path` matches Node's
  `/^(?:.*\\)?cmd(?:\.exe)?$/i` (only for this kind of shell does Node start with `/d /s /c`), or `dialect=legacy-shell`
  (the adapters fall back to `ComSpec ?? cmd.exe`, which likewise must match that regex). `legacy-shell` on POSIX is `/bin/sh` and still gets no read-only.
  From 2026-11-17 the Windows fallback directly produces `dialect=cmd`, `path=ComSpec ?? cmd.exe`, and the decision result is unchanged; the Windows `legacy-shell`
  branch remains only for compatibility and will be cleaned up separately.
  A file name only decides Node's start arguments and cannot prove the file is CMD, so the shell must also be a full path with a drive letter that, after realpath (resolving links and short names),
  equals `%SystemRoot%\System32\cmd.exe` or `SysWOW64\cmd.exe` (windir is used when SystemRoot is missing). The bare name `cmd.exe`
  (the fallback when ComSpec is missing) is never accepted: libuv would first look for a same-named file in the child process cwd, that is, in the workspace.
- **Only a single simple command is accepted**: the whole string may consist only of whitelisted characters - ASCII letters and digits, space, tab and `. _ - / \ : * ? + ~ # [ ]`;
  built-in commands additionally allow Unicode letters and combining marks (Chinese file names), while external programs allow only ASCII (to prevent the ANSI code page best-fit from turning fullwidth symbols into `"`).
  `& | < > ^ % ! ( ) " ' @ , ; = $` and the backtick, newline, carriage return and so on are not in the whitelist, so command chaining, pipes, redirection, escapes,
  variable expansion, grouping and quotes are all blocked, and splitting by space/tab gives the actual argv.
- **Command whitelist** (case-insensitive, with no path allowed and no run-together form such as `dir/b`):
  - CMD built-ins: `dir` (all switches are read-only), `type`;
  - External programs: `findstr`, `where`, `git`, optionally with `.exe`. `git` reuses Bash's read-only subcommands and global option rules
    (`-C`, `-c`, `--git-dir` and so on are rejected) and `isGitRuntimeContextUnsafe`, and the arguments must not contain `* ? [ ]`.
- **Guard against a same-named program in an Agent-writable directory**: CMD searches the current directory first and then PATH in order, trying in each directory the original name and each PATHEXT extension.
  In Edit mode writing workspace files needs no approval, so an external program requires: a known working directory; every PATH entry being a full path with a drive letter (`C:\…`) -
  relative, root-relative (`\bin`, which cmd.exe resolves by the drive of the execution directory), drive-relative (`C:bin`) entries, and entries starting with `\\` or `//`
  (UNC, `\\?\`, `\\.\`, `\\localhost\C$` and similar forms that may point back into the workspace and which we cannot access the network to prove) are all rejected,
  and a drive-letter entry that lands on UNC after realpath (a mapped drive, a junction pointing to a share) is also rejected; the current directory, and the PATH entries that
  (after resolving links by realpath) lie inside the workspace root or the current directory (for example `node_modules\.bin`, `.venv\Scripts`), must have none of
  the files `<name>`, `<name><PATHEXT extension>`, `<original word><PATHEXT extension>` (directories do not count). If any exists it is rejected, no matter where it ranks in PATH.
  Candidate files are probed one by one with lstat and directories are not enumerated, and case and 8.3 short names are matched by the file system under the same rules as CMD. Absolute PATH
  directories outside the workspace belong to the user's own environment and get the same trust as PATH lookup on POSIX. `dir` and `type` are built-ins and are not affected by same-named files.
- **Path arguments**: a double slash such as `\\` or `//` (UNC, `\\?\`, `\\.\`) or a `\??\` prefix is rejected (it would trigger network authentication or bypass path resolution);
  a path component (split on `\ / :`) whose stem is a device name (CON, PRN, AUX, NUL, COM0-9, LPT0-9, CONIN$, CONOUT$, CLOCK$) is rejected,
  because `type con` would hang waiting for input.

A command judged read-only returns the same read-only capability as Bash: Plan allows it, Build/Edit need no approval, and `ToolCallStarted` reports
`readOnly=true`. All others are still non-read-only with a `system` side effect: Build/Edit request approval and Plan rejects (even a full-command allow cannot get past Plan).
The side effect capability of `ToolCallStarted` must be computed with the same shell context, to avoid labeling an approved CMD command as read-only again.

`Bash` downgrades the runtime capability to read-only only when the AST can be parsed safely, and the arguments, assignments and redirections of every simple command all pass the
readonly policy, and there is no unsupported dynamic structure such as command substitution; the runtime capability is then downgraded to
`readOnly=true`、`sideEffectScope="none"`、`riskLevel="low"`、`needsApproval=false`。
read-only; plan mode therefore auto-allows only this kind of Bash, and any other Bash is still hard-rejected as a non-read-only tool by plan mode.
For the concrete rules on command-level arguments, wrappers, pipes and command chains, see
[AST permission semantics](../../../bash-tool-ast-permission-semantics.md). Prefer `Read` for viewing files.

`sed` opens only two complete script subsets: `-n` with `p`, `Np`, `N,Mp` printing (optionally with files), and
`s/pattern/replacement/flags` stdin substitution without file arguments. Numeric addresses are positive integers, print commands
may be joined with semicolons; substitution allows only the `/` delimiter, limited escapes and the flags `g/p/i/I/m/M/a single 1-9`.
Options must come before the script, and only quiet, extended regex, POSIX and null-separated options are supported; substitution does not accept the quiet/null-separated options.
`-e`/`-f`/`-i`, unknown options, option-shaped arguments after the script, control characters, extra commands and execute/write flags are not granted read-only status.
It reuses the AST argv check for all arguments and the full script; pipes, command chains and supported wrappers use the same policy.
The old `mode=plan` and the independent `planEnabled=true` both keep the non-read-only rejection; a project allow cannot bypass Plan.
A sed beyond the subset defaults to approval in ordinary Build; modes after Plan is turned off and explicit authorization keep the original rules.
The existing safe arguments of commands such as `cat` and `grep` remain valid. The permission service, the execution side and the display layer add no sed special-casing.

Since 2026-11-14 the list adds archive viewing (`unzip -l/-v/-t`, `unzip -Z`, `zipinfo`, `tar -t`), Windows queries
(`dir`, `findstr`, `where`), `whereis`, `iconv` (without `-o`), `xxd` (single file), `command -v/-V`,
and `git --version`, `git ls-tree`, `git log --follow/-L` and `git grep -r/-I` and so on. These forms are allowed under Plan,
and equally need no approval under Build; forms that extract, write an output file or execute a program are still treated as non-read-only. A tar archive name containing a colon
(including a Windows drive letter) needs `--force-local`. `tar`, `unzip`, `zipinfo`, `iconv` and `xxd`
with an unquoted wildcard do not count as read-only (the expanded file names may become options or output files). For the rule-by-rule details see [AST permission semantics](../../../bash-tool-ast-permission-semantics.md).
`cmd`/`legacy-shell` do not use this list and are decided separately by the CMD read-only policy (`bash-cmd-readonly-policy.ts`, which takes only dir, type,
findstr, where, git); of these, git reuses this list's `isGitReadOnlyCommand`, so the new git forms in this change take effect under CMD as well,
and the other new commands such as unzip, tar, iconv and xxd take effect only for POSIX dialects such as Git Bash.

## Cross-platform requirements

Spark cannot implement only POSIX Bash:

- Windows needs a cmd adapter; the Bash tool may make best-effort use of an installed and detectable Git Bash, but should not require the user to install Git Bash.
- The Bash tool always hands the model-provided `command` to the execution adapter as a shell command; if internal hooks/runners need shell-free execution, they use the argv mode of `ExecutionPort` directly and not the Bash tool.
- Working directory changes, environment variables, path escaping, `.cmd`/`.exe` lookup, signals and TTY all need capability detection.
- The sandbox, permission and output truncation interfaces must be decoupled from the specific shell.

Minimum compatibility rules of the Windows execution adapter:

- On Windows, Spark must not require the user to install Git Bash, MSYS2, Cygwin or WSL in order to run the built-in Bash tool.
- The internal `argv` mode of `ExecutionPort` on Windows must resolve `PATHEXT`, supporting shims such as `pnpm` / `npm` / `npx` that are exposed on PATH only as `.cmd`.
- The Windows `PATH` is split on `;`, the leading and trailing double quotes of entries are removed (for example `"C:\Program Files\Git\cmd"`), and empty entries are skipped; Git Bash discovery and automatic git share this splitting contract. An entry with `;` inside quotes is still split at the `;`, and this form is not supported.
- Git Bash discovery reuses the Node-only shared implementation: keep the fixed directory/PATH order and walk all Git candidates; when an earlier one has no matching Bash, continue to later installs. When none is found, supplement with system directories, Git install root variables, official install records (including WinGet/Chocolatey installs), Scoop root/config/shims clues, and the Chocolatey PortableGit tool root. Files and install records are read async; new roots are validated against the Git for Windows layout, never executing proxy scripts or Bash, and no broad search of other distros' \`bash.exe\`. Discovery scope and error rules: [Bash Effective Shell Snapshot](../../../../../../docs/runtime-tools/bash-effective-shell-snapshot.md#解析规则).
- When a native executable such as `.exe` / `.com` is resolved, `spawn(file, args, { shell: false })` continues to be used.
- When `.cmd` / `.bat` is resolved it must not be spawned directly; it must be run explicitly through `ComSpec` or `cmd.exe`, keeping the timeout, cancel, stdout/stderr, trace and output budget behavior. Arguments must be escaped by `cmd.exe` rules, covering special characters such as spaces, double quotes, pipes, redirection, parentheses, `&`, `^` and `%`.
- `shell` mode on Windows uses the `ComSpec` / `COMSPEC` in the environment by default, falling back to `cmd.exe` when missing; on non-Windows it keeps Node's default shell.
- The Windows `Bash` tool may, on the internal execution path with `command.shellProfile === "posix-bash"`, make best-effort use of an installed and detectable Git Bash. Git Bash is still an optional capability: if it cannot be resolved, the selection is `dialect=cmd`, `path=ComSpec ?? "cmd.exe"`, display name `cmd.exe` (from 2026-11-17; formerly `legacy-shell` / `system shell`), and execution still goes through `ComSpec` / `cmd.exe`.
- The Windows `Bash` tool may accept an internal shell override injected by the Spark runtime settings. A valid user-configured override has higher priority than automatic Git Bash detection.
- Spark adds no Git Bash path environment variable and sets no Windows startup gate. A missing Git Bash is a fallback condition, not a startup failure.
- Generic `ExecutionPort` shell mode on Windows keeps using `ComSpec` / `cmd.exe`; Git Bash auto-detection and the shell override apply only to the `command.shellProfile === "posix-bash"` created by the Bash tool.
- The internal `env.set` and `env.unset` of `ExecutionPort` on Windows must both be handled case-insensitively, to avoid passing duplicate keys such as `PATH` / `Path` at the same time.
- Repository development scripts must not depend on POSIX-only commands such as `rm -rf`; deleting build directories uses a Node script or a cross-platform package.

## ExecutionPort v1 contract

### Bash output path preparation

The product assembly entry injects an optional `bashOutputTempDir` into the adapter, and first creates and opens a named file in the private
`forge-bash-<random id>/<session>/<tool>-stdout.log` of the system temp directory.
When the directory is unavailable it reuses the original `outputRootDir`, including a custom storageRoot; an adapter that is not injected with this option keeps the original behavior.
For the concrete degradation error set and retention rules see the root `docs/tmpdir-storage-paths-spec.md`.

```mermaid
flowchart LR
    A[Prepare Bash output] --> B{tmp file opened successfully}
    B -->|success| D[Actual path, file object and encoding]
    B -->|directory unavailable| C[Original storageRoot file preparation]
    C --> D
    D --> E[Record the background path and start the command once]
    E --> F[stdout/stderr written directly to the same fd]
```

The actual path is decided after preparation and then passed into the execution chain; handing over to the background does not open the file again. A cancel or close during preparation must release
this file and must not start a child process. The initialization snapshot and the startup script still use the original root directory; the search shell and the watchdog are not changed.
Temporary output is not archived or bulk-deleted when the adapter closes, and is left to system cleanup; App storage usage does not count tmp for now.

`Bash` does not call `child_process` directly. All child process side effects must converge into `ExecutionPort`, with the adapter responsible for platform differences, process lifecycle and the output budget.

Input semantics:

| Field | Description |
| --- | --- |
| `command.mode = "shell"` | The execution mode used by the Bash tool. The model-provided `command` is executed as a shell command |
| `command.mode = "argv"` | The internal execution mode of ExecutionPort. Usable by hooks, config runners or later non-model calls, and not exposed to the Bash tool schema |
| `cwd` | The Bash tool must pass the absolute path resolved from the session cwd; it must not receive cwd from the tool input, and the adapter must not implicitly fall back to the host process's current directory |
| `env` | The Bash tool does not receive an env overlay from the model input. The handler fixes the session ID and the session workspace root variables (see above), and the rest inherits the default policy. ExecutionPort still keeps this field for internal calls, and the adapter handles Windows environment variable case differences |
| `timeoutMs` | The single-run timeout of an ordinary `run()`; the Bash background lifecycle interprets it as the foreground wait budget and clears it on background submission |
| `signal` | The cancel signal. A cancel must enter the structured `cancelled` state and trigger process tree cleanup |
| `sandbox` | The sandbox policy request. The first version may be a no-op, but the field must run through the trace and audit |
| `outputLimit` | Generic execution still uses the dual-stream stdout/stderr budget; Bash uses a single merged output budget, checking at runtime every 5 seconds a soft threshold strictly greater than `5GiB`, and a normal foreground run keeps the full file. Past the inline budget only a prefix is returned and `truncated` is marked |
| `onEvent` | The streaming event callback; Bash covers `started`, `progress`, `completed`, `failed` and produces no per-chunk events; generic execution keeps `stdout`/`stderr` |
| `close()` | An optional adapter lifecycle method. Called on a normal close of the host app/session; it must make a best effort to cancel and clean up the foreground/background shell process trees the adapter still holds |

Background and large output policy:

| Scenario  | Behavior                                                                                                                                                |
| --------- | ------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Foreground Bash | Default wait budget `120000ms`, default maximum `600000ms`; an eligible command is submitted as a background task after reaching the budget, while a command whose first token is `sleep` returns a structured `timed_out` (the model sees `Exit code 143` and the timeout line); the tool executor's outer timeout keeps only a cleanup grace period |
| Background Bash | `run_in_background=true` is submitted to the background immediately after the process starts successfully; whether or not `timeout` was passed explicitly, the submission must clear the foreground deadline and unbind the parent turn abort, and the foreground budget must not be mistaken for the lifetime of the background task |
| Large output    | The Bash default inline limit is `30000` bytes, `BASH_MAX_OUTPUT_LENGTH` is parsed with decimal `parseInt`, an invalid or non-positive value falls back to `30000`, and the maximum is `150000`; an ordinary foreground retained file keeps the full raw output and returns the size observed at read time |
| Background events  | Background task start, status updates and completion must be turned into session events. The TUI/GUI consume only session events and do not read adapter internal state directly                                           |
| Model notification  | Background task completion type events inject only a short notice and the log path; the raw log stays in the output file, and the model gets it through `Read` when needed                                                   |
| compact   | The raw log of a background task does not enter the model message body, to keep compact from writing a long log into the conversation context; compact keeps only the short notice, the event projection view and the artifact reference                             |
| resume    | The first stage restores only the background task information already persisted in events and messages; if a process belongs to an in-memory task of the previous CLI process and cannot be reconnected, it must be treated as lost/orphaned in product semantics, and must not pretend to be still controllable |
| shutdown  | When the host app/session closes, `ExecutionPort.close()` must be called first. The adapter needs to make a best effort to stop the foreground/background process trees it started itself and can still track, and then release internal state; only an old process that cannot be reconnected may be settled as `lost/orphaned` |

UI / Spark app-server background task panel contract:

- core must make `BackgroundTaskStarted`, `BackgroundTaskUpdated` and `BackgroundTaskCompleted` the only UI notification entry for background Bash. The payload contains at least `taskId`, `terminalId`, `status`, `cancellable`, `pid`, `stdoutBytes`, `stderrBytes`, `stdoutTail`, `stderrTail`, `outputPath`, `outputBytes` and `outputTruncated`.
- The TUI, GUI and Spark protocol client do not read `ExecutionPort`'s internal map; they only maintain a session event projection, and show a running task with `cancellable=true` as a stoppable background terminal.
- kill/cancel is an explicit user action and not a permission approval; after kill is clicked, the UI calls the session-layer `cancelBackgroundTask(taskId)`, core then calls `ExecutionPort.cancelBackgroundTask`, and emits a `cancelRequestedAt` update and the final completed/cancelled/lost event.
- The Spark app-server compatibility layer maps a background task to a standard `tool_call` / `tool_call_update`, and exposes `taskId`, `terminalId`, `cancellable` and the extension method `forge.dev/backgroundTask/cancel` inside `_meta["forge.dev/backgroundTask"]`. A Spark protocol client that does not understand the extension can still show the long task status, and a client that understands it can implement a background task panel and a kill button.
- The TUI compatibility layer keeps the `backgroundTerminals` screen state and the `cancelBackgroundTask(taskId)` callback interface; the exact shortcuts, popups or side panel can evolve independently without changing the core event contract.
- prompt/stall notifications are background task status updates and by default need no user confirmation. Only when the user must choose does it enter the natural-language confirmation flow; the user is never asked to type a shell command.

### Bash timeout / background lifecycle

Bash uses a dedicated lifecycle capability and does not change the generic `ExecutionPort.start()`. Defaults are
resolved from the runtime environment by bootstrap and injected into the runtime:

- `BASH_DEFAULT_TIMEOUT_MS` is parsed with decimal `parseInt`; a positive result takes effect, otherwise the
  `120000`。
- `BASH_MAX_TIMEOUT_MS` is parsed with decimal `parseInt`; a positive result is used as
  `max(configuredMax, default)`; when missing or invalid, `max(600000, default)` is used.
- The effective foreground budget of a single call is
  `Math.min(input.timeout || defaultTimeoutMs, maxTimeoutMs)`。

```text
spawning
  |-- abort / spawn failure --> terminal (no task id)
  |-- explicit -------------> COMMIT_BACKGROUND
  |-- eligible foreground --> running -- complete --> foreground result
  |                                  \-- deadline --> COMMIT_BACKGROUND
  \-- first-token sleep ----> running -- deadline --> timed_out / kill (exit code 143)

COMMIT_BACKGROUND
  state CAS -> clear deadline -> detach parent abort -> register adapter task
  -> root shell exit => completed (stop polling, do not wait for descendants)
  -> task stop | adapter close | persisted-limit event | periodic observer

subagent_child owner constraints
  -> default 3600000ms max runtime | owner subagent cancellation
```

`RuntimeTaskRegistry` remains responsible only for task projection, stop routing and notifications; the process deadline, abort and
background commit are held by the Bash lifecycle inside the execution adapter. After commit, "detached" only means
detached from the current foreground deadline and parent turn; the process still belongs to the current adapter/session. For
`subagent_child`, the owner lifecycle also applies: background Bash runs for at most
`3600000ms` by default (overridable by internal subagent runtime config), and when the owner subagent is cancelled its still-running
background Bash is cleaned up; the owner completing normally does not by itself end committed tasks.

Shutdown semantics, added:

- The `Bash` tool does not hold child process handles directly; closing responsibility stays with `ExecutionPort`.
- `SparkApp.close()`, Spark app-server `closeSession`, TUI session switching, and app cleanup after a CLI `--prompt` ends are all legitimate call sites of `ExecutionPort.close()`.
- When the CLI process receives a shutdown signal it must also go through the same cleanup chain:
  - `SIGINT` and `SIGTERM` are registered on all platforms.
  - POSIX platforms additionally register `SIGHUP`, covering terminal close or parent shell exit.
  - The signal handler must first cancel the current prompt/turn, then call the current app's `close()`, and finally exit the process according to the signal semantics.
  - Cleanup must be idempotent, to avoid the signal handler and the normal `finally` closing the same `ExecutionPort` twice.
- `ExecutionPort.close()` must cover all of:
  - Foreground commands that are running.
  - Tasks that have been backgrounded and are still controlled by the current CLI process.
  - The "host is exiting" case, beyond output limit / timeout / user cancel.
- The adapter should prefer the structured cancel/terminate path, then fall back to a platform-specific process-tree kill; it must not just drop internal references and leave a detached shell running.
- Bugfix record: on POSIX, `ExecutionPort` uses detached spawn / its own process group so that the whole command process tree can be terminated via a negative PID; if the CLI exits on a path without signal cleanup, the OS does not kill that process group automatically, so long-running children such as `npm dev`, Vite and Node servers keep living. Therefore `detached` must be paired with a global shutdown cleanup.

### Child process diagnostic logs

System-side records (Task Manager, Windows resource exhaustion event 2004, etc.) only recognize pids. To map a process using memory or CPU back to a specific tool call,
Bash writes two structured records to the CLI log at info level:

| event                              | when written                   | fields                                                                      |
| ---------------------------------- | ------------------------------ | --------------------------------------------------------------------------- |
| `tool.bash.process.started`        | after the child spawns (foreground and background) | `toolCallId`, `pid`, `runInBackground`                      |
| `tool.bash.process.exited`         | when a foreground command ends | `toolCallId`, `pid`, `exitCode`, `signal`, `durationMs`, `executionStatus`, `timedOut`, `cancelled` |
| `background_task.tracking.terminal` | when a command moved to background ends (existing log) | adds `toolCallId`, `pid`, `exitCode`, `signal`, `durationMs` to the existing fields |

The pid is the root process spawned by the adapter: on POSIX it is the shell started with `-c` (also the process group id); on
Windows it is Git Bash's `bash.exe` or the `cmd.exe` shell, and the command itself is its descendant, to be matched by process tree.
The log does not write the command text; the command stays only in the trace/transcript.

For explicit background (`run_in_background: true`), the adapter commits to background in the `started` event and
no longer forwards events to the handler, so this start log is written by the handler after it gets the `backgrounded` result,
using `task.pid`; `auto_on_timeout` already received `started` in the foreground phase, so only one record is written per call.

## Phased goals

Spark's Bash v2 is rewritten around this project's `ExecutionPort`, session event, permission service and adapter boundaries. `BashTool` is forbidden from directly holding child processes, file descriptors, terminal state or permission rule implementations.

Phase one adds runtime capability for long tasks and large output first:

- progress: after waiting about 2 seconds, read at most 4 KiB of the tail every 1 second, and compute the last 5 lines, a 100-line preview and the total line count.
  When the whole file fits in the tail read, count directly; otherwise estimate by raw byte ratio and keep the estimate from decreasing.
  The same Node process/internal cycle shares one progress interval; subscribe after about 2 seconds, tail-read on the next tick, and release when the last subscriber leaves.
  Slow reads do not stack and do not block other tasks; terminal state/background handoff rejects late results. The size watchdog is still managed per task.
  ExecutionEvent -> ToolCallProgress -> V4 ToolCallRow.outputPreview  -> Execute renderer；
  Desktop continuous and mobile replayable reuse their existing channels; background handoff or terminal state clears the preview.
- direct file output: the child writes straight to the same canonical file; no collector, WriteStream or data listener.
  Generic argv/Hook stays dual pipe. Windows uses "w" per host, POSIX uses append/no-follow, and the path is opened only once.
- lifecycle: on root exit, do a bounded read at once and settle; do not wait for pipe EOF or descendants, and do not kill descendants on normal exit.
  Stop/abort/hard timeout/over-limit reuse the platform tree kill while the task is alive; after terminal state stop the watchdog and do not take over descendants again.
- output limit: foreground and background both check every 5 seconds for strictly size > 5 GiB, terminate the process tree and return cancelled, 137,
  output_limit and `Command killed: output file exceeded 5GB`. There is no hard truncation on write and no after-the-fact check on exit.
- foreground retention: final stdout reads a head of 30000 bytes by default (configurable up to 150000). Ordinary large output keeps
  the full file; the model gets a bounded head summary, the full path and the observed size; the 64 MiB truncation no longer applies.
  Small output and foreground over-limit files are cleaned up best effort; background keeps its files. Bash ignores maxArtifactBytes.
- stream artifact identity: only the canonical output path is generated, compatible with stdoutPersistedOutputPath;
  no second stderr path is exposed.
- background notifications: background task start, pid update, completion, failure, timeout, cancel and output limit must all be converted to session events; the TUI does not read adapter internal state. After a Bash background task completes it must also enter the pending notification queue and have `<task-notification>` injected before the next model request, so the model knows it can open the output file with `Read`.
- background panel: core leaves a background terminal projection and a cancel interface for the UI; the Spark app-server carries it with a standard tool_call + spark meta, and the TUI with screen state + callback.
- prompt stall detection: when background task output does not grow for a while and the tail looks like an interactive prompt, a blocked/stalled notification must be sent, prompting the model to switch to non-interactive arguments or piped input.

Phase two adds shell policy capability:

- readonly analysis: `isReadOnly` and `isConcurrencySafe` must be decided dynamically from command analysis, no longer fixed to false.
- command parser: compound commands must be split into subcommands; when unparsable, containing command substitution, dangerous redirection or too many subcommands, fail closed to ask/deny.
- prefix permission: support exact, prefix and wildcard rules, and forbid generating broad allow rules for bare shell, sudo, env, xargs and interpreter eval commands.
- sandbox decision: whether the sandbox is enabled, whether it was bypassed and why must all be recorded in the trace and tool result; when the adapter does not support it, an unsupported/no-op state must be exposed.
- command semantics: common commands such as git, sed, jq, find and rg need dedicated rules, to avoid disguising high-risk operations as read-only commands.

Phase three adds the interactive terminal:

- process session: long tasks return a process id that can be interacted with further, supporting later write stdin, poll output and terminate.
- PTY support: support TTY, window resize and stdin close, and keep a non-interactive fallback.
- durable resume: background task state must be persistable; old processes that cannot be reconnected must be shown as lost/orphaned.
- token-aware truncation: model-side results use head+tail or a middle-omission strategy, recording original bytes/tokens and omitted bytes.
- cross-platform decode: Windows codepages, UTF-8 boundaries and binary/image output need unified decoding and content-type detection.

Output semantics:

| field | description |
| --- | --- |
| `status` | `completed`, `failed`, `timed_out`, `cancelled` or `spawn_error` |
| `exitCode` / `signal` | the child's real exit status. A non-zero exit code does not throw; the caller interprets it per tool semantics |
| `stdout` / `stderr` | each stream contains `text`, `bytes`, `truncated` and an optional artifact reference |
| `durationMs` | Time from the spawn request to process completion or cleanup completion |
| `error` | Only for structured errors such as start failure, sandbox failure and unrecoverable I/O exceptions |

First-phase scope:

- contracts define the `ExecutionPort` runtime contract.
- adapters provide the Node.js `spawn` implementation, covering shell mode, internal argv mode, cwd/env overlay, streaming, timeout, cancel, output truncation and non-zero exit codes.
- app/session lifecycle must call `ExecutionPort.close()` explicitly, bringing normal CLI/TUI/Spark app-server shutdown into the shell cleanup chain.
- The core `Bash` handler depends only on `ExecutionPort` and no longer imports `child_process` directly.
- The first version of background tasks gets in-memory state from `ExecutionPort.start/getBackgroundTask/cancelBackgroundTask`; the sandbox profile and large-output artifact store keep their interface fields and are wired to `ShellExecutionService` / `TaskOutputStore` later.
- The first version of the TUI shows the number of currently running background terminals, maintains a cancelable state and tail preview, and updates automatically through session events when a background task finishes.
- The first version of the Spark app-server turns background tasks into displayable tool calls and supports manual stop by the client through `forge.dev/backgroundTask/cancel`.

## Validation and errors

Key failure paths:

- The command cannot be parsed.
- The command is too complex for static analysis.
- The command carries a command injection risk.
- The readonly check fails and further permission is needed.
- Windows UNC path or suspicious path.
- Risky combinations such as compound `cd` plus `git`.
- Sandbox violation.
- timeout。
- User interruption.
- Child process start failure.
- Non-zero exit code that is semantically an error.
- Output too large and must be spilled to disk.

These errors should be thrown upward as structured types such as `ShellExecutionError`, `ShellPermissionError`, `ShellTimeoutError` and `ShellInterruptedError`.

## Spark design conclusions

File mutation must prefer dedicated tools:

- Read files with `Read`; do not bypass the model-visible content contract with `cat`, `head`, `tail`, base64 or scripts.
- Prefer `Edit` or `ApplyPatch` to modify existing files; do not use Python, Node, sed, awk, perl, PowerShell or shell redirection scripts in `Bash` to replace file content.
- Create or fully rewrite files with `Write`; only when the user explicitly asks for a batch script, or when a formatting/generation command is naturally done by the project's tools, may file changes be produced through `Bash`.
- When `Edit` fails because `old_string` does not match, the model should re-read the relevant range, widen the context, use `ApplyPatch`, or report the ambiguity to the user; it should not write scripts to try replacements.

`Bash` should not sit directly in business logic. The first version is suggested to split into:

- `BashTool`: schema, prompt, permission entry, result serialization.
- `ShellExecutionService`: lifecycle, progress, timeout, cancel, background task.
- `ExecutionPort`: cross-platform process execution adapter.
- `SandboxPort`: sandbox decision and execution wrapper.
- `CommandAnalysisService`: readonly judgment, dangerous command recognition, permission matcher.
- `TaskOutputStore`: large output, background output and artifact references.

Minimum test set:

- Read-only commands are auto-allowed or run with low privilege.
- Write commands trigger ask.
- A deny rule applies to compound commands.
- timeout and cancel.
- Large output is spilled to disk.
- A background task is recoverable and notifiable.
- A sandbox override needs permission.
- Unit tests for Windows paths and the shell adapter.
