import type { ComponentType, ReactNode, Ref } from "react";
import { ChevronRight } from "lucide-react";
import { cn } from "@/components/lib/utils.js";

/** Top-edge progress of the device row: when percent is empty it loops (connections without a percentage, such as auto-recovery and startup reconnect). */
export type SourceServerDeviceRowProgress = { percent?: number };

/**
 * One row of the settings page device list (RDUX-13): when collapsed it holds only identification info, a short status and the primary action when handling is needed,
 * and the expanded area is passed in as children by the panel. Clicking the device name button or the blank area in the row toggles expansion; the primary action and the more-menu area
 * (including the Portal menu) do not trigger expansion.
 */
export function SourceServerDeviceRow({
  sourceServerId,
  name,
  address,
  icon: Icon,
  dimIcon = false,
  meta,
  metaTitle,
  metaTone = "muted",
  status,
  actions,
  expanded,
  highlighted,
  progress,
  onToggle,
  toggleRef,
  children,
}: {
  sourceServerId: string;
  name: string;
  address?: string;
  icon: ComponentType<{ className?: string }>;
  dimIcon?: boolean;
  meta?: ReactNode;
  metaTitle?: string;
  metaTone?: "muted" | "warning";
  status: ReactNode;
  actions: ReactNode;
  expanded: boolean;
  highlighted: boolean;
  progress?: SourceServerDeviceRowProgress;
  onToggle: () => void;
  toggleRef?: Ref<HTMLButtonElement>;
  children?: ReactNode;
}) {
  const detailsId = `source-server-device-details-${sourceServerId}`;
  return (
    <section
      data-source-server-card={sourceServerId}
      data-highlighted={highlighted ? "" : undefined}
      className="border-t border-border first:border-t-0"
    >
      <div
        data-source-server-row
        className={cn(
          "relative flex min-h-12 cursor-pointer items-center gap-2.5 py-2 pl-4 pr-2 hover:bg-hover",
          highlighted && "bg-selected hover:bg-selected",
        )}
        onClick={(event) => {
          // The React events of the Portal menu bubble up the component tree to here, but it is not inside the row in the DOM, so it must be excluded.
          const target = event.target as HTMLElement;
          if (!event.currentTarget.contains(target)) return;
          if (target.closest("[data-device-row-actions]")) return;
          onToggle();
        }}
      >
        {highlighted ? (
          <span aria-hidden="true" className="absolute inset-y-0 left-0 w-0.5 bg-brand" />
        ) : null}
        {progress && !expanded ? (
          <span
            data-device-row-progress
            role="progressbar"
            aria-label={name}
            aria-valuemin={0}
            aria-valuemax={100}
            aria-valuenow={progress.percent}
            className="pointer-events-none absolute inset-x-0 top-0 h-0.5 overflow-hidden bg-progress-surface"
          >
            {progress.percent === undefined ? (
              <span className="tool-call-progress-indeterminate absolute inset-y-0 w-1/3 bg-progress-surface-foreground" />
            ) : (
              <span
                className="block h-full bg-progress-surface-foreground transition-[width]"
                style={{ width: `${progress.percent}%` }}
              />
            )}
          </span>
        ) : null}
        <button
          ref={toggleRef}
          type="button"
          data-source-server-toggle
          aria-expanded={expanded}
          aria-controls={expanded ? detailsId : undefined}
          className="flex min-w-0 flex-1 items-center gap-2.5 rounded-md text-left outline-none focus-visible:ring-2 focus-visible:ring-ring"
        >
          <span
            className={cn(
              "flex size-8 shrink-0 items-center justify-center rounded-md bg-surface text-remote-foreground-muted",
              dimIcon && "opacity-60",
            )}
          >
            <Icon className="size-4" />
          </span>
          {/* When the list container is narrower than 36rem the address moves to a second row, so devices with the same name can still be told apart. */}
          <span className="flex min-w-0 flex-1 flex-col @xl/source-server-devices:flex-row @xl/source-server-devices:items-center @xl/source-server-devices:gap-2.5">
            <span className="min-w-0 truncate text-ui-base font-medium text-foreground @xl/source-server-devices:max-w-60 @xl/source-server-devices:shrink-0">
              {name}
            </span>
            {address ? (
              <span
                className="min-w-0 truncate font-mono text-ui-sm text-remote-foreground-muted"
                title={address}
              >
                {address}
              </span>
            ) : null}
          </span>
          {meta ? (
            <span
              data-device-row-meta
              title={metaTitle}
              className={cn(
                "hidden shrink-0 items-center gap-1 text-ui-sm @xl/source-server-devices:inline-flex",
                // Bug cause: text-warning on a Zai Light card has only 3.0:1, below RDUX-A11Y's 4.5:1;
                // the text now uses the warning foreground color (6.38:1), and the icon keeps text-warning at the caller.
                metaTone === "warning"
                  ? "text-warning-surface-foreground"
                  : "text-remote-foreground-muted",
              )}
            >
              {meta}
            </span>
          ) : null}
        </button>
        {status}
        <div data-device-row-actions className="flex shrink-0 items-center gap-1">
          {actions}
        </div>
        <ChevronRight
          aria-hidden="true"
          className={cn(
            "size-3.5 shrink-0 text-remote-foreground-muted transition-transform",
            expanded && "rotate-90",
          )}
        />
      </div>
      {expanded ? (
        // The top was originally 4px, leaving the connection row tight against the title; unify whitespace on all sides to separate the title from the expanded content.
        <div id={detailsId} data-device-details className="space-y-3 p-4">
          {children}
        </div>
      ) : null}
    </section>
  );
}
