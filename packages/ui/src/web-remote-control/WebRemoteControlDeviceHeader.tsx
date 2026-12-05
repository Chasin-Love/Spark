import { SidebarNativeTooltip } from "@/ControlHintTooltip.js";
import { ChevronsUpDownIcon } from "lucide-react";
import { Button } from "@/components/ui/button.js";
import { DevicePlatformIcon } from "@/components/mobile-ui/DevicePlatformIcon.js";
import { useSparkIntl } from "@/i18n/IntlProvider.js";
import type { WebRemoteControlDeviceNavigation } from "@/web-remote-control/contract.js";

/** The current-computer row at the top of the sidebar: the same ghost row as the main navigation, and the whole row is the "switch device" entry. */
export function WebRemoteControlDeviceHeader({
  navigation,
}: {
  navigation: WebRemoteControlDeviceNavigation;
}) {
  const { intl } = useSparkIntl();
  const deviceName =
    navigation.deviceName?.trim() || intl.formatMessage({ id: "webRemoteControl.unnamedDevice" });
  const switchLabel = intl.formatMessage({ id: "webRemoteControl.switchDevice" });

  return (
    <SidebarNativeTooltip>
      <Button
        type="button"
        variant="ghost"
        size="lg"
        aria-label={switchLabel}
        title={switchLabel}
        className="w-full justify-start gap-2"
        onClick={navigation.chooseOtherDevice}
      >
        <DevicePlatformIcon platform={navigation.devicePlatform} className="size-4" />
        <span className="min-w-0 flex-1 truncate text-left font-medium">{deviceName}</span>
        <ChevronsUpDownIcon className="size-4 shrink-0 text-foreground-subtle" />
      </Button>
    </SidebarNativeTooltip>
  );
}
