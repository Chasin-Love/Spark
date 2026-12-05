import {
  isCmdExecutedShellSelection,
  isCmdShellReadOnlyCommand,
} from "../handlers/bash-cmd-readonly-policy.js";
import type { CmdExecutedShellCheck, CmdShellReadOnlyCheck } from "./contract.js";

/** The Bash runtime capability calls this judgment only when dialect is cmd / legacy-shell, replacing the Bash AST judgment.*/
export const exampleCmdShellReadOnlyCheck: CmdShellReadOnlyCheck = (command, context) =>
  isCmdShellReadOnlyCommand(command, context);

export const exampleCmdExecutedShellCheck: CmdExecutedShellCheck = (selection) =>
  isCmdExecutedShellSelection(selection);
