# 02 — Connection log and error contract

Status: done

**Parent spec:** [远程连接交互与视觉体验优化 (Remote connection interaction and visual experience optimization)](./01-remote-connection-ux-optimization.md)

**Blocked by:** nothing, can start immediately.

**Behavior to deliver:**

- **Clean, readable logs**: during connection, the log the user sees contains only this connection's content, sanitized.
- **Failures produce a result**: on connection refused, timeout or host not found, the UI shows a Chinese error within a reasonable time instead of sitting on "connecting" forever.
- **Logs stay available after failure**: even after closing the wizard, the device card on the settings page shows this device's most recent connection or update log.

Corresponds to the contract part of "connection error classification" and the "connection log and operation log" section in the parent spec.

Scope:

- **Forwarding scope**: the connection progress context forwards only logs the connection pipeline actively reports. Peripheral logs from other services in the same async context never enter the user-visible log, such as the full settings content the settings service prints while writing config.
- **Sanitization**: local absolute paths, tokens, credential references and device identifiers are uniformly removed. Logs attached to feedback use the same filtered result.
- **Log level**: waiting for the user to confirm installation is logged as info, not error.
- **Error code contract**: the error code set is extended.
  - It covers: connection refused or unreachable, timeout, host not found, host key change (when reliably identifiable), download failure, upload failure, preflight failure, installation failure, insufficient remote space or permission, user cancel, unknown.
  - Shared types and the runtime schema are updated in step.
  - `AggregateError` takes the inner error code.
  - An empty or unrecognizable message is classified as "unknown". A host response must not be dropped for failing schema validation.
- **Error copy transition**: the new error codes first plug into the existing error copy mapping, in both Chinese and English. The full categorized presentation is taken over by [03](./03-presentation-model-states-and-glossary.md).
- **Recent operation log**: the service layer keeps each device's most recent connection or update operation log and adds a query interface. The log lives only in this run's memory, has a line cap, and is isolated between devices. The settings page device card offers a "view recent log" entry.

Acceptance criteria:

- [x] **No log leakage**: throughout connecting to the test container, neither the user-visible log nor the feedback attachment shows settings content, local project paths, connection profiles or device identifiers. Needs main-process/host contract-layer tests, and the E2E asserts it too.
- [x] **Waiting for confirmation is not shown as an error**: while waiting for install confirmation, the log level is info and the UI does not show a red error.
- [x] **Refused connection no longer hangs**: connecting to an unoccupied port shows "cannot connect to host" within 5 seconds.
  - Contract-layer tests use `AggregateError` and empty-message failures, asserting a classified error code, a non-empty message, and that the host response passes schema validation.
- [x] **Timeout and host not found**: each returns its own error code and Chinese copy; the UI falls back to generic copy on an unknown error code.
- [x] **Both ends in sync**: shared types and the runtime schema are extended in step, and App-side and host-side validation results agree.
- [x] **Log viewable after failure**: after closing the wizard, the settings page device card still shows this device's most recent connection or update log; logs of multiple devices do not cross-contaminate. Needs service-layer tests and component tests.
- [x] **Fact docs updated**: the sections on connection log, error codes and operation log in the remote main-chain fact document were brought up to the latest behavior.
- [x] **Required checks**: `pnpm typecheck`, `pnpm lint`, `pnpm architecture:check --changed`, affected unit tests and affected SSH E2E all pass before the local commit.

## Verification record (2026-09-27)

- Implemented and passed the spec dual-axis review; the auto-reconnect closure retention and identity-generation log cross-talk found in review were fixed and regressed.
- `pnpm typecheck`, `pnpm lint`, `pnpm architecture:check --changed` passed; 15 related unit test files passed 251 cases, covering concurrent/late output, the 100-line per-device cap, identity generation change, Host schema and component reopen query. Pre-existing lint warnings were not expanded in this ticket.
- Real SSH container verification: retry after a wrong password, first install, directory selection, whole-flow log filtering, plus a Chinese failure within 5s on an unoccupied port and feedback prefill; the final round passed 2/2 (artifact `remote-log-contract-20260927-verified`). Dark/light theme and 1400/480px screenshots were checked; 480px is desktop responsive verification, not equivalent to a real phone replayable device. New RDUX-LOG cases stay pending, not manually promoted.
- **Full verification limit**: the full `pnpm test:unit` run required by the implement skill showed failures in unmodified modules and a hanging worker, and was stopped after running over 15 minutes. Reproduced separately: two failures at `packages/services/test/repoSnapshotUploadTransport.test.ts:133`, `ReferenceError: mode is not defined`, with identical code at the HEAD baseline; `autoUpdaterReadyState.test.ts` still does not exit for a long time when run alone in threads/forks. This ticket did not modify those modules; after being told these limits, the user explicitly authorized the local commit.
- The new pending fixture validation of the global coverage audit passed; the overall audit failed on baseline D19/I74/I75 references and stale existing stats vs generated docs. This ticket's new-case fixture check and E2E typecheck passed.
