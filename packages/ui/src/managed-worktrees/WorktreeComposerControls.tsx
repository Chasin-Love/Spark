// The worktree checkbox and branch selection in the header of the new-task composer (docs/git/worktree.md §3.2).
// The switch and the selected branch are kept in the draft state of the session store and reset to off for each new draft; no second copy of state is held here.
import { CheckIcon, ChevronDownIcon, GitBranchIcon } from "lucide-react";
import { useEffect, useState } from "react";
import type { ManagedWorktreeStartRefs } from "@spark/shared";
import { TID_WORKTREE_TOGGLE } from "@spark/shared/test-ids";
import { Button } from "@/components/ui/button.js";
import { Checkbox } from "@/components/ui/checkbox.js";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuLabel,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu.js";
import { useServices } from "@/hooks/useServices.js";
import { useSparkIntl } from "@/i18n/IntlProvider.js";
import { logger } from "@/logger.js";
import { cn } from "@/components/lib/utils.js";

/** When there are many branches only the first several are shown, keeping the menu compact. */
const MAX_LISTED_REFS = 30;
const SHORT_SHA_LENGTH = 7;

export function WorktreeToggle({
  checked,
  onCheckedChange,
  disabled,
  className,
}: {
  checked: boolean;
  onCheckedChange: (checked: boolean) => void;
  disabled?: boolean;
  /** Lets the caller align position; the height is fixed at `h-7`, consistent with the Button `size="default"` of the project/branch capsules. */
  className?: string;
}) {
  const { intl } = useSparkIntl();
  return (
    <label
      title={intl.formatMessage({ id: "git.managedWorktree.toggle.tooltip" })}
      className={cn(
        "flex h-7 shrink-0 cursor-pointer select-none items-center gap-2 rounded-full px-3 text-ui-base/relaxed text-foreground-subtle hover:bg-hover hover:text-foreground",
        className,
        disabled && "cursor-not-allowed opacity-50 hover:bg-transparent",
      )}
    >
      <Checkbox
        data-testid={TID_WORKTREE_TOGGLE}
        checked={checked}
        disabled={disabled}
        onCheckedChange={(value) => onCheckedChange(value === true)}
      />
      <span>{intl.formatMessage({ id: "git.managedWorktree.toggle.label" })}</span>
    </label>
  );
}

/**
 * The branch capsule in worktree mode: it only records which branch the new worktree is checked out from, and does not switch the main directory (§3.2).
 * The text is the same as the ordinary branch capsule and shows only the branch name.
 */
export function WorktreeBranchPicker({
  projectId,
  selectedRef,
  currentBranchLabel,
  onSelect,
  className,
}: {
  projectId: string;
  /** null = the current HEAD. */
  selectedRef: string | null;
  /** The main directory's current branch name (from the Git summary), used for display when selectedRef is null. */
  currentBranchLabel: string;
  onSelect: (ref: string | null) => void;
  /** Consistent with the outer className of GitBranchSwitcher, so the header layout does not change when toggling the checkbox (§3.3). */
  className?: string;
}) {
  const { intl } = useSparkIntl();
  const { managedWorktreeService } = useServices();
  const [open, setOpen] = useState(false);
  const [refs, setRefs] = useState<ManagedWorktreeStartRefs | null>(null);

  useEffect(() => {
    if (!open || !managedWorktreeService) return;
    let disposed = false;
    void managedWorktreeService.listStartRefs({ projectId }).then(
      (next) => {
        if (!disposed) setRefs(next);
      },
      (error: unknown) => logger.warn("[worktree] Failed to read the branch candidates", { error }),
    );
    return () => {
      disposed = true;
    };
  }, [managedWorktreeService, open, projectId]);

  const head = refs?.head ?? null;
  const headLabel = head
    ? (head.branchName ??
      intl.formatMessage(
        { id: "git.managedWorktree.ref.detached" },
        { sha: head.sha.slice(0, SHORT_SHA_LENGTH) },
      ))
    : currentBranchLabel;
  const triggerLabel = selectedRef ?? currentBranchLabel;

  return (
    <div className={cn("flex items-center px-1 pt-2", className)}>
      <DropdownMenu open={open} onOpenChange={setOpen}>
        <DropdownMenuTrigger asChild>
          <Button
            type="button"
            variant="ghost"
            size="default"
            data-worktree-branch-picker="true"
            aria-label={intl.formatMessage({ id: "git.managedWorktree.ref.title" })}
            className="min-w-0 max-w-full rounded-full pl-3 pr-2 text-ui-base/relaxed"
          >
            <GitBranchIcon className="size-4 text-foreground-subtle" />
            <span className="min-w-0 max-w-25 truncate text-left">{triggerLabel}</span>
            <ChevronDownIcon className="size-3.5 text-foreground-subtle" />
          </Button>
        </DropdownMenuTrigger>
        <DropdownMenuContent
          side="top"
          align="start"
          avoidCollisions={false}
          className="max-h-80 w-72 max-w-[calc(100vw-2rem)] overflow-y-auto"
        >
          <DropdownMenuLabel className="text-ui-sm text-foreground-subtle">
            {intl.formatMessage({ id: "git.managedWorktree.ref.title" })}
          </DropdownMenuLabel>
          <RefItem
            label={intl.formatMessage(
              { id: "git.managedWorktree.ref.currentHead" },
              { ref: headLabel },
            )}
            selected={selectedRef === null}
            onSelect={() => onSelect(null)}
          />
          <RefGroup
            label={intl.formatMessage({ id: "git.managedWorktree.ref.localBranches" })}
            refs={refs?.localBranches ?? []}
            selectedRef={selectedRef}
            onSelect={onSelect}
          />
          <RefGroup
            label={intl.formatMessage({ id: "git.managedWorktree.ref.remoteBranches" })}
            refs={refs?.remoteBranches ?? []}
            selectedRef={selectedRef}
            onSelect={onSelect}
          />
          <DropdownMenuSeparator />
          <p className="px-2 py-1 text-ui-sm text-foreground-subtle">
            {intl.formatMessage({ id: "git.managedWorktree.ref.note" })}
          </p>
        </DropdownMenuContent>
      </DropdownMenu>
    </div>
  );
}

function RefItem({
  label,
  selected,
  onSelect,
  mono,
}: {
  label: string;
  selected: boolean;
  onSelect: () => void;
  mono?: boolean;
}) {
  return (
    <DropdownMenuItem onSelect={onSelect} className="justify-between gap-2">
      <span className={cn("min-w-0 truncate", mono && "font-mono text-ui-sm")} title={label}>
        {label}
      </span>
      {selected ? <CheckIcon className="size-4 shrink-0" /> : null}
    </DropdownMenuItem>
  );
}

function RefGroup({
  label,
  refs,
  selectedRef,
  onSelect,
}: {
  label: string;
  refs: readonly string[];
  selectedRef: string | null;
  onSelect: (ref: string) => void;
}) {
  if (refs.length === 0) return null;
  return (
    <>
      <DropdownMenuSeparator />
      <DropdownMenuLabel className="text-ui-sm text-foreground-subtle">{label}</DropdownMenuLabel>
      {refs.slice(0, MAX_LISTED_REFS).map((ref) => (
        <RefItem
          key={ref}
          label={ref}
          mono
          selected={selectedRef === ref}
          onSelect={() => onSelect(ref)}
        />
      ))}
    </>
  );
}
