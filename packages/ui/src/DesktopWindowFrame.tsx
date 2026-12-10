import { memo, type ReactNode } from "react";
import { cn } from "@/components/lib/utils.js";

export const DesktopWindowFrame = memo(function DesktopWindowFrameComponent({
  title: _title,
  children,
  actions: _actions,
  tabBar: _tabBar,
  isDesktop = false,
  isMacDesktop = false,
  isWindowsDesktop = false,
  headerTestId: _headerTestId,
  showHeader: _showHeader = isDesktop,
}: {
  title: string;
  children: ReactNode;
  topBar?: ReactNode;
  actions?: ReactNode;
  /** The tab bar slot, rendered after the title inside the header */
  tabBar?: ReactNode;
  isDesktop?: boolean;
  isMacDesktop?: boolean;
  isWindowsDesktop?: boolean;
  headerTestId?: string;
  showHeader?: boolean;
}) {
  const isLinuxDesktop = isDesktop && !isMacDesktop && !isWindowsDesktop;
  const usesOpaqueRootSurface = !isDesktop || isWindowsDesktop || isLinuxDesktop;

  return (
    <div
      className={cn(
        // A mobile browser's 100vh counts the address bar area into page height,
        // easily squeezing the remote-control page's bottom input out of the visible area. Dynamic viewport height follows browser chrome collapsing; desktop visuals are unchanged.
        "box-border flex h-dvh flex-col overflow-hidden border-border text-foreground",
        // A Linux BrowserWindow's opaque base color would restore the outermost layer to square corners.
        // The 16px shell with the 12px inner panel and 4px inset forms concentric circles. A Linux compositor may briefly lose
        // the overflow corner radius during native drag/resize, so an equal-radius clip-path additionally fixes compositing clipping; both zero out together when maximized.
        isLinuxDesktop &&
          "rounded-[16px] [clip-path:inset(0_round_16px)] platform-linux-window-maximized:rounded-none platform-linux-window-maximized:[clip-path:inset(0)]",
        // Web/Windows/Linux have no macOS vibrancy backing the transparent layer,
        // and keeping the translucent alt background would blend with the browser or system window base color into abnormal gray blocks.
        isWindowsDesktop
          ? "bg-[var(--spark-frame-color)]"
          : usesOpaqueRootSurface
            ? "bg-background-win-alt"
            : "bg-background-alt",
      )}
      data-desktop-window-frame="true"
      style={{
        paddingTop: "var(--spark-overscan-top, 0px)",
        paddingRight: "var(--spark-overscan-right, 0px)",
        paddingBottom: "var(--spark-overscan-bottom, 0px)",
        paddingLeft: "var(--spark-overscan-left, 0px)",
      }}
    >
      <div className="relative flex-1 min-h-0 w-full">{children}</div>
    </div>
  );
});
