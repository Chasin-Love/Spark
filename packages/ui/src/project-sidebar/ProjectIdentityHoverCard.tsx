import { useEffect, useRef, useState, type ReactElement, type PointerEvent } from "react";
import { HoverCard as HoverCardPrimitive } from "radix-ui";
import { ChevronRight, Settings } from "lucide-react";
import { Anchor, createPopperScope } from "@radix-ui/react-popper";
import { sourceServerConnectionStateSchema } from "@spark/shared";
import type { RemoteProjectHost } from "@/project-sidebar/contract.js";
import { remoteHostLabel } from "@/project-sidebar/RemoteHostSection.js";
import { RemoteConnectionProgressSection } from "@/project-sidebar/RemoteConnectionProgressSection.js";
import { HoverCard, HoverCardContent, HoverCardTrigger } from "@/components/ui/hover-card.js";
import { cn } from "@/components/lib/utils.js";
import { useSparkIntl } from "@/i18n/IntlProvider.js";
import {
  formatRemoteProjectConnectionAddress,
  resolveRemoteConnectionPresentation,
} from "@/lib/remoteConnectionPresentation.js";

const useHoverCardScope = HoverCardPrimitive.createHoverCardScope();
const usePopperScope = createPopperScope();

/**
 * The project model migration used to miss wiring the details; the project entry reads only the project and its optional Hosts, closes when hover ends, and does not keep a click-lock state.
 * A pending device only provides an entry to the settings location, and the actual handling is still done by the device card of the settings page.
 */
