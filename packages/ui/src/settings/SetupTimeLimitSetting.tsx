import { useState } from "react";
import { Input } from "@/components/ui/input.js";
import { toast } from "@/components/ui/toast.js";
import { useSettings } from "@/hooks/useSettingService.js";
import { useBaseWorkspaceServices } from "@/hooks/useWorkspaceServices.js";
import { useSparkIntl } from "@/i18n/IntlProvider.js";
import { logger } from "@/logger.js";
import { SettingsRow } from "@/settings/SettingsPageParts.js";

/**
 * Optional time limit (minutes) for the first remote setup. 0 = off (the default).
 * When the time runs out the setup is cancelled with a plain message. Nothing else is blocked.
 */
export function SetupTimeLimitSetting() {
  const { intl } = useSparkIntl();
  const { settings, update } = useSettings({ services: useBaseWorkspaceServices() });
  const [draft, setDraft] = useState<string | null>(null);
  const minutes = settings?.remoteSetupTimeLimitMinutes ?? 0;
  const label = intl.formatMessage({ id: "settings.setupTimeLimit" });

  const commit = async () => {
    if (draft === null) return;
    const parsed = Number(draft.trim() === "" ? "0" : draft);
    setDraft(null);
    if (!Number.isInteger(parsed) || parsed < 0 || parsed > 1440) {
      toast(intl.formatMessage({ id: "settings.setupTimeLimitInvalid" }));
      return;
    }
    if (parsed === minutes) return;
    try {
      await update({ remoteSetupTimeLimitMinutes: parsed });
    } catch (error) {
      logger.warn("[settings] could not save the setup time limit", { error: String(error) });
      toast(intl.formatMessage({ id: "settings.setupTimeLimitSaveError" }));
    }
  };

  return (
    <SettingsRow
      searchId="settings.setupTimeLimit"
      label={label}
      description={
        minutes > 0
          ? intl.formatMessage({ id: "settings.setupTimeLimitOn" }, { minutes })
          : intl.formatMessage({ id: "settings.setupTimeLimitDescription" })
      }
      control={
        <Input
          aria-label={label}
          type="number"
          min={0}
          max={1440}
          className="w-24"
          disabled={!settings}
          value={draft ?? String(minutes)}
          onChange={(event) => setDraft(event.target.value)}
          onBlur={() => void commit()}
          onKeyDown={(event) => {
            if (event.key === "Enter") void commit();
          }}
        />
      }
    />
  );
}
