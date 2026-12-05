# Off-Peak Tasks · Glossary and Domain Model

> 2026-10-21 revision: automatic number retake shut down. Queued expiry, in-flight 3102 and legacy ticket-less task failures are now closed out; only explicit creation, Continue or retry can take a new ticket. The historical ticket-swap design below is superseded by [Technical Design §4.6](./tech-design.md#46-票据过期停止自动取号2026-10-21).

> **Status: implemented; this doc is a code-fact snapshot as of 2026-07-22.** The current implementation includes the `offPeak` domain,
> `off_peak_tasks`, ticket sync, scheduler/host dispatch, per-turn idle provider, UI and mock.
> `decisions.md` is a historical ADR; early entries like D11/D25/D36 must be read with their later superseded markers.
>
> Since 2026-08-22, `client/configs.offPeak` only provides an exposure toggle; model membership and static capabilities uniformly come from the
> Built-in `builtin:offpeak-idle-plan` and the Effective Model Config.

> Current sources of truth: `spec.md`, `tech-design.md`, `implementation-notes.md` and the actual code.

## Glossary

| Term                  | English/code name                  | Current definition                                                                                                                                                  |
| ----------------------- | ---------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| Off-Peak Task         | Off-Peak Task / Idle-time task     | A one-off background task in the Automations system. Number taken at creation; session created only at first dispatch; enters an irreversible terminal state on completion; rerunning requires a new task |
| Local task ID         | `offPeakTaskId` / server `task_id` | The stable ID of one logical task. Stays unchanged across multiple tickets and multiple 3h auto-continuation segments                                                   |
| Server ticket ID      | `serverTicketId` / `ticket_id`     | The ticket ID the server generates on each take-number. A retake after expiry overwrites the task row's current value; no ticket history is kept locally                  |
| Take-number availability | Take-number availability        | Instant snapshot returned by `GET /ticket/availability`; creation is allowed only on a successful true; false/loading/unknown/query failure all block entry, and `POST /ticket` catches the post-query concurrency race |
| Take Number           | Take Number                        | `POST /api/v1/off-peak/ticket {task_id}`. A local task is created only on success; the response carries ticket state, position and a next-poll suggestion                |
| Server admission state | Ticket state                      | `queued / ready / active / expired / settled / not_found`. ready is written as local `schedulable=true`; active and local running are not written strictly at the same time |
| Client execution state | Task status                       | `queued / paused / running / completed / failed / cancelled`. While permission/elicitation waits inside an ordinary session, the aggregate stays `running`; the three terminal states are irreversible |
| Off-Peak Queue        | Off-Peak Queue                     | Authoritative ordering is the server-side ticket FIFO; the local scheduler has its own `queued+schedulable` claim queue; a busy session's user prompt is a third message-queue layer; the three are not one global FIFO |
| Pause / Continue      | —                                  | Pause only stops local dispatch while the server-side ticket keeps aging; on Continue, a still-valid ticket is reused, and expired/not_found/missing triggers a fresh take-number |
| Continuation          | Continuation                       | After messages returns `400/3102`, a new ticket is taken under the same `task_id`, conversation/session are kept, and a fixed continuation prompt resumes                 |
| Off-Peak-only Provider | `account:{zai|bigmodel}-offpeak-idle-plan`               | An execution-time hidden model source in Built-in Config, not part of ordinary model selection; each auto turn pins an exact model and injects request access material without rewriting the session's standing model |
| Session standing model | User workspace model              | First dispatch picks the full `providerId/modelId` by workspace `defaultModel → lastUsed → current`. The model column shows it, not the idle provider; with multiple providers it does not guess by provider lexicographic order |
| Busy queued prompt    | Busy queued prompt                 | A prompt the user sends while an auto turn is busy. At turn terminal the user's standing model is restored before drain, so it uses the user provider                     |
| Permission approval   | —                                  | Uses only the existing session permission/elicitation path; the Off-Peak aggregate stays running. Approval or denial happening within the same auto turn still uses the idle provider; no dedicated Review card or duplicate notification |
| Capacity wait         | `429/3105 + Retry-After`           | Special-cased only for the idle provider: a single wait of `min(Retry-After or 60s, 5min)`, abort-aware, probing indefinitely without consuming the ordinary retry budget; the local task still shows running |
| Rollout toggle        | `configs.offPeak`                  | Creation opens only when `enable_offpeak_task=true` and the Built-in offpeak Provider model is non-empty; the remote only controls exposure and carries neither model facts nor quota |
| Creation quota        | Server take-number quota           | The server-internal `take_number.limit/window` is not pushed to the client. The client no longer uses D36's `limit.max_tasks/sliding_window` or local createdAt counting  |
| Terminal settle       | Settle                             | After a terminal state, `POST /ticket/:ticket_id/settle` is called with the current ticket. Network/5xx is reported later via the local outbox; 4xx is treated as no ticket left to release |
| History               | Execution summary                  | A task has only 0/1 rows of aggregated history, not expanded per ticket/3h segment; Delete history only writes a `historyDeletedAt` tombstone                            |
| Keep Awake            | `keepAwakeWhileRunning`            | The name is kept, but the final behavior is a global setting: enabling it starts `prevent-app-suspension`, independent of the current active task count; it cannot prevent lid-close or user-initiated sleep |
| ~~Balance guard / compute balance~~ | —                  | Cut: the client has no money-balance logic and shows no consumed/remaining compute                                                                                       |
| ~~Estimated wait / Est.~~ | —                              | Cut: the card only shows server-side position and does not compute an ETA                                                                                                |
| ~~Run now~~           | —                                  | Cut in v1; to take over manually, cancel the auto task and continue in an ordinary conversation                                                                          |
| In-session creation | `OffPeakCreate` / `OffPeakList` | The in-session entry restored by D49: the agent tool family sits alongside the Cron* siblings, routed by semantics. Create defaults to yolo/last whitelisted model/highest reasoning tier (intentionally diverging from the form defaults); off-peak auto turns deny Create while cron auto turns allow it (combination play); List is read-only and available in all scenarios |
| Bound session | Bound session / `boundSessionId` | D50: an off-peak task created in a session binds to and runs in the session that created it (aligned with CronCreate targetTaskId). `session_id` is written at creation and `conversation_id` backfilled at first run; if the session is busy before dispatch, transient backoff without config changes; Stop cancels. Form creation still creates an independent session |
| Turn-tail card | Turn-tail card | A static result card rendered after the assistant body once the reply completes (same pipeline as cron's CronCreateAutomationCard). The off-peak card = moon icon + title + position snapshot at creation + a 「去到闲时任务」 ("Go to Off-Peak Tasks") button, with no subscription to later state |

## Relationship to Existing Scheduled Tasks (Automations)

| Dimension | Scheduled Automation | Off-Peak Task                                             |
| -------- | ---------------------- | ----------------------------------------------------------- |
| Trigger | cron expression, periodic | one-off; dispatched after the server-side ticket becomes ready |
| Missed timing | cron misfire can skip | queued is kept and keeps waiting; cron misfire skip is not reused |
| Session | a session created per run | the first segment creates one session; later ticket segments resume the same session |
| Queue authority | local cron due time | server-side ticket FIFO; locally only ready snapshots are claimed |
| Provider | user's standing provider | session-standing user provider; auto turns temporarily use the idle provider |
| Data | automation table/state machine | independent `off_peak_tasks` table, message types and state machine |
| Multi-device | per existing Automation boundary | phone `/remote` and desktop remote workspace hide the off-peak product entry |

## Two-Axis States and Timing

```text
Server ticket: queued ──► ready ──first messages──► active ──► expired/settled
                       │                                   │
                       └─ batch status writes schedulable      └─ 3102 triggers ticket swap

Client task:  queued ⇄ paused
                  │
                  └─ scheduler claim → sendPrompt ACK → running → completed/failed/cancelled
                                                      │
                                                      └─ 3102 → queued (same session)

permission / elicitation: an ordinary session waits for the user's response; the client task stays running.
```

## Invariants and Current Limits

- `workspaceKey = workspaceIdentity?.trim() || workspacePath` is used for identity isolation; files/cwd keep using `workspacePath`.
- task, ticket and session are three different lifecycles: one task may swap many tickets, but reuses a single session.
- Terminal states are irreversible; cancel/failure does not roll back files already written.
- Local running is written after the `sendPrompt` ACK and may precede server-side active; the 429/3105 wait has no independent persisted state.
- `next_poll_at` is a server-suggested time snapshot; the current `OffPeakTaskService` batch-syncs with one shared timer, not per-task timers.
- `not_found` does not auto-retake during background sync; a user Continue checks and retakes as needed.
- permission approval does not switch the current turn's provider; D11/D27's historical intent was explicitly cut by D44.
