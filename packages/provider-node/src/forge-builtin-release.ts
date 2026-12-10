import { z } from "zod";
import {
  parseSparkBuiltinModelConfigRules,
  parseSparkBuiltinProviderConfigRules,
  type ModelConfigRules,
  type ProviderConfigMap,
  type ProviderTemplateMap,
} from "@spark/provider";

export const SPARK_BUILTIN_RELEASE_SCHEMA_VERSION = 1 as const;
const RETIRED_ZAPI_PROVIDER_ID = "builtin:zapi";

export interface SparkBuiltinConfigContent {
  readonly providers: ProviderConfigMap;
  readonly providerTemplates: ProviderTemplateMap;
  readonly modelConfigRules: ModelConfigRules;
}

export interface SparkBuiltinRelease {
  readonly schemaVersion: typeof SPARK_BUILTIN_RELEASE_SCHEMA_VERSION;
  readonly revision: number;
  readonly config: SparkBuiltinConfigContent;
}

const releaseSchema = z
  .object({
    schemaVersion: z.literal(SPARK_BUILTIN_RELEASE_SCHEMA_VERSION),
    revision: z.number().int().nonnegative().max(Number.MAX_SAFE_INTEGER),
    config: z
      .object({
        providerConfigRules: z.unknown(),
        modelConfigRules: z.unknown(),
      })
      .strict(),
  })
  .strict();

export function decodeSparkBuiltinRelease(input: unknown): SparkBuiltinRelease {
  const parsed = releaseSchema.parse(input);
  const { providers, providerTemplates } = parseSparkBuiltinProviderConfigRules(
    parsed.config.providerConfigRules,
  );
  // ZAPI has left the product; after the Renderer static entry is removed, an old Remote Release or LKG must not
  // be re-published through the target Host Registry. Reject the whole incompatible Release and let the Source fall back to a compatible candidate.
  if (providers.has(RETIRED_ZAPI_PROVIDER_ID)) {
    throw new Error(`The Built-in Release contains a retired Provider: ${RETIRED_ZAPI_PROVIDER_ID}`);
  }
  return Object.freeze({
    schemaVersion: SPARK_BUILTIN_RELEASE_SCHEMA_VERSION,
    revision: parsed.revision,
    config: Object.freeze({
      providers,
      providerTemplates,
      modelConfigRules: parseSparkBuiltinModelConfigRules(parsed.config.modelConfigRules),
    }),
  });
}

export function encodeSparkBuiltinRelease(release: SparkBuiltinRelease): object {
  return {
    schemaVersion: SPARK_BUILTIN_RELEASE_SCHEMA_VERSION,
    revision: release.revision,
    config: {
      providerConfigRules: {
        templateRules: release.config.providerTemplates.toJSON(),
        providerRules: release.config.providers.toJSON(),
      },
      modelConfigRules: release.config.modelConfigRules.toSparkBuiltinJSON(),
    },
  };
}

export function serializeSparkBuiltinRelease(release: SparkBuiltinRelease): string {
  return JSON.stringify(encodeSparkBuiltinRelease(release));
}
