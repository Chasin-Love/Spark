import { useState } from "react";
import { Switch } from "@/components/ui/switch.js";
import { useSparkIntl } from "@/i18n/IntlProvider.js";
import { SettingsRow } from "@/settings/SettingsPageParts.js";
import { HIDE_NOTIFICATION_CONTENT_KEY } from "@/lib/taskNotificationOrchestrator.js";

function readStored(): boolean {
  try {
    return globalThis.localStorage?.getItem(HIDE_NOTIFICATION_CONTENT_KEY) === "1";
  } catch {
    return false;
  }
}

/** Hide task text in notifications (lock screen privacy). Off by default; stored on this device only. */
export function HideNotificationContentSetting() {
  const { intl } = useSparkIntl();
  const [hidden, setHidden] = useState(readStored);
  const label = intl.formatMessage({ id: "settings.hideNotificationContent" });

  const change = (enabled: boolean) => {
    setHidden(enabled);
    try {
      if (enabled) globalThis.localStorage?.setItem(HIDE_NOTIFICATION_CONTENT_KEY, "1");
      else globalThis.localStorage?.removeItem(HIDE_NOTIFICATION_CONTENT_KEY);
    } catch {
      // Storage not available: the choice only lasts until the window closes.
    }
  };

  return (
    <SettingsRow
      searchId="settings.hideNotificationContent"
      label={label}
      description={intl.formatMessage({ id: "settings.hideNotificationContentDescription" })}
      control={<Switch aria-label={label} checked={hidden} onCheckedChange={change} />}
    />
  );
}
