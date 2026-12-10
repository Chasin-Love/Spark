import { expandCustomCommandPrompt } from "@spark/contracts";
import { loadSparkCustomCommand, type ListSparkCustomCommandsOptions } from "./custom-commands.js";
import { isReservedSparkSlashCommandName } from "./slash-command-surface.js";

const CUSTOM_COMMAND_NOT_FOUND_PATTERN = /not found/i;
const PROMPT_CUSTOM_COMMAND_PATTERN = /^\/([^\s]+)(?:\s+([\s\S]*))?$/;

export async function resolveSparkCustomCommandPrompt(
  input: string,
  options: ListSparkCustomCommandsOptions = {},
): Promise<string | undefined> {
  const invocation = parsePromptCustomCommandInvocation(input);
  // Reserved names (including the builtin `workflow`) return undefined directly here, same shape as "command does not exist": builtin commands are
  // expanded first by builtin-prompt-command.ts; what is rejected here is the path of bypassing builtin semantics (or the gray gate) via a same-named custom command.
  if (!invocation || isReservedSparkSlashCommandName(invocation.name)) {
    return undefined;
  }

  try {
    const command = await loadSparkCustomCommand({
      ...options,
      name: invocation.name,
    });
    // Resolution only rewrites text: `!` blocks are handed to the model for execution via the Bash tool; see handOffCustomCommandShellBlocks of contracts.
    return expandCustomCommandPrompt({
      args: invocation.args,
      command,
    }).prompt;
  } catch (error) {
    if (error instanceof Error && CUSTOM_COMMAND_NOT_FOUND_PATTERN.test(error.message)) {
      return undefined;
    }
    throw error;
  }
}

function parsePromptCustomCommandInvocation(input: string): { args: string; name: string } | null {
  const match = PROMPT_CUSTOM_COMMAND_PATTERN.exec(input.trim());
  if (!match?.[1]) {
    return null;
  }
  return {
    args: match[2]?.trim() ?? "",
    name: match[1].toLowerCase(),
  };
}
