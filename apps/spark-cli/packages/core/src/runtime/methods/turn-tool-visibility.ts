import { SEARCH_PLUGINS_TOOL_NAME, SUGGEST_PLUGIN_INSTALL_TOOL_NAME } from "@spark/contracts";
import type { AgentRuntimeInternal } from "../internal.js";
import {
  AUTOMATION_MUTATION_TOOL_NAMES,
  AUTOMATION_SELF_PAUSE_TOOL_NAME,
  OFF_PEAK_MUTATION_TOOL_NAMES,
  isAutomationMutationRestrictedTurn,
  isOffPeakCreateRestrictedTurn,
  type RegularTurnLoopState,
} from "./turn-loop-state.js";

export function getTurnTools(runtime: AgentRuntimeInternal, state: RegularTurnLoopState) {
  const disallowed = buildTurnDisallowedTools(state);
  if (state.automationCreateLimitReached) return [];
  const tools = runtime.getTools(state.model);
  return disallowed ? tools.filter((tool) => !disallowed.has(tool.name)) : tools;
}

function buildTurnDisallowedTools(state: RegularTurnLoopState): Set<string> | null {
  const tools = new Set(state.toolDisallowlist ?? []);
  // One runtime can alternately receive new-end and old-end input; the port's presence means executable only, not that cards may be exposed this turn.
  if (!state.pluginDiscoveryUi) {
    tools.add(SEARCH_PLUGINS_TOOL_NAME);
    tools.add(SUGGEST_PLUGIN_INSTALL_TOOL_NAME);
  }
  if (isAutomationMutationRestrictedTurn(state)) {
    // Fix reason: a scheduled-task execution turn should only run the task prompt; it must not in turn manage its own definition.
    // CronList is kept for read-only queries; every mutation is hidden uniformly at the provider request boundary.
    for (const toolName of AUTOMATION_MUTATION_TOOL_NAMES) {
      tools.add(toolName);
    }
  }
  if (!state.automationId?.trim()) {
    // CronPauseSelf's only target is the Host-admission-injected automationId of this turn; an ordinary user turn, or a turn with only
    // denylist / queryId fallback signals, has no pausable task and must be hidden at the provider boundary.
    // Not merged into AUTOMATION_MUTATION_TOOL_NAMES: that group is 'hidden on execution turns'; this one is 'hidden on non-execution turns'.
    tools.add(AUTOMATION_SELF_PAUSE_TOOL_NAME);
  }
  if (isOffPeakCreateRestrictedTurn(state)) {
    // D49: an off-peak execution turn may not create more off-peak tasks (free-pool self-amplification); OffPeakList stays read-only.
    // Note an automation execution turn does not enter this branch - a cron turn allows OffPeakCreate per D49-3.
    for (const toolName of OFF_PEAK_MUTATION_TOOL_NAMES) {
      tools.add(toolName);
    }
  }
  return tools.size > 0 ? tools : null;
}
