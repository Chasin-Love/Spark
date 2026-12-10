import { useState } from "react";
import { Switch } from "@/components/ui/switch.js";
import { toast } from "@/components/ui/toast.js";
import { useSettings } from "@/hooks/useSettingService.js";
import { useBaseWorkspaceServices } from "@/hooks/useWorkspaceServices.js";
import { logger } from "@/logger.js";
import { SettingsRow } from "@/settings/SettingsPageParts.js";

/**
 * v142: private update check (his own GitHub repo). ON by default: once a day at app start Spark asks the
 * update server whether a newer delivery exists; a newer one only shows a dialog, and nothing downloads
 * without his click. The switch turns the check off completely. English-only strings, same as the v119
 * ProjectStrip precedent.
 */
export function PrivateUpdateCheckSetting() {
  const { settings, update } = useSettings({ services: useBaseWorkspaceServices() });
  const [saving, setSaving] = useState(false);
  const enabled = settings?.privateUpdateCheckEnabled !== false;
  const label = "Check for updates";

  const handleChange = async (next: boolean) => {
    setSaving(true);
    try {
      await update({ privateUpdateCheckEnabled: next });
    } catch (error) {
      logger.warn("[settings] could not save the update check setting", { error: String(error) });
      toast("Could not save the setting. Nothing changed.");
    } finally {
      setSaving(false);
    }
  };

  return (
    <SettingsRow
      searchId="settings.privateUpdateCheck"
      label={label}
      description={
        enabled
          ? "Once a day at start, Spark checks your private update source for a newer build. A newer build only shows a dialog; nothing downloads or installs without your click."
          : "Update check is off. Spark never contacts the update source."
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
