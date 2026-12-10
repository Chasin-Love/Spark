import type { PipSessionEvent } from "@spark/cua/pip-session";
import {
  createPipSessionClient,
  type PipSessionClient,
  type PipSessionClientOptions,
} from "@spark/cua/pip-session/node";
import { createServiceLogger, type ServiceLogger } from "../logger/serviceLogger.js";
import type { CuaPipSessionService } from "./cuaPipSession.js";

export interface CuaPipPresentationCredentials {
  socketPath: string;
}

type PipSessionClientResolution =
  | { client: PipSessionClient; skipReason?: never }
  | {
      client: null;
      skipReason:
        | "service-disabled"
        | "service-disposed"
        | "credentials-unavailable"
        | "transport-disabled";
    };

function eventLogContext(event: PipSessionEvent): Record<string, unknown> {
  if (event.kind === "focus-changed") {
    return {
      kind: event.kind,
      revision: event.revision,
      sessionId: event.sessionId,
      sourceWindowId: event.sourceWindowId,
    };
  }
  return {
    eventId: event.eventId,
    kind: event.kind,
    sequenceNumber: event.sequenceNumber,
    sessionId: event.sessionId,
    ...(event.kind === "session-closed" ? {} : { turnId: event.turnId }),
    ...(event.kind === "turn-ended" ? { outcome: event.outcome } : {}),
  };
}

