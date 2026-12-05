import { memo } from "react";
import {
  TID_V4_PANE_WORKSPACE_BADGE,
  TID_V4_SESSION_TITLE,
  TID_V4_SPLIT_CLOSE,
} from "@spark/shared/test-ids";
import { GripVerticalIcon, Maximize2Icon, XIcon } from "lucide-react";
import { PANE_DRAG_MIME, usePaneSplitControls } from "@/v4/paneSplitControlsContext.js";
import { Button } from "@/components/ui/button.js";
import { useSparkIntl } from "@/i18n/IntlProvider.js";
import { runUserAction } from "@/lib/userActionTelemetry.js";

/** Ownership badge for a cross-workspace pane (the multi-path badge for future cross-workspace sessions is extended here). */
export interface PaneWorkspaceBadge {
  /** Display name (workspacePath basename). */
  label: string;
  /** Full path (tooltip). */
  workspacePath: string;
  /** Marker for a remote workspace (SSH/WSL/Docker). */
  remote: boolean;
}

export interface ConversationHeaderProps {
  /** meta.title; only a test/observable projection, and no placeholder header is rendered. */
  title: string;
  /** Pane id, used by the split controls (item 28). */
  paneId?: string;
  /** Close this pane (sent only for a non-primary pane; closing a pane != stopping the session). */
  onClosePane?: () => void;
  /** Ownership badge for a cross-workspace pane (sent when the pane workspace != the shell's current workspace). */
  workspaceBadge?: PaneWorkspaceBadge;
}

/**
 * pane chrome: takes no layout height, only floats the workspace badge and the close entry (the split entry is offline).
 * Keep the title data node so E2E can read the projection without restoring the old bar.
 */
function ConversationHeaderImpl({ title, paneId, onClosePane, workspaceBadge }: ConversationHeaderProps) {
  const { intl } = useSparkIntl();
  const splitControls = usePaneSplitControls();
  const showSplitControls = Boolean(splitControls && paneId);
  const hasFloatingActions =
    Boolean(workspaceBadge) || Boolean(onClosePane) || showSplitControls;

  return (
    <>
      <span data-testid={TID_V4_SESSION_TITLE} data-title={title} className="sr-only" />
      {hasFloatingActions ? (
        <div
          data-v4-pane-actions="floating"
          className="pointer-events-none absolute left-2 top-2 z-[60] flex max-w-[calc(100%-1rem)] items-center gap-1 [app-region:no-drag]"
        >
          {workspaceBadge ? (
            <span
              data-testid={TID_V4_PANE_WORKSPACE_BADGE}
              data-remote={workspaceBadge.remote ? "true" : "false"}
              title={workspaceBadge.workspacePath}
              className="pointer-events-auto flex h-7 max-w-[10rem] shrink items-center gap-1 rounded-md border border-[var(--color-border)] bg-[var(--color-popover)] px-2 font-mono text-ui-base text-[var(--color-foreground-subtle)] shadow-md"
            >
              <span className="truncate">{workspaceBadge.label}</span>
              {workspaceBadge.remote ? (
                <span className="shrink-0">{intl.formatMessage({ id: "v4Pane.remote" })}</span>
              ) : null}
            </span>
          ) : null}
          {showSplitControls || onClosePane ? (
            <div
              data-testid="v4-pane-split-controls"
              className="pointer-events-auto flex h-7 items-center gap-0.5 rounded-full border border-[var(--color-border)] bg-[color-mix(in_oklab,var(--color-popover)_80%,transparent)] px-1 opacity-70 shadow-md backdrop-blur-md transition-opacity hover:opacity-100 focus-within:opacity-100 [app-region:no-drag]"
            >
              {showSplitControls && splitControls && paneId ? (
                <>
                  <span
                    draggable
                    data-testid="v4-pane-swap-handle"
                    role="button"
                    tabIndex={0}
                    title={intl.formatMessage({ id: "v4Pane.swapHandleTitle" })}
                    aria-label={intl.formatMessage({ id: "v4Pane.swapHandle" })}
                    onDragStart={(event) => {
                      event.dataTransfer.setData(PANE_DRAG_MIME, paneId);
                      event.dataTransfer.effectAllowed = "move";
                    }}
                    className="flex size-6 cursor-grab items-center justify-center rounded-full text-[var(--color-foreground-subtle)] hover:bg-[var(--color-surface-hover)] hover:text-[var(--color-foreground)] active:cursor-grabbing [app-region:no-drag]"
                  >
                    <GripVerticalIcon className="size-3.5" />
                  </span>
                  <button
                    type="button"
                    data-testid="v4-pane-expand"
                    title={intl.formatMessage({ id: "v4Pane.expandPaneTitle" })}
                    aria-label={intl.formatMessage({ id: "v4Pane.expandPane" })}
                    onClick={() => splitControls.expandPane(paneId)}
                    className="flex size-6 items-center justify-center rounded-full text-[var(--color-foreground-subtle)] hover:bg-[var(--color-surface-hover)] hover:text-[var(--color-foreground)] [app-region:no-drag]"
                  >
                    <Maximize2Icon className="size-3.5" />
                  </button>
                </>
              ) : null}
              {onClosePane ? (
                <Button
                  type="button"
                  variant="ghost"
                  size="icon-md"
                  data-testid={TID_V4_SPLIT_CLOSE}
                  onClick={() =>
                    runUserAction({
                      input: { featureId: "task.layout", action: "close_pane", trigger: "button" },
                      operation: onClosePane,
                      completed: { resultSource: "local_commit" },
                      failureStage: "pane_close",
                    })
                  }
                  title={intl.formatMessage({ id: "v4Pane.closePaneTitle" })}
                  aria-label={intl.formatMessage({ id: "v4Pane.closePane" })}
                  className="size-6 rounded-full text-[var(--color-foreground-subtle)] hover:text-[var(--color-foreground)] [app-region:no-drag]"
                >
                  <XIcon className="size-3.5" />
                </Button>
              ) : null}
            </div>
          ) : null}
        </div>
      ) : null}
    </>
  );
}

export const ConversationHeader = memo(ConversationHeaderImpl);
