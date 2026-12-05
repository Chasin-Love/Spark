import { BUILTIN_ZCODE_SLASH_COMMAND_HELP_ENTRIES, type SparkSlashCommand } from "@spark/shared";
import { BUILTIN_WORKFLOW_COMMAND_NAME } from "../builtin-workflow-command.js";
import {
  listSparkCustomCommands,
  type ListSparkCustomCommandsOptions,
} from "../custom-commands.js";
import {
  APP_PROTOCOL_VISIBLE_BUILTIN_SLASH_COMMAND_NAMES,
  isReservedSparkSlashCommandName,
} from "../slash-command-surface.js";

export interface ListProtocolSlashCommandsOptions extends ListSparkCustomCommandsOptions {
  /**
   * The dynamic-workflow gray gate (docs/dynamic-workflow/launch.md "Gray release"). **Only an explicit false
   * removes** the builtin `workflow`: the CLI own directory assembly (TUI / callers outside the gray release) lacks that field
   * and must stay as-is. The protocol server always passes an explicit boolean from appRuntimePreferences.
   */
  dynamicWorkflowEnabled?: boolean;
}

export async function listProtocolSlashCommands(
  options: ListProtocolSlashCommandsOptions = {},
): Promise<SparkSlashCommand[]> {
  // Gray off: the composer plus menu and the `/` panel both read only this catalog; removed, both entries disappear together (DWG-03).
  // `workflow` is a builtin command and a reserved name; a same-named user/plugin custom command disappears in the reserved filter below too,
  // and cannot leak back into the catalog under a custom-command identity while the gate is shut.
  const builtins = listAppProtocolBuiltinSlashCommands().filter(
    (command) =>
      options.dynamicWorkflowEnabled !== false || command.name !== BUILTIN_WORKFLOW_COMMAND_NAME,
  );
  let customCommands: Awaited<ReturnType<typeof listSparkCustomCommands>>["commands"] = [];
  try {
    const outcome = await listSparkCustomCommands(options);
    customCommands = outcome.commands;
  } catch {
    // A custom-command discovery failure must not block the session snapshot; the executable builtin protocol commands are kept.
    customCommands = [];
  }

  return [
    ...builtins,
    ...customCommands
      .filter((command) => !command.disableNonInteractive)
      .filter((command) => !isReservedSparkSlashCommandName(command.name))
      .map((command) => ({
        description: command.description,
        inputHint: `/${command.name}${command.argumentHint ? ` ${command.argumentHint}` : ""}`,
        name: command.name,
        source: "custom" as const,
      })),
  ];
}

/** The App `/` panel shows them in this catalogs order; the builtin-section order is decided by APP_PROTOCOL_VISIBLE_BUILTIN_SLASH_COMMAND_NAMES. */
function listAppProtocolBuiltinSlashCommands(): SparkSlashCommand[] {
  const sharedBuiltins = APP_PROTOCOL_VISIBLE_BUILTIN_SLASH_COMMAND_NAMES.flatMap((name) => {
    const command = BUILTIN_ZCODE_SLASH_COMMAND_HELP_ENTRIES.find((entry) => entry.name === name);
    if (!command) return [];
    return [
      {
        description: command.summary,
        inputHint: command.usage,
        name: command.name,
        source: "builtin" as const,
      },
    ];
  });
  return sharedBuiltins;
}
