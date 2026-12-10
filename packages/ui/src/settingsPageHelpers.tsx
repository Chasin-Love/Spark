/* oxlint-disable eslint(max-lines) -- the settings helper aggregates the app general, Agent behavior and auto-archive settings. */
import type {
  AppToolSearchMode,
  IntegratedTerminalShellOption,
  IntegratedTerminalShellSelection,
  LocalePreference,
  SparkInteractionBehavior,
} from "@spark/shared";
import {
  USER_SELECTABLE_TOOL_SEARCH_MODES,
  appToolSearchModeSchema,
  DEFAULT_LEAN_TOOLS_MODE,
  describeFirstPromptSize,
  leanToolsModeSchema,
  type LeanToolsMode,
  DEFAULT_APP_TOOL_SEARCH_MODE,
  LOCALE_NATIVE_NAMES,
  REPLY_LANGUAGE_MAX_LENGTH,
  SELECTABLE_LOCALES,
} from "@spark/shared";
import {
  TID_SETTINGS_ASK_USER_QUESTION_AUTO_RESOLUTION_SWITCH,
  TID_SETTINGS_NATIVE_SEARCH_SWITCH,
  TID_SETTINGS_REPLY_LANGUAGE_INPUT,
  TID_SETTINGS_TOOL_SEARCH_SELECT,
  TID_SETTINGS_TOOL_SEARCH_OPTION,
  TID_SETTINGS_TOTAL_TOKENS_REMINDER_SWITCH,
  TID_SETTINGS_AGENT_ALWAYS_BACKGROUND_SWITCH,
} from "@spark/shared/test-ids";
import { useState, useCallback, useEffect } from "react";
import type { IPlatformService } from "@spark/shared";
import {
  TID_SETTINGS_LOCALE_SELECT_ITEM,
  TID_SETTINGS_LOCALE_SELECT_TRIGGER,
  testId,
} from "@spark/shared/test-ids";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select.js";
import { Switch } from "@/components/ui/switch.js";
import { Input } from "@/components/ui/input.js";
import { Button } from "@/components/ui/button.js";
import { toast } from "@/components/ui/toast.js";
import { SettingsGroupCard, SettingsRow } from "@/settings/SettingsPageParts.js";
import { DataBaseDirControl } from "@/settings/DataBaseDirControl.js";
import { useSparkIntl } from "@/i18n/IntlProvider.js";
import { useOptionalServices } from "@/hooks/useServices.js";
import { usePlatform } from "@/hooks/usePlatform.js";
import { isImeComposingKeyEvent } from "@/lib/imeComposition.js";
import { logger } from "@/logger.js";
import { ProactiveSuggestionsSetting } from "@/settings/ProactiveSuggestionsSetting.js";
import { CafeModeSetting } from "@/settings/CafeModeSetting.js";
import { HideNotificationContentSetting } from "@/settings/HideNotificationContentSetting.js";
import { SidebarAutoHideSetting } from "@/settings/SidebarAutoHideSetting.js";
import { StartWithNewChatSetting } from "@/settings/StartWithNewChatSetting.js";
import { BuildLabelSetting } from "@/settings/BuildLabelSetting.js";
import { ProfileSettingsCard } from "@/settings/ProfileSettingsCard.js";
import { SparkUsageSetting } from "@/settings/SparkUsageSetting.js";
import { SetupTimeLimitSetting } from "@/settings/SetupTimeLimitSetting.js";
import { VendorEngineSetting } from "@/settings/VendorEngineSetting.js";
import { AiCommentWatchSetting } from "@/settings/AiCommentWatchSetting.js";
import { PrivateUpdateCheckSetting } from "@/settings/PrivateUpdateCheckSetting.js";
import { WelcomeAnimationSetting, WelcomeCaptureSetting } from "@/settings/WelcomeAnimationSetting.js";
import { PluginAutoRecommendationSetting } from "@/settings/PluginAutoRecommendationSetting.js";
import { DynamicWorkflowModeSetting } from "@/settings/DynamicWorkflowModeSetting.js";
import { normalizeInterfaceMode, type InterfaceMode } from "@/lib/interfaceMode.js";
import {
  createSettingsPageConfig,
  resolveSettingsSectionForPlatform,
  SETTINGS_SECTION_GROUPS,
  SETTINGS_SECTIONS,
  isSettingsSectionAvailable,
  type SettingsSectionId,
} from "@/settings/settingsPageConfig.js";

export type { Locale, LocalePreference } from "@spark/shared";
export { type SettingsSectionId };
export { createSettingsPageConfig, resolveSettingsSectionForPlatform };
export { SETTINGS_SECTION_GROUPS, SETTINGS_SECTIONS };
export { isSettingsSectionAvailable };

const TASK_AUTO_ARCHIVE_DAY_OPTIONS = [3, 7, 14, 30] as const;
const SPARK_INTERACTION_BEHAVIOR_OPTIONS: readonly SparkInteractionBehavior[] = ["queue", "guide"];

/**
 * Archive preferences and the archive list are shown together; the setting values and save actions stay owned by SettingsPage.
 * Bugfix: disabling the duration while off would force users to enable archiving first, and the old threshold might take effect immediately; allow saving the duration first and then enabling.
 */
