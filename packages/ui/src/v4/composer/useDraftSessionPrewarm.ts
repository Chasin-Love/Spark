/* oxlint-disable eslint(max-lines) -- Creation, reuse, reclamation and the first-frame ModelSelection of draft prewarm must share the same owner state machine; splitting into several files would make the StrictMode/transport generation-change cleanup timing harder to audit. */
// Draft-state v4 draft session prewarm.
//
// Background: when no session is registered in draft state, the config surface is forced onto the old workspace-default RPC,
// whose reply buildWorkspaceState builds a full app on the fly each time (140-798ms per call); the first send also has to
// createSession on the spot. The v4 protocol already keeps a phase=draft session entity ("if a pane is bound to a draft
// session, the server already has a session entity") - this module builds a
// draft session in the background as the prewarm carrier when the pane is not bound to a session: config writes go through v4 CAS commands straight to the session, the first-send sendText reuses it,
// and it is cleaned up if unused. Pure memory, not persisted, and it disappears on CLI restart; the gateway isDraftSession filter ensures
// it does not leak into the sessions-index sidebar as a "New task".
//
// Structure: the lifecycle converges in the pure controller startDraftSessionPrewarm (unit-testable, no React dependency),
// and useDraftSessionPrewarm only does effect wiring and exposes the owner-scoped binding.
import { useEffect, useLayoutEffect, useMemo, useRef, useState, type RefObject } from "react";
import type { CommandAck, CommandType, SessionConfigState } from "@spark/shared/zcode-protocol-v4";
import { logger } from "@/logger.js";

type DispatchCommand = (
  type: CommandType,
  payload: Record<string, unknown>,
  targetSessionId: string | null,
) => Promise<CommandAck>;

export interface DraftPrewarmController {
  /** The first admission command has been sent and the ACK is not yet closed; dispose must not delete a session whose result is unknown. */
  markPromotionPending(): void;
  /** Marked after the first send succeeds (dispose no longer deletes the promoted session). */
  markPromoted(): void;
  /** Marked after the session becomes invalid (subscription error / sendText rejected) (dispose does not send deleteSession - the session most likely no longer exists). */
  markDiscarded(): void;
  /**
   * Lifecycle end point (effect cleanup / switching workspace / binding a real session):
   * created and neither promoted nor invalid -> deleteSession cleanup; creation still in flight -> delete in place when the ack arrives.
   */
  dispose(): void;
}

