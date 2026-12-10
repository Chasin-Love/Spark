/** The generic tag for programmatic updates (setText, setEditorStateJson, etc.). */
export const PROGRAMMATIC_UPDATE_TAG = "forge-programmatic";

/**
 * The dedicated tag for history-navigation backfill.
 * Before this, PromptHistoryPlugin used the generic PROGRAMMATIC_UPDATE_TAG when backfilling a history entry, and
 * SlashCommandPlugin's update listener could not tell "the user is typing a slash query" from
 * "history navigation wrote an old entry containing / back into the editor", so the panel reopened and registered arrow-key handlers
 * at COMMAND_PRIORITY_CRITICAL, swallowing every later ArrowUp/ArrowDown and freezing history browsing.
 * With a dedicated tag, SlashCommandPlugin skips history-backfill updates precisely, leaving the normal panel behavior of hand-typed / untouched.
 */
export const HISTORY_NAVIGATION_UPDATE_TAG = "forge-history-navigation";