export function ProjectIdentityHoverCard({
  host,
  title,
  deviceName,
  paths,
  connectionError,
  anchorToMenu = false,
  contentClassName,
  onOpenDeviceSettings,
  children,
}: {
  host?: RemoteProjectHost;
  title: string;
  deviceName?: string;
  paths: readonly string[];
  /** The project row has merged the connection error of the old workspace error; when absent, read the Host projection. */
  connectionError?: string;
  anchorToMenu?: boolean;
  contentClassName?: string;
  onOpenDeviceSettings?: () => void;
  children: ReactElement;
}) {
  const { intl } = useSparkIntl();
  const scope = useHoverCardScope(undefined);
  const popperScope = usePopperScope(scope.__scopeHoverCard);
  const trigger = useRef<HTMLAnchorElement>(null);
  // A fixed offset would count a nonexistent scrollbar as well; let the positioner read the menu's outer edge directly, and still determine the vertical position by the row height.
  const menuAnchor = useRef({
    get contextElement() {
      return trigger.current ?? undefined;
    },
    getBoundingClientRect() {
      const row = trigger.current;
      if (!row) return new DOMRect();
      const bounds = row.getBoundingClientRect();
      const menu = row.closest('[role="menu"]')?.getBoundingClientRect();
      return menu ? new DOMRect(menu.left, bounds.top, menu.width, bounds.height) : bounds;
    },
  });
  const [open, setOpen] = useState(false);
  const details = useRef<HTMLDivElement>(null);
  const openTimer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
  const overDetails = useRef(false);
  const changeOpen = (next: boolean) => {
    clearTimeout(openTimer.current);
    setOpen(next);
  };
  const scheduleOpen = () => {
    // Pointer entry on the menu also triggers focus at the same time; keep only one open task, so an old task does not open the overlay again after leaving.
    clearTimeout(openTimer.current);
    openTimer.current = setTimeout(() => setOpen(true), 300);
  };
  const leave = (event: PointerEvent<HTMLElement>) => {
    event.preventDefault();
    const next = event.relatedTarget;
    if (
      next instanceof Node &&
      (trigger.current?.contains(next) || details.current?.contains(next))
    )
      return;
    changeOpen(false);
  };
  useEffect(() => {
    // When the Host disappears or changes generation, revoke the old overlay; the old display state must not be restored after the device reappears.
    clearTimeout(openTimer.current);
    setOpen(false);
    overDetails.current = false;
    return () => clearTimeout(openTimer.current);
  }, [host?.id]);
  const msg = (id: string) => intl.formatMessage({ id });
  // The old details presuppose that the Host exists, and an ordinary project cannot view the directory; the Host decides only the remote extra info.
  const error = connectionError ?? host?.lastConnectionError;
  const presentation = host
    ? resolveRemoteConnectionPresentation({
        state:
          sourceServerConnectionStateSchema.safeParse(host.lastConnectionStatus).data ??
          host.connectionStatus,
        // Fix reason: when upgradeTarget was missing, the action name fell back fixed to "更新远端" ("Update remote"), contradicting the settings page device card.
        upgradeTarget: host.upgradeTarget,
        projectError: error,
      })
    : undefined;
  return (
    <HoverCard {...scope} open={open} onOpenChange={changeOpen}>
      <HoverCardTrigger
        {...scope}
        ref={trigger}
        asChild
        onPointerEnter={(event) => {
          event.preventDefault();
          if (event.pointerType !== "touch") scheduleOpen();
        }}
        onPointerLeave={leave}
        onFocus={(event) => {
          event.preventDefault();
          // A touch tap also focuses; only keyboard focus opens the details, to avoid leaving a hover overlay after a tap.
          if (event.target.matches(":focus-visible")) scheduleOpen();
        }}
        onBlur={(event) => {
          event.preventDefault();
          // When the pointer leaves an entry the menu pulls focus back to the container, which is not leaving the details; closing is left to the pointer-leave handling,
          // and Radix's default blur close is blocked at the same time, otherwise after the mouse enters the details it would still be closed by the menu's focus reclaim.
          const menu = event.currentTarget.closest('[role="menu"]');
          if (menu && event.relatedTarget === menu) return;
          // Clicking the details text blurs the button without a new focus; while still inside the details, keep selection and copy.
          if (event.relatedTarget || !overDetails.current) changeOpen(false);
        }}
      >
        {children}
      </HoverCardTrigger>
      {anchorToMenu && open ? <Anchor {...popperScope} virtualRef={menuAnchor} /> : null}
      <HoverCardContent
        {...scope}
        ref={details}
        data-testid={host ? "remote-identity-details" : "project-identity-details"}
        role="tooltip"
        side="right"
        align="start"
        onPointerEnter={(event) => {
          event.preventDefault();
          overDetails.current = true;
          clearTimeout(openTimer.current);
        }}
        onPointerLeave={(event) => {
          overDetails.current = false;
          leave(event);
        }}
        // When both left and right space are insufficient on a narrow screen, a fixed width would overflow; wrap and scroll by the positioner's actual available space.
        className={cn(
          "w-80 max-w-(--radix-hover-card-content-available-width) rounded-xl p-0 text-ui-sm data-closed:hidden data-closed:animate-none before:absolute before:inset-y-0 before:w-1 data-[side=right]:before:-left-1 data-[side=left]:before:-right-1",
          contentClassName,
        )}
      >
        {/* The 4px gap is bridged by a transparent hit area, scrolling is in the inner layer, and moving in to copy no longer depends on the close delay. */}
        <div className="@container/project-details max-h-(--radix-hover-card-content-available-height) overflow-y-auto p-3">
          <div className="flex min-w-0 items-center gap-3 border-b border-border pb-3">
            <strong className="min-w-0 flex-1 break-words font-medium">{title}</strong>
            {/* Fix reason: it used to show the generic pending text "Needs attention", so you could not tell whether to update, install or confirm identity; it now uses the short status consistent with the project row. */}
            {presentation ? (
              <span className={presentation.foreground}>
                {intl.formatMessage(
                  { id: presentation.shortMessageId },
                  presentation.recovery?.values,
                )}
              </span>
            ) : null}
          </div>
          {host && presentation ? (
            <RemoteConnectionProgressSection
              host={host}
              status={presentation.status}
              error={error}
            />
          ) : null}
          {/* When the space next to the menu is narrow, horizontal labels would squeeze the path into one character per line; they are stacked vertically instead. */}
          <dl className="mt-3 grid grid-cols-1 gap-x-3 gap-y-2 @min-[16rem]/project-details:grid-cols-[auto_minmax(0,1fr)]">
            {/* The title already shows the project name, so the body keeps only the directory and remote connection info, to avoid repetition. */}
            {host ? (
              <>
                <dt className="text-remote-foreground-muted">
                  {msg("workspaceSidebar.projectDevice")}
                </dt>
                <dd className="break-words">{deviceName || remoteHostLabel(host)}</dd>
                <dt className="text-remote-foreground-muted">
                  {msg("workspaceSidebar.projectLine")}
                </dt>
                <dd>{msg(`remote.kind.${host.kind}`)}</dd>
                <dt className="text-remote-foreground-muted">
                  {msg("settings.source.connectionAddress")}
                </dt>
                <dd className="break-all font-mono">
                  {host.target ? formatRemoteProjectConnectionAddress(host.target) : "—"}
                </dd>
              </>
            ) : null}
            <dt className="text-remote-foreground-muted">{msg("workspaceSidebar.projectPath")}</dt>
            <dd className="min-w-0 break-all font-mono">
              {paths.length ? paths.map((path) => <div key={path}>{path}</div>) : "—"}
            </dd>
          </dl>
          {presentation?.status === "pending" && onOpenDeviceSettings ? (
            <button
              type="button"
              data-testid="remote-identity-device-settings"
              className={cn(
                "mt-3 flex w-full items-center gap-1.5 border-t border-border pt-3 text-left hover:underline",
                presentation.foreground,
              )}
              onClick={() => {
                setOpen(false);
                onOpenDeviceSettings();
              }}
            >
              <Settings aria-hidden="true" className="size-3.5" />
              <span className="min-w-0 flex-1 break-words">
                {msg(presentation.actionMessageId)}
              </span>
              <ChevronRight aria-hidden="true" className="size-3.5" />
            </button>
          ) : null}
        </div>
      </HoverCardContent>
    </HoverCard>
  );
}