export function TaskAutoArchiveSettings({
  taskAutoArchiveEnabled,
  taskAutoArchiveOlderThanDays,
  onTaskAutoArchiveEnabledChange,
  onTaskAutoArchiveOlderThanDaysChange,
}: {
  taskAutoArchiveEnabled: boolean;
  taskAutoArchiveOlderThanDays: number;
  onTaskAutoArchiveEnabledChange: (enabled: boolean) => Promise<void>;
  onTaskAutoArchiveOlderThanDaysChange: (days: number) => Promise<void>;
}) {
  const { intl } = useSparkIntl();
  return (
    <SettingsGroupCard>
      <SettingsRow
        searchId="settings.taskAutoArchive"
        controlLayout="wide"
        label={intl.formatMessage({ id: "settings.taskAutoArchive" })}
        description={intl.formatMessage({
          id: "settings.taskAutoArchiveDescription",
        })}
        control={
          <Switch
            data-testid="archive-auto-archive-switch"
            aria-label={intl.formatMessage({ id: "settings.taskAutoArchive" })}
            checked={taskAutoArchiveEnabled}
            onCheckedChange={(checked) => {
              void onTaskAutoArchiveEnabledChange(checked);
            }}
          />
        }
      />
      <SettingsRow
        searchId="settings.taskAutoArchiveDays"
        controlLayout="wide"
        label={intl.formatMessage({ id: "settings.taskAutoArchiveDays" })}
        description={intl.formatMessage({
          id: "settings.taskAutoArchiveDaysDescription",
        })}
        control={
          <Select
            value={String(taskAutoArchiveOlderThanDays)}
            onValueChange={(value) => {
              void onTaskAutoArchiveOlderThanDaysChange(Number(value));
            }}
          >
            <SelectTrigger
              data-testid="archive-auto-archive-days"
              aria-label={intl.formatMessage({ id: "settings.taskAutoArchiveDays" })}
              size="lg"
              className="w-full min-w-0 justify-between"
            >
              <SelectValue />
            </SelectTrigger>
            <SelectContent>
              {TASK_AUTO_ARCHIVE_DAY_OPTIONS.map((days) => (
                <SelectItem key={days} value={String(days)}>
                  {intl.formatMessage({
                    id: `settings.taskAutoArchiveDays.option.${days}`,
                  })}
                </SelectItem>
              ))}
            </SelectContent>
          </Select>
        }
      />
    </SettingsGroupCard>
  );
}

