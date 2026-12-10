import { join } from "node:path";
import {
  NodeProviderConfigRuntime,
  PERSONAL_PROVIDER_CONFIG_FILE_NAME,
  type PersonalProviderConfigRecoveryEvent,
  type NodeProviderConfigRuntimeOptions,
} from "@spark/provider-node";
import type { ModelProviderConfig } from "./legacyModelProviderSerialized.js";
import { getAppConfigDir } from "../paths.js";
import { importLegacyPersonalProviderConfig } from "./legacyPersonalProviderConfigImporter.js";

export interface ProviderConfigRuntimeOptions {
  readonly sparkBuiltinFilePath: string;
  readonly sparkBuiltinActiveFilePath?: string;
  readonly forgeBuiltinRemote?: NodeProviderConfigRuntimeOptions["forgeBuiltinRemote"];
  readonly forgeBuiltinEnvironment?: NodeProviderConfigRuntimeOptions["forgeBuiltinEnvironment"];
  readonly onSparkBuiltinRefreshError?: (error: unknown) => void;
  readonly onPersonalConfigRecovery?: (event: PersonalProviderConfigRecoveryEvent) => void;
  readonly onPersonalConfigPollingError?: (error: unknown) => void;
  readonly personalFilePath?: string;
  readonly personalPollingIntervalMs?: number | false;
  readonly readLegacyProviders?: () => Promise<readonly ModelProviderConfig[]>;
  readonly watch?: boolean;
}

/**
 * Services assembly layer: provides the App config directory and the one-time migration entry for published legacy configs.
 * Config migration keeps Spark users' provider data; the file runtime is implemented solely by @spark/provider-node.
 */
export class ProviderConfigRuntime {
  readonly configService: NodeProviderConfigRuntime["configService"];
  readonly #runtime: NodeProviderConfigRuntime;

  constructor(options: ProviderConfigRuntimeOptions) {
    const runtimeOptions: NodeProviderConfigRuntimeOptions = {
      sparkBuiltinFilePath: options.sparkBuiltinFilePath,
      sparkBuiltinActiveFilePath: options.sparkBuiltinActiveFilePath,
      forgeBuiltinRemote: options.forgeBuiltinRemote,
      forgeBuiltinEnvironment: options.forgeBuiltinEnvironment,
      onSparkBuiltinRefreshError: options.onSparkBuiltinRefreshError,
      onPersonalConfigRecovery: options.onPersonalConfigRecovery,
      onPersonalConfigPollingError: options.onPersonalConfigPollingError,
      personalFilePath:
        options.personalFilePath ?? join(getAppConfigDir(), PERSONAL_PROVIDER_CONFIG_FILE_NAME),
      personalPollingIntervalMs: options.personalPollingIntervalMs,
      watch: options.watch,
      ...(options.readLegacyProviders
        ? {
            importLegacy: async () =>
              importLegacyPersonalProviderConfig({
                legacyProviders: await options.readLegacyProviders!(),
              }),
          }
        : {}),
    };
    this.#runtime = new NodeProviderConfigRuntime(runtimeOptions);
    this.configService = this.#runtime.configService;
  }

  start(): Promise<void> {
    return this.#runtime.start();
  }

  get personalRepository(): NodeProviderConfigRuntime["personalRepository"] {
    return this.#runtime.personalRepository;
  }

  resolveSparkBuiltinActiveFilePath(): Promise<string> {
    return this.#runtime.resolveSparkBuiltinActiveFilePath();
  }

  refreshSparkBuiltin(options?: { readonly force?: boolean }) {
    return this.#runtime.refreshSparkBuiltin(options);
  }

  onDidCheckSparkBuiltin(listener: () => Promise<void>): () => void {
    return this.#runtime.onDidCheckSparkBuiltin(listener);
  }

  dispose(): void {
    this.#runtime.dispose();
  }
}

export function createProviderConfigRuntime(
  options: ProviderConfigRuntimeOptions,
): ProviderConfigRuntime {
  return new ProviderConfigRuntime(options);
}
