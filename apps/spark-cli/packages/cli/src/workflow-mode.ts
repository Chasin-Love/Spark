// The dynamic-workflow mode of the standalone CLI (docs/dynamic-workflow/launch.md, The standalone CLI: `--workflow-mode`).
// TUI and headless have no Host-delivered gray mode; it is decided by process arguments; default disabled, meaning workflows need explicit enabling in the standalone CLI.
// mode is only folded here into the two explicit core fields; bootstrap / core follow the same consequences as the protocol server.
import {
  DYNAMIC_WORKFLOW_MODES,
  normalizeDynamicWorkflowMode,
  type DynamicWorkflowMode,
} from "@spark/shared";

export const DEFAULT_CLI_WORKFLOW_MODE: DynamicWorkflowMode = "disabled";

export const WORKFLOW_MODE_SCOPE_ERROR =
  "--workflow-mode can only be used with --prompt, --target, or tui.";

export const WORKFLOW_DISABLED_NOTICE =
  "Dynamic workflows are disabled in this session. Restart with --workflow-mode onDemand or --workflow-mode alwaysOn to use them.";

export type CliWorkflowRuntimeConfig = {
  dynamicWorkflowEnabled: boolean;
  dynamicWorkflowToolsOnDemand: boolean;
};

/** Illegal values throw, formatted by the entry layer; the default is not filled in here, so the entry layer can tell not-passed for scope checks. */
export function normalizeWorkflowModeOption(
  value: string | undefined,
): DynamicWorkflowMode | undefined {
  if (value === undefined) return undefined;
  const mode = normalizeDynamicWorkflowMode(value);
  if (mode !== undefined) return mode;
  throw new Error(
    `Unsupported --workflow-mode value: ${value}. Supported modes: ${DYNAMIC_WORKFLOW_MODES.join(", ")}.`,
  );
}

/**
 * Both fields are written explicitly: core treats absence as enabled (subagents, in-process embedders rely on this polarity),
 * and a standalone CLI leaving them empty would bypass the default disabled.
 */
export function resolveWorkflowModeRuntimeConfig(
  mode: DynamicWorkflowMode,
): CliWorkflowRuntimeConfig {
  return {
    dynamicWorkflowEnabled: mode !== "disabled",
    dynamicWorkflowToolsOnDemand: mode === "onDemand",
  };
}

export function isWorkflowModeEnabled(mode: DynamicWorkflowMode | undefined): boolean {
  // Absence = the caller has not wired in mode (unit tests, embedders); no gate is set on the command surface; the CLI entry always passes the parsed value.
  return mode !== "disabled";
}
