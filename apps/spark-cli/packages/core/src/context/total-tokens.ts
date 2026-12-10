/**
 * The token budget reminder is off by default: system carries no budget line, and input collection does not append the countdown reminder either.
 * Each runtime reads `AgentRuntimeConfig.totalTokensReminder.enabled` once when created (a CLI argument or an App setting),
 * and it does not change while running; reminders already in the archive are replayed as usual.
 */

/** The token budget visible to the model; a fixed value, and only the switch is configurable.*/
export const TOTAL_TOKENS_BUDGET = 15_000_000;

export function formatTotalTokensReminder(remaining: number): string {
  return `<total_tokens>${remaining} tokens left</total_tokens>`;
}

/** The fixed line at the end of system; the per-request countdown is expressed by the total_tokens_reminder attachment.*/
export const TOTAL_TOKENS_SYSTEM_LINE = formatTotalTokensReminder(TOTAL_TOKENS_BUDGET);
