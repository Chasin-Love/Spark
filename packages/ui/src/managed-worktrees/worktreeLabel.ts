// The worktree display name `<repo name> · <bucket>` (docs/git/worktree.md §3.7) is derived only from the task's worktree root directory
// (tasks-index worktree_root): the managed layout is <managed root>/<bucket>/<repo name>.
import type { useSparkIntl } from "@/i18n/IntlProvider.js";

type SparkIntl = ReturnType<typeof useSparkIntl>["intl"];

export function formatWorktreeLabel(
  intl: SparkIntl,
  worktreeRoot: string | undefined,
): string | null {
  if (!worktreeRoot) return null;
  // Windows paths and POSIX paths are both split on the two kinds of separators; a trailing separator does not affect the result.
  const segments = worktreeRoot.split(/[\\/]+/).filter(Boolean);
  const name = segments.at(-1);
  const bucket = segments.at(-2);
  return name && bucket
    ? intl.formatMessage({ id: "git.managedWorktree.name" }, { repo: name, bucket })
    : null;
}
