import { HISTORY_NAVIGATION_UPDATE_TAG } from "./editorUpdateTags.js";

/**
 * Judges whether SlashCommandPlugin's update listener should handle this editor update.
 *
 * Returns false during history-navigation backfill, so the panel does not register arrow-key handlers at COMMAND_PRIORITY_CRITICAL
 * and swallow the later history-browsing keys. Every other update (user input, other programmatic updates) returns true.
 */
export function shouldSlashPanelProcessUpdate(tags: ReadonlySet<string>): boolean {
  return !tags.has(HISTORY_NAVIGATION_UPDATE_TAG);
}
