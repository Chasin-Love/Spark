import { sparkWorkspaceUpdateOffPeakToolPolicyParamsSchema } from "@spark/shared";
import { parseParams, type ZCodeProtocolAgentServerContext } from "./server-types.js";

/**
 * The Off-Peak tool-face gate is gray-release effective and a local workspace. The shared pool holds only local workspaces, support conditions agree;
 * the remote side stays independent, so per-process caching works. createRecord reads uniformly across legacy create/resume, v4 createSession and v4 cold recovery
 * (subscribe -> resumePersistedSession, which has no host parameter channel).
 * Affects only records created/resumed afterwards; the tool face of an already active record is not revoked (consistent with the mid-gray-flip policy).
 */
export async function updateOffPeakToolPolicy(
  context: ZCodeProtocolAgentServerContext,
  rawParams: unknown,
) {
  const params = parseParams(sparkWorkspaceUpdateOffPeakToolPolicyParamsSchema, rawParams);
  context.appRuntimePreferences.offPeakToolEnabled = params.enabled;
  return { workspace: params.workspace, enabled: params.enabled };
}