export function GeneralSectionContent({
  localePreference,
  interfaceMode = "coding",
  setInterfaceMode = () => {},
  notificationEnabled,
  notificationSoundEnabled,
  closeToTrayOnWindows,
  keepAwakeWhileRunning = false,
  mobilePushEnabled = true,
  onMobilePushEnabledChange = async () => {},
  desktopChromiumHardwareAccelerationEnabled = true,
  receivePreviewUpdates,
  autoDownloadAndInstallUpdates,
  dataBaseDir,
  terminalInheritSystemProfile = true,
  terminalFontFamily = "",
  integratedTerminalShell = { mode: "auto" },
  integratedTerminalShellOptions = [],
  httpProxy = "",
  httpProxyNoProxy = "",
  httpProxyCaCertPath = "",
  defaultHomeDir,
  isDesktop,
  isWindowsDesktop,
  isLinuxDesktop,
  linuxCloseToTray,
  showIntegratedTerminalShell = false,
  setLocalePreference,
  setNotificationEnabled,
  setNotificationSoundEnabled,
  onDataBaseDirChange,
  onSelectDataBaseDir,
  onTerminalInheritSystemProfileChange = async () => {},
  onTerminalFontFamilyChange = async () => {},
  onIntegratedTerminalShellChange = async () => {},
  onHttpProxyChange = async () => {},
  onHttpProxyNoProxyChange = async () => {},
  onHttpProxyCaCertPathChange = async () => {},
  onCloseToTrayOnWindowsChange,
  onKeepAwakeWhileRunningChange = async () => {},
  onDesktopChromiumHardwareAccelerationChange = async () => {},
  onReceivePreviewUpdatesChange,
  onAutoDownloadAndInstallUpdatesChange,
  onOpenOnboardingDialog,
}: {
  localePreference: LocalePreference;
  interfaceMode?: InterfaceMode;
  setInterfaceMode?: (mode: InterfaceMode) => void;
  notificationEnabled: boolean;
  notificationSoundEnabled: boolean;
  closeToTrayOnWindows: boolean;
  keepAwakeWhileRunning?: boolean;
  /** Switch for this machine's offline push reporting (spec: docs/web-remote-control/mobile-event-push.md 6.4), shown on desktop only */
  mobilePushEnabled?: boolean;
  onMobilePushEnabledChange?: (enabled: boolean) => Promise<void>;
  desktopChromiumHardwareAccelerationEnabled?: boolean;
  receivePreviewUpdates: boolean;
  autoDownloadAndInstallUpdates: boolean;
  dataBaseDir: string;
  terminalInheritSystemProfile: boolean;
  terminalFontFamily: string;
  integratedTerminalShell?: IntegratedTerminalShellSelection;
  integratedTerminalShellOptions?: IntegratedTerminalShellOption[];
  httpProxy?: string;
  httpProxyNoProxy?: string;
  httpProxyCaCertPath?: string;
  defaultHomeDir: string;
  isDesktop?: boolean;
  isWindowsDesktop?: boolean;
  /** Linux desktop (isDesktop and not win/mac); the close-to-tray setting is shown adaptively by capability on Linux */
  isLinuxDesktop?: boolean;
  /** Linux close-to-tray capability state (spec: docs/desktop/linux-close-to-tray.md); not passed on Windows */
  linuxCloseToTray?: {
    /** Capability probing, or confirmed unavailable; the switch is locked */
    disabled: boolean;
    /** Confirmed unavailable (the description text switches to "No system tray provided") */
    unavailable: boolean;
    /** GNOME-family desktop without a tray (append the AppIndicator extension install hint) */
    gnomeLikeHint: boolean;
  };
  showIntegratedTerminalShell?: boolean;
  platform?: IPlatformService;
  setLocalePreference: (locale: LocalePreference) => void;
  setNotificationEnabled: (enabled: boolean) => void;
  setNotificationSoundEnabled: (enabled: boolean) => void;
  onDataBaseDirChange: (dir: string) => Promise<void>;
  onSelectDataBaseDir: () => Promise<string | null>;
  onTerminalInheritSystemProfileChange: (enabled: boolean) => Promise<void>;
  onTerminalFontFamilyChange: (fontFamily: string) => Promise<void>;
  onIntegratedTerminalShellChange?: (selection: IntegratedTerminalShellSelection) => Promise<void>;
  onHttpProxyChange?: (httpProxy: string) => Promise<void>;
  onHttpProxyNoProxyChange?: (noProxy: string) => Promise<void>;
  onHttpProxyCaCertPathChange?: (caCertPath: string) => Promise<void>;
  onCloseToTrayOnWindowsChange: (enabled: boolean) => Promise<void>;
  onKeepAwakeWhileRunningChange?: (enabled: boolean) => Promise<void>;
  onDesktopChromiumHardwareAccelerationChange?: (enabled: boolean) => Promise<void>;
  onReceivePreviewUpdatesChange: (enabled: boolean) => Promise<void>;
  onAutoDownloadAndInstallUpdatesChange: (enabled: boolean) => Promise<void>;
  onOpenOnboardingDialog: () => void;
}) {
  const { intl } = useSparkIntl();
  const hasServices = Boolean(useOptionalServices());
  // Some SSR unit tests render this component directly with slimmed-down props, and after new terminal settings are added the old helpers may not pass values in sync.
  // Here the runtime default is backstopped to "inherit system profile", to avoid undefined.trim() breaking unrelated tests.
  const [localTerminalFontFamily, setLocalTerminalFontFamily] = useState(terminalFontFamily);

  useEffect(() => {
    setLocalTerminalFontFamily(terminalFontFamily);
  }, [terminalFontFamily]);

  const normalizedTerminalFontFamily = localTerminalFontFamily.trim();
  const isTerminalFontFamilyDirty = normalizedTerminalFontFamily !== terminalFontFamily;
  const integratedTerminalShellValue =
    integratedTerminalShell.mode === "shell" ? integratedTerminalShell.id : "auto";
  const selectedIntegratedTerminalShellOption =
    integratedTerminalShell.mode === "shell"
      ? (integratedTerminalShellOptions.find(
          (option) => option.id === integratedTerminalShell.id,
        ) ?? {
          dialect: integratedTerminalShell.dialect,
          id: integratedTerminalShell.id,
          label: integratedTerminalShell.label,
          path: integratedTerminalShell.path,
          source: "system" as const,
        })
      : undefined;
  const visibleIntegratedTerminalShellOptions = selectedIntegratedTerminalShellOption
    ? [
        selectedIntegratedTerminalShellOption,
        ...integratedTerminalShellOptions.filter(
          (option) => option.id !== selectedIntegratedTerminalShellOption.id,
        ),
      ]
    : integratedTerminalShellOptions;

  const handleTerminalFontFamilySave = useCallback(async () => {
    await onTerminalFontFamilyChange(normalizedTerminalFontFamily);
  }, [normalizedTerminalFontFamily, onTerminalFontFamilyChange]);

  const handleIntegratedTerminalShellChange = useCallback(
    async (value: string) => {
      if (value === "auto") {
        await onIntegratedTerminalShellChange({ mode: "auto" });
        return;
      }
      const option = visibleIntegratedTerminalShellOptions.find(
        (candidate) => candidate.id === value,
      );
      if (!option) {
        return;
      }
      await onIntegratedTerminalShellChange({
        mode: "shell",
        dialect: option.dialect,
        id: option.id,
        label: option.label,
        path: option.path,
      });
    },
    [onIntegratedTerminalShellChange, visibleIntegratedTerminalShellOptions],
  );

  const [localHttpProxy, setLocalHttpProxy] = useState(httpProxy);

  useEffect(() => {
    setLocalHttpProxy(httpProxy);
  }, [httpProxy]);

  const normalizedHttpProxy = localHttpProxy.trim();
  const isHttpProxyDirty = normalizedHttpProxy !== httpProxy;

  const handleHttpProxySave = useCallback(async () => {
    await onHttpProxyChange(normalizedHttpProxy);
  }, [normalizedHttpProxy, onHttpProxyChange]);

  const [localHttpProxyNoProxy, setLocalHttpProxyNoProxy] = useState(httpProxyNoProxy);

  useEffect(() => {
    setLocalHttpProxyNoProxy(httpProxyNoProxy);
  }, [httpProxyNoProxy]);

  const normalizedHttpProxyNoProxy = localHttpProxyNoProxy
    .split(",")
    .map((token) => token.trim())
    .filter(Boolean)
    .join(",");
  const isHttpProxyNoProxyDirty = normalizedHttpProxyNoProxy !== httpProxyNoProxy;

  const handleHttpProxyNoProxySave = useCallback(async () => {
    await onHttpProxyNoProxyChange(normalizedHttpProxyNoProxy);
  }, [normalizedHttpProxyNoProxy, onHttpProxyNoProxyChange]);

  const [localHttpProxyCaCertPath, setLocalHttpProxyCaCertPath] = useState(httpProxyCaCertPath);

  useEffect(() => {
    setLocalHttpProxyCaCertPath(httpProxyCaCertPath);
  }, [httpProxyCaCertPath]);

  const normalizedHttpProxyCaCertPath = localHttpProxyCaCertPath.trim();
  const isHttpProxyCaCertPathDirty = normalizedHttpProxyCaCertPath !== httpProxyCaCertPath;

  const handleHttpProxyCaCertPathSave = useCallback(async () => {
    await onHttpProxyCaCertPathChange(normalizedHttpProxyCaCertPath);
  }, [normalizedHttpProxyCaCertPath, onHttpProxyCaCertPathChange]);

  return (
    <div className="space-y-4">
      {/* v68: his profile (name + photo) shows at the sidebar bottom; edited here. */}
      <ProfileSettingsCard />
      <SettingsGroupCard>
        <SettingsRow
          searchId="settings.locale"
          label={intl.formatMessage({ id: "settings.locale" })}
          description={intl.formatMessage({ id: "settings.localeDescription" })}
          control={
            <Select
              value={localePreference}
              onValueChange={(value) => setLocalePreference(value as LocalePreference)}
            >
              <SelectTrigger
                size="lg"
                className="w-[260px] min-w-0 justify-between"
                data-testid={TID_SETTINGS_LOCALE_SELECT_TRIGGER}
              >
                <SelectValue />
              </SelectTrigger>
              <SelectContent>
                <SelectItem
                  value="system"
                  data-testid={testId(TID_SETTINGS_LOCALE_SELECT_ITEM, "system")}
                >
                  {intl.formatMessage({ id: "settings.locale.system" })}
                </SelectItem>
                {/* Language options show each language's own name (LOCALE_NATIVE_NAMES) and are not translated with the UI language. */}
                {SELECTABLE_LOCALES.map((locale) => (
                  <SelectItem
                    key={locale}
                    value={locale}
                    lang={locale}
                    data-testid={testId(TID_SETTINGS_LOCALE_SELECT_ITEM, locale)}
                  >
                    {LOCALE_NATIVE_NAMES[locale]}
                  </SelectItem>
                ))}
              </SelectContent>
            </Select>
          }
        />
      </SettingsGroupCard>

      <SettingsGroupCard>
        <SettingsRow
          searchId="settings.interfaceMode"
          controlLayout="wide"
          label={intl.formatMessage({ id: "settings.interfaceMode" })}
          description={intl.formatMessage({ id: "settings.interfaceMode.description" })}
          control={
            <Select
              value={interfaceMode}
              onValueChange={(value) => setInterfaceMode(normalizeInterfaceMode(value))}
            >
              <SelectTrigger
                size="lg"
                className="w-full min-w-0 sm:w-64"
                aria-label={intl.formatMessage({ id: "settings.interfaceMode" })}
              >
                <SelectValue />
              </SelectTrigger>
              <SelectContent>
                <SelectItem value="coding">
                  {intl.formatMessage({ id: "settings.interfaceMode.coding" })}
                </SelectItem>
                <SelectItem value="office">
                  {intl.formatMessage({ id: "settings.interfaceMode.office" })}
                </SelectItem>
              </SelectContent>
            </Select>
          }
        />
        {hasServices ? <ProactiveSuggestionsSetting /> : null}
        {hasServices ? <VendorEngineSetting /> : null}
        {hasServices ? <AiCommentWatchSetting /> : null}
        {hasServices ? <PrivateUpdateCheckSetting /> : null}
        {hasServices ? <WelcomeAnimationSetting /> : null}
        {hasServices ? <WelcomeCaptureSetting /> : null}
        {hasServices ? <SetupTimeLimitSetting /> : null}
        {hasServices ? <CafeModeSetting /> : null}
        <HideNotificationContentSetting />
        <SidebarAutoHideSetting />
        <StartWithNewChatSetting />
        <BuildLabelSetting />
      </SettingsGroupCard>

      <SettingsGroupCard>
        <SparkUsageSetting />
      </SettingsGroupCard>

      <SettingsGroupCard>
        <SettingsRow
          searchId="settings.terminalProfile"
          label={intl.formatMessage({ id: "settings.terminalProfile" })}
          description={intl.formatMessage({ id: "settings.terminalProfileDescription" })}
          control={
            <Switch
              checked={terminalInheritSystemProfile}
              onCheckedChange={(checked) => {
                void onTerminalInheritSystemProfileChange(checked);
              }}
            />
          }
        />
        <SettingsRow
          searchId="settings.terminalFontFamily"
          label={intl.formatMessage({ id: "settings.terminalFontFamily" })}
          description={intl.formatMessage({ id: "settings.terminalFontFamilyDescription" })}
          control={
            <Button
              type="button"
              size="lg"
              disabled={!isTerminalFontFamilyDirty}
              onClick={() => void handleTerminalFontFamilySave()}
            >
              {intl.formatMessage({ id: "settings.dataBaseDirSave" })}
            </Button>
          }
          detail={
            <Input
              size="lg"
              value={localTerminalFontFamily}
              placeholder={intl.formatMessage({
                id: "settings.terminalFontFamilyPlaceholder",
              })}
              onChange={(event) => {
                setLocalTerminalFontFamily(event.currentTarget.value);
              }}
              onKeyDown={(event) => {
                if (event.key === "Enter" && isTerminalFontFamilyDirty) {
                  void handleTerminalFontFamilySave();
                }
              }}
              className="max-w-[520px] font-mono"
            />
          }
        />
        {showIntegratedTerminalShell ? (
          <SettingsRow
            searchId="settings.integratedTerminalShell"
            label={intl.formatMessage({ id: "settings.integratedTerminalShell" })}
            description={intl.formatMessage({
              id: "settings.integratedTerminalShellDescription",
            })}
            control={
              <Select
                value={integratedTerminalShellValue}
                onValueChange={(value) => {
                  void handleIntegratedTerminalShellChange(value);
                }}
              >
                <SelectTrigger size="lg" className="w-[260px] min-w-0 justify-between">
                  <SelectValue />
                </SelectTrigger>
                <SelectContent>
                  <SelectItem value="auto">
                    {intl.formatMessage({ id: "settings.integratedTerminalShell.auto" })}
                  </SelectItem>
                  {visibleIntegratedTerminalShellOptions.map((option) => (
                    <SelectItem key={option.id} value={option.id}>
                      {option.label}
                    </SelectItem>
                  ))}
                </SelectContent>
              </Select>
            }
          />
        ) : null}
      </SettingsGroupCard>

      <SettingsGroupCard>
        <SettingsRow
          searchId="settings.httpProxy"
          label={intl.formatMessage({ id: "settings.httpProxy" })}
          description={intl.formatMessage({ id: "settings.httpProxyDescription" })}
          control={
            <Button
              type="button"
              size="lg"
              disabled={!isHttpProxyDirty}
              onClick={() => void handleHttpProxySave()}
            >
              {intl.formatMessage({ id: "settings.dataBaseDirSave" })}
            </Button>
          }
          detail={
            <Input
              size="lg"
              value={localHttpProxy}
              placeholder={intl.formatMessage({
                id: "settings.httpProxyPlaceholder",
              })}
              onChange={(event) => {
                setLocalHttpProxy(event.currentTarget.value);
              }}
              onKeyDown={(event) => {
                if (event.key === "Enter" && isHttpProxyDirty) {
                  void handleHttpProxySave();
                }
              }}
              className="max-w-[520px] font-mono"
            />
          }
        />
        {/* No Proxy and the HTTP proxy together decide the same egress policy, so it must sit right below the proxy address.*/}
        <SettingsRow
          searchId="settings.httpProxyNoProxy"
          label={intl.formatMessage({ id: "settings.httpProxyNoProxy" })}
          description={intl.formatMessage({
            id: "settings.httpProxyNoProxyDescription",
          })}
          control={
            <Button
              type="button"
              size="lg"
              disabled={!isHttpProxyNoProxyDirty}
              onClick={() => void handleHttpProxyNoProxySave()}
            >
              {intl.formatMessage({ id: "settings.dataBaseDirSave" })}
            </Button>
          }
          detail={
            <Input
              size="lg"
              value={localHttpProxyNoProxy}
              placeholder={intl.formatMessage({
                id: "settings.httpProxyNoProxyPlaceholder",
              })}
              onChange={(event) => {
                setLocalHttpProxyNoProxy(event.currentTarget.value);
              }}
              onKeyDown={(event) => {
                if (event.key === "Enter" && isHttpProxyNoProxyDirty) {
                  void handleHttpProxyNoProxySave();
                }
              }}
              className="max-w-[520px] font-mono"
            />
          }
        />
        {/* The custom CA belongs to the same network egress policy as the HTTP proxy, so it must sit in the same card as the proxy input.*/}
        <SettingsRow
          searchId="settings.httpProxyCaCertPath"
          label={intl.formatMessage({ id: "settings.httpProxyCaCertPath" })}
          description={intl.formatMessage({
            id: "settings.httpProxyCaCertPathDescription",
          })}
          control={
            <Button
              type="button"
              size="lg"
              disabled={!isHttpProxyCaCertPathDirty}
              onClick={() => void handleHttpProxyCaCertPathSave()}
            >
              {intl.formatMessage({ id: "settings.dataBaseDirSave" })}
            </Button>
          }
          detail={
            <Input
              size="lg"
              value={localHttpProxyCaCertPath}
              placeholder={intl.formatMessage({
                id: "settings.httpProxyCaCertPathPlaceholder",
              })}
              onChange={(event) => {
                setLocalHttpProxyCaCertPath(event.currentTarget.value);
              }}
              onKeyDown={(event) => {
                if (event.key === "Enter" && isHttpProxyCaCertPathDirty) {
                  void handleHttpProxyCaCertPathSave();
                }
              }}
              className="max-w-[520px] font-mono"
            />
          }
        />
      </SettingsGroupCard>

      <SettingsGroupCard>
        {isDesktop ? (
          <>
            <SettingsRow
              searchId="settings.desktopChromiumHardwareAcceleration"
              label={intl.formatMessage({
                id: "settings.desktopChromiumHardwareAcceleration",
              })}
              description={intl.formatMessage({
                id: "settings.desktopChromiumHardwareAccelerationDescription",
              })}
              control={
                <Switch
                  aria-label={intl.formatMessage({
                    id: "settings.desktopChromiumHardwareAcceleration",
                  })}
                  checked={desktopChromiumHardwareAccelerationEnabled}
                  onCheckedChange={(checked) => {
                    void onDesktopChromiumHardwareAccelerationChange(checked);
                  }}
                />
              }
            />
            <SettingsRow
              searchId="settings.receivePreviewUpdates"
              label={intl.formatMessage({ id: "settings.receivePreviewUpdates" })}
              description={intl.formatMessage({
                id: "settings.receivePreviewUpdatesDescription",
              })}
              control={
                <Switch
                  aria-label={intl.formatMessage({ id: "settings.receivePreviewUpdates" })}
                  checked={receivePreviewUpdates}
                  onCheckedChange={(checked) => {
                    void onReceivePreviewUpdatesChange(checked);
                  }}
                />
              }
            />
            <SettingsRow
              searchId="settings.autoDownloadAndInstallUpdates"
              label={intl.formatMessage({
                id: "settings.autoDownloadAndInstallUpdates",
              })}
              description={intl.formatMessage({
                id: "settings.autoDownloadAndInstallUpdatesDescription",
              })}
              control={
                <Switch
                  aria-label={intl.formatMessage({
                    id: "settings.autoDownloadAndInstallUpdates",
                  })}
                  checked={autoDownloadAndInstallUpdates}
                  onCheckedChange={(checked) => {
                    void onAutoDownloadAndInstallUpdatesChange(checked);
                  }}
                />
              }
            />
          </>
        ) : null}
        <SettingsRow
          searchId="settings.notification"
          label={intl.formatMessage({ id: "settings.notification" })}
          description={intl.formatMessage({
            id: "settings.notificationDescription",
          })}
          control={
            <Switch checked={notificationEnabled} onCheckedChange={setNotificationEnabled} />
          }
        />
        <SettingsRow
          searchId="settings.notificationSound"
          label={intl.formatMessage({ id: "settings.notificationSound" })}
          description={intl.formatMessage({
            id: "settings.notificationSoundDescription",
          })}
          control={
            <Switch
              checked={notificationSoundEnabled}
              disabled={!notificationEnabled}
              onCheckedChange={setNotificationSoundEnabled}
            />
          }
        />
        {isDesktop ? (
          <SettingsRow
            searchId="settings.mobilePush"
            label={intl.formatMessage({ id: "settings.mobilePush" })}
            description={intl.formatMessage({ id: "settings.mobilePushDescription" })}
            control={
              <Switch
                aria-label={intl.formatMessage({ id: "settings.mobilePush" })}
                data-testid="settings-mobile-push-switch"
                checked={mobilePushEnabled}
                onCheckedChange={(checked) => {
                  void onMobilePushEnabledChange(checked);
                }}
              />
            }
          />
        ) : null}
        {isWindowsDesktop || isLinuxDesktop ? (
          <SettingsRow
            searchId="settings.closeToTrayOnWindows"
            label={intl.formatMessage({ id: "settings.closeToTrayOnWindows" })}
            description={
              linuxCloseToTray?.unavailable
                ? linuxCloseToTray.gnomeLikeHint
                  ? `${intl.formatMessage({ id: "settings.closeToTrayUnavailable" })} ${intl.formatMessage({ id: "settings.closeToTrayGnomeHint" })}`
                  : intl.formatMessage({ id: "settings.closeToTrayUnavailable" })
                : intl.formatMessage({
                    id: "settings.closeToTrayOnWindowsDescription",
                  })
            }
            control={
              <Switch
                checked={closeToTrayOnWindows}
                // On Linux, lock when tray capability is unknown (probing) or confirmed unavailable, to prevent an accidental enable that loses contact after the window closes
                //（spec：docs/desktop/linux-close-to-tray.md）。
                disabled={Boolean(linuxCloseToTray?.disabled)}
                onCheckedChange={(checked) => {
                  void onCloseToTrayOnWindowsChange(checked);
                }}
              />
            }
          />
        ) : null}
        {isDesktop ? (
          <SettingsRow
            searchId="settings.keepAwakeWhileRunning"
            label={intl.formatMessage({ id: "settings.keepAwakeWhileRunning" })}
            description={intl.formatMessage({
              id: "settings.keepAwakeWhileRunningDescription",
            })}
            control={
              <Switch
                aria-label={intl.formatMessage({
                  id: "settings.keepAwakeWhileRunning",
                })}
                checked={keepAwakeWhileRunning}
                onCheckedChange={(checked) => {
                  void onKeepAwakeWhileRunningChange(checked);
                }}
              />
            }
          />
        ) : null}
      </SettingsGroupCard>

      <SettingsGroupCard>
        <SettingsRow
          searchId="settings.dataBaseDir"
          label={intl.formatMessage({ id: "settings.dataBaseDir" })}
          description={intl.formatMessage({
            id: "settings.dataBaseDirDescription",
          })}
          control={
            <DataBaseDirControl
              dataBaseDir={dataBaseDir}
              defaultHomeDir={defaultHomeDir}
              onDataBaseDirChange={onDataBaseDirChange}
              onSelectDataBaseDir={onSelectDataBaseDir}
            />
          }
        />
      </SettingsGroupCard>

      <SettingsGroupCard>
        <SettingsRow
          searchId="settings.onboarding"
          label={intl.formatMessage({ id: "settings.onboarding" })}
          description={intl.formatMessage({
            id: "settings.onboardingDescription",
          })}
          control={
            <Button type="button" size="lg" variant="outline" onClick={onOpenOnboardingDialog}>
              {intl.formatMessage({ id: "settings.onboardingOpen" })}
            </Button>
          }
        />
      </SettingsGroupCard>
    </div>
  );
}

