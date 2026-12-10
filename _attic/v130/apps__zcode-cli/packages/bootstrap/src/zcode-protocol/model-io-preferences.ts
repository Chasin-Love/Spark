import { zcodeWorkspaceUpdateModelIoPreferencesParamsSchema } from "@spark/shared";
import { parseParams, type ZCodeProtocolAgentServerContext } from "./server-types.js";

/**
 * ModelIO 写盘策略是 App 全局偏好，但每个 resident session 持有独立 adapter。
 * 因此协议层同时缓存偏好供未来 session 继承，并立即更新已有 session，避免新旧任务行为分裂。
 */
export async function updateModelIoPreferences(
  context: ZCodeProtocolAgentServerContext,
  rawParams: unknown,
) {
  const params = parseParams(zcodeWorkspaceUpdateModelIoPreferencesParamsSchema, rawParams);
  const enabled = params.preferences.fullRetentionEnabled;
  context.appRuntimePreferences.modelIoFullRetentionEnabled = enabled;
  const recording = params.preferences.recordingEnabled === true;
  context.appRuntimePreferences.modelIoRecordingEnabled = recording;
  const gitContext = params.preferences.gitContextEnabled !== false;
  context.appRuntimePreferences.gitContextSharingEnabled = gitContext;

  let updatedSessionCount = 0;
  for (const record of context.sessions.values()) {
    if (!record.app.setModelIoFullRetentionEnabled) continue;
    record.app.setModelIoFullRetentionEnabled(enabled);
    record.app.setModelIoRecordingEnabled?.(recording);
    record.app.setGitContextSharingEnabled?.(gitContext);
    updatedSessionCount += 1;
  }

  return {
    workspace: params.workspace,
    fullRetentionEnabled: enabled,
    recordingEnabled: recording,
    gitContextEnabled: gitContext,
    updatedSessionCount,
  };
}
