import { useState } from "react";
import { Switch } from "@/components/ui/switch.js";
import { toast } from "@/components/ui/toast.js";
import { useSettings } from "@/hooks/useSettingService.js";
import { useBaseWorkspaceServices } from "@/hooks/useWorkspaceServices.js";
import { useSparkIntl } from "@/i18n/IntlProvider.js";
import { logger } from "@/logger.js";
import { SettingsRow } from "@/settings/SettingsPageParts.js";

/**
 * Vendor engine download: OFF by default. A real on/off setting on this computer.
 * Turning it on only shows a warning. It never blocks anything.
 */
export function VendorEngineSetting() {
  const { intl } = useSparkIntl();
  const { settings, update } = useSettings({ services: useBaseWorkspaceServices() });
  const [saving, setSaving] = useState(false);
  const enabled = settings?.vendorEngineEnabled === true;
  const label = intl.formatMessage({ id: "settings.vendorEngine" });

  const handleChange = async (next: boolean) => {
    setSaving(true);
    try {
      await update({ vendorEngineEnabled: next });
    } catch (error) {
      logger.warn("[settings] could not save the vendor engine setting", { error: String(error) });
      toast(intl.formatMessage({ id: "settings.vendorEngineSaveError" }));
    } finally {
      setSaving(false);
    }
  };

  return (
    <SettingsRow
      searchId="settings.vendorEngine"
      label={label}
      description={
        enabled
          ? intl.formatMessage({ id: "settings.vendorEngineWarning" })
          : intl.formatMessage({ id: "settings.vendorEngineDescription" })
      }
      control={
        <Switch
          aria-label={label}
          checked={enabled}
          disabled={saving || !settings}
          onCheckedChange={(checked) => void handleChange(checked)}
        />
      }
    />
  );
}