/** The prewarm lifecycle pure controller: create -> onReady bubbles up -> dispose decides cleanup. */
export function startDraftSessionPrewarm(params: {
  workspaceKey: string;
  dispatchCommand: DispatchCommand;
  onReady: (sessionId: string) => void;
  /** The single-flight owner waits for the non-cancelable createSession to close; called exactly once whether it succeeds or fails. */
  onSettled?: () => void;
  /** The initial config of the prewarm session (global "last selection", resolved synchronously); makes the projection global from the first frame, with no flicker. */
  resolveInitialConfig?: () => Partial<SessionConfigState> | undefined;
}): DraftPrewarmController {
  const { workspaceKey, dispatchCommand, onReady, onSettled, resolveInitialConfig } = params;
  let disposed = false;
  let promotionState: "draft" | "pending" | "promoted" | "discarded" = "draft";
  let createdSessionId: string | null = null;

  const deleteCreatedSession = (sessionId: string) => {
    void dispatchCommand("deleteSession", {}, sessionId)
      .then((ack) => {
        if (ack.status !== "accepted" && ack.status !== "noop") {
          logger.warn("[v4-draft-prewarm] Cleaning up the warm-up session was rejected", {
            sessionId,
            status: ack.status,
            reasonCode: ack.reasonCode ?? null,
          });
        }
      })
      .catch(() => {
        // A failed cleanup is harmless: the in-memory session disappears when the CLI exits.
      });
  };

  const createPayload = () => {
    const createPayload: Record<string, unknown> = { workspaceId: workspaceKey };
    const initialConfig = resolveInitialConfig?.();
    if (initialConfig && Object.keys(initialConfig).length > 0) {
      // The prewarm session uses the global model from the first frame (the CLI merges createSession.config), without flashing the workspace default.
      createPayload.config = initialConfig;
    }
    return createPayload;
  };
  const dispatchCreateSession = () => {
    const createSessionPayload = createPayload();
    if (disposed) {
      return Promise.resolve(null);
    }
    return dispatchCommand("createSession", createSessionPayload, null);
  };
  const createSessionAck = dispatchCreateSession();
  void createSessionAck
    .then((ack) => {
      if (!ack) {
        return;
      }
      if (ack.status !== "accepted" || ack.result?.type !== "createSession") {
        logger.warn("[v4-draft-prewarm] createSession was rejected", {
          status: ack.status,
          reasonCode: ack.reasonCode ?? null,
          workspaceKey,
        });
        return;
      }
      createdSessionId = ack.result.sessionId;
      if (disposed) {
        // Creation cannot be canceled when switching away very quickly: delete in place after the ACK arrives, to avoid leaving an in-memory session behind.
        deleteCreatedSession(createdSessionId);
        return;
      }
      logger.info("[v4-draft-prewarm] The draft session warm-up is ready", {
        sessionId: createdSessionId,
        workspaceKey,
      });
      onReady(createdSessionId);
    })
    .catch((error) => {
      logger.warn("[v4-draft-prewarm] createSession failed", {
        error: error instanceof Error ? error.message : String(error),
        workspaceKey,
      });
    })
    .finally(() => {
      onSettled?.();
    });

  return {
    markPromotionPending() {
      if (promotionState === "draft") {
        promotionState = "pending";
      }
    },
    markPromoted() {
      promotionState = "promoted";
    },
    markDiscarded() {
      if (promotionState !== "promoted") {
        promotionState = "discarded";
      }
    },
    dispose() {
      if (disposed) return;
      disposed = true;
      // The Agent may admit the first send during MCP initialization while the renderer is still waiting for the ACK;
      // if owner cleanup then deleted it as an ordinary draft, it would close the execution adapter that is already running.
      // Only a draft that never began promotion can be safely auto-reclaimed; pending must wait for the original command to close.
      if (createdSessionId && promotionState === "draft") {
        deleteCreatedSession(createdSessionId);
      }
    },
  };
}

export interface DraftSessionPrewarm {
  /** The prewarm binding that is ready for the current workspace/transport generation. */
  binding: DraftPrewarmBinding | null;
  /** The first send waits for this owner's current creation task; it is rejected on failure or generation change, and no session is created separately on the send path. */
  waitForSession(): Promise<DraftPrewarmBinding>;
}

export interface DraftPrewarmBinding {
  workspaceKey: string;
  sessionId: string;
  /** Page keep-alive is independent of the display subscription; on a generation change the page is notified to revoke, and first-send promotion does not revoke. */
  retain(onInvalidated: () => void): () => void;
  /** Synchronously hold the lifecycle before the first admission command is sent; false means the binding is no longer the current owner. */
  beginPromotion(): boolean;
  /** Marked after the first send succeeds (prevents the cleanup path from deleteSession-ing the promoted session). */
  promote(): void;
  /** Discarded after a subscription error / sendText rejection; it only affects the controller that created this binding. */
  discard(): void;
}

interface DraftPrewarmSubscriber {
  generation: object;
  invalidationVersion: number;
  onBinding: (binding: DraftPrewarmBinding | null) => void;
}

interface DraftPrewarmCurrent {
  retainers: Set<() => void>;
  invalidationVersion: number;
  controller: DraftPrewarmController;
  binding: DraftPrewarmBinding | null;
  settled: boolean;
  completion: Promise<void>;
  retiring: boolean;
  /** The product of which backoff retry this generation is; 0 means the first send. */
  retryAttempt: number;
}

/**
 * The backoff retry rhythm after createSession fails.
 *
 * The CUA Helper becoming ready triggers a workspace-dispose reclaim, and an in-flight createSession is interrupted by
 * client disposed; warning only once would permanently "fall back to the no-prewarm path", the draft state would never get a
 * sessionId from then on, and a pasted image would stay in waitingSession forever (progress 0%). The reclaim is transient, and a retry after a while
 * succeeds, so a bounded backoff is done here rather than giving up.
 */
const PREWARM_RETRY_DELAYS_MS = [500, 1000, 2000];

