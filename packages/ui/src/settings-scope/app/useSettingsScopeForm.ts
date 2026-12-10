import { useCallback, useState } from "react";
import type { SettingsScopeState } from "@/settings-scope/contract.js";
import { parseRemoteUserScopeKey } from "@/settings-scope/domain/scope.js";

/** Settings page form state: only the form belonging to the current device is handed to rendering. */
export interface SettingsScopeForm<T> {
  /** The form value opened on the current device; null when there is no form. */
  form: T | null;
  /** Open a form with the current device as owner. */
  openForm(value: T): void;
  closeForm(): void;
}

/**
 * A form belongs to the device that opened it (implementation convention of docs/remote/data-sync.md "Scope menu grouped by device"), shared by the subagent and hook pages.
 *
 * Bug root cause: the subagent page's showForm / editingAgent and the hook page's viewMode / editingHook were originally two pieces of state without device ownership.
 * When a device is offline or connecting the form is only hidden (rpcReady=false) while the state remains; after the user switches the Scope to another device on the list page the old form reappears,
 * and saving hands the old device's path and content to the new device's service. Hooks are more dangerous: every device's user hook IDs are numbered from hook-forge-user-0,
 * so saving by the old hook ID would overwrite a different hook on the new device.
 * The fix: compose one form state with a device owner; at render time if the owner is not the current device it is not rendered and is cleared (a render-time update, no effect,
 * so the old form never appears in the first committed frame). The owner is device-level: switching "User" / project within the same device does not clear the form, and after the same device comes back online it still writes back to the original device.
 */
export function useSettingsScopeForm<T>(
  scope: Pick<SettingsScopeState, "resolution" | "device">,
): SettingsScopeForm<T> {
  const [form, setForm] = useState<{ deviceKey: string; value: T } | null>(null);
  // When the selected project is closed, useSettingsScope first gives one frame of missing (device temporarily recorded as local), then falls back to fallbackKey;
  // this frame is judged by the device of the fallback target, to avoid wrongly clearing a form on the same device.
  const deviceKey =
    scope.resolution.status === "missing"
      ? (parseRemoteUserScopeKey(scope.resolution.fallbackKey) ?? "local")
      : scope.device.kind === "local"
        ? "local"
        : scope.device.id;
  if (form && form.deviceKey !== deviceKey) setForm(null);
  const openForm = useCallback((value: T) => setForm({ deviceKey, value }), [deviceKey]);
  const closeForm = useCallback(() => setForm(null), []);
  return { form: form?.deviceKey === deviceKey ? form.value : null, openForm, closeForm };
}
