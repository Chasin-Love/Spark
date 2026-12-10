# Windows CUA Lifecycle Sideband Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** let the Windows CUA top banner get its state from the CLI runtime's real tool lifecycle, no longer depending on the legacy `session/event` that current v4 desktop conversations never send.

**Architecture:** when a raw `SessionEvent` enters protocol projection, the CLI additionally sends a strict, minimal, non-replayable `computer-use/operation-event` notification; the notification runs parallel to the v4 conversation frame and sits before the `record.deliveryKind` check. Services use only this notification to drive `CuaOperationTurnTracker`, then show the overlay along the existing Host→Main `cua-operation-state` chain; the legacy `session/event`, the Renderer, snapshots and the relay do not own banner state.

**Tech Stack:** TypeScript 6、Zod、Vitest 4、Spark Protocol NDJSON、Electron UtilityProcess/BrowserWindow、pnpm。

## Global Constraints

- Modify the tests first and watch the expected failures, then write the minimal implementation; production code must not change first.
- The new App ↔ Agent protocol must be defined in `packages/shared/src/zcode-protocol/index.ts` with a strict runtime schema.
- The method is fixed as `computer-use/operation-event`; the official identity only accepts the hyphenated `computer-use` form, no new `computer_use`.
- The notification carries only lifecycle metadata, never tool input/result, model text, screenshots or user content.
- The notification is unaffected by the legacy `session/event` `deliveryKind` or the v4 subscription state, and never enters snapshot/replayable/v4 topic/relay.
- The tracker only consumes the sideband's runtime `sequenceNumber`, never mixed with the legacy protocol `seq`.
- The Windows desktop-local reporter behavior is unchanged; remote workspace/server/Web get no new overlay, and phone shared-host only reuses the local Host.
- The UI, Desktop Main overlay visuals, capture exclusion, focus and multi-window aggregation behavior are unchanged.
- High-frequency lifecycle diagnostics go to `debug`; state transitions go to `info`; sideband exceptions must not block v4 frames or tool execution.
- In the end, the targeted tests, `pnpm typecheck`, `pnpm lint` and `git diff --check` must all run, with a Conventional Commit; no push.

---

## File Structure

- Modify `packages/shared/src/zcode-protocol/index.ts`: define the sideband method, the strict discriminated union schema and the exported types.
- Modify `packages/shared/test/zcodeProtocol.test.ts`: verify the method, the six payload kinds, strict fields and invalid inputs.
- Create `apps/spark-cli/packages/bootstrap/src/zcode-protocol/computer-use-operation-event.ts`: project a runtime `SessionEvent` into a minimal sideband payload.
- Modify `apps/spark-cli/packages/bootstrap/src/zcode-protocol/server-operations.ts`: send the sideband best-effort before the v4/legacy split.
- Modify `apps/spark-cli/packages/bootstrap/tests/zcode-protocol.test.ts`: verify it still sends without `deliveryKind`, carries no sensitive payload, and a send failure does not block v4.
- Modify `packages/services/src/spark-agent/cuaOperationTurnTracker.ts`: switch to consuming the sideband type, deduping by `eventId`/`sequenceNumber`.
- Modify `packages/services/test/cuaOperationTurnTracker.test.ts`: migrate the fixtures and all state machine assertions to the sideband lifecycle.
- Modify `packages/services/src/spark-agent/zcodeAgentService.ts`: add the sideband notification branch and remove the legacy `session/event` driving of the tracker.
- Modify `packages/services/test/zcodeAgentService.test.ts`: the fake agent only sends sideband; verify reporter transitions and that the ordinary session flow is unaffected.
- Modify `docs/product-capability-map-office-computer-use.md`: update the real state chain.
- Modify `apps/dev-docs/src/data/productCapabilityMap.ts`: update the capability map producer/consumer descriptions.
- Modify `apps/dev-docs/test/capabilityMapOfficeComputerUse.test.ts`: pin the sideband state chain.

---

### Task 1: Strict App ↔ Agent Lifecycle Contract

**Files:**

- Modify: `packages/shared/src/zcode-protocol/index.ts`
- Test: `packages/shared/test/zcodeProtocol.test.ts`

**Interfaces:**

- Produces: `zcodeProtocolMethods.computerUseOperationEvent === "computer-use/operation-event"`
- Produces: `zcodeComputerUseOperationEventSchema`
- Produces: `ZCodeComputerUseOperationEvent`

- [ ] **Step 1: Write failing protocol contract tests**

Import the new schema and assert exact method naming plus one valid payload for every kind:

