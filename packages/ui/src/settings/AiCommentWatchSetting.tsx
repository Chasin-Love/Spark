import { useState } from "react";
import { Switch } from "@/components/ui/switch.js";
import { toast } from "@/components/ui/toast.js";
import { useSettings } from "@/hooks/useSettingService.js";
import { useBaseWorkspaceServices } from "@/hooks/useWorkspaceServices.js";
import { logger } from "@/logger.js";
import { SettingsRow } from "@/settings/SettingsPageParts.js";

/**
 * AI comment watch (idea 2): OFF by default. When on, Spark watches the workspace for comments ending in
 * "AI!" (act) or "AI?" (answer) and picks them up into the active session. Warn, never block. English-only
 * strings, same as the v119 ProjectStrip precedent.
 */
export function AiCommentWatchSetting() {
  const { settings, update } = useSettings({ services: useBaseWorkspaceServices() });
  const [saving, setSaving] = useState(false);
  const enabled = settings?.aiCommentWatchEnabled === true;
  const label = "Watch files for AI comments";

  const handleChange = async (next: boolean) => {
    setSaving(true);
    try {
      await update({ aiCommentWatchEnabled: next });
    } catch (error) {
      logger.warn("[settings] could not save the AI comment watch setting", { error: String(error) });
      toast("Could not save the setting. Nothing changed.");
    } finally {
      setSaving(false);
    }
  };

  return (
    <SettingsRow
      searchId="settings.aiCommentWatch"
      label={label}
      description={
        enabled
          ? "Watching for AI comments. A comment ending in AI! (act) or AI? (answer) in a .ts/.js file is picked up into the active session, then settled to AI."
          : "When on, a comment ending in AI! or AI? in your editor is picked up into the active session. Off by default so a stray comment never triggers edits."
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
