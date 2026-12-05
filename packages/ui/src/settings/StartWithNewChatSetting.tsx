import { useState } from "react";
import { Switch } from "@/components/ui/switch.js";
import { useSparkIntl } from "@/i18n/IntlProvider.js";
import { SettingsRow } from "@/settings/SettingsPageParts.js";
import { writeSafeLocalStorage } from "@/lib/browserEnvironment.js";
import { isStartWithNewChatEnabled, START_WITH_NEW_CHAT_STORAGE_KEY } from "@/startWithNewChat.js";

/** Start on the new-chat screen. Your last task stays in the sidebar. Stored on this device only. */
export function StartWithNewChatSetting() {
  const { intl } = useSparkIntl();
  const [on, setOn] = useState(() => isStartWithNewChatEnabled());
  const label = intl.formatMessage({ id: "settings.startWithNewChat" });

  return (
    <SettingsRow
      searchId="settings.startWithNewChat"
      label={label}
      description={intl.formatMessage({ id: "settings.startWithNewChatDescription" })}
      control={
        <Switch
          aria-label={label}
          checked={on}
          onCheckedChange={(next) => {
            setOn(next);
            writeSafeLocalStorage(START_WITH_NEW_CHAT_STORAGE_KEY, next ? "1" : "0");
          }}
        />
      }
    />
  );
}
