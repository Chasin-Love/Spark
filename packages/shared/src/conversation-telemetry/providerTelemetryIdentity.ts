import { decodeCustomModelValue, encodeCustomModelValue } from "@spark/shared";

// The Provider refactor split the execution identity, but old reports still count by the original bucket; use it only where events are constructed, and never let it flow back into business config.
// The Team connection of the old staging 790884b1ce also uses the original builtin:* Coding Plan identity.
const legacyProviderIds: Readonly<Record<string, string>> = Object.freeze({
  "zai-api": "builtin:zai",
  "bigmodel-api": "builtin:bigmodel",
  "account:zai-individual-coding-plan": "builtin:zai-coding-plan",
  "account:zai-team-coding-plan": "builtin:zai-coding-plan",
  "account:bigmodel-individual-coding-plan": "builtin:bigmodel-coding-plan",
  "account:bigmodel-team-coding-plan": "builtin:bigmodel-coding-plan",
  "account:zai-start-plan": "builtin:zai-start-plan",
  "account:bigmodel-start-plan": "builtin:bigmodel-start-plan",
  "account:zai-offpeak-idle-plan": "offpeak-idle-plan",
  "account:bigmodel-offpeak-idle-plan": "offpeak-idle-plan",
});

export function legacyTelemetryProviderId(providerId: string): string {
  return Object.hasOwn(legacyProviderIds, providerId) ? legacyProviderIds[providerId]! : providerId;
}

/** Replaces only known Provider prefixes; pure model IDs, unknown identities and model-internal encodings stay as they are. */
export function legacyTelemetryModelValue(value: string): string {
  const custom = decodeCustomModelValue(value);
  if (custom) {
    const providerId = legacyTelemetryProviderId(custom.providerId);
    return providerId === custom.providerId
      ? value
      : encodeCustomModelValue(providerId, custom.modelName);
  }
  const slash = value.indexOf("/");
  if (slash < 1) return value;
  const providerId = value.slice(0, slash);
  return legacyTelemetryProviderId(providerId) + value.slice(slash);
}

/** Project conversation events after attribution is complete, without changing the original facts of request/child/seed. */
export function legacyTelemetryModelFields(detail: Record<string, string>): Record<string, string> {
  return {
    ...detail,
    ...(detail.model_provider !== undefined
      ? { model_provider: legacyTelemetryProviderId(detail.model_provider) }
      : {}),
    ...(detail.model_name !== undefined
      ? { model_name: legacyTelemetryModelValue(detail.model_name) }
      : {}),
  };
}
