// Saves a provider chosen with "login <provider> --key-file ... --model NAME" into the same personal
// provider_config.json that the app already reads (private copy). The key goes only into that private
// file (written with private file permissions by the repository), never to chat or logs.
import { homedir } from "node:os";
import { join } from "node:path";
import {
  ApiKeyAccessConfig,
  ModelConfig,
  ProviderApiConfig,
  ProviderConfig,
  type ProviderApiType,
} from "@spark/provider";
import {
  NodePersonalProviderConfigRepository,
  PERSONAL_PROVIDER_CONFIG_FILE_NAME,
  SPARK_PERSONAL_PROVIDER_CONFIG_FILE_ENV,
} from "@spark/provider-node";
import { readLegacyCliPersonalProviderConfig } from "./app/legacy-cli-personal-provider-config-importer.js";

type EnvRecord = Record<string, string | undefined>;

export interface GenericProviderPlan {
  readonly providerId: string;
  readonly apiType: ProviderApiType;
  readonly baseUrl: string;
  readonly apiKey?: string;
  readonly reuseSavedKey?: boolean;
  readonly modelId?: string;
}

export function resolveGenericProviderConfigPath(env: EnvRecord): string {
  const explicit = env[SPARK_PERSONAL_PROVIDER_CONFIG_FILE_ENV]?.trim();
  if (explicit) return explicit;
  const base = env.SPARK_DATA_BASE_DIR?.trim() || homedir();
  return join(base, ".spark", "v2", PERSONAL_PROVIDER_CONFIG_FILE_NAME);
}

export function createGenericProviderWriter(env: EnvRecord) {
  return {
    async hasSavedKey(providerId: string): Promise<boolean> {
      const repository = new NodePersonalProviderConfigRepository({
        filePath: resolveGenericProviderConfigPath(env),
        importLegacy: () => readLegacyCliPersonalProviderConfig({}),
        pollingIntervalMs: false,
      });
      try {
        const snapshot = await repository.read();
        const access = snapshot.providers.rules().find((rule) => rule.providerId === providerId)?.config.access;
        const key = access && "apiKey" in access ? access.apiKey : undefined;
        return Boolean(key) && key !== "none";
      } finally {
        repository.dispose();
      }
    },
    async saveProvider(plan: GenericProviderPlan): Promise<{ configPath: string; credentialsPath: string }> {
      const path = resolveGenericProviderConfigPath(env);
      const repository = new NodePersonalProviderConfigRepository({
        filePath: path,
        importLegacy: () => readLegacyCliPersonalProviderConfig({}),
        pollingIntervalMs: false,
      });
      try {
        await repository.update((current) => {
          const existing = current.providers.rules().find((rule) => rule.providerId === plan.providerId);
          const access = existing?.config.access;
          const previousApiKey = access && "apiKey" in access ? access.apiKey : undefined;
          const previousModelIds = existing?.config.personalModelIds ?? [];
          const modelIds =
            plan.modelId && !previousModelIds.includes(plan.modelId)
              ? [...previousModelIds, plan.modelId]
              : [...previousModelIds];
          const providers = current.providers.setRule({
            providerId: plan.providerId,
            ...(existing?.providerName ? { providerName: existing.providerName } : {}),
            config: new ProviderConfig({
              group: "standard-personal",
              access: new ApiKeyAccessConfig({ apiKey: plan.apiKey || previousApiKey || "none" }),
              api: new ProviderApiConfig({ type: plan.apiType, baseUrl: plan.baseUrl }),
              ...(modelIds.length > 0 ? { personalModelIds: modelIds, modelOrder: modelIds } : {}),
            }),
          });
          return Object.freeze({
            providers,
            models: current.models,
            providerOrder: current.providerOrder,
            defaultModelSelection: plan.modelId
              ? { providerId: plan.providerId, modelId: plan.modelId }
              : current.defaultModelSelection,
          });
        });
      } finally {
        repository.dispose();
      }
      return { configPath: path, credentialsPath: path };
    },
  };
}
