/**
 * Log formatting utilities
 *
 * Provides unified timestamp and log prefix formatting, for use by all processes (main/host/server/renderer).
 * Pure functions, with no dependency on Node.js-specific APIs, safe for the browser environment.
 */

/**
 * Format a timestamp as "YYYY-MM-DD HH:mm:ss.mmm"
 */
export function formatTimestamp(date: Date = new Date()): string {
  const y = date.getFullYear();
  const mo = String(date.getMonth() + 1).padStart(2, "0");
  const d = String(date.getDate()).padStart(2, "0");
  const h = String(date.getHours()).padStart(2, "0");
  const min = String(date.getMinutes()).padStart(2, "0");
  const s = String(date.getSeconds()).padStart(2, "0");
  const ms = String(date.getMilliseconds()).padStart(3, "0");
  return `${y}-${mo}-${d} ${h}:${min}:${s}.${ms}`;
}

/**
 * Generate a log prefix, with a unified format:
 * With PID: "[YYYY-MM-DD HH:mm:ss.mmm] [pid:12345] [source]"
 * Without PID: "[YYYY-MM-DD HH:mm:ss.mmm] [source]"
 *
 * Node.js processes pass process.pid, and the browser side does not.
 */
export function formatLogPrefix(source: string, pid?: number): string {
  const ts = formatTimestamp();
  const pidPart = pid != null ? ` [pid:${pid}]` : "";
  return `[${ts}]${pidPart} [${source}]`;
}
