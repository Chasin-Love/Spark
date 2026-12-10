import { PreinstalledToolsDialog } from "@/preinstalled-tools/index.js";
import { useState } from "react";
import { DesktopCommandIds } from "@spark/shared";
import {
  TID_WORKSPACE_HELP_MENU_RESOURCE_MANAGER,
  TID_WORKSPACE_HELP_MENU_TRIGGER,
} from "@spark/shared/test-ids";
import {
  ActivityIcon,
  BookOpenIcon,
  CircleHelpIcon,
  CopyIcon,
  DownloadIcon,
  LightbulbIcon,
  InfoIcon,
  MessageSquareIcon,
  UsersIcon,
  RefreshCwIcon,
  ShieldAlertIcon,
} from "lucide-react";
import { Badge } from "@/components/ui/badge.js";
import { Button } from "@/components/ui/button.js";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu.js";
import { cn } from "@/components/lib/utils.js";
import { ControlHintTooltip } from "@/ControlHintTooltip.js";
import { useFeedbackStore } from "@/feedback/feedbackStore.js";
import { useDesktopUpdateMenu } from "@/hooks/useDesktopUpdateMenu.js";
import { usePlatform } from "@/hooks/usePlatform.js";
import { useVulnerabilityReportUrl } from "@/hooks/useVulnerabilityReportUrl.js";
import { useSparkIntl } from "@/i18n/IntlProvider.js";
import { createHelpMenuActionHandlers } from "@/lib/helpMenuActions.js";
import {
  SPARK_FEEDBACK_AVAILABLE,
  SPARK_PRODUCT_DOCS_AVAILABLE,
} from "@/lib/productDocs.js";
import { toast } from "@/components/ui/toast.js";

// Help menu look: roomier rows, muted icons that light up on hover, and groups separated by
// space instead of lines (a line used to show above the first row when entries above it are hidden).
const HELP_ITEM_CLASS = "gap-2.5 py-1.5";
const HELP_ITEM_GROUP_START_CLASS = "gap-2.5 py-1.5 mt-1.5";
const HELP_ICON_CLASS =
  "size-4 text-foreground-subtle group-data-[highlighted]/dropdown-menu-item:text-foreground";