```ts
expect(sparkProtocolMethods.computerUseOperationEvent).toBe("computer-use/operation-event");

const base = {
  eventId: "evt-1",
  sequenceNumber: 1,
  sessionId: "sess-1",
  timestamp: 1_700_000_000_000,
};

for (const event of [
  { ...base, kind: "turn-started", turnId: "turn-1" },
  { ...base, kind: "turn-completed", turnId: "turn-1" },
  { ...base, kind: "turn-failed", turnId: "turn-1" },
  {
    ...base,
    kind: "tool-scheduled",
    turnId: "turn-1",
    toolCallId: "call-1",
    toolName: "mcp__computer-use__left_click",
  },
  {
    ...base,
    kind: "tool-started",
    turnId: "turn-1",
    toolCallId: "call-1",
  },
  { ...base, kind: "session-closed" },
]) {
  expect(sparkComputerUseOperationEventSchema.safeParse(event).success).toBe(true);
}
```

Add table cases rejecting empty ids, negative `sequenceNumber`, missing turn/tool fields, `toolName` on an incompatible kind, unknown keys and unknown kinds.

- [ ] **Step 2: Run RED**

Run: `pnpm exec vitest run packages/shared/test/zcodeProtocol.test.ts`

Expected: FAIL because the method and schema exports do not exist.

- [ ] **Step 3: Add the minimal strict schema**

Define a shared strict base and discriminated union:

```ts
const sparkComputerUseOperationEventBaseSchema = z.object({
  eventId: nonEmptyString,
  sequenceNumber: z.number().int().nonnegative(),
  sessionId: nonEmptyString,
  timestamp: timestampMsSchema,
});

export const sparkComputerUseOperationEventSchema = z.discriminatedUnion("kind", [
  ...["turn-started", "turn-completed", "turn-failed"].map((kind) =>
    sparkComputerUseOperationEventBaseSchema
      .extend({
        kind: z.literal(kind),
        turnId: nonEmptyString,
      })
      .strict(),
  ),
  sparkComputerUseOperationEventBaseSchema
    .extend({
      kind: z.literal("tool-scheduled"),
      turnId: nonEmptyString,
      toolCallId: nonEmptyString,
      toolName: nonEmptyString,
    })
    .strict(),
  sparkComputerUseOperationEventBaseSchema
    .extend({
      kind: z.literal("tool-started"),
      turnId: nonEmptyString.optional(),
      toolCallId: nonEmptyString,
      toolName: nonEmptyString.optional(),
    })
    .strict(),
  sparkComputerUseOperationEventBaseSchema
    .extend({
      kind: z.literal("session-closed"),
    })
    .strict(),
]);
```

Use explicit schema declarations instead of `.map()` if TypeScript cannot preserve the Zod tuple type. Export the inferred type and add the method constant.

- [ ] **Step 4: Run GREEN**

Run: `pnpm exec vitest run packages/shared/test/zcodeProtocol.test.ts`

Expected: PASS with zero failures.

---

### Task 2: CLI Runtime Event Sideband

**Files:**

- Create: `apps/spark-cli/packages/bootstrap/src/zcode-protocol/computer-use-operation-event.ts`
- Modify: `apps/spark-cli/packages/bootstrap/src/zcode-protocol/server-operations.ts`
- Test: `apps/spark-cli/packages/bootstrap/tests/zcode-protocol.test.ts`

**Interfaces:**

- Consumes: `SessionEvent`
- Produces: `mapComputerUseOperationEvent(event): ZCodeComputerUseOperationEvent | undefined`
- Emits: `{ method: zcodeProtocolMethods.computerUseOperationEvent, params }`

- [ ] **Step 1: Write failing CLI projection and delivery tests**

Add a test that builds a record without `deliveryKind`, passes `TurnStarted`, `ToolCallScheduled`, `ToolCallStarted`, `ToolCallResult`, `TurnComplete` and `SessionEnded` through `onSessionEvent`, and asserts:

```ts
expect(notify.mock.calls.map(([message]) => message.method)).toEqual([
  "computer-use/operation-event",
  "computer-use/operation-event",
  "computer-use/operation-event",
  "computer-use/operation-event",
  "computer-use/operation-event",
]);
expect(notify.mock.calls.map(([message]) => message.params.kind)).toEqual([
  "turn-started",
  "tool-scheduled",
  "tool-started",
  "turn-completed",
  "session-closed",
]);
expect(notify.mock.calls[1]?.[0].params).not.toHaveProperty("input");
expect(notify.mock.calls[2]?.[0].params).not.toHaveProperty("result");
```

Assert `v4Gateway.ingest` still receives every parent-session event. Add a separate test whose `notify` throws for a relevant event and assert `onSessionEvent` does not throw and `v4Gateway.ingest` still runs.

- [ ] **Step 2: Run RED**

Run: `pnpm --dir apps/spark-cli exec vitest run packages/bootstrap/tests/zcode-protocol.test.ts`

