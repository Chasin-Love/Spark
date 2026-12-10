# `/event/report` desktop delivery reliability

> Status: first-phase implementation spec.
>
> Goal: without blocking business or introducing a persistent outbox, align already-generated business events with business data as much as possible.

## Scope

Phase one only changes the shared `TelemetryCore`'s `/api/v1/event/report` delivery policy in Desktop Main.
Renderer call sites, `IPlatformService`, the IPC schema, event payloads, ARMS, CLI OTLP telemetry, and
Web/mobile `web-remote-replayable` all stay unchanged.

Business results, toasts, navigation, login/logout, and task execution must never wait on telemetry. Crashes, force kills, power loss, long offline periods,
un-generated event sources, and persistent retransmission are out of phase-one scope.

## Delivery contract

### Request headers (2026-09-16)

Only the App's `/api/v1/event/report` reuses `buildForgeSourceHeadersFromContext`'s full common headers: User-Agent, HTTP-Referer, X-Title, X-Forge-App-Version, X-Platform, X-Release-Channel, X-Client-Language, X-Client-Timezone, X-Os-Category, X-Os-Version, X-Device-Mid. Language, timezone, and device ID match this event's context; the environment source is the current endpoint, and version/platform come from the App context. Missing or illegal values follow the shared function's normalization rules.

The credential service stays the sole owner of login identity; Main injects a read-only Authorization loader that reads `forgejwttoken` from the currently active account on every send (including retries). `Authorization: Bearer <Forge JWT>` is sent only when the account matches the event's user_id and the token is non-empty; anonymous, logged-out, switched-account, and credential-read-failure cases omit the header. OAuth tokens / API keys are forbidden as substitutes, and caching the JWT or writing it into event bodies or logs is forbidden. After reading, the active account and user_id are re-checked and cross-account async results are dropped.

Report requests disable automatic redirects, preventing a server 3xx from forwarding the carried identity/device headers to another address; failures keep the bounded retry without widening destinations.

```text
event context + persisted deviceMid → common headers (no extra disk reads)
each attempt → credential service reads and re-checks the current account → optional Bearer JWT → HTTP POST
```

Rewards-page web requests are not injected with these headers, and Website reporting is outside this change. Bridge login/theme/language sync and the desktop continuous / phone replayable boundaries stay unchanged.

Acceptance: full common headers consistent with the payload; login/anonymous, logout and account switch, token rotation, retry credential re-read, and read-exception anonymous degradation; local Electron observes the App report carrying the headers, while rewards-page initial/refresh requests no longer get App-specific headers and the Bridge works.

Verification record: 2026-09-16 related unit tests, 9 files, 65 checks passed; the local macOS Electron formal Rewards regression `desktop-e2e-20260916-043702-139` passed 3/3, runner exit 0. The isolated HTTP fixture observed App reports after login/logout, asserting all common headers and the optional Bearer format (JWT never printed); web first/refresh loads carry no App-specific headers, and Bridge light/dark, language, and menu flows are preserved. Root typecheck, desktop typecheck:e2e, lint (47 pre-existing warnings / 0 errors), and the architecture check passed. Docker was not used; real server-side signature verification, Windows/Linux real machines, and production deployment are unverified.

One logical event constructs its endpoint, full request body, and `event_id` exactly once, and every attempt reuses the same values:

```text
logical event (stable event_id + body)
  -> attempt 1
       +-- 2xx ----------------------> delivered
       +-- network/timeout/408/5xx --> wait 300ms -> attempt 2
       +-- 429 ----------------------> wait 1s ----> attempt 2
       `-- other 4xx ----------------> failed
```

- Each request has a 5-second timeout; at most two sends.
- 2xx counts as server-side receipt, without parsing a business code from the response body.
- After the second failure, `TelemetryCore` keeps its reject semantics; existing UI helpers keep swallowing the failure and business does not roll back.
- `TelemetryCore` records one final redacted warn with only the event name, event ID, attempt count, status category, and duration;
  attempt-level detail uses debug only.
- The server deduplicates by `event_id`; acceptance requires zero business duplicates after dedup, while raw requests may show the same `event_id`.

## Quit drain

`TelemetryCore` tracks unsettled logical reports in the Main process. On normal quit,
`flushPendingReports({ timeoutMs: 2000 })` enters the
`prepareAppQuit` barrier in parallel with Host, Cron, and window-settings cleanup.

flush keeps waiting for in-flight reports added during the wait until the deadline; it returns early when the set empties. Past the deadline it only records the remaining count,
without canceling business, changing the quit outcome, or extending the quit indefinitely.

## Performance boundaries

- The normal 2xx path still makes only one request; common headers add no disk IO, and Authorization is read and re-checked asynchronously through the existing credential service on every attempt.
- Retries happen only on recoverable failures, at most one extra request.
- The 5-second timeout replaces indefinite hanging, bounding memory and connection usage in failure scenes.
- Quit waits at most 2 seconds in parallel, not serially inflating the existing quit budget.

## Verification and acceptance

Unit tests cover success after network errors, 408/429/5xx, permanent 4xx, request abort, stable request body/event ID, the final warning,
dynamic drain, and drain timeout. The Desktop quit test verifies the telemetry flush enters the existing barrier in parallel.

After rollout, only Desktop clients containing the fixed version are counted, observed over three full calendar days. The denominator is the deduplicated
`off_peak_task_id`s created successfully, the numerator is the deduplicated task count successfully matched to telemetry, attributed by the business task's creation day.
The target is lifting from about 87.6% to at least 95%, with an absolute lift of no less than 5 percentage points.

If the target is missed, a persistent outbox, startup recovery, and long-offline retransmission get their own design.