/**
 * The prewarm coordinator of the same logical draft pane.
 *
 * createSession cannot be bound directly to a React effect instance. Effect cleanup cannot cancel a protocol request that has already
 * been sent, while the new effect immediately sends another createSession; the Agent's global FIFO is then filled by several slow creations of the same draft.
 * The coordinator keeps the owner across synchronous remounts, and blocks the next generation's creation from enqueueing before the old creation's ACK.
 */
class DraftSessionPrewarmCoordinator {
  private readonly subscribers = new Map<symbol, DraftPrewarmSubscriber>();
  private current: DraftPrewarmCurrent | null = null;
  private blockedInvalidationVersion: number | null = null;
  private cleanupTimer: ReturnType<typeof setTimeout> | null = null;
  private retryTimer: ReturnType<typeof setTimeout> | null = null;
  private dispatchCommand: DispatchCommand;
  private resolveInitialConfig: (() => Partial<SessionConfigState> | undefined) | undefined;

  constructor(
    private readonly workspaceKey: string,
    dispatchCommand: DispatchCommand,
    resolveInitialConfig: (() => Partial<SessionConfigState> | undefined) | undefined,
    private readonly onEmpty: () => void,
  ) {
    this.dispatchCommand = dispatchCommand;
    this.resolveInitialConfig = resolveInitialConfig;
  }

  update(
    dispatchCommand: DispatchCommand,
    resolveInitialConfig: (() => Partial<SessionConfigState> | undefined) | undefined,
  ): void {
    this.dispatchCommand = dispatchCommand;
    this.resolveInitialConfig = resolveInitialConfig;
  }

  async waitForSession(
    invalidationVersion: number,
    generation: object,
  ): Promise<DraftPrewarmBinding> {
    const assertCurrentSubscriber = () => {
      if (
        this.requestedInvalidationVersion() !== invalidationVersion ||
        !Array.from(this.subscribers.values()).some(
          (subscriber) => subscriber.generation === generation,
        )
      )
        throw new Error("The draft session changed. Send again.");
    };
    assertCurrentSubscriber();
    // When a new draft has taken over, the old creation may still be reclaiming; this is a waiting window, not the user switching again.
    // The eligibility is bound to this subscription, to prevent a same-version leave/re-enter from letting an old submission keep sending through a new draft.
    if (this.current?.retiring) {
      await this.current.completion;
      assertCurrentSubscriber();
    }
    // After a definite failure/invalidation, the user clicking again can retry; the owner still creates and merges concurrent waiters,
    // and the current draft must not become permanently unable to send just because background retries ran out.
    if (this.current?.settled && !this.current.binding) {
      this.clearRetryTimer();
      this.blockedInvalidationVersion = null;
      this.current = null;
      this.startCurrent(invalidationVersion);
    }
    const current = this.current;
    if (!current) throw new Error("The draft session has not started being created");
    // Root cause of the bug: binding=null meant both creation in flight and failure, so a first send creating another session on that basis would run concurrently with the prewarm.
    // Creation belongs only to this owner; the generation captured while waiting must not quietly become another session to send after an await.
    await current.completion;
    assertCurrentSubscriber();
    if (
      this.current !== current ||
      current.retiring ||
      current.invalidationVersion !== invalidationVersion ||
      this.requestedInvalidationVersion() !== invalidationVersion
    )
      throw new Error("The draft session changed. Send again.");
    if (!current.binding) throw new Error("Creating the draft session failed. Try again.");
    return current.binding;
  }

  acquire(params: {
    generation: object;
    invalidationVersion: number;
    onBinding: (binding: DraftPrewarmBinding | null) => void;
  }): () => void {
    if (this.cleanupTimer !== null) {
      clearTimeout(this.cleanupTimer);
      this.cleanupTimer = null;
    }
    const token = Symbol("draft-prewarm-subscriber");
    this.subscribers.set(token, params);
    this.reconcile();
    this.emitBindingTo(params);

    return () => {
      if (!this.subscribers.delete(token) || this.subscribers.size > 0) {
        return;
      }
      // React StrictMode and a same-key synchronous remount first cleanup and then rerun the effect. Defer to the next task to confirm
      // whether it really left, avoiding protocol churn of "create -> cleanup delete -> create".
      this.cleanupTimer = setTimeout(() => {
        this.cleanupTimer = null;
        if (this.subscribers.size > 0 || this.current?.retainers.size) {
          return;
        }
        this.retireCurrent();
        if (!this.current) {
          this.onEmpty();
        }
      }, 0);
    };
  }

