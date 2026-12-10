import { useState } from "react";
import { Switch } from "@/components/ui/switch.js";
import { toast } from "@/components/ui/toast.js";
import { useSettings } from "@/hooks/useSettingService.js";
import { useBaseWorkspaceServices } from "@/hooks/useWorkspaceServices.js";
import { logger } from "@/logger.js";
import { SettingsRow } from "@/settings/SettingsPageParts.js";

/**
 * v148: welcome animation. Plays on a normal launch only (never for an update). ON by default; the switch turns it
 * off. Any key or click skips it. English-only strings, same as the update check setting.
 */
export function WelcomeAnimationSetting() {
  const { settings, update } = useSettings({ services: useBaseWorkspaceServices() });
  const [saving, setSaving] = useState(false);
  const enabled = settings?.welcomeAnimationEnabled !== false;
  const label = "Welcome animation";

  const handleChange = async (next: boolean) => {
    setSaving(true);
    try {
      await update({ welcomeAnimationEnabled: next });
    } catch (error) {
      logger.warn("[settings] could not save the welcome animation setting", { error: String(error) });
      toast("Could not save the setting. Nothing changed.");
    } finally {
      setSaving(false);
    }
  };

  return (
    <SettingsRow
      searchId="settings.welcomeAnimation"
      label={label}
      description={
        enabled
          ? "A short animation when Spark starts. It briefly covers the screen and any key or click skips it. It uses a picture of your screen that stays in memory only and is never saved or sent."
          : "The welcome animation is off."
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

/**
 * v148: separate switch for the desktop picture used by the welcome animation. ON by default (he asked for it).
 * Off = the same animation over a generated backdrop, with no screen capture at all.
 */
export function WelcomeCaptureSetting() {
  const { settings, update } = useSettings({ services: useBaseWorkspaceServices() });
  const [saving, setSaving] = useState(false);
  const enabled = settings?.welcomeDesktopCaptureEnabled !== false;
  const label = "Welcome animation: use my desktop picture";

  const handleChange = async (next: boolean) => {
    setSaving(true);
    try {
      await update({ welcomeDesktopCaptureEnabled: next });
    } catch (error) {
      logger.warn("[settings] could not save the welcome capture setting", { error: String(error) });
      toast("Could not save the setting. Nothing changed.");
    } finally {
      setSaving(false);
    }
  };

  return (
    <SettingsRow
      searchId="settings.welcomeDesktopCapture"
      label={label}
      description={
        enabled
          ? "The welcome animation bends a one-time picture of your main screen. The picture stays in memory only, is never saved, logged or sent, and is dropped when the animation ends."
          : "Off: the welcome animation uses a plain generated backdrop. Spark takes no picture of your screen."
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
