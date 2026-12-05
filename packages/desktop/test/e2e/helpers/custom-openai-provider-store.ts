import { readFile } from "node:fs/promises";
import { resolve } from "node:path";
import {
  ApiKeyAccessConfig,
  ModelConfig,
  ModelOptionSpecsConfig,
  ModelPropertiesConfig,
  ProviderApiConfig,
  ProviderConfig,
  type ProviderConfigLayerSnapshot,
} from "@spark/provider";
import { NodePersonalProviderConfigRepository } from "@spark/provider-node";
import {
  createE2EProviderModelSnapshot,
  getE2EAppDataPaths,
  type E2EModelProviderSnapshot,
  type E2EProviderModality,
} from "./desktop-app.js";
import { getUpstreamApiKey } from "./upstream-provider.js";

// Fix reason: the WDIO worker's os.homedir() may differ from the E2E_HOME_DIR the desktop-app uses;
// direct seed must reuse the same sandbox path, otherwise the Provider is written where the app cannot read it.
const E2E_APP_DATA_PATHS = getE2EAppDataPaths();
const PERSONAL_CONFIG_FILE = E2E_APP_DATA_PATHS.configFile;
const E2E_PROVIDER_RUNTIME_FILE = resolve(
  process.env.SPARK_E2E_NETWORK_CAPTURE_DIR?.trim() ||
    resolve(E2E_APP_DATA_PATHS.homeDir, "..", ".e2e-network-capture"),
  "upstream-runtime.json",
);

const E2E_MODEL_CONTEXT_WINDOW = 200_000;
const E2E_MODEL_MAX_OUTPUT_TOKENS = 32_000;

export interface SeedCustomOpenAIProviderOptions {
  reasoningLevel?: NonNullable<
    ConstructorParameters<typeof ModelOptionSpecsConfig>[0]
  >["reasoningLevel"];
  baseURL?: string;
  // null is dedicated to the incomplete-config regression; undefined keeps the ordinary text-only fixture.
  inputModalities?: readonly E2EProviderModality[] | null;
  modelId: string;
  providerId: string;
  providerName: string;
}

export async function seedCustomOpenAIChatCompletionsProvider({
  baseURL: explicitBaseURL,
  inputModalities,
  reasoningLevel,
  modelId,
  providerId,
  providerName,
}: SeedCustomOpenAIProviderOptions): Promise<E2EModelProviderSnapshot> {
  const baseURL = explicitBaseURL?.trim() || (await resolveSeededReplayBaseUrl());
  if (!baseURL) {
    throw new Error(
      "没有找到已 seed 的 replay provider Base URL，无法写入 OpenAI-compatible provider",
    );
  }

  const providerConfig = new ProviderConfig({
    // The new format requires personal Providers to be explicitly grouped, otherwise there is a config record but no executable model.
    group: "standard-personal",
    access: new ApiKeyAccessConfig({ apiKey: getUpstreamApiKey() }),
    api: new ProviderApiConfig({ type: "openai-chat-completions", baseUrl: baseURL }),
    personalModelIds: [modelId],
  });
  const repository = new NodePersonalProviderConfigRepository({
    filePath: PERSONAL_CONFIG_FILE,
    pollingIntervalMs: false,
  });
  try {
    await repository.update((current) => ({
      ...current,
      providers: current.providers.setRule({ providerId, providerName, config: providerConfig }),
      models: current.models.setExact(
        providerId,
        modelId,
        createE2EModelConfig(inputModalities, reasoningLevel),
      ),
    }));
  } finally {
    repository.dispose();
  }

  // The return value is only E2E's observation projection of Personal Config and takes no part in runtime assembly.
  return createSeededOpenAIProvider({
    baseURL,
    inputModalities,
    modelId,
    providerId,
    providerName,
  });
}

export async function seedCustomAnthropicMessagesProvider({
  baseURL,
  modelId,
  providerId,
  providerName,
  supportsMidConversationSystem = false,
}: {
  baseURL: string;
  modelId: string;
  providerId: string;
  providerName: string;
  /** Makes the CLI remind per the MCS projection (role: system message); unsupported by default like other fixtures. */
  supportsMidConversationSystem?: boolean;
}): Promise<E2EModelProviderSnapshot> {
  const providerConfig = new ProviderConfig({
    group: "standard-personal",
    access: new ApiKeyAccessConfig({ apiKey: getUpstreamApiKey() }),
    api: new ProviderApiConfig({
      type: "anthropic-messages",
      baseUrl: baseURL.replace(/\/+$/u, ""),
    }),
    personalModelIds: [modelId],
  });
  const repository = new NodePersonalProviderConfigRepository({
    filePath: PERSONAL_CONFIG_FILE,
    pollingIntervalMs: false,
  });
  try {
    await repository.update((current) => ({
      ...current,
      providers: current.providers.setRule({ providerId, providerName, config: providerConfig }),
      models: current.models.setExact(
        providerId,
        modelId,
        createE2EModelConfig(["text"], undefined, supportsMidConversationSystem),
      ),
    }));
  } finally {
    repository.dispose();
  }
  const now = Date.now();
  return {
    id: providerId,
    name: providerName,
    apiFormat: "anthropic-messages",
    apiKey: getUpstreamApiKey(),
    apiKeyRequired: true,
    defaultKind: "anthropic",
    endpoints: { baseURL, paths: { anthropic: "" } },
    models: [
      createE2EProviderModelSnapshot({
        id: modelId,
        kinds: ["anthropic"],
        defaultKind: "anthropic",
        contextWindow: E2E_MODEL_CONTEXT_WINDOW,
        maxOutputTokens: E2E_MODEL_MAX_OUTPUT_TOKENS,
        supportsTools: true,
        supportsJsonSchemaOutput: false,
      }),
    ],
    source: "custom",
    createdAt: now,
    updatedAt: now,
  };
}