  private requestedInvalidationVersion(): number | null {
    let latest: number | null = null;
    for (const subscriber of this.subscribers.values()) {
      latest =
        latest === null
          ? subscriber.invalidationVersion
          : Math.max(latest, subscriber.invalidationVersion);
    }
    return latest;
  }

  private reconcile(): void {
    const requestedVersion = this.requestedInvalidationVersion();
    if (requestedVersion === null) {
      return;
    }
    if (
      this.blockedInvalidationVersion !== null &&
      this.blockedInvalidationVersion !== requestedVersion
    ) {
      this.blockedInvalidationVersion = null;
    }
    if (this.current) {
      if (!this.current.retiring && this.current.invalidationVersion === requestedVersion) {
        return;
      }
      this.retireCurrent();
      // A createSession that has been sent cannot be canceled; onSettled first queues a delete after the ACK, and then starts only the latest generation.
      if (this.current) {
        return;
      }
    }
    if (this.blockedInvalidationVersion === requestedVersion) {
      return;
    }
    this.startCurrent(requestedVersion);
  }

  private clearRetryTimer(): void {
    if (this.retryTimer === null) return;
    clearTimeout(this.retryTimer);
    this.retryTimer = null;
  }

  /**
   * createSession closing without getting a binding = failure (rejected or exception). The client disposed caused by a reclaim is
   * transient, so reschedule one creation by backoff; after exhaustion the failed state is kept, and the next lifecycle invalidation creates again.
   */
  private scheduleRetryAfterFailure(failed: DraftPrewarmCurrent): void {
    const delay = PREWARM_RETRY_DELAYS_MS[failed.retryAttempt];
    if (delay === undefined) return;
    this.clearRetryTimer();
    this.retryTimer = setTimeout(() => {
      this.retryTimer = null;
      if (this.current !== failed || failed.retiring || failed.binding !== null) return;
      if (this.subscribers.size === 0) return;
      const requestedVersion = this.requestedInvalidationVersion();
      if (requestedVersion === null || this.blockedInvalidationVersion === requestedVersion) return;
      // Release the failed generation, so the next generation can pass reconcile's single-flight gate.
      this.current = null;
      this.startCurrent(requestedVersion, failed.retryAttempt + 1);
    }, delay);
  }