/**
 * Agent reply language (docs/i18n/agent-reply-language.md). The value is held by Main: written through platform.setReplyLanguage,
 * after Main writes to disk it broadcasts settings-changed, and `value` refreshes with this machine's settings snapshot. Saved on blur or Enter, Esc restores.
 * Web remote control has no such platform method, does not write local settings, and only shows a local hint.
 */
function ReplyLanguageSetting({ value = "" }: { value?: string }) {
  const { intl } = useSparkIntl();
  const platform = usePlatform();
  const [draft, setDraft] = useState(value);
  // When the saved value changes (a snapshot refresh after a successful save, or a change from another window), the draft follows.
  useEffect(() => {
    setDraft(value);
  }, [value]);

  const label = intl.formatMessage({ id: "settings.replyLanguage" });

  const commit = async () => {
    const next = draft.trim();
    setDraft(next);
    if (next === value) return;
    try {
      await platform.setReplyLanguage?.(next);
    } catch (error) {
      setDraft(value);
      logger.warn("[settings] Failed to save the reply language", { error: String(error) });
      toast(intl.formatMessage({ id: "settings.replyLanguageSaveError" }));
    }
  };

  // No outer element is wrapped: SettingsRow draws the row separator with first:border-t-0, and a wrapper would make it the first row and lose the top border.
  return (
    <SettingsRow
      searchId="settings.replyLanguage"
      label={label}
      description={intl.formatMessage({ id: "settings.replyLanguageDescription" })}
      controlLayout="wide"
      control={
        platform.setReplyLanguage ? (
          <Input
            size="lg"
            value={draft}
            maxLength={REPLY_LANGUAGE_MAX_LENGTH}
            spellCheck={false}
            placeholder={intl.formatMessage({ id: "settings.replyLanguagePlaceholder" })}
            aria-label={label}
            data-testid={TID_SETTINGS_REPLY_LANGUAGE_INPUT}
            onChange={(event) => setDraft(event.currentTarget.value)}
            onBlur={() => void commit()}
            onKeyDown={(event) => {
              if (isImeComposingKeyEvent(event)) return;
              if (event.key === "Enter") {
                event.currentTarget.blur();
              } else if (event.key === "Escape") {
                event.preventDefault();
                setDraft(value);
              }
            }}
            className="w-full"
          />
        ) : (
          <p className="text-ui-sm leading-5 text-foreground-subtle">
            {intl.formatMessage({ id: "settings.replyLanguageLocalOnly" })}
          </p>
        )
      }
    />
  );
}

