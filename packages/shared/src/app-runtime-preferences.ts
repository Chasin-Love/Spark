import { z } from "zod";

export const appToolSearchModeSchema = z.enum(["auto", "local", "local-plus", "off"]);
export type AppToolSearchMode = z.infer<typeof appToolSearchModeSchema>;
/**
 * The default ToolSearch mode when App settings are absent: the settings schema, the Host preference response and the settings page's initial display all read this one place.
 * The standalone CLI does not read App settings, and its default is defined separately; when an old Host protocol response lacks the field it is still parsed as off.
 */
export const DEFAULT_APP_TOOL_SEARCH_MODE: AppToolSearchMode = "off";

export const APP_RUNTIME_PREFERENCES_CHANGED_BROADCAST_CHANNEL = "settings:app-runtime-preferences";
export const ASK_USER_QUESTION_E2E_CLOCK_SCALE_ENV = "SPARK_E2E_ASK_USER_QUESTION_CLOCK_SCALE";

export const appRuntimePreferencesChangedBroadcastPayloadSchema = z
  .object({
    askUserQuestionAutoResolutionEnabled: z.boolean(),
    modelIoFullRetentionEnabled: z.boolean().default(false),
    modelIoRecordingEnabled: z.boolean().default(false),
    gitContextSharingEnabled: z.boolean().default(true),
    pluginAutoRecommendationEnabled: z.boolean().default(false),
  })
  .strict();

export type AppRuntimePreferencesChangedBroadcastPayload = z.infer<
  typeof appRuntimePreferencesChangedBroadcastPayloadSchema
>;
