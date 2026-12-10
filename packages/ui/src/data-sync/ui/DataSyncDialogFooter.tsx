import { Check, RefreshCw } from "lucide-react";
import { Button } from "@/components/ui/button.js";
import type { DataSyncCategoryAdapter } from "@/data-sync/app/categories.js";
import type { DataSyncCategoryView } from "@/data-sync/app/useDataSyncDialog.js";
import type { DataSyncCategoryId } from "@/data-sync/contract.js";
import type { useSparkIntl } from "@/i18n/IntlProvider.js";

type FormatMessage = ReturnType<typeof useSparkIntl>["intl"]["formatMessage"];

export function DialogFooterBar(props: DialogFooterBarProps) {
  if (props.providersTab) return <DialogFooterBarInner {...props} />;
  return (
    <div className="flex flex-col gap-2">
      {/* Warning only. It never disables or hides any button. */}
      <p data-testid="remote-sync-secrets-warning" className="text-ui-base text-foreground-subtle">
        {props.formatMessage({ id: "remoteSync.warning.secrets" })}
      </p>
      <DialogFooterBarInner {...props} />
    </div>
  );
}

type DialogFooterBarProps = {
  providersTab: boolean;
  activeCategory: DataSyncCategoryAdapter | undefined;
  activeView: DataSyncCategoryView | undefined;
  offline: boolean;
  pushing: boolean;
  pushAllState: "idle" | "pushing" | "done";
  hasOverviewSelection: boolean;
  formatMessage: FormatMessage;
  onClose(): void;
  onClear(id: DataSyncCategoryId): void;
  onPushCategory(id: DataSyncCategoryId): void;
  onPushAll(): void;
};

function DialogFooterBarInner(props: DialogFooterBarProps) {
  const { activeCategory, activeView, formatMessage } = props;
  if (props.providersTab) {
    // Model providers are read-only: no push button, and they take no part in "Push all".
    return (
      <div className="flex shrink-0 flex-wrap items-center justify-end gap-2">
        {!props.pushing ? (
          <Button
            type="button"
            data-testid="remote-sync-close"
            variant="secondary"
            size="lg"
            onClick={props.onClose}
          >
            {formatMessage({ id: "remoteSync.action.close" })}
          </Button>
        ) : null}
      </div>
    );
  }
  if (activeCategory && activeView) {
    const selectedCount = activeView.selected.size;
    const categoryPushing = activeView.push === "pushing";
    const pushDisabled = props.offline || props.pushing || selectedCount === 0;
    return (
      <div className="flex shrink-0 flex-wrap items-center justify-between gap-3">
        <div className="flex min-w-0 flex-wrap items-center gap-3 text-ui-base text-foreground-subtle">
          <span data-testid="remote-sync-selection-summary">
            {selectedCount === 0
              ? formatMessage({ id: "remoteSync.selection.empty" })
              : formatMessage({ id: "remoteSync.selection.summary" }, { count: selectedCount })}
          </span>
          {activeView.failedCount > 0 && !categoryPushing ? (
            <span data-testid="remote-sync-failure-summary" className="text-destructive">
              {formatMessage(
                { id: "remoteSync.selection.failed" },
                { count: activeView.failedCount },
              )}
            </span>
          ) : null}
        </div>
        <div className="flex items-center gap-2">
          <Button
            type="button"
            data-testid="remote-sync-clear"
            variant="secondary"
            size="lg"
            disabled={selectedCount === 0 || props.offline || props.pushing}
            onClick={() => props.onClear(activeCategory.id)}
          >
            {formatMessage({ id: "remoteSync.action.clear" })}
          </Button>
          <Button
            type="button"
            data-testid="remote-sync-push"
            size="lg"
            disabled={pushDisabled}
            onClick={() => props.onPushCategory(activeCategory.id)}
          >
            {/* After the current category fails, other categories may still be pushing; the text and the disable condition must use the same whole-batch state. */}
            {props.pushing ? (
              <>
                <RefreshCw className="size-3.5 animate-spin" aria-hidden="true" />
                {formatMessage({ id: "remoteSync.action.transferring" })}
              </>
            ) : activeView.push !== "idle" ? (
              <>
                <Check className="size-3.5" aria-hidden="true" />
                {formatMessage({ id: "remoteSync.action.transferAgain" })}
              </>
            ) : (
              formatMessage(
                { id: "remoteSync.action.pushCategory" },
                {
                  category: formatMessage({ id: `remoteSync.category.${activeCategory.id}` }),
                },
              )
            )}
          </Button>
        </div>
      </div>
    );
  }
  return (
    <div className="flex shrink-0 flex-wrap items-center justify-end gap-2">
      {!props.pushing ? (
        <Button
          type="button"
          data-testid="remote-sync-close"
          variant="secondary"
          size="lg"
          onClick={props.onClose}
        >
          {formatMessage({ id: "remoteSync.action.close" })}
        </Button>
      ) : null}
      <Button
        type="button"
        data-testid="remote-sync-push-all"
        size="lg"
        disabled={props.offline || props.pushing || !props.hasOverviewSelection}
        onClick={props.onPushAll}
      >
        {props.pushing ? (
          <>
            <RefreshCw className="size-3.5 animate-spin" aria-hidden="true" />
            {formatMessage({
              id:
                props.pushAllState === "pushing"
                  ? "remoteSync.action.transferringAll"
                  : "remoteSync.action.transferring",
            })}
          </>
        ) : props.pushAllState === "done" ? (
          <>
            <Check className="size-3.5" aria-hidden="true" />
            {formatMessage({ id: "remoteSync.action.transferredAll" })}
          </>
        ) : (
          <>
            <RefreshCw className="size-3.5" aria-hidden="true" />
            {formatMessage({ id: "remoteSync.action.pushAll" })}
          </>
        )}
      </Button>
    </div>
  );
}