Expected: FAIL because no sideband is emitted.

- [ ] **Step 3: Implement the pure mapper**

Create a switch over `SessionEventType` that copies only `id`, `sequenceNumber`, `sessionId`, `turnId`, `timestamp`, `toolCallId` and `toolName`. Return `undefined` for all other events. Add a Chinese bug-cause comment explaining that the v4 desktop path has no legacy `deliveryKind`, so the overlay lifecycle must be emitted before that gate.

- [ ] **Step 4: Wire best-effort notification before protocol projection gates**

At the top of `onSessionEvent`, before the child-session return and before `record.deliveryKind`, call a helper:

```ts
const operationEvent = mapComputerUseOperationEvent(event);
if (operationEvent) {
  try {
    context.notify({
      method: sparkProtocolMethods.computerUseOperationEvent,
      params: operationEvent,
    });
  } catch (error) {
    context.logger?.warn("Computer Use operation lifecycle notification failed", {
      event: "zcode_protocol.computer_use_operation_event.failed",
      eventId: operationEvent.eventId,
      sessionId: operationEvent.sessionId,
      turnId: "turnId" in operationEvent ? operationEvent.turnId : undefined,
      error: error instanceof Error ? error.message : String(error),
    });
  }
}
```

The log event identifier may use underscores as a logger key, but method/tool identity must stay `computer-use`. Do not return from the catch.

- [ ] **Step 5: Run GREEN**

Run: `pnpm --dir apps/spark-cli exec vitest run packages/bootstrap/tests/zcode-protocol.test.ts`

Expected: PASS with zero failures.

---

### Task 3: Services Tracker and Notification Wiring

**Files:**

- Modify: `packages/services/src/spark-agent/cuaOperationTurnTracker.ts`
- Modify: `packages/services/test/cuaOperationTurnTracker.test.ts`
- Modify: `packages/services/src/spark-agent/zcodeAgentService.ts`
- Modify: `packages/services/test/zcodeAgentService.test.ts`

**Interfaces:**

- `CuaOperationTurnTracker.accept(workspace, event: ZCodeComputerUseOperationEvent): void`
- `ZCodeAgentService.wireClient` consumes `zcodeProtocolMethods.computerUseOperationEvent`

- [ ] **Step 1: Migrate tracker tests to the new event contract**

Replace `ZCodeSessionEvent` fixtures with sideband fixtures using `kind`, `sequenceNumber` and `eventId`. Preserve every existing activation, exclusion, terminal, workspace isolation and reporter-failure assertion. Remove result/error fixture delivery because the sideband deliberately omits them; retain the assertion that state stays active until a turn terminal.

Add an explicit duplicate-id test:

```ts
const started = operationEvent("tool-started", {
  turnId: "turn-1",
  toolCallId: "call-1",
  toolName: "mcp__computer-use__left_click",
});
tracker.accept(workspace, started);
tracker.accept(workspace, started);
expect(states).toHaveLength(1);
```

- [ ] **Step 2: Run tracker RED**

Run: `pnpm exec vitest run packages/services/test/cuaOperationTurnTracker.test.ts`

Expected: FAIL because `accept` still expects legacy `ZCodeSessionEvent` kinds.

- [ ] **Step 3: Implement the minimal sideband state machine adaptation**

Import `ZCodeComputerUseOperationEvent`, replace `seq` with `sequenceNumber`, add a bounded `seenEventIds` set/order, and switch on the new kinds. Keep all existing canonical tool matching, non-operating actions, stop behavior, retired-turn protection, reporter isolation and workspace cleanup. Add a Chinese bug-cause comment explaining why legacy `session/event` and sideband sequence domains must not be mixed.

- [ ] **Step 4: Run tracker GREEN**

Run: `pnpm exec vitest run packages/services/test/cuaOperationTurnTracker.test.ts`

Expected: PASS with zero failures.

- [ ] **Step 5: Change the service integration fake to sideband-only and observe RED**

Update `CUA_OPERATION_LIVE_EVENT_FAKE_AGENT` so it sends strict `computer-use/operation-event` notifications after the existing subscribe ACK, but sends no `session/event`. Assert reporter states are `[true, false]`, invalid payload is ignored, duplicate `eventId` is idempotent, and received legacy session events remain empty.

Run: `pnpm exec vitest run packages/services/test/zcodeAgentService.test.ts`

Expected: FAIL because `wireClient` ignores the new notification.

- [ ] **Step 6: Wire the strict notification and detach tracker from legacy events**

In `wireClient`, before generic state/interaction branches:

