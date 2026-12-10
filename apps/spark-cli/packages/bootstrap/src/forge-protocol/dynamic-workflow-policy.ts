import {
  sparkWorkspaceUpdateDynamicWorkflowPolicyParamsSchema,
  type DynamicWorkflowMode,
} from "@spark/shared";
import { parseParams, type ForgeProtocolAgentServerContext } from "./server-types.js";

/**
 * The dynamic-workflow gray-release gate. The decision belongs to the Host:
 * it reads `dynamicWorkflow.mode` of `/client/configs`; the CLI only caches the conclusion, never reads a feature key
 * or a local override environment variable. Isomorphic with off-peak-tool-policy.ts: CLI processes are workspace-isolated,
 * one cache copy suffices; createRecord reads it uniformly for legacy create/resume, v4 createSession and v4 cold restore
 * (subscribe -> resumePersistedSession, which has no host parameter channel).
 * Affects only records created/restored after it; an already-active record tool face is not reclaimed (consistent with the mid-gray-release flip policy).
 */
export async function updateDynamicWorkflowPolicy(
  context: ForgeProtocolAgentServerContext,
  rawParams: unknown,
) {
  const params = parseParams(sparkWorkspaceUpdateDynamicWorkflowPolicyParamsSchema, rawParams);
  context.appRuntimePreferences.dynamicWorkflowEnabled = params.enabled;
  // mode is meaningful only when on; cleared when off, so a later enable (an old Host publishing only a boolean) does not inherit a stale onDemand.
  context.appRuntimePreferences.dynamicWorkflowMode = params.enabled ? params.mode : undefined;
  return { workspace: params.workspace, enabled: params.enabled };
}

/** The two gray-release fields createRecord writes into runtimeConfig (launch.md "On demand: activation" "How the mode travels"). */
export interface DynamicWorkflowRuntimeGate {
  dynamicWorkflowEnabled: boolean;
  dynamicWorkflowToolsOnDemand: boolean;
}

/**
 * This create / resume params win; when absent, read the workspace-level conclusion the Host synced to the process; neither present means off
 * (fail-closed). mode takes its value in the same order; when both are absent, alwaysOn - an old boolean-only Host pairs into today behavior.
 * Both fields **must be written as explicit booleans**: core defines "absent" as "not in gray release, register all tools immediately"
 * (the TUI / headless / workflow_child semantics), and a session created by a trusted Host must not fall into that exemption.
 */
export function resolveDynamicWorkflowRuntimeGate(
  params: { dynamicWorkflowEnabled?: boolean; dynamicWorkflowMode?: DynamicWorkflowMode },
  preferences: { dynamicWorkflowEnabled: boolean; dynamicWorkflowMode?: DynamicWorkflowMode },
): DynamicWorkflowRuntimeGate {
  const enabled = params.dynamicWorkflowEnabled === true || preferences.dynamicWorkflowEnabled;
  if (!enabled) return { dynamicWorkflowEnabled: false, dynamicWorkflowToolsOnDemand: false };
  const mode = params.dynamicWorkflowMode ?? preferences.dynamicWorkflowMode ?? "alwaysOn";
  return { dynamicWorkflowEnabled: true, dynamicWorkflowToolsOnDemand: mode === "onDemand" };
}
