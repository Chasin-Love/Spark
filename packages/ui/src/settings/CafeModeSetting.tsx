import { useState } from "react";
import { Input } from "@/components/ui/input.js";
import { toast } from "@/components/ui/toast.js";
import { recordCafeBaseline, wipeCafeCredentials } from "@/cafe/cafeCredentialWipe.js";
import { startCafeDeadline } from "@/cafe/cafeModeTimer.js";
import { useSettings } from "@/hooks/useSettingService.js";
import { useBaseWorkspaceServices } from "@/hooks/useWorkspaceServices.js";
import { useSparkIntl } from "@/i18n/IntlProvider.js";
import { logger } from "@/logger.js";
import { SettingsRow } from "@/settings/SettingsPageParts.js";

/** Cafe mode (minutes). 0 = off (default). When time is up, remote sessions close. Nothing is deleted. */
export function CafeModeSetting() {
  const { intl } = useSparkIntl();
  const baseServices = useBaseWorkspaceServices();
  const { settings, update } = useSettings({ services: baseServices });
  const [draft, setDraft] = useState<string | null>(null);
  const running = (settings?.cafeModeExpiresAt ?? 0) > 0;
  const minutes = running ? (settings?.cafeModeMinutes ?? 0) : 0;
  const label = intl.formatMessage({ id: "settings.cafeMode" });

  const commit = async () => {
    if (draft === null) return;
    const parsed = Number(draft.trim() === "" ? "0" : draft);
    setDraft(null);
    if (!Number.isInteger(parsed) || parsed < 0 || parsed > 1440) {
      toast(intl.formatMessage({ id: "settings.cafeModeInvalid" }));
      return;
    }
    if (parsed === minutes) return;
    try {
      if (parsed > 0 && !running) {
        // Remember which credentials already exist on this device (names only) before Cafe mode starts.
        await recordCafeBaseline(baseServices.credentialService);
      }
      if (parsed === 0 && running) {
        // Leaving early: remove what was saved during Cafe mode, then switch off.
        const wipe = await wipeCafeCredentials(baseServices.credentialService);
        if (wipe.status === "wiped") {
          toast(
            intl.formatMessage(
              { id: wipe.failed > 0 ? "cafe.wipeFailed" : "cafe.endedWiped" },
              { count: wipe.failed > 0 ? wipe.failed : wipe.removed },
            ),
          );
        }
      }
      await update({
        cafeModeMinutes: parsed,
        cafeModeExpiresAt: startCafeDeadline(Date.now(), parsed),
      });
    } catch (error) {
      logger.warn("[settings] could not save cafe mode", { error: String(error) });
      toast(intl.formatMessage({ id: "settings.cafeModeSaveError" }));
    }
  };

  return (
    <SettingsRow
      searchId="settings.cafeMode"
      label={label}
      description={
        running
          ? intl.formatMessage(
              { id: "settings.cafeModeOn" },
              { time: new Date(settings?.cafeModeExpiresAt ?? 0).toLocaleTimeString() },
            )
          : intl.formatMessage({ id: "settings.cafeModeDescription" })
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
