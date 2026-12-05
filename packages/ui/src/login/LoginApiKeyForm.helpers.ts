import { type AppSettings, type Locale } from "@spark/shared";
import type { ModelSelectionView } from "@spark/services";
import { encodeCustomModelValue } from "@/lib/sparkCustomModelValue.js";

// First-run "connect a model" choices. Every entry is an ordinary endpoint on equal terms: no vendor is
// pre-selected, no vendor branding, no vendor links. Local comes first because it is free and private.
export type ApiKeyProviderChoice = "ollama" | "custom" | "anthropic" | "openai";

export interface LoginProviderPreset {
  readonly id: ApiKeyProviderChoice;
  readonly label: string;
  readonly apiType: "openai-chat-completions" | "anthropic-messages";
  /** Default endpoint; empty means the user types it. */
  readonly baseUrl: string;
  readonly needsKey: boolean;
  readonly needsUrl: boolean;
  readonly modelHint: string;
}

export const LOGIN_PROVIDER_PRESETS: readonly LoginProviderPreset[] = [
  { id: "ollama", label: "Local model (Ollama)", apiType: "openai-chat-completions", baseUrl: "http://127.0.0.1:11434/v1", needsKey: false, needsUrl: false, modelHint: "for example qwen3.5:2b" },
  { id: "custom", label: "OpenAI-compatible (custom endpoint)", apiType: "openai-chat-completions", baseUrl: "", needsKey: false, needsUrl: true, modelHint: "model name from your server" },
  { id: "anthropic", label: "Anthropic", apiType: "anthropic-messages", baseUrl: "https://api.anthropic.com", needsKey: true, needsUrl: false, modelHint: "model name" },
  { id: "openai", label: "OpenAI", apiType: "openai-chat-completions", baseUrl: "https://api.openai.com/v1", needsKey: true, needsUrl: false, modelHint: "model name" },
];

/** Nothing is pre-selected as a vendor favourite: the first entry is the free, private local one. */
export function resolveLoginApiKeyDefaultProvider(_locale?: Locale): ApiKeyProviderChoice {
  return LOGIN_PROVIDER_PRESETS[0]!.id;
}

export function getLoginProviderPreset(choice: ApiKeyProviderChoice): LoginProviderPreset {
  return LOGIN_PROVIDER_PRESETS.find((p) => p.id === choice) ?? LOGIN_PROVIDER_PRESETS[0]!;
}

export function resolveLoginApiKeyProviderLabel(choice: ApiKeyProviderChoice): string {
  return getLoginProviderPreset(choice).label;
}

/** Checks the typed values. Returns an error text, or null when the form can be saved. Warn-only: never blocks a valid local setup for a missing key. */
export function validateLoginProviderForm(
  choice: ApiKeyProviderChoice,
  values: { apiKey: string; baseUrl: string },
): string | null {
  const preset = getLoginProviderPreset(choice);
  if (preset.needsKey && !values.apiKey.trim()) return "Enter an API key.";
  const url = (values.baseUrl.trim() || preset.baseUrl).trim();
  if (!url) return "Enter the endpoint address.";
  try {
    const u = new URL(url);
    if (u.protocol !== "http:" && u.protocol !== "https:") return "The endpoint must start with http:// or https://.";
  } catch {
    return "The endpoint address is not valid.";
  }
  return null;
}

/** The provider config the form saves: a plain personal provider with no vendor template. */
export function buildLoginProviderInitialConfig(
  choice: ApiKeyProviderChoice,
  values: { apiKey: string; baseUrl: string },
) {
  const preset = getLoginProviderPreset(choice);
  const baseUrl = (values.baseUrl.trim() || preset.baseUrl).replace(/\/+$/, "");
  const apiKey = values.apiKey.trim() || (preset.needsKey ? "" : "local");
  return {
    providerName: preset.label,
    api: { type: preset.apiType, baseUrl },
    access: { type: "api-key" as const, apiKey },
  };
}

/** Skipping only records that the first-run choice was made. It does not pick a vendor family. */
export function buildLoginApiKeySkipSettings(now: number): Pick<
  AppSettings,
  "providerFamilyDomainUpdatedAt" | "providerFamilyDomainMigrated"
> {
  return { providerFamilyDomainUpdatedAt: now, providerFamilyDomainMigrated: true };
}

export function shouldShowLoginApiKeyLink(
  apiKeyValue: string,
  apiKeyUrl: string | undefined,
): boolean {
  return Boolean(apiKeyUrl) && apiKeyValue.trim().length === 0;
}

export function buildLoginApiKeyDefaultModelPreferenceFromSelection(
  view: ModelSelectionView,
  providerId: string,
): string | null {
  const firstModel = view.providers.find((provider) => provider.providerId === providerId)
    ?.models[0]?.modelId;
  return firstModel ? encodeCustomModelValue(providerId, firstModel) : null;
}

export function resolveHydratedLoginApiKeyValue({
  savedApiKey,
  userEdited,
}: {
  savedApiKey: string;
  userEdited: boolean;
}): string | null {
  if (userEdited) {
    return null;
  }
  return savedApiKey.trim();
}

/** Optional context window typed on the first-run form. Returns a whole number of tokens, or null when empty or not usable. */
export function parseContextWindowInput(value: string): number | null {
  const text = value.trim().replace(/[,_\s]/g, "");
  if (!/^\d+$/.test(text)) return null;
  const n = Number(text);
  return Number.isSafeInteger(n) && n >= 1024 && n <= 100_000_000 ? n : null;
}

export const OLLAMA_CONTEXT_HINT =
  "Ollama has its own limit (4096 by default on most laptops). Set the same number in Ollama: Settings, Context length, then pick at least 16384 for Spark.";