export function createCuaPipSessionService(options: {
  enabled: boolean;
  resolveCredentials: () => Promise<CuaPipPresentationCredentials | undefined>;
  createClient?: (options: PipSessionClientOptions) => PipSessionClient;
  logger?: ServiceLogger;
}): CuaPipSessionService {
  const logger = options.logger ?? createServiceLogger("cua-pip-session");
  const clientFactory = options.createClient ?? createPipSessionClient;
  let current: {
    key: string;
    client: PipSessionClient;
  } | null = null;
  let disabledTransportKey: string | null = null;
  let tail: Promise<void> = Promise.resolve();
  let disposed = false;
  /**
   * The `turn-started` dropped due to `credentials-unavailable`, re-sent when credentials become available.
   *
   * PiP is scoped by turn; without
   * `turn-started` there is no PiP window. And it **necessarily** comes before the Helper -- the Helper is lazily started by the first CUA tool
   * call, and `turn-started` is sent at the very start of the turn; at that moment `resolveCredentials()` has neither a
   * managed host nor a stable socket it can probe (that path is probe-only and does not launch), so it returns undefined.
   * Log evidence: turn-started (seq 3) -> credentials-unavailable; then the Helper comes up,
   * focus-changed (rev 11/12/13) are all applied:true; turn-ended (seq 3862) ->
   * applied:false / turn-mismatch. The channel works, only the opening one was dropped.
   *
   * An earlier comment in this file already stated that it used to silently drop turn-started, leaving the PiP stuck forever in the previous turn's finished state,
   * but at that time only a warn log was added, with no re-send. A single-prompt task has no second turn, so the actual effect
   * was that the PiP never appeared.
   *
   * Only one is cached: a new turn-started directly replaces the old one (the old turn has passed, and re-sending it would only open a
   * turn that should long have been closed). The coordinator dedupes by `sequenceNumber`, so the re-send is idempotent.
   */
  let pendingTurnStarted: { event: PipSessionEvent; turnId: string } | null = null;
  /**
   * Re-send retry timer.
   *
   * Why we cannot just wait for "the next event that happens to occur" to trigger the re-send
   *   20:18:15.628  turn-started -> credentials-unavailable (Helper not started)
   *   20:18:23      Helper comes up -> first capture_app -> bindCapture -> pending-turn
   *                 (coordinator side PIP_SESSION_CAPTURE_PENDING_TTL_MS = 2s, expiring around 20:18:25)
   *   20:18:30.420  the next event only arrives, the re-send succeeds with applied:true -- but 5 seconds too late
   * As a result, when the turn opened, the staged capture had expired, captureAccepted no longer fired, and the window still did not appear.
   *
   * So as soon as credentials are available the re-send must happen immediately: while staging, start a bounded poll, stopping on a hit. The interval is 250ms,
   * far below the coordinator's 2s TTL; the 30s cap covers a Helper cold start (including the first TCC authorization dialog).
   */
  let replayTimer: ReturnType<typeof setTimeout> | null = null;
  const REPLAY_RETRY_MS = 250;
  const REPLAY_DEADLINE_MS = 30_000;
  let replayDeadline = 0;

  const cancelReplayRetry = () => {
    if (replayTimer !== null) {
      clearTimeout(replayTimer);
      replayTimer = null;
    }
  };

  const getClient = async (): Promise<PipSessionClientResolution> => {
    if (!options.enabled) return { client: null, skipReason: "service-disabled" };
    if (disposed) return { client: null, skipReason: "service-disposed" };
    const credentials = await options.resolveCredentials();
    if (!credentials) return { client: null, skipReason: "credentials-unavailable" };
    const key = credentials.socketPath;
    if (disabledTransportKey === key) {
      return { client: null, skipReason: "transport-disabled" };
    }
    if (current?.key === key) return { client: current.client };
    current?.client.close();
    const client = clientFactory({
      socketPath: credentials.socketPath,
      onDiagnostic: (diagnostic) => {
        const message = `[cua-pip-session] ${diagnostic.code}: ${diagnostic.message}`;
        if (diagnostic.code === "version_mismatch") logger.warn(undefined, message);
        else logger.debug(undefined, message);
      },
    });
    current = { key, client };
    try {
      await client.connect();
      return { client };
    } catch (error) {
      if (current?.client === client) current = null;
      client.close();
      if ((error as { code?: unknown }).code === "version_mismatch") {
        disabledTransportKey = key;
      }
      throw error;
    }
  };

  /**
   * Bounded poll: as soon as credentials are available, send out the staged turn-started, without waiting for the next event.
   * Serialized through the same `tail`, to avoid a race with publish that would put the re-send after the current event.
   */
  const scheduleReplayRetry = (): void => {
    cancelReplayRetry();
    if (disposed || pendingTurnStarted === null) return;
    if (Date.now() >= replayDeadline) {
      logger.warn(undefined, "[cua-pip-session] deferred turn-started expired before transport", {
        ...eventLogContext(pendingTurnStarted.event),
      });
      pendingTurnStarted = null;
      return;
    }
    replayTimer = setTimeout(() => {
      replayTimer = null;
      if (disposed || pendingTurnStarted === null) return;
      const operation = tail.then(async () => {
        if (disposed || pendingTurnStarted === null) return;
        let resolution;
        try {
          resolution = await getClient();
        } catch {
          // Connection failed (the Helper just started and is not listening yet): keep waiting for the next round.
          scheduleReplayRetry();
          return;
        }
        if (!resolution.client) {
          scheduleReplayRetry();
          return;
        }
        const replay = pendingTurnStarted;
        pendingTurnStarted = null;
        try {
          const result = await resolution.client.send(replay.event);
          logger.info(undefined, "[cua-pip-session] replayed deferred turn-started", {
            ...eventLogContext(replay.event),
            applied: result.applied,
            reason: result.reason,
          });
        } catch (error) {
          logger.warn(undefined, "[cua-pip-session] replay of deferred turn-started failed", {
            ...eventLogContext(replay.event),
            errorMessage: error instanceof Error ? error.message : String(error),
          });
        }
      });
      tail = operation;
    }, REPLAY_RETRY_MS);
    // The poll timer should not keep the process alive: it is only waiting for a Helper that may never appear.
    replayTimer.unref?.();
  };

  const publish = (event: PipSessionEvent): Promise<void> => {
    if (disposed) return Promise.resolve();
    const operation = tail.then(async () => {
      try {
        const resolution = await getClient();
        if (!resolution.client) {
          if (
            resolution.skipReason === "credentials-unavailable" ||
            resolution.skipReason === "transport-disabled"
          ) {
            // Bookkeeping (see the root cause note on pendingTurnStarted): when turn-started is lost, wait until credentials are available
            // to re-send; if the same turn's turn-ended is also lost, the cache is discarded along with it -- that turn has already finished
            // in a window with no transport, and re-sending would only open a turn that should long have been closed.
            if (event.kind === "turn-started") {
              pendingTurnStarted = { event, turnId: event.turnId };
              replayDeadline = Date.now() + REPLAY_DEADLINE_MS;
              scheduleReplayRetry();
            } else if (
              (event.kind === "turn-ended" || event.kind === "session-closed") &&
              pendingTurnStarted !== null &&
              ("turnId" in event
                ? pendingTurnStarted.turnId === event.turnId
                : pendingTurnStarted.event.sessionId === event.sessionId)
            ) {
              pendingTurnStarted = null;
              cancelReplayRetry();
            }
            // Bug diagnosis: when the Helper stays resident but credential handoff fails, it used to silently drop turn-started, and the PiP
            // stayed forever in the previous turn's finished state. Lifecycle events number only a constant few per turn, so a production warn does not flood the disk per frame.
            logger.warn(undefined, "[cua-pip-session] event delivery skipped", {
              ...eventLogContext(event),
              skipReason: resolution.skipReason,
            });
          } else {
            // service-disabled / service-disposed used to return completely silently,
            // so "no PiP event was sent at all" and "sent but rejected" were indistinguishable in the log -- troubleshooting could only infer backwards;
            // there were four silent early exits on the delivery chain. Lifecycle events number a constant few per turn, and the warn does not flood the disk per frame.
            logger.warn(undefined, "[cua-pip-session] event delivery dropped", {
              ...eventLogContext(event),
              skipReason: resolution.skipReason,
            });
          }
          return;
        }
        // Credentials are in place: first fill in the opening one, so the coordinator has an open turn to take the later events.
        // When the current event is itself turn-started, do not re-send (it has already replaced the cache).
        cancelReplayRetry();
        const replay = event.kind === "turn-started" ? null : pendingTurnStarted;
        pendingTurnStarted = null;
        if (replay !== null) {
          try {
            const replayed = await resolution.client.send(replay.event);
            logger.info(undefined, "[cua-pip-session] replayed deferred turn-started", {
              ...eventLogContext(replay.event),
              applied: replayed.applied,
              reason: replayed.reason,
            });
          } catch (error) {
            // A failed re-send must not drag down the current event: the current event must still be sent, and at worst falls back to turn-mismatch.
            logger.warn(undefined, "[cua-pip-session] replay of deferred turn-started failed", {
              ...eventLogContext(replay.event),
              errorMessage: error instanceof Error ? error.message : String(error),
            });
          }
        }
        const result = await resolution.client.send(event);
        // Bug diagnosis: the PiP group switch spans three processes, Main, Host and broker; if the success and idempotent-rejection ACKs were only written to
        // debug, a production build could not distinguish turn-started not sent from stale-sequence/turn-mismatch.
        // This is a low-frequency lifecycle log that records no screenshots, tokens or prompts, so it can safely stay in production.
        logger.info(undefined, "[cua-pip-session] event delivery acknowledged", {
          ...eventLogContext(event),
          applied: result.applied,
          reason: result.reason,
        });
      } catch (error) {
        logger.warn(undefined, "[cua-pip-session] event delivery failed", {
          ...eventLogContext(event),
          errorMessage: error instanceof Error ? error.message : String(error),
        });
      }
    });
    tail = operation;
    return operation;
  };

  return {
    publishFocus: publish,
    publishLifecycle: publish,
    dispose() {
      disposed = true;
      cancelReplayRetry();
      pendingTurnStarted = null;
      current?.client.close();
      current = null;
    },
  };
}