  private startCurrent(invalidationVersion: number, retryAttempt = 0): void {
    let current!: DraftPrewarmCurrent;
    let complete!: () => void;
    const completion = new Promise<void>((resolve) => {
      complete = resolve;
    });
    const controller = startDraftSessionPrewarm({
      workspaceKey: this.workspaceKey,
      dispatchCommand: (type, payload, targetSessionId) =>
        this.dispatchCommand(type, payload, targetSessionId),
      resolveInitialConfig: () => this.resolveInitialConfig?.(),
      onReady: (sessionId) => {
        if (this.current !== current || current.retiring) {
          return;
        }
        let binding!: DraftPrewarmBinding;
        binding = {
          workspaceKey: this.workspaceKey,
          sessionId,
          retain: (onInvalidated) => {
            if (this.current !== current || current.retiring || current.binding !== binding)
              throw new Error("The draft session is no longer valid");
            const invalidate = () => onInvalidated();
            current.retainers.add(invalidate);
            return () => {
              if (!current.retainers.delete(invalidate)) return;
              if (
                this.current === current &&
                !current.retiring &&
                !current.retainers.size &&
                !this.subscribers.size
              ) {
                this.retireCurrent();
                if (!this.current) this.onEmpty();
              }
            };
          },
          beginPromotion: () => {
            if (this.current !== current || current.binding !== binding) {
              return false;
            }
            current.controller.markPromotionPending();
            return true;
          },
          promote: () => {
            if (this.current !== current || current.binding !== binding) {
              return;
            }
            current.controller.markPromoted();
            // The page may keep holding the original session; the draft slot must detach immediately and cannot wait for the page reference to be released.
            current.binding = null;
            current.retiring = true;
            this.current = null;
            // Fix reason: this used to push null to subscribers, and the pane's prewarmed session id was cleared at once; the formal sessionId arrives only after
            // the Shell submits the new task (task tree refresh + navigation). E2E logs measured about 260ms between the two with no valid session:
            // the session lease fell back to keep-warm and was re-acquired, and the plugin UI and the extension's screen session reports disappeared during that time.
            // The fix: on promotion the current subscribers are no longer notified, and they keep the promoted binding until the pane binds the formal session
            // (sessionId non-empty -> prewarm disabled -> generation rolls over, and the binding becomes invalid with it).
            // This makes "draft promotion reuses the prewarm lease" of useSessionPaneLease hold, and the effective session does not change during the handoff.
          },
          discard: () => {
            if (this.current !== current || current.binding !== binding) {
              return;
            }
            current.controller.markDiscarded();
            current.binding = null;
            this.blockedInvalidationVersion = current.invalidationVersion;
            const retainers = [...current.retainers];
            current.retainers.clear();
            for (const invalidate of retainers) invalidate();
            this.emitBindings();
          },
        };
        current.binding = binding;
        this.emitBindings();
      },
      onSettled: () => {
        current.settled = true;
        complete();
        if (this.current !== current || !current.retiring) {
          // Not retired yet no binding obtained = createSession failed; a transient reclaim can be retried with backoff.
          if (this.current === current && !current.retiring && current.binding === null) {
            this.scheduleRetryAfterFailure(current);
          }
          return;
        }
        this.current = null;
        if (this.subscribers.size > 0) {
          this.reconcile();
        } else {
          this.onEmpty();
        }
      },
    });
    current = {
      retainers: new Set(),
      invalidationVersion,
      controller,
      binding: null,
      settled: false,
      completion,
      retiring: false,
      retryAttempt,
    };
    this.current = current;
  }

  private retireCurrent(): void {
    const current = this.current;
    if (!current || current.retiring) {
      return;
    }
    this.clearRetryTimer();
    current.retiring = true;
    current.binding = null;
    for (const invalidate of [...current.retainers]) invalidate();
    current.retainers.clear();
    current.controller.dispose();
    this.emitBindings();
    if (current.settled) {
      this.current = null;
    }
  }

  private emitBindings(): void {
    for (const subscriber of this.subscribers.values()) {
      this.emitBindingTo(subscriber);
    }
  }

  private emitBindingTo(subscriber: DraftPrewarmSubscriber): void {
    const current = this.current;
    subscriber.onBinding(
      current && !current.retiring && current.invalidationVersion === subscriber.invalidationVersion
        ? current.binding
        : null,
    );
  }
}

const draftPrewarmCoordinatorsByTransport = new Map<
  unknown,
  Map<string, DraftSessionPrewarmCoordinator>
>();

function logicalDraftOwnerKey(workspaceKey: string, paneId: string): string {
  return JSON.stringify([workspaceKey, paneId]);
}

function getDraftSessionPrewarmCoordinator(params: {
  workspaceKey: string;
  paneId: string;
  transportIdentity: unknown;
  dispatchCommand: DispatchCommand;
  resolveInitialConfig: (() => Partial<SessionConfigState> | undefined) | undefined;
}): DraftSessionPrewarmCoordinator {
  let transportCoordinators = draftPrewarmCoordinatorsByTransport.get(params.transportIdentity);
  if (!transportCoordinators) {
    transportCoordinators = new Map();
    draftPrewarmCoordinatorsByTransport.set(params.transportIdentity, transportCoordinators);
  }
  const ownerKey = logicalDraftOwnerKey(params.workspaceKey, params.paneId);
  let coordinator = transportCoordinators.get(ownerKey);
  if (!coordinator) {
    coordinator = new DraftSessionPrewarmCoordinator(
      params.workspaceKey,
      params.dispatchCommand,
      params.resolveInitialConfig,
      () => {
        if (transportCoordinators?.get(ownerKey) !== coordinator) {
          return;
        }
        transportCoordinators.delete(ownerKey);
        if (transportCoordinators.size === 0) {
          draftPrewarmCoordinatorsByTransport.delete(params.transportIdentity);
        }
      },
    );
    transportCoordinators.set(ownerKey, coordinator);
  }
  return coordinator;
}

