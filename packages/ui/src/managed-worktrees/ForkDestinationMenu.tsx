// The "Fork" destination menu of an assistant row (docs/git/worktree.md §3.6): fork in the current directory (or current worktree) /
// fork in a new worktree (carrying uncommitted changes).
import { FolderGit2Icon, TrendingUpDownIcon } from "lucide-react";
import {
  testId,
  TID_V4_FORK,
  TID_V4_FORK_HERE,
  TID_V4_FORK_TO_WORKTREE,
} from "@spark/shared/test-ids";
import { Button } from "@/components/ui/button.js";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu.js";
import { ControlHintTooltip } from "@/ControlHintTooltip.js";
import { useSparkIntl } from "@/i18n/IntlProvider.js";

export function ForkDestinationMenu({
  rowId,
  label,
  tooltip,
  worktreeAvailable,
  inWorktree,
  onForkHere,
  onForkToWorktree,
}: {
  rowId: string | number;
  label: string;
  tooltip?: string;
  worktreeAvailable: boolean;
  /** The parent task runs in a managed worktree: the child task shares this worktree. */
  inWorktree: boolean;
  onForkHere: () => void;
  onForkToWorktree: () => void;
}) {
  const { intl } = useSparkIntl();
  const trigger = (
    <DropdownMenuTrigger asChild>
      <Button
        size="icon-sm"
        type="button"
        variant="ghost"
        aria-label={label}
        data-testid={testId(TID_V4_FORK, String(rowId))}
      >
        <TrendingUpDownIcon className="size-3.5" />
        <span className="sr-only">{label}</span>
      </Button>
    </DropdownMenuTrigger>
  );
  return (
    <DropdownMenu>
      {tooltip ? (
        <ControlHintTooltip title={tooltip} side="bottom">
          {trigger}
        </ControlHintTooltip>
      ) : (
        trigger
      )}
      <DropdownMenuContent align="start" className="w-60">
        <DropdownMenuItem
          data-testid={testId(TID_V4_FORK_HERE, String(rowId))}
          onSelect={onForkHere}
        >
          <TrendingUpDownIcon className="size-4" />
          <span className="min-w-0">
            {intl.formatMessage({
              id: inWorktree ? "chat.message.fork.hereWorktree" : "chat.message.fork.here",
            })}
          </span>
        </DropdownMenuItem>
        <DropdownMenuItem
          data-testid={testId(TID_V4_FORK_TO_WORKTREE, String(rowId))}
          disabled={!worktreeAvailable}
          onSelect={onForkToWorktree}
          title={
            worktreeAvailable
              ? undefined
              : intl.formatMessage({ id: "chat.message.fork.worktreeUnsupported" })
          }
        >
          <FolderGit2Icon className="size-4" />
          <span className="flex min-w-0 flex-col">
            <span>{intl.formatMessage({ id: "chat.message.fork.toWorktree" })}</span>
            <span className="text-ui-sm text-foreground-subtle">
              {intl.formatMessage({
                id: worktreeAvailable
                  ? "chat.message.fork.toWorktreeHint"
                  : "chat.message.fork.worktreeUnsupported",
              })}
            </span>
          </span>
        </DropdownMenuItem>
      </DropdownMenuContent>
    </DropdownMenu>
  );
}
