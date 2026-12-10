import { BUILTIN_SPARK_SLASH_COMMAND_HELP_ENTRIES } from "@spark/shared";

/**
 * The App `/` panel and the plus menu display in this order (the UI maintains no sorting whitelist). `workflow` follows `goal`: both are
 * entries for starting-a-piece-of-work (docs/ui/chat-composer-action-menu.md, the workflow entry); it is bound by the gray gate,
 * removed at assembly by zcode-protocol/slash-commands.ts.
 */
export const APP_PROTOCOL_VISIBLE_BUILTIN_SLASH_COMMAND_NAMES = [
  "goal",
  "workflow",
  "compact",
  "init",
] as const;

// Plan is provided by Composer local operations; the name is reserved to keep custom commands from taking over the entry.
const EXTRA_RESERVED_SLASH_COMMAND_NAMES = ["compress", "plan"] as const;

const RESERVED_SLASH_COMMAND_NAMES = new Set(
  BUILTIN_SPARK_SLASH_COMMAND_HELP_ENTRIES.flatMap((entry) => [
    entry.name,
    ...(entry.aliases ?? []),
  ]).concat([...EXTRA_RESERVED_SLASH_COMMAND_NAMES]),
);

export function normalizeSparkSlashCommandName(name: string): string {
  return name.trim().replace(/^\/+/, "").toLowerCase();
}

export function isReservedSparkSlashCommandName(name: string): boolean {
  return RESERVED_SLASH_COMMAND_NAMES.has(normalizeSparkSlashCommandName(name));
}
