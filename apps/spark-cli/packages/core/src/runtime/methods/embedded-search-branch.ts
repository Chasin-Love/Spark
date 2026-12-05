import type { ModelToolContract } from "../deps.js";
import { registerBuiltInTools } from "../deps.js";
import type { AgentRuntimeInternal } from "../internal.js";
import { resolveEmbeddedSearchBranchCapability } from "../../embedded-search/capability.js";
import {
  resolveBuiltInToolAllowlist,
  resolveRuntimeAgentAlwaysBackground,
  resolveRuntimeDisallowedTools,
  resolveRuntimeDynamicWorkflowToolsIncluded,
} from "../helpers/tool-allowlist.js";
import { isToolNameDisallowed } from "../../tool/tool-visibility.js";

export function resolveRuntimeEmbeddedSearchEnabled(runtime: AgentRuntimeInternal): boolean {
  const builtInToolAllowlist = resolveBuiltInToolAllowlist(runtime.config);
  const decision = resolveEmbeddedSearchBranchCapability({
    // bashAvailable means 'Bash will eventually be registered', so it must use the same resolved list as registration.
    // Bash is not in the current structural disallow, so the result here is unchanged; sharing one helper keeps the two sides from drifting when the list changes later.
    bashAvailable:
      (builtInToolAllowlist === undefined || builtInToolAllowlist.includes("Bash")) &&
      !isToolNameDisallowed("Bash", resolveRuntimeDisallowedTools(runtime.config)),
  });
  return decision.useEmbeddedSearchBranch;
}

export function refreshBranchAwareBuiltInTools(runtime: AgentRuntimeInternal): void {
  const embeddedSearchEnabled = resolveRuntimeEmbeddedSearchEnabled(runtime);
  if (embeddedSearchEnabled) {
    runtime.registry.unregister("Glob");
    runtime.registry.unregister("Grep");
  }

  registerBuiltInTools(runtime.registry, {
    bashTimeoutPolicy: runtime.config.bashTimeoutPolicy,
    includeSkill: Boolean(runtime.skillPort),
    includeAgent: Boolean(runtime.subagentPort),
    embeddedSearchEnabled,
    // This function is the **second**
    // registration entry, and it deliberately passes only a reduced option set. For gates that register 'only on true' (OffPeak / Cron / Workflow...)
    // omitting is safe; but the dynamic-workflow rollout gate has the opposite polarity - 'absent means on' - and omitting would add back at shell init the
    // ten tools the first assembly shaved off (registry.register overrides same-name entries,
    // and silentDuplicateWarnings swallows the warnings, so it would be silent end to end). The derivation must therefore share
    // the same helper with runtime-tools.ts, not rewrite the judgment here.
    includeDynamicWorkflow: resolveRuntimeDynamicWorkflowToolsIncluded(runtime),
    // The Agent background switch is likewise 'absent means on'; omitting it would, on refresh, swap a switched-off Agent back to the always-background shape.
    agentAlwaysBackground: resolveRuntimeAgentAlwaysBackground(runtime.config),
    // Two implementations share one session-tool name; refresh must keep the runtime location chosen by the first assembly and must not fall back to the other.
    sessionControlKind: runtime.sessionControlKind,
    allowedTools: resolveBuiltInToolAllowlist(runtime.config),
    // Same as the rollout gate: the structural disallow (derived by taskType) must share resolveRuntimeDisallowedTools with the first assembly.
    // Once only the user-configured toolDisallowlist was passed here, so after shell init or on-demand activation the child runtime
    // added back the workflow tools the first assembly had shaved off, mid-session (Z-011).
    disallowedTools: resolveRuntimeDisallowedTools(runtime.config),
    silentDuplicateWarnings: true,
  });
  runtime.invalidateToolCache();
}

export function filterEmbeddedSearchRuntimeVisibleTools(
  runtime: AgentRuntimeInternal,
  tools: ModelToolContract[],
): ModelToolContract[] {
  if (!resolveRuntimeEmbeddedSearchEnabled(runtime)) return tools;
  return tools.filter((tool) => tool.name !== "Glob" && tool.name !== "Grep");
}
