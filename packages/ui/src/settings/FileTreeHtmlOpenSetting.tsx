import { useState } from "react";
import { Switch } from "@/components/ui/switch.js";
import { toast } from "@/components/ui/toast.js";
import { useSettings } from "@/hooks/useSettingService.js";
import { useBaseWorkspaceServices } from "@/hooks/useWorkspaceServices.js";
import { useSparkIntl } from "@/i18n/IntlProvider.js";
import { logger } from "@/logger.js";
import { SettingsRow } from "@/settings/SettingsPageParts.js";

/**
 * "Open an HTML file in the built-in browser on single click". This is the local user's UI preference, and it always reads and writes the settings of the local base host,
 * and when the settings page is rendered under a remote workspace it does not write to the remote either. The file tree reads the same setting.
 */
export function FileTreeHtmlOpenSetting() {
  const { intl } = useSparkIntl();
  const { settings, update } = useSettings({ services: useBaseWorkspaceServices() });
  const [saving, setSaving] = useState(false);
  const label = intl.formatMessage({ id: "settings.browser.htmlClickOpensBrowser" });

  const handleChange = async (enabled: boolean) => {
    setSaving(true);
    try {
      await update({ fileTreeHtmlClickOpensBrowser: enabled });
    } catch (error) {
      logger.warn("[settings] Failed to update how HTML files open", { error: String(error) });
      toast(intl.formatMessage({ id: "settings.browser.htmlClickOpensBrowserSaveError" }));
    } finally {
      setSaving(false);
    }
  };

  return (
    <SettingsRow
      searchId="settings.browser.htmlClickOpensBrowser"
      label={label}
      description={intl.formatMessage({
        id: "settings.browser.htmlClickOpensBrowserDescription",
      })}
      control={
        <Switch
          aria-label={label}
          checked={settings?.fileTreeHtmlClickOpensBrowser === true}
          disabled={saving || !settings}
          onCheckedChange={(checked) => void handleChange(checked)}
        />
      }
    />
  );
}
