import { useState } from "react";
import { Switch } from "@/components/ui/switch.js";
import { useSparkIntl } from "@/i18n/IntlProvider.js";
import { SettingsRow } from "@/settings/SettingsPageParts.js";
import { readSafeLocalStorage } from "@/lib/browserEnvironment.js";
import {
  SIDEBAR_AUTO_HIDE_REQUEST_EVENT,
  SIDEBAR_AUTO_HIDE_STORAGE_KEY,
} from "@/hooks/useAppPanels.js";

/** Same switch as the right-click item on the sidebar button. Off by default; stored on this device only. */
export function SidebarAutoHideSetting() {
  const { intl } = useSparkIntl();
  const [on, setOn] = useState(() => readSafeLocalStorage(SIDEBAR_AUTO_HIDE_STORAGE_KEY) === "1");
  const label = intl.formatMessage({ id: "settings.sidebarAutoHide" });

  return (
    <SettingsRow
      searchId="settings.sidebarAutoHide"
      label={label}
      description={intl.formatMessage({ id: "settings.sidebarAutoHideDescription" })}
      control={
        <Switch
          aria-label={label}
          checked={on}
          onCheckedChange={(next) => {
            setOn(next);
            window.dispatchEvent(new CustomEvent<boolean>(SIDEBAR_AUTO_HIDE_REQUEST_EVENT, { detail: next }));
          }}
        />
      }
    />
  );
}
