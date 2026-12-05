import { VENDOR_UI_ENABLED } from "@/vendorUiSwitch.js";
import { useSetInterfaceModeWithTelemetry } from "@/lib/appTelemetry.js";
import { SidebarNativeTooltip, ControlHintTooltip } from "@/ControlHintTooltip.js";
/* oxlint-disable eslint(max-lines) -- the footer aggregates account, theme, mode and shortcut menus. */
import type { Locale, UserInfo } from "@spark/shared";
import { memo, useCallback, useEffect, useState, type ReactNode } from "react";
import { DesktopCommandIds, LOCALE_NATIVE_NAMES, SELECTABLE_LOCALES } from "@spark/shared";
import {
  TID_LOGIN_MENU_ITEM,
  TID_LOGIN_TRIGGER,
  TID_LOGOUT_BUTTON,
  TID_TASK_SETTINGS_BUTTON,
} from "@spark/shared/test-ids";
import { Avatar, AvatarFallback, AvatarImage } from "@/components/ui/avatar.js";
import { cn } from "@/components/lib/utils.js";
import { Button } from "@/components/ui/button.js";
import { toast } from "@/components/ui/toast.js";
import { Badge } from "@/components/ui/badge.js";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuRadioGroup,
  DropdownMenuRadioItem,
  DropdownMenuSeparator,
  DropdownMenuShortcut,
  DropdownMenuSub,
  DropdownMenuSubContent,
  DropdownMenuSubTrigger,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu.js";
import {
  Copy,
  PencilRuler,
  Globe,
  Gift,
  LoaderCircle,
  LogInIcon,
  LogOut,
  Maximize,
  Palette,
  Settings,
  User,
  ZoomIn,
  ZoomOut,
} from "lucide-react";
import { usePlatform } from "@/hooks/usePlatform.js";
import { useLocalProfile, type LocalProfile } from "@/lib/localProfile.js";
import { useOpenRewards } from "@/rewards/RewardsProvider.js";
import { useSparkIntl } from "@/i18n/IntlProvider.js";
import { useShortcutCommandLabel } from "@/shortcuts/useShortcutBindings.js";
import { useSparkStore } from "@/store/StoreProvider.js";
import { normalizeInterfaceMode } from "@/lib/interfaceMode.js";
import type { Theme } from "@/useTheme.js";
import { WorkspaceWebRemoteControlTrigger } from "@/WorkspaceWebRemoteControlTrigger.js";
import { useOptionalServices } from "@/hooks/useServices.js";
import { useModelSelectionServiceView } from "@/hooks/useModelSelectionView.js";
import { resolveConfiguredAccountLabel } from "@/lib/modelProviderAvailability.js";
import {
  WorkspaceSidebarFooterPlanBadge,
  WorkspaceSidebarFooterUsageSummaryContent,
  useWorkspaceSidebarFooterUsageSummaryState,
} from "@/WorkspaceSidebarFooterUsageSummary.js";

const DESKTOP_ZOOM_MIN_LEVEL = -3;
const DESKTOP_ZOOM_MAX_LEVEL = 5;

function getSidebarProfileName(user?: UserInfo | null): string {
  const displayName = user?.displayName?.trim();
  if (displayName) {
    return displayName;
  }

  const username = user?.username?.trim();
  if (username) {
    return username;
  }

  return "Spark";
}

function getSidebarProfileBadge(
  user: UserInfo | null | undefined,
  formatMessage: ReturnType<typeof useSparkIntl>["intl"]["formatMessage"],
  configuredAccountLabel?: string | null,
  localProfile?: LocalProfile,
): string {
  if (user) {
    return getSidebarProfileName(user);
  }
  // v68: his local profile name counts as the account-holder name when signed out.
  if (localProfile?.name) {
    return localProfile.name;
  }
  // Providers the user configured themselves (API key, Ollama) count as an account.
  if (configuredAccountLabel) {
    return configuredAccountLabel;
  }

  return formatMessage({ id: "sidebar.profile.notLoggedIn" });
}

function getAvatarFallbackText(user: UserInfo | null | undefined): string {
  const source = user?.displayName?.trim() || user?.username?.trim() || "Z";
  return source[0]?.toUpperCase() ?? "Z";
}

