// Localization of worktree-related errors: copy is chosen only by structured code, and the raw git error text is not parsed.
import type { useSparkIntl } from "@/i18n/IntlProvider.js";

type SparkIntl = ReturnType<typeof useSparkIntl>["intl"];

/** Error prefixes thrown by the Host: the task row guard `project.worktree-*` and the orchestration service `worktree.*`. */
const ERROR_PREFIXES = ["project.worktree-", "worktree."];
const KNOWN_CODES = new Set([
  "not-repository",
  "invalid-start-ref",
  "start-ref-missing-subdir",
  "bucket-exhausted",
  "worktree-dirty",
  "worktree-in-use",
  "not-managed",
  "local-only",
  "git-failed",
  "task-immovable",
  "unsupported-agent",
  "copy-failed",
  "session-failed",
  "carry-failed",
  "session-close-failed",
  "command-unconfirmed",
  "removing",
]);

/** Maps the `project.worktree-<code>` thrown by the Host, or a structured code, to a localized hint. */
export function formatManagedWorktreeError(intl: SparkIntl, error: unknown): string {
  const message = error instanceof Error ? error.message : typeof error === "string" ? error : "";
  const prefix = ERROR_PREFIXES.find((item) => message.startsWith(item));
  const code = prefix ? message.slice(prefix.length) : message;
  return KNOWN_CODES.has(code)
    ? intl.formatMessage({ id: `git.managedWorktree.error.${code}` })
    : intl.formatMessage({ id: "git.managedWorktree.error.generic" });
}