interface AcquiredDraftPrewarm {
  generation: object;
  coordinator: DraftSessionPrewarmCoordinator;
}

// Bug cause: the wait callback and the subscription effect share a scope, implicitly capturing the old dispatch, then chaining successive drafts through the pane callback.
// The factory holds only the refs/generation needed for waiting; an expired call is still rejected by its original generation, and an old request is not redirected to the new owner.
function createWaitForDraftSession(
  acquired: RefObject<AcquiredDraftPrewarm | null>,
  enabled: boolean,
  generation: object,
  invalidationVersion: number,
): DraftSessionPrewarm["waitForSession"] {
  return async () => {
    if (!enabled) throw new Error("The draft session is not enabled yet");
    const current = acquired.current;
    if (current?.generation !== generation) throw new Error("The draft session changed. Send again.");
    return current.coordinator.waitForSession(invalidationVersion, generation);
  };
}

export function useDraftSessionPrewarm(params: {
  /** Enabled when the pane is not bound to a session (sessionId===null). */
  enabled: boolean;
  workspaceKey: string;
  /** The logical pane identity within the same workspace; it must stay stable across a synchronous remount. */
  paneId: string;
  /** Incremented when an external capability changes; used only to reclaim and rebuild a draft prewarm session that has not been promoted. */
  invalidationVersion?: number;
  /** The transport identity of the conversation provider; it stays unchanged when the same workspace lease changes. */
  transportIdentity: unknown;
  dispatchCommand: DispatchCommand;
  /** The initial config of the prewarm session (global "last selection", resolved synchronously); makes the projection global from the first frame, with no flicker. */
  resolveInitialConfig?: () => Partial<SessionConfigState> | undefined;
}): DraftSessionPrewarm {
  const {
    enabled,
    workspaceKey,
    paneId,
    transportIdentity,
    invalidationVersion = 0,
    dispatchCommand,
    resolveInitialConfig,
  } = params;
  // workspace/pane/transport together define the logical owner: a same-owner remount reuses the single-flight, and a transport
  // generation change still produces a new coordinator, ensuring the cleanup of the old session does not wrongly go through the new transport.
  const owner = useMemo(
    () => ({ workspaceKey, paneId, transportIdentity }),
    [paneId, transportIdentity, workspaceKey],
  );
  const generation = useMemo(() => ({ owner }), [enabled, invalidationVersion, owner]);
  const acquired = useRef<AcquiredDraftPrewarm | null>(null);
  useLayoutEffect(() => {
    if (acquired.current?.generation === generation) {
      acquired.current.coordinator.update(dispatchCommand, resolveInitialConfig);
    }
  }, [dispatchCommand, generation, resolveInitialConfig]);
  const [ready, setReady] = useState<{
    generation: typeof generation;
    binding: DraftPrewarmBinding;
  } | null>(null);

  useEffect(() => {
    if (!enabled) return;
    // It used to register during render; for a history page without prewarm enabled there is no acquire/release, and the Map would permanently retain the closure's
    // The closed store and history. Registration and subscription must belong to the same committed effect, so an aborted render cannot leave an owner behind either.
    const coordinator = getDraftSessionPrewarmCoordinator({
      ...owner,
      dispatchCommand,
      resolveInitialConfig,
    });
    coordinator.update(dispatchCommand, resolveInitialConfig);
    acquired.current = { generation, coordinator };
    const release = coordinator.acquire({
      generation,
      invalidationVersion,
      onBinding: (binding) => {
        setReady((current) => {
          if (!binding) {
            return current?.generation === generation ? null : current;
          }
          return { generation, binding };
        });
      },
    });
    return () => {
      acquired.current = null;
      release();
    };
  }, [enabled, generation, invalidationVersion, owner]);

  const waitForSession = useMemo(
    () => createWaitForDraftSession(acquired, enabled, generation, invalidationVersion),
    [enabled, generation, invalidationVersion],
  );

  return { binding: ready?.generation === generation ? ready.binding : null, waitForSession };
}