```ts
if (message.method === sparkProtocolMethods.computerUseOperationEvent) {
  const parsed = sparkComputerUseOperationEventSchema.safeParse(message.params);
  if (parsed.success) {
    cuaOperationTurnTracker?.accept(workspace, parsed.data);
  } else {
    logger.warn(undefined, "丢弃无效 Computer Use operation event", {
      issues: parsed.error.issues.map((issue) => ({
        code: issue.code,
        message: issue.message,
        path: issue.path.join("."),
      })),
      workspaceKey: resolveWorkspaceKey(workspace),
    });
  }
  return;
}
```

Remove `cuaOperationTurnTracker?.accept(workspace, normalizedEvent)` from `handleSessionEvent`. Do not alter ordinary `session.event` emission or v4 frame forwarding.

- [ ] **Step 7: Run services GREEN**

Run:

```powershell
pnpm exec vitest run packages/services/test/cuaOperationTurnTracker.test.ts packages/services/test/zcodeAgentService.test.ts packages/services/test/cuaPermissionBrokerProductAgentEnv.test.ts
```

Expected: PASS with zero failures.

---

### Task 4: Capability Truth and Full Verification

**Files:**

- Modify: `docs/product-capability-map-office-computer-use.md`
- Modify: `apps/dev-docs/src/data/productCapabilityMap.ts`
- Modify: `apps/dev-docs/test/capabilityMapOfficeComputerUse.test.ts`
- Review: all files above plus `docs/superpowers/specs/2026-08-04-windows-cua-operation-indicator-design.md`

**Interfaces:**

- Documents the chain `CLI runtime lifecycle -> computer-use/operation-event -> desktop-local Host tracker -> cua-operation-state -> Desktop Main overlay`.

- [ ] **Step 1: Write the failing capability graph assertion**

Require the current Computer Use experience node/edge text to include `computer-use/operation-event` and the CLI lifecycle source rather than `validated live session event`.

- [ ] **Step 2: Run RED**

Run: `pnpm exec vitest run apps/dev-docs/test/capabilityMapOfficeComputerUse.test.ts`

Expected: FAIL because capability truth still names the old source.

- [ ] **Step 3: Update capability truth**

Change only the current source/edge wording; preserve that live video, pause and takeover remain planned. Update the document ASCII chain to:

```text
CLI runtime lifecycle
        -> computer-use/operation-event
        -> desktop-local Host turn tracker
        -> strict Host→Main cua-operation-state
        -> capture-excluded Windows BrowserWindow
```

- [ ] **Step 4: Run the focused suite**

Run:

```powershell
pnpm exec vitest run packages/shared/test/zcodeProtocol.test.ts packages/services/test/cuaOperationTurnTracker.test.ts packages/services/test/zcodeAgentService.test.ts packages/services/test/cuaPermissionBrokerProductAgentEnv.test.ts packages/desktop/test/desktopHostProcess.test.ts packages/desktop/test/windowsCuaOperationIndicator.test.ts apps/dev-docs/test/capabilityMapOfficeComputerUse.test.ts
pnpm --dir apps/spark-cli exec vitest run packages/bootstrap/tests/zcode-protocol.test.ts
```

Expected: both commands pass with zero failed tests.

- [ ] **Step 5: Run repository gates**

Run:

```powershell
git diff --check
pnpm typecheck
pnpm lint
```

Expected: every command exits 0. Any failure introduced by this change blocks commit; pre-existing unrelated failures must be reported with exact evidence.

- [ ] **Step 6: Review invariants and commit**

Verify:

```powershell
git status --short
git diff --stat
rg -n -- "computer_use" packages/shared/src/zcode-protocol apps/spark-cli/packages/bootstrap/src/zcode-protocol packages/services/src/zcode-agent
```

Confirm no new `computer_use` tool/method identity was introduced, `.tmp/` and unrelated user files are not staged, and the final diff matches the approved spec. Then commit only scoped files:

```powershell
git add -- packages/shared/src/zcode-protocol/index.ts packages/shared/test/zcodeProtocol.test.ts apps/spark-cli/packages/bootstrap/src/zcode-protocol/computer-use-operation-event.ts apps/spark-cli/packages/bootstrap/src/zcode-protocol/server-operations.ts apps/spark-cli/packages/bootstrap/tests/zcode-protocol.test.ts packages/services/src/spark-agent/cuaOperationTurnTracker.ts packages/services/src/spark-agent/zcodeAgentService.ts packages/services/test/cuaOperationTurnTracker.test.ts packages/services/test/zcodeAgentService.test.ts apps/dev-docs/src/data/productCapabilityMap.ts apps/dev-docs/test/capabilityMapOfficeComputerUse.test.ts docs/product-capability-map-office-computer-use.md docs/superpowers/plans/2026-08-04-windows-cua-lifecycle-sideband.md
git diff --cached --check
git commit -m "fix(cua): drive Windows indicator from runtime lifecycle"
```

Expected: one Conventional Commit, no push.
