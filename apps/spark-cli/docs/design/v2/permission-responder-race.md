# PermissionRequest Hook and approval interaction race (Permission Responder Race)

Maturity: `L3 Implementation Contract`. This doc revises the execution timing of items 7/8 of the `hooks.md` decision priority and
step 4 of the runtime flow of `permission-broker.md`; for both older texts this doc prevails.

## Background (incident root cause)

Real-device incident of 2026-08-26: the user configured a synchronous `PermissionRequest` command hook (vibe-island
bridge, matcher `.*`), and the hook's implementation forwards the permission request to an external UI and **blocks waiting for an external click**.
Under the old timing this is a deadlock:

```
core (permission-flow)            UI (v4)                     hook (vibe-island)
──────────────────────            ───────                     ──────────────────
emitPermissionRequested ────────► confirmation window rendered
                                  (reply channel not yet established)
await runPermissionRequestHooks ────────────────────────────► external UI shown, blocking wait
        │                         user clicks Start
        │                         resolveInteraction ──► ✗ no pending interaction (silently dropped)
        ▼
(only after the hook returns with no decision)
permissionBroker.requestPermission ► register the reply deferred        ← the channel is only established here
```

Three stacked defects:

1. **Timing defect (fixed by this doc)**: between the confirmation window becoming visible to the user (`emitPermissionRequested` already sent) and
   the reply channel being established (the broker registering the interaction deferred), an unbounded third-party
   hook is inserted serially. All replies within the window are silently dropped by `resolveInteraction` under idempotent semantics.
2. When the hook hangs there is no escape: the confirmation window is dead forever and the turn hangs forever. `alwaysAsk` tools
   (`CreateWorkflow`) go through the ask path in any permission mode, so they are necessarily exposed.
3. Residual risk (not fixed by this doc, see the end): before running the hook callback the runner `await`s emitting
   the `HookRunStarted` event (`runner.ts`), and this await is not protected by the hook timeout; when the event pipeline
   hangs, even the 60s timeout cannot save it.

## Design decisions

| Fork | Decision |
|---|---|
| Hook semantics | Keep the ability to decide (allow/deny/modify), and do **not** change it into a notification-only async hook, because that would make the click of the external UI never able to send a decision back |
| Execution timing | The hook chain and the broker wait **race concurrently**, and the decision that arrives first takes effect |
| First decision | A single settled latch; the result of the late party is voided |
| Loser handling | Abort immediately (AbortSignal propagates to the hook child process / the broker reverse RPC), and **do not wait** for its wrap-up, because waiting would turn the hung hook back into a blocking point |
| Hook chain failure/timeout | Treated as "that responder withdraws": a warn log + keep waiting for the broker, and **no longer** turned into deny. A fault of an auxiliary responder should not make a denial decision for the user |
| No hook configured | The race degrades to a one-sided broker wait, byte-for-byte equivalent to the old path |
| Policy-type forced denial | Belongs to the `PreToolUse` hook (can deny before the confirmation window appears, and does not take part in the race); the role of the `PermissionRequest` hook narrows to "another reply surface" |
| Loser external UI wrap-up | v1 relies only on abort -> child process termination; external integrations should understand "terminated" as "already answered elsewhere". A separate `PermissionResolved` notification-type hook event is left for later |

## New timing

```
core (permission-flow)            UI (v4 / TUI)               hook (external reply surface)
──────────────────────            ─────────────               ──────────────────
emitPermissionRequested ────────► confirmation window rendered
        │
        ├─ start broker wait concurrently ─► reply deferred registered (click can arrive anytime)
        ├─ start hook chain concurrently ──────────────────────────────────► external UI shown
        │
        └─ await the first of {hook decision, broker reply, broker timeout/cancel}
                                  user clicks Start
                                  resolveInteraction ──► ✓ hits the deferred, race settles
        abort the loser ───────────────────────────────────────────► hook child process receives abort
emitPermissionResolved ─────────► confirmation window removed                   (external UI should remove itself)
```

State machine (the race latch for a single ask):

```
            ┌─────────────── racing ───────────────┐
            │  hookPending: true   brokerPending: true │
            └──┬───────────┬───────────┬────────────┘
   hook decision first│   broker reply first│    broker reject/timeout/cancel│
               ▼               ▼                     ▼
        settled(hook)    settled(broker)      throw (reuse the old catch → deny)
        abort broker     abort hook           abort hook
               │               │
   hook no decision/failure: no state transition, only the one-sided broker wait remains (hookPending: false)
```