export async function resolveSeededReplayBaseUrl() {
  const envBaseURL = process.env.E2E_PROVIDER_RUNTIME_BASE_URL?.trim();
  if (envBaseURL) return normalizeReplayRootBaseUrl(envBaseURL);

  const runtimeBaseURL = await readReplayRootBaseUrlFromRuntimeFile();
  if (runtimeBaseURL) return runtimeBaseURL;

  const personal = await readPersonalProviderConfig();
  for (const [, provider] of personal.providers.entries()) {
    if (
      provider.access?.type === "api-key" &&
      provider.access.apiKey?.trim() === getUpstreamApiKey()
    ) {
      return normalizeReplayRootBaseUrl(provider.api?.baseUrl ?? "");
    }
  }
  return "";
}

function createE2EModelConfig(
  inputModalities: readonly E2EProviderModality[] | null | undefined,
  reasoningLevel?: SeedCustomOpenAIProviderOptions["reasoningLevel"],
  supportsMidConversationSystem = false,
): ModelConfig {
  const inputs = new Set(inputModalities ?? ["text"]);
  return new ModelConfig({
    // direct seed once saved only some fields: the local settings page could not take it in, and the remote could not accept it as the default model either.
    enabled: true,
    properties: new ModelPropertiesConfig({
      requiresMfjsToolSchema: false,
      contextWindow: E2E_MODEL_CONTEXT_WINDOW,
      inputFormat:
        inputModalities === null
          ? null
          : {
              supportsText: inputs.has("text"),
              supportsImage: inputs.has("image"),
              supportsVideo: inputs.has("video"),
              supportsAudio: inputs.has("audio"),
              supportsPdf: inputs.has("pdf"),
            },
      outputFormat: { supportsText: true },
      supportsToolCall: true,
      supportsJsonSchemaOutput: false,
      supportsNativeWebSearch: false,
      supportsMidConversationSystem,
    }),
    optionSpecs: new ModelOptionSpecsConfig({
      // The dedicated case needs the full declaration of the tier and wire to verify; the default fixture stays free of thinking parameters.
      reasoningLevel: reasoningLevel ?? { values: ["disabled"], map: "{}" },
      maxOutputTokens: {
        max: E2E_MODEL_MAX_OUTPUT_TOKENS,
        map: '{"max_completion_tokens":maxOutputTokens}',
      },
    }),
  });
}

function createSeededOpenAIProvider({
  baseURL,
  inputModalities,
  modelId,
  providerId,
  providerName,
}: SeedCustomOpenAIProviderOptions & { baseURL: string }): E2EModelProviderSnapshot {
  const now = Date.now();
  const model = createE2EProviderModelSnapshot({
    id: modelId,
    kinds: ["openai-compatible"],
    defaultKind: "openai-compatible",
    contextWindow: E2E_MODEL_CONTEXT_WINDOW,
    maxOutputTokens: E2E_MODEL_MAX_OUTPUT_TOKENS,
    supportsTools: true,
    supportsJsonSchemaOutput: false,
    ...(inputModalities ? { modalities: { input: inputModalities, output: ["text"] } } : {}),
  });
  return {
    id: providerId,
    name: providerName,
    apiFormat: "openai-chat-completions",
    apiKey: getUpstreamApiKey(),
    apiKeyRequired: true,
    defaultKind: "openai-compatible",
    endpoints: { baseURL, paths: { "openai-compatible": "" } },
    models: [model],
    source: "custom",
    createdAt: now,
    updatedAt: now,
  };
}

async function readPersonalProviderConfig(): Promise<ProviderConfigLayerSnapshot> {
  const repository = new NodePersonalProviderConfigRepository({
    filePath: PERSONAL_CONFIG_FILE,
    pollingIntervalMs: false,
  });
  try {
    return await repository.read();
  } finally {
    repository.dispose();
  }
}

async function readReplayRootBaseUrlFromRuntimeFile() {
  try {
    const json = JSON.parse(await readFile(E2E_PROVIDER_RUNTIME_FILE, "utf-8")) as {
      baseUrl?: string;
    };
    return normalizeReplayRootBaseUrl(json.baseUrl ?? "");
  } catch {
    return "";
  }
}

function normalizeReplayRootBaseUrl(baseURL: string) {
  const trimmed = baseURL.trim().replace(/\/+$/, "");
  if (!trimmed) return "";
  return trimmed.endsWith("/anthropic") ? trimmed.slice(0, -"/anthropic".length) : trimmed;
}

/**
 * Delete a custom Provider and its model rules from Personal Config, simulating the Provider being delisted from the Registry
 * (the scenario where a session's resident model expires after a plan ends / account switch). After writing to disk, the settings page refresh still makes the in-process Registry re-read.
 */
export async function removeCustomProviderFromPersonalConfig(providerId: string): Promise<void> {
  const repository = new NodePersonalProviderConfigRepository({
    filePath: PERSONAL_CONFIG_FILE,
    pollingIntervalMs: false,
  });
  try {
    await repository.update((current) => ({
      ...current,
      providers: current.providers.delete(providerId),
      models: current.models.deleteExactForProvider(providerId),
    }));
  } finally {
    repository.dispose();
  }
}
