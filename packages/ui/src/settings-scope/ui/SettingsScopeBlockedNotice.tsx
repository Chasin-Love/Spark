import { LoaderCircle, WifiOff } from "lucide-react";
import { useSparkIntl } from "@/i18n/IntlProvider.js";
import type { SettingsScopeDevice, SettingsScopeState } from "@/settings-scope/contract.js";

export type SettingsScopeBlock = "offline" | "connecting";

/**
 * When the selected device cannot be read or written, the section renders no list or form (fail-closed):
 * - the device the selected item is on is offline -> offline;
 * - "User" is selected but that device's attachment / home is not ready yet -> connecting, and on failure or no "User" -> offline.
 * No fallback to local, and no writable old snapshot is shown.
 */
export function resolveSettingsScopeBlock(
  scope: Pick<SettingsScopeState, "resolution" | "user">,
  userSelected: boolean,
): SettingsScopeBlock | null {
  // While the directory is loading or the project fallback has not finished, the user config must not replace the workspace pending resolution.
  if (scope.resolution.status === "missing") return "connecting";
  if (scope.resolution.status === "offline") return "offline";
  if (!userSelected) return null;
  if (scope.user.status === "ready") return null;
  return scope.user.status === "connecting" ? "connecting" : "offline";
}

export function SettingsScopeBlockedNotice({
  state,
  device,
}: {
  state: SettingsScopeBlock;
  device: SettingsScopeDevice;
}) {
  const { intl } = useSparkIntl();
  const name =
    device.kind === "local"
      ? intl.formatMessage({ id: "settings.scope.localDevice" })
      : device.name || intl.formatMessage({ id: "settings.machine.unknownRemote" });
  const Icon = state === "offline" ? WifiOff : LoaderCircle;
  return (
    <div
      data-testid="settings-scope-blocked"
      data-scope-blocked={state}
      className="flex items-center justify-center gap-2 rounded-xl border border-dashed border-border px-4 py-8 text-center text-ui-base text-foreground-subtle"
    >
      <Icon
        className={state === "connecting" ? "size-4 animate-spin" : "size-4"}
        aria-hidden="true"
      />
      <span>
        {intl.formatMessage(
          {
            id:
              state === "offline"
                ? "settings.scope.deviceOffline"
                : "settings.scope.deviceConnecting",
          },
          { device: name },
        )}
      </span>
    </div>
  );
}