## Contract

Add a core internal module `packages/core/src/tool/executor/permission-responder-race.ts`:

```ts
interface PermissionResponderRaceInput {
  /** Hook chain: resolve undefined means no decision (withdraw); a throw is also treated as withdraw and calls back onHookFailure. */
  runHooks: (signal: AbortSignal) => Promise<PermissionBrokerResult | undefined>;
  /** Broker wait: registering the reply deferred must complete synchronously within this function call (existing contract). */
  requestBroker: (signal: AbortSignal) => Promise<PermissionBrokerResult>;
  signal?: AbortSignal;          // outer turn cancellation, aborts both sides
  onHookFailure?: (error: unknown) => void;   // called back when the hook chain throws and the broker is still waiting (warn log)
}

interface PermissionResponderRaceOutcome {
  result: PermissionBrokerResult;
  source: "hook" | "broker";
}
```

Semantic details:

- When `requestBroker` rejects (timeout, cancel, no broker fail-closed) and the hook has not yet won,
  it is rethrown as is and the hook chain is aborted, the same error shape as the old path's catch → deny.
- The rejection produced by aborting the broker after the hook wins must be swallowed (that is our own cancellation); and vice versa.
- The loser's promise is not awaited: a `catch` must be attached to prevent an unhandled rejection, and its wrap-up is backstopped by
  the hook timeout (60s by default) and abort propagation.
- A `modify` decision can only come from the hook winning (the broker's modify goes through the existing path), reusing the
  re-validation of the modified input by `recheckPermissionHookModifiedInput`.

## Compatibility and behavior changes

1. **A hook chain throw no longer denies** (a behavior change, intentional): on the old path `runPermissionRequestHooks`
   throwing -> catch -> the whole call failed as deny. The new path logs a warn and keeps waiting for the user. Reason:
   the runner has already converged a single hook failure/timeout into "no decision", and what can still throw to this layer is only infrastructure
   faults (event pipeline, admission crash), which are unrelated to the user's approval intent.
2. **A TUI prompt may appear first and then be dismissed by a hook decision**: on the old path the hook went first, and when the hook had a decision the TUI
   never saw the prompt; on the new path the broker starts immediately, the prompt appears first, and after the hook decision arrives it is dismissed via
   `PermissionResolved`. The v4 desktop already rendered first (the event is sent first), so this behavior only aligns
   the two kinds of clients. The broker implementation must keep obeying the existing contract of "support AbortSignal, and clean up the
   pending prompt on abort" (`permission-broker.md`).
3. **Policy semantics**: the user's click may be faster than the hook's deny decision. A forced
   denial that "the user cannot override" must be expressed with a `PreToolUse` hook (effective before ask) or a permission deny rule;
   the `PermissionRequest` hook no longer guarantees to come before the user's reply.

## Test requirements

Executor level (`packages/core/tests/permission-responder-race.test.ts`):

- When the hook chain never returns, the broker's `requestPermission` is still called immediately (the reply channel is established before
  the hook completes, a direct regression of the incident scenario).
- While the hook has not decided, the broker replies allow: the tool executes, and the hook chain receives abort.
- A hook decision allow/deny arrives first: the broker receives abort, the result settles by the hook decision,
  and the `PermissionResolved` event is emitted normally.
- A hook decision modify arrives first: the modified input takes effect (reusing the re-validation path).
- The hook chain has no decision (returns undefined): it degrades completely to a one-sided broker wait.
- The hook chain throws: the warn callback fires, the broker reply still takes effect, and no deny is produced.
- The broker rejects (no broker fail-closed / timeout / outer cancel): the error shape is the same as the old path,
  and the hook chain receives abort.
- Both sides decide in the same tick: only one winner, with no duplicate `PermissionResolved`.

Runner level (existing coverage, nothing added): the distinction between hook timeout/cancel is already pinned by
`hook-runner-lifecycle.test.ts`.

## Residual risks (on record, not fixed by this doc)

- `InMemoryHookRunner.run` does `await emitHookEvent(HookRunStarted)` before the hook callback,
  and this await is not protected by the hook timeout; when the event pipeline hangs the whole hook chain freezes. The race makes it no longer
  freeze the confirmation window (the broker side works as usual), but the observability events of the hook chain itself will be missing.
  Later the lifecycle event emission can be made bounded or non-blocking.
- An external reply surface (vibe-island kind) on the loser path only receives the process termination signal, with no structured
  "already answered elsewhere" notification; the `PermissionResolved` notification-type hook event is left for a later proposal.