export const WorkspaceSidebarFooter = memo(function WorkspaceSidebarFooterComponent({
  theme,
  localeMenuValue,
  onLocaleChange,
  onThemeChange,
  onSettingsButtonClick,
  onUsageClick,
  onUpgradeClick,
  onLogin,
  onLogout,
  settingsButtonMode = "settings",
  user,
  workspacePath,
  workspaceIdentity,
  workspaceRemoteSessionId,
  activeTaskId,
  isDesktop = false,
  banner,
  className,
}: {
  theme: Theme;
  localeMenuValue: Locale | "system";
  onLocaleChange: (value: string) => void;
  onThemeChange: (value: string) => void;
  onSettingsButtonClick?: () => void;
  onUsageClick?: () => void;
  onUpgradeClick?: Parameters<
    typeof WorkspaceSidebarFooterUsageSummaryContent
  >[0]["onUpgradeClick"];
  onLogin?: () => void;
  onLogout?: () => void;
  settingsButtonMode?: "settings" | "back";
  user?: UserInfo | null;
  workspacePath?: string;
  workspaceIdentity?: string;
  workspaceRemoteSessionId?: string;
  activeTaskId?: string | null;
  isDesktop?: boolean;
  banner?: ReactNode;
  className?: string;
}) {
  const { intl } = useSparkIntl();
  const platform = usePlatform();
  const openRewards = useOpenRewards();
  const interfaceMode = useSparkStore((state) => state.interfaceMode);
  const setInterfaceMode = useSetInterfaceModeWithTelemetry(platform, "app.profile");
  const zoomInShortcutLabel = useShortcutCommandLabel("zoomIn");
  const zoomOutShortcutLabel = useShortcutCommandLabel("zoomOut");
  const resetZoomShortcutLabel = useShortcutCommandLabel("resetZoom");
  const isRestoringOAuthSession = useSparkStore((state) => state.isRestoringOAuthSession);
  const optionalServices = useOptionalServices();
  const accountSelectionRead = useModelSelectionServiceView(
    optionalServices?.modelSelectionService,
    Boolean(optionalServices),
  );
  const configuredAccountLabel = resolveConfiguredAccountLabel(
    accountSelectionRead.state.status === "ready" ? accountSelectionRead.state.view : null,
  );
  const localProfile = useLocalProfile();
  const profileBadge = getSidebarProfileBadge(
    user,
    intl.formatMessage,
    configuredAccountLabel,
    localProfile,
  );
  const avatarFallbackText = getAvatarFallbackText(user);
  const avatarKey =
    user?.avatarUrl ?? user?.id ?? (localProfile.photoDataUrl ? "local-photo" : "guest");
  const showAuthRestoreLoading = !user && isRestoringOAuthSession;
  const usageSummaryState = useWorkspaceSidebarFooterUsageSummaryState({
    enabled: true,
    workspaceIdentity,
    workspacePath,
  });
  const copyUserId = async () => {
    if (!user?.id) return;
    try {
      await navigator.clipboard.writeText(user.id);
      toast(intl.formatMessage({ id: "sidebar.profile.userIdCopied" }));
    } catch {
      toast(intl.formatMessage({ id: "sidebar.profile.userIdCopyFailed" }));
    }
  };
  const profileContent = (
    <>
      <Avatar key={avatarKey} size="default">
        {user?.avatarUrl ? (
          <AvatarImage src={user.avatarUrl} alt={profileBadge} />
        ) : localProfile.photoDataUrl ? (
          <AvatarImage src={localProfile.photoDataUrl} alt={profileBadge} />
        ) : null}
        <AvatarFallback className="bg-background text-foreground">
          {user ? (
            avatarFallbackText
          ) : localProfile.name ? (
            localProfile.name.trim()[0]?.toUpperCase()
          ) : showAuthRestoreLoading ? (
            <>
              {/* Bugfix: before OAuth startup restore settled, the footer used to show the logged-out avatar directly,
                  and users easily misjudged "still verifying" as "already signed out".
                  A loading icon is used here to express "confirming state" clearly, and the final state is shown after the restore succeeds or fails. */}
              <LoaderCircle className="size-4 animate-spin" />
              <span className="sr-only">{intl.formatMessage({ id: "common.loading" })}</span>
            </>
          ) : (
            <User className="size-4" />
          )}
        </AvatarFallback>
      </Avatar>
      <div className="min-w-0 flex-1 overflow-hidden text-left">
        <div className="flex min-w-0 items-center gap-1.5">
          <span className="min-w-0 truncate text-ui-base font-semibold text-foreground">
            {profileBadge}
          </span>
        </div>
      </div>
    </>
  );
  const settingsButtonLabel =
    settingsButtonMode === "back"
      ? intl.formatMessage({ id: "workspace.backToWorkspace" })
      : intl.formatMessage({ id: "settings.title" });
  const usageButtonClick = onUsageClick ?? onSettingsButtonClick;
  const [profileMenuOpen, setProfileMenuOpen] = useState(false);
  const [desktopZoomLevel, setDesktopZoomLevel] = useState(0);
  const runDesktopZoomCommand = useCallback(
    (command: (typeof DesktopCommandIds)["ZoomIn" | "ZoomOut" | "ResetZoom"]) => {
      void platform.executeDesktopCommand(command);
    },
    [platform],
  );

  useEffect(() => {
    if (!isDesktop) {
      setDesktopZoomLevel(0);
      return;
    }

    let isCancelled = false;
    void platform.getDesktopZoomLevel?.().then((state) => {
      if (!isCancelled && Number.isFinite(state.zoomLevel)) {
        setDesktopZoomLevel(state.zoomLevel);
      }
    });

    const dispose = platform.onDesktopZoomLevelChanged?.((state) => {
      if (Number.isFinite(state.zoomLevel)) {
        setDesktopZoomLevel(state.zoomLevel);
      }
    });

    return () => {
      isCancelled = true;
      dispose?.();
    };
  }, [isDesktop, platform]);

  const canResetDesktopZoom = desktopZoomLevel !== 0;
  const canZoomIn = desktopZoomLevel < DESKTOP_ZOOM_MAX_LEVEL;
  const canZoomOut = desktopZoomLevel > DESKTOP_ZOOM_MIN_LEVEL;

  return (
    // The footer is reused by Settings; page-specific margins are passed in by callers, avoiding changes to the shared default style.
    <footer className={cn("flex shrink-0 flex-col gap-2.5 px-4 pt-2 pb-4", className)}>
      {banner}
      <div className="flex min-w-0 gap-2">
        <DropdownMenu open={profileMenuOpen} onOpenChange={setProfileMenuOpen}>
          <DropdownMenuTrigger asChild>
            {/* Bugfix: the avatar and Login used to be bound directly to the login action, so users could not open preferences from here.
              This block is now changed into a unified settings menu entry, with login/logout left in the menu items, which makes the interaction responsibilities clearer. */}
            <Button
              type="button"
              variant="ghost"
              size={"lg"}
              className="min-w-0 flex-1 justify-start gap-2 overflow-hidden rounded-tl-2xl rounded-bl-2xl border-0 pl-0"
              data-testid={TID_LOGIN_TRIGGER}
              aria-label={profileBadge}
            >
              {/* Bugfix: Button defaults to shrink-0 with whitespace-nowrap, so a very long username would push the footer out of the sidebar.
                Both the trigger button and the text column are allowed to shrink here, and only the username itself is truncated to a single line. */}
              {profileContent}
            </Button>
          </DropdownMenuTrigger>
          {/* Bugfix: the menu content stays mounted, to avoid rebuilding the footer's internal state every time the avatar menu is clicked. */}
          <DropdownMenuContent
            align="start"
            className="w-max min-w-50 max-w-[calc(100vw-2rem)]"
            forceMount
          >
            {user ? (
              <>
                <div
                  data-testid="profile-menu-header"
                  className="flex max-w-80 items-center gap-2 px-2 py-1.5"
                >
                  <Avatar key={avatarKey} size="default">
                    {user.avatarUrl ? (
                      <AvatarImage src={user.avatarUrl} alt={profileBadge} />
                    ) : null}
                    <AvatarFallback className="bg-background text-foreground">
                      {avatarFallbackText}
                    </AvatarFallback>
                  </Avatar>
                  <div className="flex min-w-0 flex-1 flex-col">
                    <div className="flex min-w-0 items-center gap-1.5">
                      <span
                        data-testid="profile-menu-name"
                        className="truncate text-ui-base font-medium"
                      >
                        {profileBadge}
                      </span>
                      <span
                        data-testid="profile-menu-plan"
                        className="flex shrink-0 [&>span]:border-border/50 [&>span]:bg-transparent [&>span]:font-normal"
                      >
                        <WorkspaceSidebarFooterPlanBadge state={usageSummaryState} />
                      </span>
                    </div>
                    {user.id ? (
                      <div className="flex min-w-0 items-center gap-1 text-ui-sm text-foreground-subtle">
                        <span data-testid="profile-menu-id" className="min-w-0 truncate">
                          {intl.formatMessage({ id: "sidebar.profile.accountId" }, { id: user.id })}
                        </span>
                        <DropdownMenuItem
                          asChild
                          className="data-[highlighted]:bg-transparent data-[highlighted]:hover:bg-menu-hover data-[highlighted]:focus-visible:bg-menu-hover"
                          onSelect={(event) => {
                            event.preventDefault();
                            void copyUserId();
                          }}
                        >
                          <SidebarNativeTooltip>
                            <Button
                              type="button"
                              variant="ghost"
                              size="icon-xs"
                              data-testid="copy-user-id"
                              className="min-h-0 p-0 text-foreground-subtle"
                              aria-label={intl.formatMessage({ id: "sidebar.profile.copyUserId" })}
                              title={intl.formatMessage({ id: "sidebar.profile.copyUserId" })}
                            >
                              <Copy className="size-3" />
                            </Button>
                          </SidebarNativeTooltip>
                        </DropdownMenuItem>
                      </div>
                    ) : null}
                  </div>
                </div>
                <DropdownMenuSeparator />
              </>
            ) : null}
            <DropdownMenuSub>
              <DropdownMenuSubTrigger>
                <Globe className="size-4" />
                {intl.formatMessage({ id: "settings.locale" })}
              </DropdownMenuSubTrigger>
              <DropdownMenuSubContent className="w-48">
                <DropdownMenuRadioGroup value={localeMenuValue} onValueChange={onLocaleChange}>
                  <DropdownMenuRadioItem value="system">
                    {intl.formatMessage({
                      id: "sidebar.settings.systemDefault",
                    })}
                  </DropdownMenuRadioItem>
                  {/* Language options show each language's own name (LOCALE_NATIVE_NAMES) and are not translated with the UI language. */}
                  {SELECTABLE_LOCALES.map((locale) => (
                    <DropdownMenuRadioItem key={locale} value={locale} lang={locale}>
                      {LOCALE_NATIVE_NAMES[locale]}
                    </DropdownMenuRadioItem>
                  ))}
                </DropdownMenuRadioGroup>
              </DropdownMenuSubContent>
            </DropdownMenuSub>
            <DropdownMenuSub>
              <DropdownMenuSubTrigger>
                <Palette className="size-4" />
                {intl.formatMessage({ id: "settings.themeMode" })}
              </DropdownMenuSubTrigger>
              <DropdownMenuSubContent className="w-48">
                <DropdownMenuRadioGroup value={theme} onValueChange={onThemeChange}>
                  <DropdownMenuRadioItem value="system">
                    {intl.formatMessage({
                      id: "sidebar.settings.systemDefault",
                    })}
                  </DropdownMenuRadioItem>
                  <DropdownMenuRadioItem value="zai-dark">
                    {intl.formatMessage({
                      id: "sidebar.settings.theme.zai-dark",
                    })}
                  </DropdownMenuRadioItem>
                  <DropdownMenuRadioItem value="zai-light">
                    {intl.formatMessage({
                      id: "sidebar.settings.theme.zai-light",
                    })}
                  </DropdownMenuRadioItem>
                </DropdownMenuRadioGroup>
              </DropdownMenuSubContent>
            </DropdownMenuSub>
            <DropdownMenuSub>
              <DropdownMenuSubTrigger>
                <PencilRuler className="size-4" />
                {intl.formatMessage({ id: "settings.interfaceMode" })}
              </DropdownMenuSubTrigger>
              <DropdownMenuSubContent className="w-48">
                <DropdownMenuRadioGroup
                  value={interfaceMode}
                  onValueChange={(value) => setInterfaceMode(normalizeInterfaceMode(value))}
                >
                  <DropdownMenuRadioItem value="coding">
                    {intl.formatMessage({ id: "settings.interfaceMode.coding" })}
                  </DropdownMenuRadioItem>
                  <DropdownMenuRadioItem value="office">
                    {intl.formatMessage({ id: "settings.interfaceMode.office" })}
                  </DropdownMenuRadioItem>
                </DropdownMenuRadioGroup>
              </DropdownMenuSubContent>
            </DropdownMenuSub>
            {/* Shortcut settings (a58fdef series): the zoom submenu label reads the effective table, and follows right away after the settings page rebinds */}
            {/* Bugfix: when ecc6952 consolidated the duplicate zoom submenus, it mistakenly left the one after language, making the menu order
                language → zoom → theme; the account menu group order is fixed as language → theme → UI mode → zoom → usage → login/logout,
                so the only copy (reading the effective table) is moved back before the usage summary here.
                staging's 1d3179cb83 made the same move independently (same position, missing this comment and the JSX indentation),
                so keep this version on merge, and do not add a second zoom submenu. */}
            {isDesktop ? (
              <DropdownMenuSub>
                <DropdownMenuSubTrigger>
                  <ZoomIn className="size-4" />
                  {intl.formatMessage({ id: "sidebar.settings.interfaceZoom" })}
                </DropdownMenuSubTrigger>
                <DropdownMenuSubContent className="w-50">
                  <DropdownMenuItem
                    disabled={!canZoomIn}
                    onSelect={() => runDesktopZoomCommand(DesktopCommandIds.ZoomIn)}
                  >
                    <ZoomIn className="size-4" />
                    {intl.formatMessage({ id: "titleBar.menu.view.zoomIn" })}
                    <DropdownMenuShortcut>{zoomInShortcutLabel}</DropdownMenuShortcut>
                  </DropdownMenuItem>
                  <DropdownMenuItem
                    disabled={!canZoomOut}
                    onSelect={() => runDesktopZoomCommand(DesktopCommandIds.ZoomOut)}
                  >
                    <ZoomOut className="size-4" />
                    {intl.formatMessage({ id: "titleBar.menu.view.zoomOut" })}
                    <DropdownMenuShortcut>{zoomOutShortcutLabel}</DropdownMenuShortcut>
                  </DropdownMenuItem>
                  <DropdownMenuItem
                    disabled={!canResetDesktopZoom}
                    onSelect={() => runDesktopZoomCommand(DesktopCommandIds.ResetZoom)}
                  >
                    <Maximize className="size-4" />
                    {intl.formatMessage({ id: "titleBar.menu.view.actualSize" })}
                    <DropdownMenuShortcut>{resetZoomShortcutLabel}</DropdownMenuShortcut>
                  </DropdownMenuItem>
                </DropdownMenuSubContent>
              </DropdownMenuSub>
            ) : null}
            {/* Bugfix: the upgrade entry state no longer takes the menu open/close as its lifecycle boundary. */}
            {VENDOR_UI_ENABLED ? (
              <WorkspaceSidebarFooterUsageSummaryContent
                state={usageSummaryState}
                onUsageClick={usageButtonClick}
                onUpgradeClick={onUpgradeClick}
              />
            ) : null}
            {VENDOR_UI_ENABLED && user ? (
              <DropdownMenuItem onSelect={() => openRewards?.()} data-testid="rewards-menu-item">
                <Gift className="size-4" />
                {intl.formatMessage({ id: "rewards.menuTitle" })}
                <Badge
                  data-testid="rewards-reward-badge"
                  className="-ml-0.5 h-auto border-0 px-1.5 py-0.5 text-ui-sm leading-none bg-[var(--color-plugin-paid-plan-badge)] text-[var(--color-plugin-paid-plan-badge-foreground)]"
                >
                  {intl.formatMessage({ id: "rewards.menuBadge" })}
                </Badge>
              </DropdownMenuItem>
            ) : null}
            {onLogin && !user ? (
              <>
                <DropdownMenuSeparator />
                <DropdownMenuItem
                  onSelect={configuredAccountLabel && onSettingsButtonClick ? onSettingsButtonClick : onLogin}
                  data-testid={TID_LOGIN_MENU_ITEM}
                >
                  <LogInIcon className="size-4" />
                  {intl.formatMessage({
                    id: configuredAccountLabel ? "sidebar.profile.manageModels" : "app.login",
                  })}
                </DropdownMenuItem>
              </>
            ) : null}
            {onLogout ? <DropdownMenuSeparator /> : null}
            {onLogout ? (
              <DropdownMenuItem onSelect={onLogout} data-testid={TID_LOGOUT_BUTTON}>
                <LogOut className="size-4" />
                {intl.formatMessage({ id: "app.logout" })}
              </DropdownMenuItem>
            ) : null}
          </DropdownMenuContent>
        </DropdownMenu>
        <div className="flex shrink-0 items-center gap-1.5">
          {isDesktop && workspacePath ? (
            <WorkspaceWebRemoteControlTrigger
              workspacePath={workspacePath}
              workspaceIdentity={workspaceIdentity}
              remoteSessionId={workspaceRemoteSessionId}
              initialTaskId={activeTaskId ?? undefined}
              compact
            />
          ) : null}
          <ControlHintTooltip title={settingsButtonLabel}>
            <Button
              type="button"
              variant="ghost"
              size="icon-lg"
              data-testid={TID_TASK_SETTINGS_BUTTON}
              aria-label={settingsButtonLabel}
              disabled={!onSettingsButtonClick}
              onClick={onSettingsButtonClick}
            >
              <Settings className="size-4" />
            </Button>
          </ControlHintTooltip>
        </div>
      </div>
    </footer>
  );
});
