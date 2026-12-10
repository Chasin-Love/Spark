import {
  TID_WORKFLOW_DETAIL_MENU,
  TID_WORKFLOW_DETAIL_PROJECT,
  TID_WORKFLOW_DETAIL_RUN,
  TID_WORKFLOW_ACTION_DELETE,
  TID_WORKFLOW_ACTION_MOVE,
  type SparkSavedWorkflowEntry,
} from "@spark/shared";
import { testId } from "@spark/shared/test-ids";
import { Button } from "@/components/ui/button.js";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu.js";
import { useSparkIntl } from "@/i18n/IntlProvider.js";
import {
  AutomationMoreHorizontalIcon,
  AutomationRunNowIcon,
  AutomationTrashIcon,
} from "@/settings/AutomationDesignPrimitives.js";

interface SavedWorkflowDetailHeaderProps {
  name: string;
  /** Ownership tag next to the title: the project name, and "Global" for the global tier. */
  projectLabel: string;
  description: string;
  entry: SparkSavedWorkflowEntry | undefined;
  busy: boolean;
  onRun: () => void;
  onRevise: () => void;
  onCopyPath: () => void;
  /** Scope action: project tier "Promote to global" (AI summary) / global tier "Move to project..."; appears only when passed in. */
  onMove?: () => void;
  onDelete: () => void;
}

/**
 * Detail page header row: title + ownership tag + description + top-right "Run" and ⋯ menu. Split out of the detail page to keep within max-lines (<=400).
 */
export function SavedWorkflowDetailHeader({
  name,
  projectLabel,
  description,
  entry,
  busy,
  onRun,
  onRevise,
  onCopyPath,
  onMove,
  onDelete,
}: SavedWorkflowDetailHeaderProps) {
  const { intl } = useSparkIntl();
  return (
    <div className="flex items-start justify-between gap-4">
      <div className="flex min-w-0 flex-col gap-1.5">
        {/* Bugfix: project ownership used to be the middle level of the breadcrumb (Automations > Project > Name). But a project is only a group in the list,
            not a page; that level had nowhere to go, so it could only be unclickable text, yet in the same color as the clickable level, and it looked like a broken
            link. The breadcrumb goes back to two levels, and ownership moves here, written as a small label that is clearly not a control (the same style as the list group header's
            "Current" small label). */}
        <div className="flex flex-wrap items-center gap-x-2 gap-y-1">
          <h1 className="min-w-0 text-ui-xl font-semibold text-foreground">{name}</h1>
          <span
            data-testid={TID_WORKFLOW_DETAIL_PROJECT}
            className="max-w-60 truncate rounded-sm border border-border px-1.5 text-ui-xs leading-4 text-foreground-subtlest"
          >
            {projectLabel}
          </span>
        </div>
        {description ? <p className="text-ui-base text-foreground-subtle">{description}</p> : null}
      </div>
      <div className="flex shrink-0 items-center gap-2">
        <Button
          type="button"
          size="lg"
          data-icon="inline-start"
          data-testid={TID_WORKFLOW_DETAIL_RUN}
          disabled={busy || !entry}
          onClick={onRun}
        >
          <AutomationRunNowIcon className="size-4" aria-hidden="true" />
          {intl.formatMessage({ id: "workflows.hub.detail.run" })}
        </Button>
        <DropdownMenu>
          <DropdownMenuTrigger asChild>
            <Button
              type="button"
              variant="outline"
              size="icon-lg"
              aria-label={intl.formatMessage({ id: "workflows.hub.card.menu" })}
              data-testid={TID_WORKFLOW_DETAIL_MENU}
              disabled={busy}
            >
              <AutomationMoreHorizontalIcon className="size-4" aria-hidden="true" />
            </Button>
          </DropdownMenuTrigger>
          <DropdownMenuContent align="end">
            <DropdownMenuItem onSelect={onRevise}>
              {intl.formatMessage({ id: "workflows.hub.card.revise" })}
            </DropdownMenuItem>
            <DropdownMenuItem onSelect={onCopyPath}>
              {intl.formatMessage({ id: "workflows.hub.card.copyPath" })}
            </DropdownMenuItem>
            {onMove ? (
              <DropdownMenuItem
                data-testid={testId(TID_WORKFLOW_ACTION_MOVE, name)}
                onSelect={onMove}
              >
                {intl.formatMessage({
                  id:
                    entry?.scope === "global"
                      ? "workflows.hub.card.moveToProject"
                      : "workflows.hub.card.promoteToGlobal",
                })}
              </DropdownMenuItem>
            ) : null}
            <DropdownMenuSeparator />
            <DropdownMenuItem
              data-testid={testId(TID_WORKFLOW_ACTION_DELETE, name)}
              className="text-destructive focus:text-destructive"
              onSelect={onDelete}
            >
              <AutomationTrashIcon />
              {intl.formatMessage({ id: "workflows.hub.card.delete" })}
            </DropdownMenuItem>
          </DropdownMenuContent>
        </DropdownMenu>
      </div>
    </div>
  );
}
