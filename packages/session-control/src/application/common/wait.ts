import {
  SessionControlError,
  type AccessGrant,
  type AccessPort,
  type DeadlinePort,
  type Scope,
  type SessionRef,
  type TrustedContext,
} from "#session-control/contract/common";
import {
  DEFAULT_WAIT_TIMEOUT_MS,
  operationSnapshotSchema,
  operationUpdateSchema,
  type OperationFeed,
  type OperationObservationPort,
  type OperationRef,
  type OperationSnapshot,
  type WaitSessionsResult,
} from "#session-control/contract/observation";
import {
  assertScope,
  assertOutputSession,
  sameOperation,
  sameSession,
  sessionScope,
} from "#session-control/domain/reference-scope";
import { isOperationSettled, isWaitSatisfied } from "#session-control/domain/operation-outcome";
import { authorize } from "#session-control/application/common/boundary";

export async function waitForOperations<R extends SessionRef, S extends Scope>(
  ctx: TrustedContext<R, S>,
  input: { operations: OperationRef<R>[]; mode: "any" | "all"; timeoutMs: number },
  ports: {
    access: AccessPort<R, S>;
    observations: OperationObservationPort<R, S>;
    deadlines: DeadlinePort;
  },
): Promise<WaitSessionsResult<R>> {
  const { operations, mode, timeoutMs } = input;
  for (const [index, operation] of operations.entries()) {
    assertScope(ctx, sessionScope(operation.session), operation.session);
    // self_wait only makes sense for session-type callers: client type has no root session, so waiting on any session never waits on itself.
    if (ctx.caller !== "client" && sameSession(operation.session, ctx.rootSession))
      throw new SessionControlError("self_wait", "Cannot wait for the calling root session");
    if (operations.slice(0, index).some((earlier) => sameOperation(earlier, operation)))
      throw new SessionControlError("invalid_input", "Duplicate operation reference");
  }
  // Keep the target and its replaceable snapshot in one item, avoiding array-index correlation of identity and state across async stages.
  type ObservationTarget = { operation: OperationRef<R>; snapshot: OperationSnapshot<R> };
  const targets: ObservationTarget[] = operations.map((operation) => ({
    operation,
    snapshot: { operation, epoch: "unobserved", revision: 0, status: "unknown" },
  }));
  const snapshots = () => targets.map((target) => target.snapshot);
  if (ctx.signal?.aborted) return { status: "cancelled", operations: snapshots() };

  // timeout=0 subscribes to no future changes, but authorization and snapshot fetch still need bounds; build the deadline first so failure leaves no listeners.
  const deadline = ports.deadlines.create(timeoutMs || DEFAULT_WAIT_TIMEOUT_MS);
  const controller = new AbortController();
  const callContext = { ...ctx, signal: controller.signal };
  const feeds = new Set<OperationFeed<R>>();
  const closed = new Map<OperationFeed<R>, Promise<void>>();
  let finished = false;
  let opened = 0;
  let resolve!: (value: WaitSessionsResult<R>) => void;
  let reject!: (error: unknown) => void;
  const outcome = new Promise<WaitSessionsResult<R>>((yes, no) => {
    resolve = yes;
    reject = no;
  });
  const close = (feed: OperationFeed<R>): Promise<void> => {
    let result = closed.get(feed);
    if (!result) {
      result = Promise.resolve().then(() => feed.close());
      // No caller remains to await a late open's cleanup; keep the result bounded and avoid unhandled rejections.
      void result.catch(() => undefined);
      closed.set(feed, result);
    }
    return result;
  };
  const finish = (status: WaitSessionsResult["status"]) => {
    if (finished) return;
    finished = true;
    resolve({ status, operations: snapshots() });
    controller.abort();
  };
  const fail = (error: unknown) => {
    if (finished) return;
    finished = true;
    reject(error);
    controller.abort();
  };
  const cancel = () => finish("cancelled");
  ctx.signal?.addEventListener("abort", cancel, { once: true });
  if (ctx.signal?.aborted) cancel();
  void deadline.expired.then(() => finish("timed_out"), fail);

  const invalid = (target: ObservationTarget, reason: string) => {
    target.snapshot = { ...target.snapshot, status: "unknown", reason };
    finish("unknown");
  };
  const check = () => {
    // A zero wait is a full snapshot query; even `any` must collect every target's baseline before judging.
    if (timeoutMs === 0 && opened !== operations.length) return;
    const states = snapshots();
    if (isWaitSatisfied(states, mode)) finish("completed");
    else if (opened === operations.length && states.some((value) => value.status === "unknown"))
      finish("unknown");
    else if (opened === operations.length && timeoutMs === 0) finish("timed_out");
  };

  async function observe(target: ObservationTarget, grant: AccessGrant<S>): Promise<void> {
    const { operation } = target;
    let feed: OperationFeed<R>;
    try {
      if (finished) return;
      feed = await ports.observations.open(callContext, operation, controller.signal, grant);
    } catch (error) {
      fail(error);
      return;
    }
    feeds.add(feed);
    // Deadline or cancellation does not prove open finished; a late feed still belongs to the current call for release.
    if (finished) {
      await close(feed);
      return;
    }
    const initial = operationSnapshotSchema.safeParse(feed.initial);
    if (!initial.success || !sameOperation(initial.data.operation, operation)) {
      invalid(target, "Invalid observation baseline");
      return;
    }
    try {
      assertOutputSession(initial.data.operation.session, operation.session, ctx);
    } catch {
      invalid(target, "Unauthorized observation baseline");
      return;
    }
    target.snapshot = initial.data as OperationSnapshot<R>;
    opened += 1;
    check();
    if (finished) return;
    // Once a single operation reaches its terminal state its stream is no longer consumed; a normal close must not undo a confirmed result.
    if (timeoutMs === 0 || isOperationSettled(target.snapshot.status)) {
      await close(feed);
      return;
    }
    try {
      for await (const raw of feed.updates) {
        if (finished) break;
        const update = operationUpdateSchema.safeParse(raw);
        if (!update.success) {
          invalid(target, "Invalid observation update");
          return;
        }
        if (update.data.type === "invalidated") {
          invalid(
            target,
            sameOperation(update.data.operation, operation)
              ? update.data.reason
              : "Observation identity changed",
          );
          return;
        }
        const next = update.data.snapshot;
        const previous = target.snapshot;
        // Same-epoch updates must be increasing; an old idle, another command or a generation change must not count as this completion.
        if (
          !sameOperation(next.operation, operation) ||
          next.epoch !== previous.epoch ||
          next.revision <= previous.revision
        ) {
          invalid(target, "Observation identity, epoch or order changed");
          return;
        }
        try {
          assertOutputSession(next.operation.session, operation.session, ctx);
        } catch {
          invalid(target, "Unauthorized observation update");
          return;
        }
        target.snapshot = next as OperationSnapshot<R>;
        check();
        if (finished) return;
        if (isOperationSettled(next.status)) {
          await close(feed);
          return;
        }
      }
      if (!finished) invalid(target, "Observation ended before operation settled");
    } catch (error) {
      if (!finished) invalid(target, error instanceof Error ? error.message : "Observation failed");
    }
  }
  // `any` must validate every target first; the first completion must not bypass another target's permission denial.
  void Promise.all(
    targets.map(async (target) => ({
      target,
      grant: await authorize(
        ports.access,
        callContext,
        "waitSessions",
        sessionScope(target.operation.session) as S,
        target.operation.session,
      ),
    })),
  ).then((authorizedTargets) => {
    for (const { target, grant } of authorizedTargets) {
      if (!finished) void observe(target, grant).catch(fail);
    }
  }, fail);

  async function cleanup() {
    ctx.signal?.removeEventListener("abort", cancel);
    controller.abort();
    // One resource's release failure must not stop other feeds from releasing, or the error path would leave observation subscriptions behind.
    const results = await Promise.allSettled([
      Promise.resolve().then(() => deadline.close()),
      ...[...feeds].map(close),
    ]);
    const failure = results.find((result) => result.status === "rejected");
    if (failure?.status === "rejected") throw failure.reason;
  }
  return outcome.then(
    async (value) => {
      await cleanup();
      return value;
    },
    async (error) => {
      try {
        await cleanup();
      } catch {
        /* Preserve the original error that made the wait fail. */
      }
      throw error;
    },
  );
}
