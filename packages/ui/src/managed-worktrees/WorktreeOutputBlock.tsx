// The display block shared by the git output of worktree creation and the "worktree created" history item (docs/git/worktree.md §3.3).
import { ChevronRightIcon, FolderGit2Icon, LoaderCircle, TriangleAlertIcon } from "lucide-react";
import { useState, type ReactNode } from "react";
import { cn } from "@/components/lib/utils.js";
import { useSparkIntl } from "@/i18n/IntlProvider.js";

export function WorktreeOutputBlock({
  title,
  status,
  output,
  defaultExpanded = false,
  testId,
  phase,
  children,
}: {
  title: ReactNode;
  status: "running" | "done" | "failed";
  output: string;
  defaultExpanded?: boolean;
  testId?: string;
  phase?: string;
  /** The action area at the bottom of the card (buttons when creation fails). */
  children?: ReactNode;
}) {
  const { intl } = useSparkIntl();
  const [expanded, setExpanded] = useState(defaultExpanded);
  const hasOutput = output.trim().length > 0;
  return (
    <div
      data-testid={testId}
      data-phase={phase}
      className="flex w-full min-w-0 flex-col gap-2 text-ui-base text-foreground-subtle"
    >
      <button
        type="button"
        disabled={!hasOutput}
        aria-expanded={hasOutput ? expanded : undefined}
        aria-label={intl.formatMessage({
          id: expanded
            ? "git.managedWorktree.creation.hideOutput"
            : "git.managedWorktree.creation.showOutput",
        })}
        onClick={() => setExpanded((value) => !value)}
        className="flex w-fit min-w-0 items-center gap-2 rounded-md text-left hover:text-foreground disabled:cursor-default disabled:hover:text-foreground-subtle"
      >
        {status === "running" ? (
          <LoaderCircle className="size-4 shrink-0 animate-spin" />
        ) : status === "failed" ? (
          <TriangleAlertIcon className="size-4 shrink-0 text-destructive" />
        ) : (
          <FolderGit2Icon className="size-4 shrink-0" />
        )}
        <span className={cn("min-w-0 truncate", status === "failed" && "text-foreground")}>
          {title}
        </span>
        {hasOutput ? (
          <ChevronRightIcon
            className={cn("size-3.5 shrink-0 transition-transform", expanded && "rotate-90")}
          />
        ) : null}
      </button>
      {hasOutput && expanded ? (
        <pre className="max-h-60 w-full overflow-auto rounded-lg border border-border bg-surface px-3 py-2 font-mono text-ui-sm whitespace-pre-wrap break-all text-foreground">
          {output}
        </pre>
      ) : null}
      {children}
    </div>
  );
}