export function AgentBehaviorSectionContent({
  toolSearchMode = DEFAULT_APP_TOOL_SEARCH_MODE,
  onToolSearchModeChange,
  leanToolsMode = DEFAULT_LEAN_TOOLS_MODE,
  onLeanToolsModeChange = async () => {},
  nativeSearchEnhancementsEnabled,
  totalTokensReminderEnabled = false,
  agentAlwaysBackgroundEnabled = true,
  messageStreamShowReasoning,
  messageStreamShowTodos,
  sparkInteractionBehavior,
  askUserQuestionAutoResolutionEnabled = false,
  modelIoFullRetentionEnabled = false,
  modelIoRecordingEnabled = false,
  gitContextSharingEnabled = true,
  onNativeSearchEnhancementsEnabledChange,
  onTotalTokensReminderEnabledChange = async () => {},
  onAgentAlwaysBackgroundEnabledChange = async () => {},
  onMessageStreamShowReasoningChange,
  onMessageStreamShowTodosChange,
  onSparkInteractionBehaviorChange,
  onAskUserQuestionAutoResolutionEnabledChange = async () => {},
  onModelIoFullRetentionEnabledChange = async () => {},
  onModelIoRecordingEnabledChange = async () => {},
  onGitContextSharingEnabledChange = async () => {},
  replyLanguage,
}: {
  toolSearchMode?: AppToolSearchMode;
  onToolSearchModeChange: (mode: AppToolSearchMode) => Promise<void>;
  leanToolsMode?: LeanToolsMode;
  onLeanToolsModeChange?: (mode: LeanToolsMode) => Promise<void>;
  nativeSearchEnhancementsEnabled: boolean;
  totalTokensReminderEnabled?: boolean;
  agentAlwaysBackgroundEnabled?: boolean;
  messageStreamShowReasoning: boolean;
  messageStreamShowTodos: boolean;
  sparkInteractionBehavior: SparkInteractionBehavior;
  askUserQuestionAutoResolutionEnabled?: boolean;
  modelIoFullRetentionEnabled?: boolean;
  modelIoRecordingEnabled?: boolean;
  gitContextSharingEnabled?: boolean;
  onNativeSearchEnhancementsEnabledChange: (enabled: boolean) => Promise<void>;
  onTotalTokensReminderEnabledChange?: (enabled: boolean) => Promise<void>;
  onAgentAlwaysBackgroundEnabledChange?: (enabled: boolean) => Promise<void>;
  onMessageStreamShowReasoningChange: (enabled: boolean) => Promise<void>;
  onMessageStreamShowTodosChange: (enabled: boolean) => Promise<void>;
  onSparkInteractionBehaviorChange: (behavior: SparkInteractionBehavior) => Promise<void>;
  onAskUserQuestionAutoResolutionEnabledChange?: (enabled: boolean) => Promise<void>;
  onModelIoFullRetentionEnabledChange?: (enabled: boolean) => Promise<void>;
  onModelIoRecordingEnabledChange?: (enabled: boolean) => Promise<void>;
  onGitContextSharingEnabledChange?: (enabled: boolean) => Promise<void>;
  /** The Agent reply language in this machine's settings snapshot; writes go through Main (see ReplyLanguageSetting). */
  replyLanguage?: string;
}) {
  const { intl } = useSparkIntl();
  const hasServices = Boolean(useOptionalServices());

  return (
    <div className="space-y-4">
      <SettingsGroupCard>
        <SettingsRow
          searchId="settings.toolSearch"
          label={intl.formatMessage({ id: "settings.toolSearch" })}
          description={intl.formatMessage({ id: "settings.toolSearchDescription" })}
          detail={
            <p className="text-ui-sm leading-5 text-foreground-subtle">
              {intl.formatMessage({ id: "settings.toolSearchExperimentalNotice" })}
            </p>
          }
          control={
            <Select
              value={toolSearchMode}
              onValueChange={(value) => {
                void onToolSearchModeChange(appToolSearchModeSchema.parse(value));
              }}
            >
              <SelectTrigger
                size="lg"
                className="w-[260px] min-w-0 justify-between"
                data-testid={TID_SETTINGS_TOOL_SEARCH_SELECT}
              >
                <SelectValue />
              </SelectTrigger>
              <SelectContent>
                {USER_SELECTABLE_TOOL_SEARCH_MODES.map((mode) => (
                  <SelectItem
                    key={mode}
                    value={mode}
                    data-testid={testId(TID_SETTINGS_TOOL_SEARCH_OPTION, mode)}
                  >
                    {intl.formatMessage({ id: `settings.toolSearch.${mode}` })}
                  </SelectItem>
                ))}
              </SelectContent>
            </Select>
          }
        />
        <SettingsRow
          searchId="settings.leanTools"
          label={intl.formatMessage({ id: "settings.leanTools" })}
          description={intl.formatMessage({ id: "settings.leanToolsDescription" })}
          detail={
            <p className="text-ui-sm leading-5 text-foreground-subtle">
              {intl.formatMessage(
                { id: "settings.leanToolsHint" },
                {
                  full: describeFirstPromptSize(false).estimatedTokens,
                  lean: describeFirstPromptSize(true).estimatedTokens,
                  context: describeFirstPromptSize(false).suggestedContext,
                },
              )}
            </p>
          }
          control={
            <Select
              value={leanToolsMode}
              onValueChange={(value) => {
                void onLeanToolsModeChange(leanToolsModeSchema.parse(value));
              }}
            >
              <SelectTrigger
                size="lg"
                className="w-[260px] min-w-0 justify-between"
                data-testid="settings-lean-tools-select"
              >
                <SelectValue />
              </SelectTrigger>
              <SelectContent>
                {leanToolsModeSchema.options.map((mode) => (
                  <SelectItem key={mode} value={mode} data-testid={`settings-lean-tools-option-${mode}`}>
                    {intl.formatMessage({ id: `settings.leanTools.${mode}` })}
                  </SelectItem>
                ))}
              </SelectContent>
            </Select>
          }
        />
        <SettingsRow
          searchId="settings.nativeSearchEnhancements"
          label={intl.formatMessage({
            id: "settings.nativeSearchEnhancements",
          })}
          description={intl.formatMessage({
            id: "settings.nativeSearchEnhancementsDescription",
          })}
          control={
            <Switch
              aria-label={intl.formatMessage({
                id: "settings.nativeSearchEnhancements",
              })}
              checked={nativeSearchEnhancementsEnabled}
              data-testid={TID_SETTINGS_NATIVE_SEARCH_SWITCH}
              onCheckedChange={(checked) => {
                void onNativeSearchEnhancementsEnabledChange(checked);
              }}
            />
          }
        />
        <SettingsRow
          searchId="settings.totalTokensReminder"
          label={intl.formatMessage({ id: "settings.totalTokensReminder" })}
          description={intl.formatMessage({ id: "settings.totalTokensReminderDescription" })}
          control={
            <Switch
              aria-label={intl.formatMessage({ id: "settings.totalTokensReminder" })}
              checked={totalTokensReminderEnabled}
              data-testid={TID_SETTINGS_TOTAL_TOKENS_REMINDER_SWITCH}
              onCheckedChange={(checked) => {
                void onTotalTokensReminderEnabledChange(checked);
              }}
            />
          }
        />
        <SettingsRow
          searchId="settings.agentAlwaysBackground"
          label={intl.formatMessage({ id: "settings.agentAlwaysBackground" })}
          description={intl.formatMessage({ id: "settings.agentAlwaysBackgroundDescription" })}
          control={
            <Switch
              aria-label={intl.formatMessage({ id: "settings.agentAlwaysBackground" })}
              checked={agentAlwaysBackgroundEnabled}
              data-testid={TID_SETTINGS_AGENT_ALWAYS_BACKGROUND_SWITCH}
              onCheckedChange={(checked) => {
                void onAgentAlwaysBackgroundEnabledChange(checked);
              }}
            />
          }
        />
      </SettingsGroupCard>

      <SettingsGroupCard>
        <ReplyLanguageSetting value={replyLanguage} />
        <SettingsRow
          searchId="settings.sparkInteractionBehavior"
          label={intl.formatMessage({ id: "settings.sparkInteractionBehavior" })}
          description={intl.formatMessage({
            id: "settings.sparkInteractionBehaviorDescription",
          })}
          control={
            <Select
              value={sparkInteractionBehavior}
              onValueChange={(value) => {
                void onSparkInteractionBehaviorChange(value as SparkInteractionBehavior);
              }}
            >
              <SelectTrigger size="lg" className="w-[260px] min-w-0 justify-between">
                <SelectValue />
              </SelectTrigger>
              <SelectContent>
                {SPARK_INTERACTION_BEHAVIOR_OPTIONS.map((behavior) => (
                  <SelectItem key={behavior} value={behavior}>
                    {intl.formatMessage({
                      id: `settings.sparkInteractionBehavior.option.${behavior}`,
                    })}
                  </SelectItem>
                ))}
              </SelectContent>
            </Select>
          }
        />
        <SettingsRow
          searchId="settings.askUserQuestionAutoResolution"
          label={intl.formatMessage({
            id: "settings.askUserQuestionAutoResolution",
          })}
          description={intl.formatMessage({
            id: "settings.askUserQuestionAutoResolutionDescription",
          })}
          control={
            <Switch
              aria-label={intl.formatMessage({
                id: "settings.askUserQuestionAutoResolution",
              })}
              checked={askUserQuestionAutoResolutionEnabled}
              data-testid={TID_SETTINGS_ASK_USER_QUESTION_AUTO_RESOLUTION_SWITCH}
              onCheckedChange={(checked) => {
                void onAskUserQuestionAutoResolutionEnabledChange(checked);
              }}
            />
          }
        />
        {/* docs/dynamic-workflow/launch.md "The user's choice": the whole row is not rendered when the server does not provide it. */}
        {hasServices ? <PluginAutoRecommendationSetting /> : null}
        {hasServices ? <DynamicWorkflowModeSetting /> : null}
        <SettingsRow
          searchId="settings.gitContextSharing"
          label={intl.formatMessage({ id: "settings.gitContextSharing" })}
          description={intl.formatMessage({
            id: "settings.gitContextSharingDescription",
          })}
          control={
            <Switch
              aria-label={intl.formatMessage({ id: "settings.gitContextSharing" })}
              checked={gitContextSharingEnabled}
              onCheckedChange={(checked) => {
                void onGitContextSharingEnabledChange(checked);
              }}
            />
          }
        />
        <SettingsRow
          searchId="settings.modelIoRecording"
          label={intl.formatMessage({ id: "settings.modelIoRecording" })}
          description={intl.formatMessage({
            id: "settings.modelIoRecordingDescription",
          })}
          control={
            <Switch
              aria-label={intl.formatMessage({ id: "settings.modelIoRecording" })}
              checked={modelIoRecordingEnabled}
              onCheckedChange={(checked) => {
                void onModelIoRecordingEnabledChange(checked);
              }}
            />
          }
        />
        <SettingsRow
          searchId="settings.modelIoFullRetention"
          label={intl.formatMessage({ id: "settings.modelIoFullRetention" })}
          description={intl.formatMessage({
            id: "settings.modelIoFullRetentionDescription",
          })}
          control={
            <Switch
              aria-label={intl.formatMessage({ id: "settings.modelIoFullRetention" })}
              checked={modelIoFullRetentionEnabled}
              onCheckedChange={(checked) => {
                void onModelIoFullRetentionEnabledChange(checked);
              }}
            />
          }
        />
        <SettingsRow
          searchId="settings.messageStreamShowReasoning"
          label={intl.formatMessage({ id: "settings.messageStreamShowReasoning" })}
          description={intl.formatMessage({
            id: "settings.messageStreamShowReasoningDescription",
          })}
          control={
            <Switch
              aria-label={intl.formatMessage({ id: "settings.messageStreamShowReasoning" })}
              checked={messageStreamShowReasoning}
              onCheckedChange={(checked) => {
                void onMessageStreamShowReasoningChange(checked);
              }}
            />
          }
        />
        <SettingsRow
          searchId="settings.messageStreamShowTodos"
          label={intl.formatMessage({ id: "settings.messageStreamShowTodos" })}
          description={intl.formatMessage({
            id: "settings.messageStreamShowTodosDescription",
          })}
          control={
            <Switch
              aria-label={intl.formatMessage({ id: "settings.messageStreamShowTodos" })}
              checked={messageStreamShowTodos}
              onCheckedChange={(checked) => {
                void onMessageStreamShowTodosChange(checked);
              }}
            />
          }
        />
      </SettingsGroupCard>
    </div>
  );
}
