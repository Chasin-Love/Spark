import {
  normalizeTelemetryUiMode,
  SPARK_AGENT_PROVIDER,
  type TelemetryUiMode,
  type PlanIdentitySnapshot,
  type SparkProvider,
} from "@spark/shared";
import { buildPromptTelemetryExtraDetail } from "@/lib/messageTelemetry.js";
import { encodeCustomModelValue } from "@/lib/sparkCustomModelValue.js";
import { legacyTelemetryProviderId } from "@/lib/providerTelemetryIdentity.js";

export function resolveLegacyConversationModelValue(params: {
  configProvider?: string | null;
  modelName?: string | null;
}): string | null | undefined {
  const configProvider = params.configProvider?.trim();
  const modelName = params.modelName?.trim();
  if (!configProvider || !modelName || configProvider === SPARK_AGENT_PROVIDER) {
    return params.modelName;
  }
  // Reason for the fix: V4 config stores provider/model separately, and reporting model directly would lose the old UI's
  // `custom:<provider>:<model>` dimension, so the same model would fall into two data warehouse buckets in the new and old versions.
  return encodeCustomModelValue(legacyTelemetryProviderId(configProvider), modelName);
}

export { resolveLegacyRuntimeModelValue } from "@spark/shared/conversation-telemetry";

/** V4 config.provider is the actual model provider id; agentProvider denotes the Spark runtime. */
export function buildV4ConversationPromptTelemetryExtraDetail(params: {
  uiMode?: TelemetryUiMode;
  agentProvider?: SparkProvider;
  configProvider?: string | null;
  modelName?: string | null;
  askMode?: string | null;
  providerBaseURL?: string | null;
  planIdentitySnapshot?: PlanIdentitySnapshot | null;
}): Record<string, string> {
  const agentProvider = params.agentProvider ?? SPARK_AGENT_PROVIDER;
  const base = buildPromptTelemetryExtraDetail({
    askMode: params.askMode,
    modelName: resolveLegacyConversationModelValue(params),
    provider: agentProvider,
    providerBaseURL: params.providerBaseURL,
    planIdentitySnapshot: params.planIdentitySnapshot,
  });
  return {
    ...base,
    ui_mode: normalizeTelemetryUiMode(params.uiMode),
    message_source: "chat",
    task_trigger: "",
    // An ordinary composer send; an edit resend is rewritten to edit by SessionPane.handleEdit.
    send_type: "normal",
    model_provider: legacyTelemetryProviderId(
      params.configProvider?.trim() || base.model_provider || "",
    ),
    // agent denotes the Spark runtime, and must not be replaced with the model provider id.
    agent: agentProvider,
  };
}
