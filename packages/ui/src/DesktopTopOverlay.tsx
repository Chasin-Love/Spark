import { SidebarTooltipProvider } from "@/ControlHintTooltip.js";
import type { IPlatformService, UpdateStatePayload } from "@spark/shared";
import { cn } from "@/components/lib/utils.js";
import {
  ArrowLeftIcon,
  ArrowRightIcon,
  MessageCirclePlus,
  PanelLeftClose,
  PanelLeftOpen,
} from "lucide-react";
import { useSparkIntl } from "@/i18n/IntlProvider.js";
import { UpdateStatusButton } from "@/UpdateStatusButton.js";
import { DesktopTopOverlayActionButton } from "@/DesktopTopOverlayActionButton.js";
import { SparkStartupLogoBadge } from "@/root/RootStartupLoading.js";
import {
  createWindowsCaptionControlsStyle,
  WINDOWS_CAPTION_CONTROLS_RIGHT_INSET_VAR,
} from "@/windowCaptionControls.js";

import {
  DropdownMenu,
  DropdownMenuCheckboxItem,
  DropdownMenuContent,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu.js";
import { useRef, useState } from "react";
import { isTopBarAutoHideEnabled, useTopBarRevealed } from "@/topBarAutoHide.js";
import type { ReactNode } from "react";

interface DesktopTopOverlayProps {
  workspaceAbsPath: string;
  isMacDesktop?: boolean;
  isMacFullscreen?: boolean;
  isWindowsDesktop?: boolean;
  isDesktop?: boolean;
  macWindowControlsLeftPaddingPx?: number;
  windowsWindowControlsRightPaddingPx?: number;
  isSidebarVisible: boolean;
  /** Zen-style auto-hide mode state + switch (right-click the toggle button). */
  sidebarAutoHide?: boolean;
  /** Merged top row: the icon group sits at the top of the floating sidebar and shows only while it is revealed. */
  compactLeftGroup?: boolean;
  sidebarFloatingRevealed?: boolean;
  onToggleSidebarAutoHide?: () => void;
  /** Auto-hide hover zone extension: hovering the top-left toggle counts as edge contact. */
  onSidebarToggleHover?: () => void;
  /** Cancels the edge hover-intent when the pointer leaves the toggle for elsewhere. */
  onSidebarToggleHoverLeave?: () => void;
  updateReadyVersion: string | null;
  updateState: UpdateStatePayload | null;
  toggleSidebarShortcutLabel: string;
  newTaskShortcutLabel: string;
  goBackShortcutLabel: string;
  goForwardShortcutLabel: string;
  canTaskNavBack: boolean;
  canTaskNavForward: boolean;
  canGoBack: boolean;
  canGoForward: boolean;
  showNewTaskButton?: boolean;
  appLogoUrl: string;
  platform: IPlatformService;
  onToggleSidebar: () => void;
  onCreateTask: () => void;
  onGoBack: () => void;
  onGoForward: () => void;
  hideTaskNavigationButtons?: boolean;
  newTaskDisabledReason?: string;
}

export function DesktopTopOverlay({
  workspaceAbsPath: _workspaceAbsPath,
  isMacDesktop,
  isMacFullscreen,
  isWindowsDesktop,
  isDesktop,
  macWindowControlsLeftPaddingPx,
  windowsWindowControlsRightPaddingPx,
  isSidebarVisible,
  sidebarAutoHide,
  compactLeftGroup = false,
  sidebarFloatingRevealed = false,
  onToggleSidebarAutoHide,
  onSidebarToggleHover,
  onSidebarToggleHoverLeave,
  updateReadyVersion,
  updateState,
  toggleSidebarShortcutLabel,
  newTaskShortcutLabel,
  goBackShortcutLabel,
  goForwardShortcutLabel,
  canTaskNavBack,
  canTaskNavForward,
  canGoBack: _canGoBack,
  canGoForward: _canGoForward,
  showNewTaskButton,
  appLogoUrl: _appLogoUrl,
  platform,
  onToggleSidebar,
  onCreateTask,
  onGoBack,
  onGoForward,
  hideTaskNavigationButtons = false,
  newTaskDisabledReason,
}: DesktopTopOverlayProps) {
  const { intl } = useSparkIntl();
  const SidebarToggleIcon = isSidebarVisible ? PanelLeftClose : PanelLeftOpen;
  const isLinuxDesktop = Boolean(isDesktop && !isMacDesktop && !isWindowsDesktop);
  const usesCustomCaptionArea = isWindowsDesktop || isLinuxDesktop;
  const autoHideEnabled = usesCustomCaptionArea && isTopBarAutoHideEnabled();
  const topBarRevealed = useTopBarRevealed(autoHideEnabled);
  const toggleSidebarTitle = intl.formatMessage({
    id: "workspaceSidebar.toggleSidebar",
  });
  const sidebarAutoHideTitle = intl.formatMessage({
    id: "workspaceSidebar.autoHide",
  });
  // Right-click affordance (same gesture Zen uses on its toolbar): opens a small
  // menu with the auto-hide switch. Left click stays a pure open/close toggle, so
  // the controlled menu only opens when the context menu asked for it.
  const [sidebarMenuOpen, setSidebarMenuOpen] = useState(false);
  const sidebarMenuViaContextRef = useRef(false);
  const wrapSidebarToggle = (button: ReactNode) =>
    onToggleSidebarAutoHide ? (
      <DropdownMenu
        open={sidebarMenuOpen}
        onOpenChange={(next) => {
          if (next && !sidebarMenuViaContextRef.current) return;
          sidebarMenuViaContextRef.current = false;
          setSidebarMenuOpen(next);
        }}
      >
        <DropdownMenuTrigger asChild>
          <span
            className="inline-flex"
            onContextMenu={(event) => {
              event.preventDefault();
              sidebarMenuViaContextRef.current = true;
              setSidebarMenuOpen(true);
            }}
          >
            {button}
          </span>
        </DropdownMenuTrigger>
        <DropdownMenuContent align="start" sideOffset={6}>
          <DropdownMenuCheckboxItem
            checked={sidebarAutoHide === true}
            onCheckedChange={() => onToggleSidebarAutoHide()}
          >
            {sidebarAutoHideTitle}
          </DropdownMenuCheckboxItem>
        </DropdownMenuContent>
      </DropdownMenu>
    ) : (
      button
    );
  const newTaskTitle = intl.formatMessage({ id: "sidebar.newTask" });
  const taskBackTitle = intl.formatMessage({ id: "taskNav.back" });
  const taskForwardTitle = intl.formatMessage({ id: "taskNav.forward" });
  const isNewTaskButtonVisible = showNewTaskButton ?? !isSidebarVisible;
  const macTopOverlayPaddingStyle =
    isMacDesktop && !isMacFullscreen && Number.isFinite(macWindowControlsLeftPaddingPx)
      ? { paddingLeft: `${Math.round(macWindowControlsLeftPaddingPx ?? 96)}px` }
      : undefined;
  const windowsTopOverlayPaddingStyle = isWindowsDesktop
    ? {
        ...createWindowsCaptionControlsStyle(windowsWindowControlsRightPaddingPx),
        paddingRight: WINDOWS_CAPTION_CONTROLS_RIGHT_INSET_VAR,
      }
    : undefined;
  const topOverlayWidthStyle = isSidebarVisible
    ? { width: "var(--workspace-sidebar-panel-width)" }
    : undefined;

  const overlay = (
    <SidebarTooltipProvider>
      <div
        style={topOverlayWidthStyle}
        className={cn(
          "@container/topoverlayer pointer-events-none absolute h-14 flex left-0 top-0 z-20 w-fit",
          // With the auto-hide bar the header is an opaque z-30 row; keep these left controls above it,
          // and never hide them with the bar (logo, back/forward, sidebar toggle stay reachable like WhatsApp desktop).
          autoHideEnabled && "z-[45]",
          // Inside the floating sidebar: no own fade or visibility. It moves with the sidebar as one layer.
          compactLeftGroup && "z-[45]",
          // The tool group counts each platform's top padding and 1px border, aligning with the Header center line.
          // v76: the bar is in-layout again (8px strip growing to 36px); the left group hangs over the strip as before v73.
          usesCustomCaptionArea && "mt-px",
          isWindowsDesktop ? "top-0" : isLinuxDesktop && "top-1",
        )}
      >
        <div
          style={{
            ...macTopOverlayPaddingStyle,
            ...windowsTopOverlayPaddingStyle,
          }}
          className={cn(
            "flex items-center",
            isMacDesktop && "h-14",
            // v67: the Windows floating bar is 36px now; its left group matches so both sides sit on one line.
            usesCustomCaptionArea && (isWindowsDesktop ? "h-9" : "h-12"),
            // The Windows/Linux tool group counts 4px outer padding and 1px border, shifting 5px right from the 8px left margin.
            usesCustomCaptionArea && "pl-3 ml-px",
            isMacDesktop &&
              (isMacFullscreen ? (!isSidebarVisible ? "pl-5 pt-1" : "pl-3 pt-1") : "pt-1"),
          )}
        >
          <div
            className={cn(
              // Top overlay buttons each carry no-drag, but the outer container itself still hovers above the window title area.
              // On such overlays Electron hit-tests the drag region by the parent first, swallowing clicks into window dragging.
              // Here the whole interaction container is marked no-drag together, ensuring expand/collapse and new task all click reliably.
              "pointer-events-auto flex items-center gap-1 shrink-0 [app-region:no-drag] transition-[background-color,box-shadow] duration-200",
              // While the bar is collapsed the controls float over the page, so give them a soft pill background.
              autoHideEnabled && !topBarRevealed && !compactLeftGroup && "rounded-xl bg-background/80 px-1 backdrop-blur-sm",
            )}
          >
            {usesCustomCaptionArea &&
              wrapSidebarToggle(
                <DesktopTopOverlayActionButton
                  title={toggleSidebarTitle}
                  shortcut={toggleSidebarShortcutLabel}
                  ariaLabel={toggleSidebarTitle}
                  testId="desktop-top-logo-sidebar-toggle"
                  buttonClassName="group relative overflow-hidden rounded-lg"
                  onClick={onToggleSidebar}
                  onMouseEnter={onSidebarToggleHover}
                  onMouseLeave={onSidebarToggleHoverLeave}
                >
                  <span
                    aria-hidden="true"
                    data-desktop-logo-visual
                    className="flex size-5 items-center justify-center transition-opacity duration-150 group-hover:opacity-0 group-focus-visible:opacity-0"
                  >
                    <SparkStartupLogoBadge size="titlebar" animated={false} />
                  </span>
                  <SidebarToggleIcon className="absolute inset-0 m-auto size-4 opacity-0 transition-opacity duration-150 group-hover:opacity-100 group-focus-visible:opacity-100" />
                </DesktopTopOverlayActionButton>,
              )}

            {isMacDesktop &&
              wrapSidebarToggle(
                <DesktopTopOverlayActionButton
                  title={toggleSidebarTitle}
                  shortcut={toggleSidebarShortcutLabel}
                  ariaLabel={toggleSidebarTitle}
                  onClick={onToggleSidebar}
                  onMouseEnter={onSidebarToggleHover}
                  onMouseLeave={onSidebarToggleHoverLeave}
                >
                  <SidebarToggleIcon className="size-4" />
                </DesktopTopOverlayActionButton>,
              )}

            {/* The top-left space on remote-control mobile is limited, and task back/forward would crowd and overlap the main actions here.*/}
            {hideTaskNavigationButtons ? null : (
              <>
                <DesktopTopOverlayActionButton
                  title={taskBackTitle}
                  shortcut={goBackShortcutLabel}
                  ariaLabel={taskBackTitle}
                  testId="desktop-top-nav-back"
                  disabled={!canTaskNavBack}
                  onClick={onGoBack}
                >
                  <ArrowLeftIcon className="size-4" />
                </DesktopTopOverlayActionButton>
                <DesktopTopOverlayActionButton
                  title={taskForwardTitle}
                  shortcut={goForwardShortcutLabel}
                  ariaLabel={taskForwardTitle}
                  disabled={!canTaskNavForward}
                  onClick={onGoForward}
                >
                  <ArrowRightIcon className="size-4" />
                </DesktopTopOverlayActionButton>
              </>
            )}

            <div
              aria-hidden={!isNewTaskButtonVisible}
              className={cn(
                // A width animation would keep triggering layout after the sidebar has settled, and the full view is affected too; here it only fades in/out.
                "inline-flex overflow-hidden transition-opacity duration-300 ease-out",
                isNewTaskButtonVisible ? "w-7 opacity-100" : "pointer-events-none w-0 opacity-0",
              )}
            >
              <DesktopTopOverlayActionButton
                title={newTaskDisabledReason ?? newTaskTitle}
                shortcut={newTaskShortcutLabel}
                ariaLabel={newTaskTitle}
                disabled={Boolean(newTaskDisabledReason)}
                onClick={onCreateTask}
              >
                <MessageCirclePlus className="size-4" />
              </DesktopTopOverlayActionButton>
            </div>

            {/* <div className="flex items-center [app-region:no-drag]"> */}
            {/* After the sidebar collapses, the update button used to be hidden together with the expanded-state container width threshold.
                  But the collapsed state itself now gathers the actions into the top floating layer; if this still relied on the sidebar width check,
                  the user would fail to see the update button exactly when the global entry is needed most.
                  So the expanded state keeps using the container query, and the collapsed state forces it to show. */}
            <UpdateStatusButton
              platform={platform}
              version={updateReadyVersion}
              updateState={updateState}
              isMacDesktop={isMacDesktop}
              isWindowsDesktop={isWindowsDesktop}
            />
            {/* </div> */}
          </div>
        </div>
      </div>
    </SidebarTooltipProvider>
  );
  return overlay;
}
