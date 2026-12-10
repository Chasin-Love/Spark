import { sparkWorkspaceUpdateModelIoPreferencesParamsSchema } from "@spark/shared";
import { parseParams, type ForgeProtocolAgentServerContext } from "./server-types.js";

/**
 * The ModelIO write policy is an App-global preference, but each resident session holds its own adapter.
 * So the protocol layer both caches the preference for future sessions to inherit and updates existing sessions at once, avoiding split behavior between old and new tasks.
 */
export async function updateModelIoPreferences(
  context: ForgeProtocolAgentServerContext,
  rawParams: unknown,
) {
  const params = parseParams(sparkWorkspaceUpdateModelIoPreferencesParamsSchema, rawParams);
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
