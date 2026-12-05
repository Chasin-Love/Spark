# V4 Persistence and Cold-Recovery Current Spec

Updated: 2026-07-15

V4's persistence principle: transcript, timeline anchor, session metadata and input lifecycle are long-term facts;
projection, topic event log, subscription, CommandInbox LRU and active runtime work are rebuildable or in-process state.

## SQLite Facts

The CLI session store lives at `~/.spark/cli/db/db.sqlite`. The migration entry is
`apps/spark-cli/packages/adapters/src/storage/session-store/migrations.ts`, currently migrated to `0018`:

| Migration | Current role |
| --- | --- |
| `0014_message_part_sequence` | establishes stable ordering for message/part |
| `0015_message_part_sequence_backfill_and_guard` | fixes empty sequences and guards later writes with a trigger |
| `0016_session_input_ledger` | adds the durable input lifecycle ledger |
| `0017_session_input_start_now_delivery` | brings `startNow` into the input admission ledger |
| `0018_session_input_failed_status` | distinguishes the terminal state where runtime startup fails after accepted |

message/part still evolves additively with index columns plus JSON data. The read side tolerates missing optional anchors; only structures needing queries, uniqueness
or transaction constraints are added through append-only migrations.

### Execution Boundaries of SQLite Transactions

Runtime writes of `SqliteSessionStore` share one `DatabaseSync` connection. A transaction belongs to the connection, not to a
session or a Promise. fork, shared context import/transition and input promotion must complete from `BEGIN`
to `COMMIT` / `ROLLBACK` within the same synchronous call; internal SQL repositories must not yield execution with `await`.
The external `SessionStorePort` keeps returning Promises; no queue, lock or retry timer is added.

A failed transaction only rolls back its own writes. Other concurrently created sessions, confirmed messages and existing session updates must commit independently,
never vanishing because a fork fails; two transactions started at the same time must not produce a nested `BEGIN`.

```text
fork BEGIN → write child/history → COMMIT or ROLLBACK
                                                ↓
other session create/update/message → independent commit → process exit
                                                ↓
new process restores from SQLite → correct session id and complete history
```

Regression evidence includes a failed fork interleaved with independent writes, simultaneously successful forks, other transaction entries on the shared connection, and
opening a session after independent-process and desktop restarts. desktop continuous and mobile replayable share this persistence boundary.

## Transcript and Timeline Anchor

`MessageProjectionAnchor` can currently save:

- `turnId`、`productTurnId`；
- `origin`；
- `sourceCommandId`；
- ordered/boundary message ids and goal boundary of a stable fork.

A timeline part saves visible markers like compact, goal verification, fork and model change, and may carry
`sourceCommandId`. New writes must preserve these anchors as much as possible; when historical data lacks fields, the sole resolver interprets with degradation; multiple
UI/helpers must not each write their own heuristics.

A stable fork must rewrite child-local references when copying conversation facts. A local anchor pointing to an uncopied parent message is cleared,
keeping the original reference only as provenance; the child must not re-read the parent current state on restore and masquerade it as the fork-time state.

## Input Lifecycle Ledger

`session_input` records:

```text
admitted
  |-- promoted  -> atomically linked with the transcript user message
  |-- cancelled -> deleted or cancelled by the user
  |-- discarded -> explicit reasons like restart/queue clear
  `-- failed    -> accepted, but the runtime could not start
```

delivery is `startNow | guide | queue`. id aligns with `sourceCommandId`, and payload keeps the complete
`ConversationInputIntent`, including attachments, submitting end and dispatch information.

This table solves the "input vanishing tracelessly on a crash after ACK, before the message lands" problem, but does not mean old inputs auto-execute after a CLI restart.
On resume, leftover `admitted` records become `discarded(session_resumed)`; `commands/query` can return the explicit failure fact,
and the user decides whether to resubmit.

## Command Idempotency Facts

No persistent CommandInbox table is built. Beyond the settled LRU, `commands/query` rebuilds results from these persistent sources:

1. transcript anchor；
2. timeline part；
3. child/session entry command fact；
4. input ledger terminal states.

Queries must hit exactly by `(sessionId, commandId)`. A global `createSession` recovers the real session through the input/child
facts of the command id, never guessing from title, workspace path or recent creation time.

## Cold hydration

V4 cold subscription follows:

```text
persisted message/part + timeline + session input + session metadata
  -> transcript-hydration / cold-event-merge
  -> canonical SessionEvent
  -> ProductProjection
  -> snapshot + new logEpoch
```

Recovery covers visible facts like text, reasoning, tool, subagent, compact, goal, model/config and queue/input terminal states.
Historical `pending/running` tools or active work must not masquerade as still executing after a CLI restart; hydration must close them into read-only historical
terminal states. The authoritative order of compact markers is still new timeline part first; the legacy compaction boundary is only for runtime
history and should not render a duplicate visible bar.

The event log is only for bounded resume inside the current CLI process. A logEpoch change means the old base is invalid and the client must accept the new snapshot;
database messages must not be sent directly to the renderer bypassing projection, and old seq/revision must not be treated as a cross-process stable cursor.

## Draft and Runtime-State Boundaries

- a pure draft session may appear in sessions-index, but without a transcript it is not restored as a long-term session fact;
- active runtime work, pending network requests and subscriptions are not persisted;
- visible queue inputs have a durable ledger, but a restart does not auto-resume execution;
- desktop continuous and mobile replayable share the persistent facts above, and recovery frames are still produced per their own delivery profile.
