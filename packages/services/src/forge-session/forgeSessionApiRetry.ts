import {
  normalizeForgeApiRetryStatus,
  isForgeModelRetryRecoveryProgressPayload,
  resolveWorkspaceKey,
  type ForgeSessionApiRetryStatus,
  type ForgeSessionStateSnapshot,
  forgeApiRetryFromModelNetworkStatusPayload,
  forgeApiRetryFromStreamRecoveryPayload,
} from "@spark/shared";
import type { ForgeSessionServiceEvent, ForgeTaskTarget } from "#src/forge-session/forgeSession.js";

export function createForgeSessionApiRetryRuntimeTracker(): {
  trackApiRetryFromSessionEvent: (
    params: ForgeTaskTarget,
    event: ForgeSessionServiceEvent,
  ) => ForgeSessionServiceEvent;
  withApiRetryRuntime: (snapshot: ForgeSessionStateSnapshot) => ForgeSessionStateSnapshot;
} {
  const apiRetryBySessionKey = new Map<string, ForgeSessionApiRetryStatus | null>();

  function trackApiRetryFromSessionEvent(
    params: ForgeTaskTarget,
    event: ForgeSessionServiceEvent,
  ): ForgeSessionServiceEvent {
    if (
      event.type === "session.event" &&
      (event.event.type === "session.updated" || event.event.type === "streamRecovery.updated")
    ) {
      // desktop-continuous 的 snapshot runtime 需要跟住 core recovery 进度；
      // 否则切回正在恢复的会话时只能看到空的重试状态。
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
        isForgeModelRetryRecoveryProgressPayload(asRecord(event.event.payload))
      ) {
        // snapshot runtime 和 live UI 要使用同一个恢复成功边界；
        // retry attempt 开始不清，等首个模型进展到达才清，避免重连时状态闪烁或切回 task 后残留。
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

  function withApiRetryRuntime(snapshot: ForgeSessionStateSnapshot): ForgeSessionStateSnapshot {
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
        // desktop-continuous 主路径读取 protocol snapshot 时不经过 task adapter。
        // 这里把订阅到的网络重试临时态补回 snapshot，切回运行中 task 时当前 turn 底部才能继续显示重试提示。
        apiRetry: apiRetryBySessionKey.get(key) ?? null,
      },
    };
  }

  function sessionKey(params: ForgeTaskTarget): string {
    return `${resolveWorkspaceKey(params)}\u0000${params.sessionId}`;
  }

  return {
    trackApiRetryFromSessionEvent,
    withApiRetryRuntime,
  };
}

function apiRetryFromSessionPayload(
  payload: Record<string, unknown>,
): ForgeSessionApiRetryStatus | null | undefined {
  if ("apiRetry" in payload) {
    return normalizeForgeApiRetryStatus(payload.apiRetry);
  }
  const runtimeRetry = normalizeForgeApiRetryStatus(asRecord(payload.runtime).apiRetry);
  if (runtimeRetry !== undefined) {
    return runtimeRetry;
  }
  const metaRetry = normalizeForgeApiRetryStatus(asRecord(asRecord(payload._meta).forge).apiRetry);
  if (metaRetry !== undefined) {
    return metaRetry;
  }
  return (
    forgeApiRetryFromStreamRecoveryPayload(payload) ??
    forgeApiRetryFromModelNetworkStatusPayload(payload)
  );
}

function asRecord(value: unknown): Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : {};
}
