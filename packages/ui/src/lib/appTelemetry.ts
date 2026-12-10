import { useCallback, useContext, useLayoutEffect } from "react";
import { StoreContext } from "@/store/StoreProvider.js";
import type { InterfaceMode } from "@/lib/interfaceMode.js";
import {
  BIGMODEL_PROVIDER_ID,
  BUILTIN_MODEL_PROVIDER_IDS,
  ZAI_PROVIDER_ID,
  collectTelemetryRendererContext,
  isZaiCodingPlanProviderId,
  sanitizeTelemetryEventDetail,
  type BuiltinModelProviderId,
  type IPlatformService,
  type TelemetryUiMode,
} from "@spark/shared";
import { logger } from "@/logger.js";

export function resolveProviderTelemetryLabel(providerId: string): string {
  if (providerId === ZAI_PROVIDER_ID || isZaiCodingPlanProviderId(providerId)) {
    return "z.ai";
  }

  if (
    providerId === BIGMODEL_PROVIDER_ID ||
    providerId === BUILTIN_MODEL_PROVIDER_IDS.bigmodelIndividualCodingPlan ||
    providerId === BUILTIN_MODEL_PROVIDER_IDS.bigmodelTeamCodingPlan ||
    providerId === BUILTIN_MODEL_PROVIDER_IDS.bigmodelStartPlan
  ) {
    return "bigmodel";
  }

  return providerId;
}

export function resolvePresetModelProviderTelemetryLabel(presetId: BuiltinModelProviderId): string {
  return resolveProviderTelemetryLabel(presetId);
}

type ReportTelemetryPlatform = Pick<IPlatformService, "reportTelemetryEvent">;

export async function reportAppTelemetryEvent(
  platform: ReportTelemetryPlatform,
  payload: {
    elementName: string;
    eventRegion: string;
    eventType: string;
    eventText?: string;
    eventExtraDetail: Record<string, string>;
    userId?: string;
    talkId?: string;
    messageId?: string;
  },
  scope: string,
): Promise<void> {
  try {
    const reportPayload = {
      context: collectTelemetryRendererContext(),
      ...payload,
      eventExtraDetail: sanitizeTelemetryEventDetail(payload.elementName, payload.eventExtraDetail),
    };

    // Reason for the fix: scrubbing only in Core would let the raw text pass through IPC/local logs first; here only the scrubbed copy is recorded.
    // A step is the same magnitude as a message; debug output uses debug level, producing no info-level copy on disk.
    if (payload.elementName === "message_completion" || payload.elementName === "agent_step") {
      logger.debug(`[${scope}] ${payload.elementName} payload:`, reportPayload);
    }

    await platform.reportTelemetryEvent(reportPayload);
  } catch {
    // A final failure is recorded uniformly by TelemetryCore in Desktop Main as a redacted warning; the UI only keeps business isolation,
    // to avoid recording the same failure twice or carrying the raw IPC error into production logs.
  }
}

/** Maps only at the telemetry boundary; with no interaction source, no default programming mode is assumed. */
export function toTelemetryUiMode(mode: InterfaceMode | undefined): TelemetryUiMode {
  return mode === "office" ? "work" : mode === "coding" ? "code" : "unknown";
}

/** Syncs the existing host context from the single store; creates no business events and no extra polling. */
export function useInterfaceModeTelemetry(platform: IPlatformService, enabled: boolean): void {
  const store = useContext(StoreContext);
  useLayoutEffect(() => {
    if (!enabled || !store || !platform.syncTelemetryContext) return;
    const sync = () => {
      try {
        platform.syncTelemetryContext?.({
          ...collectTelemetryRendererContext(),
          uiMode: toTelemetryUiMode(store.getState().interfaceMode),
        });
      } catch {
        // A failure of the telemetry bridge must not interrupt startup, mode switching or cross-window broadcast.
      }
    };
    sync();
    return store.subscribe((state, previous) => {
      if (state.interfaceMode !== previous.interfaceMode) sync();
    });
  }, [enabled, platform, store]);
}

/** Called explicitly from a user entry; initialization, shortcuts and broadcasts still use the original store commands. */
export function useSetInterfaceModeWithTelemetry(
  platform: Pick<IPlatformService, "reportTelemetryEvent">,
  eventRegion: "app.profile" | "app.setting" | "app.onboarding",
): (mode: InterfaceMode) => void {
  const store = useContext(StoreContext);
  if (!store) throw new Error("useSetInterfaceModeWithTelemetry must be used inside StoreProvider");
  return useCallback(
    (mode: InterfaceMode) => {
      // Reads the sole owner at operation time, so consecutive switches and broadcast updates never attribute with a value from an old render.
      const previousMode = store.getState().interfaceMode;
      store.getState().setInterfaceMode(mode);
      const currentMode = store.getState().interfaceMode;
      if (previousMode === currentMode) return;
      void reportAppTelemetryEvent(
        platform,
        {
          elementName: "ui_mode_switch",
          eventRegion,
          eventType: "ck",
          eventExtraDetail: {
            previous_ui_mode: toTelemetryUiMode(previousMode),
            ui_mode: toTelemetryUiMode(currentMode),
          },
        },
        "interfaceModeTelemetry",
      );
    },
    [store, platform, eventRegion],
  );
}
