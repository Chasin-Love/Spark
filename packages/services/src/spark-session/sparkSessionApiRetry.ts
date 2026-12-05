import {
  normalizeSparkApiRetryStatus,
  isSparkModelRetryRecoveryProgressPayload,
  resolveWorkspaceKey,
  type SparkSessionApiRetryStatus,
  type SparkSessionStateSnapshot,
  sparkApiRetryFromModelNetworkStatusPayload,
  sparkApiRetryFromStreamRecoveryPayload,
} from "@spark/shared";
import type { SparkSessionServiceEvent, SparkTaskTarget } from "#src/spark-session/sparkSession.js";

export function createSparkSessionApiRetryRuntimeTracker(): {
  trackApiRetryFromSessionEvent: (
    params: SparkTaskTarget,
    event: SparkSessionServiceEvent,
  ) => SparkSessionServiceEvent;
  withApiRetryRuntime: (snapshot: SparkSessionStateSnapshot) => SparkSessionStateSnapshot;
} {
  const apiRetryBySessionKey = new Map<string, SparkSessionApiRetryStatus | null>();

  function trackApiRetryFromSessionEvent(
    params: SparkTaskTarget,
    event: SparkSessionServiceEvent,
  ): SparkSessionServiceEvent {
    if (
      event.type === "session.event" &&
      (event.event.type === "session.updated" || event.event.type === "streamRecovery.updated")
    ) {
      // The desktop-continuous snapshot runtime needs to keep up with core recovery progress;
      // otherwise, when switching back to a session being recovered, only an empty retry state is visible.
      const apiRetry = apiRetryFromSessionPayload(asRecord(event.event.payload));
      const key = sessionKey({
        workspacePath: params.workspacePath,
        workspaceIdentity: params.workspaceIdentity,
        sessionId: event.event.sessionId,
      });
      if (apiRetry !== undefined) {
        apiRetryBySessionKey.set(key, apiRetry);
      } else if (
        apiRetryBySessionKey.get(key) != null &&
        isSparkModelRetryRecoveryProgressPayload(asRecord(event.event.payload))
      ) {
        // The snapshot runtime and the live UI must use the same recovery-success boundary;
        // it is not cleared when a retry attempt starts, only when the first model progress arrives, avoiding state flicker on reconnect or leftovers after switching back to a task.
        apiRetryBySessionKey.set(key, null);
      }
      return event;
    }
    if (event.type === "snapshot") {
      return {
        ...event,
        snapshot: withApiRetryRuntime(event.snapshot),
      };
    }
    return event;
  }

  function withApiRetryRuntime(snapshot: SparkSessionStateSnapshot): SparkSessionStateSnapshot {
    const sessionId = snapshot.session?.sessionId;
    const workspacePath = snapshot.session?.workspace?.workspacePath;
    if (!sessionId || !workspacePath) {
      return snapshot;
    }
    const key = sessionKey({
      workspacePath,
      workspaceIdentity: snapshot.session.workspace.workspaceIdentity,
      sessionId,
    });
    if (snapshot.runtime?.apiRetry !== undefined) {
      apiRetryBySessionKey.set(key, snapshot.runtime.apiRetry);
      return snapshot;
    }
    if (snapshot.session.status === "completed" || snapshot.session.status === "error") {
      apiRetryBySessionKey.set(key, null);
      return {
        ...snapshot,
        runtime: {
          ...snapshot.runtime,
          apiRetry: null,
        },
      };
    }
    if (!apiRetryBySessionKey.has(key)) {
      return snapshot;
    }
    return {
      ...snapshot,
      runtime: {
        ...snapshot.runtime,
        // When the desktop-continuous main path reads the protocol snapshot it does not go through the task adapter.
        // The subscribed transient network-retry state is added back to the snapshot here, so that when switching back to a running task the bottom of the current turn can keep showing the retry hint.
        apiRetry: apiRetryBySessionKey.get(key) ?? null,
      },
    };
  }

  function sessionKey(params: SparkTaskTarget): string {
    return `${resolveWorkspaceKey(params)}\u0000${params.sessionId}`;
  }

  return {
    trackApiRetryFromSessionEvent,
    withApiRetryRuntime,
  };
}

function apiRetryFromSessionPayload(
  payload: Record<string, unknown>,
): SparkSessionApiRetryStatus | null | undefined {
  if ("apiRetry" in payload) {
    return normalizeSparkApiRetryStatus(payload.apiRetry);
  }
  const runtimeRetry = normalizeSparkApiRetryStatus(asRecord(payload.runtime).apiRetry);
  if (runtimeRetry !== undefined) {
    return runtimeRetry;
  }
  const metaRetry = normalizeSparkApiRetryStatus(asRecord(asRecord(payload._meta).zcode).apiRetry);
  if (metaRetry !== undefined) {
    return metaRetry;
  }
  return (
    sparkApiRetryFromStreamRecoveryPayload(payload) ??
    sparkApiRetryFromModelNetworkStatusPayload(payload)
  );
}

function asRecord(value: unknown): Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : {};
}