export function WorkspaceHelpMenuButton({
  className,
  isDesktop = false,
}: {
  className?: string;
  /**
   * Whether this is desktop. Injected by the mount site instead of sniffed inside the component: the Web IPlatformService stub also implements
   * executeDesktopCommand (a no-op), and judging by it would give the Web end a "resource manager" that does nothing when clicked.
   */
  isDesktop?: boolean;
}) {
  const { intl } = useSparkIntl();
  const platform = usePlatform();
  const [open, setOpen] = useState(false);
  const [preinstalledToolsOpen, setPreinstalledToolsOpen] = useState(false);
  const { url: vulnerabilityReportUrl, loading: vulnerabilityReportLoading } =
    useVulnerabilityReportUrl(open);
  const updateMenu = useDesktopUpdateMenu(isDesktop);
  const openFeedbackSubmit = useFeedbackStore((state) => state.openSubmit);
  const openFeatureRequest = useFeedbackStore(
    (state) => state.openFeatureRequest,
  );
  const helpMenuLabel = intl.formatMessage({ id: "workspaceHeader.help.menu" });
  const helpMenuActions = createHelpMenuActionHandlers({
    platform,
    intl,
    openSubmit: openFeedbackSubmit,
  });
  const handleOpenCommunity = () => {
    void platform.openCommunity();
  };
  const handleOpenResourceManager = () => {
    void platform.executeDesktopCommand(DesktopCommandIds.OpenResourceManager);
  };

  const handleShowAbout = () => {
    void platform.executeDesktopCommand(DesktopCommandIds.ShowAbout);
  };

  const handleCopyDeviceMid = async () => {
    try {
      const deviceMid = platform.getDeviceId();
      if (
        !deviceMid ||
        typeof navigator === "undefined" ||
        !navigator.clipboard?.writeText
      ) {
        throw new Error("clipboard unavailable");
      }
      await navigator.clipboard.writeText(deviceMid);
      toast(intl.formatMessage({ id: "workspaceHeader.help.deviceMidCopied" }));
    } catch {
      toast(
        intl.formatMessage({ id: "workspaceHeader.help.deviceMidCopyFailed" }),
      );
    }
  };

  return (
    <>
      <DropdownMenu open={open} onOpenChange={setOpen}>
        <ControlHintTooltip title={helpMenuLabel} side="bottom">
          <DropdownMenuTrigger asChild>
            <Button
              type="button"
              variant="ghost"
              size="icon-md"
              // The Settings page absolutely positions the help button above Electron's top drag region.
              // Relying only on the outer container's no-drag, the real trigger can still have its clicks swallowed by the title bar's drag area.
              className={cn(
                "text-foreground hover:bg-hover hover:text-foreground [app-region:no-drag]",
                className,
              )}
              aria-label={helpMenuLabel}
              data-testid={TID_WORKSPACE_HELP_MENU_TRIGGER}
            >
              <CircleHelpIcon className="size-4" />
            </Button>
          </DropdownMenuTrigger>
        </ControlHintTooltip>
        <DropdownMenuContent
          align="end"
          className="min-w-0 w-max [&_[data-slot=dropdown-menu-item]]:pr-6"
        >
          {SPARK_PRODUCT_DOCS_AVAILABLE ? (
            <DropdownMenuItem
              className={HELP_ITEM_CLASS}
              onSelect={helpMenuActions.openProductDocs}
            >
              <BookOpenIcon className={HELP_ICON_CLASS} />
              {intl.formatMessage({ id: "workspaceHeader.help.docs" })}
            </DropdownMenuItem>
          ) : null}
          {SPARK_FEEDBACK_AVAILABLE ? (
            <>
              <DropdownMenuItem
                className={HELP_ITEM_CLASS}
                onSelect={handleOpenCommunity}
              >
                <UsersIcon className={HELP_ICON_CLASS} />
                {intl.formatMessage({ id: "workspaceHeader.help.community" })}
              </DropdownMenuItem>
              <DropdownMenuItem
                className={HELP_ITEM_CLASS}
                onSelect={helpMenuActions.openIssueReport}
              >
                <MessageSquareIcon className={HELP_ICON_CLASS} />
                {intl.formatMessage({ id: "workspaceHeader.help.issueReport" })}
              </DropdownMenuItem>
              {vulnerabilityReportLoading || vulnerabilityReportUrl ? (
                <DropdownMenuItem
                  className={HELP_ITEM_CLASS}
                  disabled={vulnerabilityReportLoading}
                  aria-busy={vulnerabilityReportLoading}
                  onSelect={
                    vulnerabilityReportUrl
                      ? () => platform.openExternal(vulnerabilityReportUrl)
                      : undefined
                  }
                >
                  <ShieldAlertIcon className={HELP_ICON_CLASS} />
                  {intl.formatMessage({
                    id: "workspaceHeader.help.reportVulnerability",
                  })}
                </DropdownMenuItem>
              ) : null}
              <DropdownMenuItem
                className={HELP_ITEM_CLASS}
                onSelect={openFeatureRequest}
              >
                <LightbulbIcon className={HELP_ICON_CLASS} />
                {intl.formatMessage({
                  id: "workspaceHeader.help.productRequest",
                })}
              </DropdownMenuItem>
            </>
          ) : null}
          {/* Windows/Linux have no native menu bar, and the self-drawn title bar arrow menu has also been taken offline,
            so Explorer can only be entered from here; the Web side has no such window and does not render it. */}
          {isDesktop ? (
            <>
              {SPARK_PRODUCT_DOCS_AVAILABLE || SPARK_FEEDBACK_AVAILABLE ? (
                <DropdownMenuSeparator />
              ) : null}
              {/* The standalone export entry was removed; the original menu action is reused, keeping packaging, system locating and hints consistent. */}
              <DropdownMenuItem
                className={HELP_ITEM_CLASS}
                onSelect={helpMenuActions.exportLogs}
              >
                <DownloadIcon className={HELP_ICON_CLASS} />
                {intl.formatMessage({ id: "titleBar.menu.help.exportLogs" })}
              </DropdownMenuItem>
              <DropdownMenuItem
                className={HELP_ITEM_CLASS}
                onSelect={handleCopyDeviceMid}
              >
                <CopyIcon className={HELP_ICON_CLASS} />
                {intl.formatMessage({
                  id: "workspaceHeader.help.copyDeviceMid",
                })}
              </DropdownMenuItem>
              <DropdownMenuItem
                className={HELP_ITEM_GROUP_START_CLASS}
                data-testid={TID_WORKSPACE_HELP_MENU_RESOURCE_MANAGER}
                onSelect={handleOpenResourceManager}
              >
                <ActivityIcon className={HELP_ICON_CLASS} />
                {intl.formatMessage({
                  id: "titleBar.menu.help.resourceManager",
                })}
              </DropdownMenuItem>
              <DropdownMenuItem
                className={HELP_ITEM_CLASS}
                data-testid="workspace-help-menu-preinstalled-tools"
                onSelect={() => setPreinstalledToolsOpen(true)}
              >
                <DownloadIcon className={HELP_ICON_CLASS} />
                {intl.formatMessage({ id: "preinstalledTools.title" })}
              </DropdownMenuItem>
              {updateMenu.visible ? (
                <DropdownMenuItem
                  className={HELP_ITEM_GROUP_START_CLASS}
                  disabled={updateMenu.disabled}
                  onSelect={updateMenu.checkForUpdates}
                >
                  <RefreshCwIcon className={HELP_ICON_CLASS} />
                  {updateMenu.labelId === "desktopMenu.help.restartToUpdate" ? (
                    <>
                      <span className="whitespace-nowrap">
                        {intl.formatMessage({
                          id: "desktopMenu.help.restartUpdateAction",
                        })}
                      </span>
                      <Badge
                        variant="secondary"
                        className="h-4 px-1.5 py-0 bg-success/10 text-success"
                      >
                        {updateMenu.labelValues?.version}
                      </Badge>
                    </>
                  ) : (
                    intl.formatMessage(
                      { id: updateMenu.labelId },
                      updateMenu.labelValues,
                    )
                  )}
                </DropdownMenuItem>
              ) : null}
              <DropdownMenuItem
                className={
                  updateMenu.visible
                    ? HELP_ITEM_CLASS
                    : HELP_ITEM_GROUP_START_CLASS
                }
                onSelect={handleShowAbout}
              >
                <InfoIcon className={HELP_ICON_CLASS} />
                {intl.formatMessage({ id: "titleBar.menu.help.about" })}
              </DropdownMenuItem>
            </>
          ) : null}
        </DropdownMenuContent>
      </DropdownMenu>
      {isDesktop ? (
        <PreinstalledToolsDialog
          open={preinstalledToolsOpen}
          onOpenChange={setPreinstalledToolsOpen}
        />
      ) : null}
    </>
  );
}
