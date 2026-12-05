/**
 * The always-visible entry button of the CUA composer.
 *
 * Pure presentational piece: all state decisions are in useCuaComposerEntry / cuaComposerEntryState; this only handles
 * "do not render when invisible" and mapping the view to the DOM. Visually it deliberately has the same weight as the other toolbar controls, to avoid misleading users in unavailable scenarios into thinking installing it makes it usable.
 */
import { memo } from "react";
import { MonitorCogIcon } from "lucide-react";
import { TID_V4_COMPOSER_CUA_ENTRY } from "@spark/shared/test-ids";
import { Button } from "@/components/ui/button.js";
import { ControlHintTooltip } from "@/ControlHintTooltip.js";
import { useOptionalPlatform } from "@/hooks/usePlatform.js";
import { useOptionalServices } from "@/hooks/useServices.js";
import { useSparkIntl } from "@/i18n/IntlProvider.js";
import {
  supportsLocalMacCuaPermissionOnboarding,
  supportsLocalWindowsCuaEntry,
} from "@/lib/cuaPlatform.js";
import {
  useCuaComposerEntry,
  type UseCuaComposerEntryParams,
} from "@/hooks/useCuaComposerEntry.js";

export type V4ComposerCuaEntryProps = UseCuaComposerEntryParams;

/**
 * Platform-gate front layer: when the platform is unsupported (or the host provides no platform / services context at all), even the inner layer is not mounted.
 *
 * Two layers for two reasons:
 * 1. Semantics: "if invisible there should be no background cost at all". When the platform gate fails, no settings subscription is created, no plugin store is read,
 *    and no permission polling is started, which is cleaner than deciding in the inner layer and returning null.
 * 2. Robustness: the composer renders in hosts without a PlatformProvider / ServiceProvider (including existing
 *    component-level tests). The usePlatform / useServices used by the inner layer throw when a provider is missing, which would
 *    crash the whole composer. Here the optional variants decide, and when missing it silently degrades to not rendering.
 */
function V4ComposerCuaEntryImpl(props: V4ComposerCuaEntryProps) {
  const platform = useOptionalPlatform();
  const services = useOptionalServices();
  const platformSupported =
    platform !== null &&
    services !== null &&
    (supportsLocalMacCuaPermissionOnboarding(platform) || supportsLocalWindowsCuaEntry(platform));
  if (!platformSupported) return null;
  return <V4ComposerCuaEntryMounted {...props} />;
}

function V4ComposerCuaEntryMounted(props: V4ComposerCuaEntryProps) {
  const { intl } = useSparkIntl();
  const { view, onActivate } = useCuaComposerEntry(props);
  const label = intl.formatMessage({ id: "chat.toolbar.computerUse.label" });

  // The remaining three visibility gates (hidden in the settings page / mac service missing / computer control not enabled) -> render no DOM.
  if (!view.visible) return null;
  const tooltip = intl.formatMessage({ id: view.tooltipMessageId });

  return (
    <ControlHintTooltip title={tooltip}>
      <Button
        type="button"
        variant="ghost"
        size="default"
        data-testid={TID_V4_COMPOSER_CUA_ENTRY}
        data-composer-collapse-priority="0"
        // e2e / troubleshooting anchor: the external UI state and the disabled reason, so tests do not have to infer them from color class names.
        data-cua-state={view.uiState}
        data-cua-interaction-disabled={view.interactionDisabled ? "true" : "false"}
        aria-label={label}
        // aria-disabled reflects only "temporarily cannot be operated" (session-busy), which is also the only case with no click action.
        // The other states (ready / error / enabling) are status indicators rather than disabled buttons, and marking them all disabled would make screen
        // readers read a normally ready entry as unavailable. The disabled state uses aria-disabled plus a click short-circuit rather than native disabled,
        // because native disabled does not fire hover in most browsers, and the user would not see the "session in progress" explanation.
        aria-disabled={view.interactionDisabled || undefined}
        onClick={view.clickAction === "open-settings" ? onActivate : undefined}
        className={
          "group/cua h-7 w-fit justify-center gap-1 rounded-lg px-1.5 py-1.5 text-ui-base data-[composer-compact=true]:size-7 data-[composer-compact=true]:gap-0 data-[composer-compact=true]:p-0 " +
          (view.interactionDisabled ? "opacity-50" : "")
        }
      >
        <MonitorCogIcon className="size-4 shrink-0" aria-hidden />
        <span
          className="inline-flex whitespace-nowrap group-data-[composer-compact=true]/cua:hidden"
          data-cua-label
        >
          {label}
        </span>
        {/* M7: the status color dot has been removed per a product decision - the entry does not carry a status display, and the status readout is on the settings page
            (opening it starts the Helper on demand and reads the true value). */}
      </Button>
    </ControlHintTooltip>
  );
}

export const V4ComposerCuaEntry = memo(V4ComposerCuaEntryImpl);
