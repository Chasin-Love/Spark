import type { ExecutionShellSelection } from "@spark/contracts";
import type { ToolRuntimePermissionCapabilityContext } from "../types.js";

export type { CmdReadonlyHost } from "../handlers/bash-cmd-readonly-policy.js";

/**
 * Whether a Bash call with dialect cmd / legacy-shell may be treated as read-only.
 * True is possible only when the actual executor is cmd.exe; everything else is false, handed back to approval / Plan refusal.
 */
export type CmdShellReadOnlyCheck = (
  command: string,
  context: ToolRuntimePermissionCapabilityContext | undefined,
) => boolean;

/** Whether the session-pinned shell selection actually executes through cmd.exe (`/d /s /c`).*/
export type CmdExecutedShellCheck = (selection: ExecutionShellSelection | undefined) => boolean;
