# `/event/report` Login Address and Error Body Privacy Boundaries

## Goals and Tradeoffs (2026-09-18)

The old implementation wrote the full OAuth authorizeUrl into `app_login_ck.login_url` and let any event's
raw `error_msg` enter the HTTP body; automated local regexes miss values after Bearer and secrets in unknown formats.
The user confirmed phase one prioritizes privacy: error originals are not uploaded unencrypted, and no regex guesses which fragments are secrets.

- Keep the `login_url` field name, sending only the lowercase hostname of an HTTP(S) URL, dropping userinfo, port,
  path, query and fragment. Invalid or non-HTTP(S) URLs return an empty string; an already normalized hostname can be re-processed.
- `event_extra_detail.error_msg` of **all events**: any non-empty string uniformly becomes `[redacted]`; empty stays empty,
  and originally missing fields are not added. Covers current conversation/automation and future new events.
- Conversation events keep the existing `error_type`; automation creation failures get a fixed `error_code`:
  `limit` / `timeout` / `network` / `auth` / `validation` / `unknown`, empty on success.
  Known error codes/patterns are recognized locally in this order; unknown or missing text is classed as `unknown`, giving only coarse attribution,
  without sending back matched content or promising full diagnostic power to recover the original. Status, duration and correlation IDs are unchanged.
- `agent_step.error_code` (2026-11-17): the tool failure reason code, locally normalized by whitelist from CLI error codes to
  a CoreErrorType lowercase value / `h<number>` / `other` / `unknown`, with the same whitelist applied as a final guard before leaving the machine; no error original is carried.
- `workflow_run_result` (2026-11-18): carries only the whitelist values of run terminal state and stop reason, the subagent count and IDs; the run-settled fact's
  `errorMessage` does not enter the event.
- The processing only touches the telemetry copy; it does not change the OAuth browser address, login state, tool results or business error display.
- The UI uses the same pure function before reporting as Core does before serialization; the function is idempotent and does not mutate the caller's object.
  agent_step/message_completion debug payloads only record the sanitized copy, switched to debug.
- The auth request header Authorization is still used for normal auth, not removed or copied into JSON; that is separate from removing error bodies.

## Chain and Compatibility

```text
OAuth original URL -> browser (original value)
           `-> login_url hostname -> UI sanitize -> IPC -> Core sanitize -> POST
other UI events -> error_msg [redacted] -> same chain
Host/Main events --------------------------------> Core sanitize -> POST
```

The shared implementation does not depend on Node, the filesystem or platform APIs. Windows/macOS/Linux paths, arbitrary URLs,
Authorization values and secrets (including multi-line PEM) are all removed along with the whole non-empty error body.
Desktop continuous and phone web-remote-replayable subscription, queue, recovery and message attribution are unchanged;
the phone still only forwards the existing strict session_create. Themes, language and UI interaction are unchanged.
This phase's scope is `/event/report`'s login_url/error_msg; it does not extend to ARMS, OTLP, compaction.reason,
template bodies, `event_text` or other business fields. Existing server-side historical data is not repaired or cleared by this client.

## Acceptance

Run the new cases on the old code first to confirm failure, then verify: the full login URL is used only for openExternal;
the final request bodies of the UI reporter/debug logs and direct Core calls carry no error original; empty/missing/repeat sanitize semantics are stable;
future unknown events are sanitized the same way; the original object is unchanged; network retries reuse the sanitized body and event_id; normal Authorization
headers are kept; a local controlled HTTP receiver verifies the actually received body contains no synthetic sensitive markers.
Run the related unit tests, pnpm typecheck, pnpm lint; uncovered real Electron/phone/cross-OS device checks are recorded in the commit notes.

## Verification Record

- The new regressions ran on the old implementation first: 33 failures, covering the original URL, original error bodies, logs and the final HTTP body.
- After the change, 15 related test files, 202 tests pass, including a real local HTTP receiver, retry body,
  normal auth headers, OAuth original address, parent/child agents, workflow, automation, and phone session_create boundaries.
- Run on macOS + Node 24.14.0; no real accounts, production network reporting or real user privacy samples.
- Windows/Linux paths are covered as input cases; no Windows/Linux real-device, real Electron login or phone browser E2E was run.
- architecture:check passes; shared/ui/services are legacy/unmanaged modules for the current policy,
  and passing does not automatically prove all their runtime boundaries. The shared sanitizer is an I/O-free pure function and did not change business state owners.

Full `pnpm typecheck`, `pnpm lint` (55 warnings in files not touched by this change, 0 errors),
oxfmt check on modified files and `git diff --check` pass.

## Field Tables and Report Migration

- [Business monitoring agent_step / message_completion field table](business-monitoring.md): aggregate failures with `error_type`, no longer cluster or search by raw `error_msg`.
- [Automation message telemetry field table](automation-message-telemetry.md): the same error-body privacy semantics.
- [Performance telemetry catalog](performance-telemetry-catalog.md): this only constrains `/event/report` fields, not extended to ARMS/OTLP.
- [Scheduled task management reporting](../ui/scheduled-tasks-main-view.md): `automation_create_result`'s `error_code` was always empty before; this change fills in the classification, and reports use this field. Classification coverage must be checked via the `unknown` ratio; unknown classifications must not be read as success.

Fix review CR-01/CR-02: first sync the existing specs above, then verify classification and privacy with the actual reporter's failure/success reporting; failures missing error info must still emit `unknown`, and success must not carry a stale error classification.
