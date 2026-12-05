import {
  AccountProviderService,
  MutableAccountProviderConfigSource,
  parseAccountProviderConfigMap,
  type AccountProviderConfigSnapshot,
  type AccountProviderStates,
} from "@spark/provider";
import {
  isBuiltinModelProviderId,
  resolveRuntimeSparkEndpointOrigin,
  SPARK_VERSION,
} from "@spark/shared";
import { dirname, join } from "node:path";
import {
  NodeModelSelectionConfigRepository,
  NodeProviderRegistryRuntime,
  resolveNodeProviderRuntimePaths,
  downloadSparkBuiltinRelease,
  resolveSparkBuiltinClientPlatform,
  SPARK_BUILTIN_PROVIDER_BUNDLED_CONFIG_FILE_ENV,
  type SparkBuiltinRefreshEvent,
} from "@spark/provider-node";
import {
  createSharedSparkCredentialStore,
  type SharedSparkCredentialStore,
} from "@spark/adapters/auth";
import { isBuiltinRemoteRefreshEnabled } from "./builtin-remote-refresh-optin.js";
import { readLegacyCliPersonalProviderConfig } from "./legacy-cli-personal-provider-config-importer.js";
import {
  createStandaloneProviderRuntimeHeadersPort,
  readStandaloneAccountProviderConfigSnapshot,
} from "./standalone-account-provider-runtime.js";

export interface ProcessProviderRegistryRuntimeOptions {
  /** The one-time import of account credentials and legacy config owned by the Standalone Prompt CLI / TUI itself. */
  readonly standalone?: {
    readonly credentialStore?: SharedSparkCredentialStore;
    readonly legacyCliUserConfigFilePath?: string;
    readonly onAccountInitializationError?: (error: unknown) => void;
    readonly request?: typeof fetch;
    readonly onBuiltinRefreshError?: (error: unknown) => void;
    readonly onBuiltinRefreshResult?: (event: SparkBuiltinRefreshEvent) => void;
  };
}

export async function startProcessProviderRegistryRuntime(
  env: Readonly<Record<string, string | undefined>>,
  options: ProcessProviderRegistryRuntimeOptions = {},
) {
  const paths = resolveNodeProviderRuntimePaths(env);
  if (!paths) {
    throw new Error("Missing the Spark Built-in / Personal Config path for the process Provider Registry");
  }

  const accountSource = new MutableAccountProviderConfigSource();
  const credentialStore = options.standalone
    ? (options.standalone.credentialStore ?? createSharedSparkCredentialStore({ env: { ...env } }))
    : undefined;
  let standaloneAccount: AccountProviderService | undefined;
  const bundledFile = options.standalone
    ? env[SPARK_BUILTIN_PROVIDER_BUNDLED_CONFIG_FILE_ENV]?.trim()
    : undefined;
  const runtime = new NodeProviderRegistryRuntime({
    ...paths,
    ...(bundledFile
      ? {
          sparkBuiltinFilePath: bundledFile,
          sparkBuiltinActiveFilePath: paths.sparkBuiltinFilePath,
          ...(isBuiltinRemoteRefreshEnabled(env) ? { zcodeBuiltinRemote: {
            controlFilePath: join(
              dirname(paths.sparkBuiltinFilePath),
              "zcode-builtin-refresh.json",
            ),
            resolveEndpointKey: () => resolveRuntimeSparkEndpointOrigin(env),
            fetchRelease: (
              endpointOrigin: string,
              signal: AbortSignal,
              { reuseUrl }: { readonly reuseUrl?: string },
            ) =>
              downloadSparkBuiltinRelease({
                endpointOrigin,
                signal,
                appVersion: SPARK_VERSION,
                platform: resolveSparkBuiltinClientPlatform(),
                request: options.standalone?.request ?? globalThis.fetch,
                resolveZcodeJwtToken: () => credentialStore?.load("zcodejwttoken"),
                ...(reuseUrl ? { reuseUrl } : {}),
              }),
            onRefreshResult: options.standalone?.onBuiltinRefreshResult,
          } } : {}),
        }
      : {}),
    onSparkBuiltinRefreshError: options.standalone?.onBuiltinRefreshError,
    accountSource,
    ...(credentialStore
      ? {
          createAccountSource(configService) {
            standaloneAccount = new AccountProviderService({
              configSource: configService,
              async resolve({ configRevision, configuredProviders }) {
                // Use the Built-in captured this round, rather than asynchronously reading another copy of the file and only stamping a new revision.
                const snapshot = await readStandaloneAccountProviderConfigSnapshot(
                  credentialStore,
                  env,
                  {
                    revision: configRevision,
                    providers: configuredProviders,
                  },
                );
                return {
                  providers: snapshot.providers,
                  states: snapshot.states ?? {},
                };
              },
            });
            standaloneAccount.onDidRefreshError(({ error }) => {
              try {
                options.standalone?.onAccountInitializationError?.(error);
              } catch {
                /* An observation callback must not change account facts. */
              }
            });
            return standaloneAccount;
          },
        }
      : {}),
    ...(options.standalone
      ? {
          importLegacy: () =>
            readLegacyCliPersonalProviderConfig({
              ...(options.standalone?.legacyCliUserConfigFilePath
                ? { filePath: options.standalone.legacyCliUserConfigFilePath }
                : {}),
            }),
        }
      : {}),
  });
  const disposeRecovery = standaloneAccount
    ? runtime.onDidCheckSparkBuiltin(async () => {
        const [config, account] = await Promise.all([
          runtime.configService.read(),
          standaloneAccount!.read(),
        ]);
        if (config.sparkBuiltinRevision !== account.basedOnSparkBuiltinRevision)
          await standaloneAccount!.refresh("builtin-account-recovery");
      })
    : undefined;
  // Reuse the AccountService serial, stale-result-discard mechanism: credential changes and Built-in changes must not be published independently.
  const standaloneHeaders = credentialStore
    ? createStandaloneProviderRuntimeHeadersPort(credentialStore, env)
    : undefined;
  const disposeCredentialSubscription = credentialStore?.onDidChange?.(async () => {
    await standaloneHeaders?.invalidateChangedCredentials();
    await standaloneAccount!.refresh("standalone-credentials-changed");
    await runtime.registryService.refresh("standalone-credentials-barrier");
  });
  try {
    await runtime.start();
    const snapshot = runtime.registryService.getSnapshot()!;
    const modelSelectionConfigRepository = new NodeModelSelectionConfigRepository({
      personalRepository: runtime.personalRepository,
    });
    try {
      const configuredDefaultModelSelection = await modelSelectionConfigRepository.read();
      return Object.freeze({
        accountSource: standaloneAccount ?? accountSource,
        async syncAccountProviderConfig(next: AccountProviderConfigSnapshot): Promise<boolean> {
          if (standaloneAccount)
            throw new Error("The Standalone Account is managed by this process and does not accept Host overrides");
          const changed = accountSource.replace(next, "host-account-config");
          // Source dedup only proves receipt, not that the last refresh succeeded. Refresh anyway on re-delivery; when the companion config has not arrived,
          // the Registry keeps the complete old snapshot - a receipt acknowledgment must never masquerade as an application acknowledgment.
          await runtime.registryService.refresh("host-account-config");
          return changed;
        },
        dispose() {
          disposeCredentialSubscription?.();
          standaloneHeaders?.clearProjectTokens();
          disposeRecovery?.();
          standaloneAccount?.dispose();
          modelSelectionConfigRepository.dispose();
          runtime.dispose();
        },
        ...(credentialStore
          ? {
              providerRuntimeHeadersPort: standaloneHeaders!,
            }
          : {}),
        runtime,
        snapshot,
        modelSelectionConfigRepository,
        configuredDefaultModelSelection,
      });
    } catch (error) {
      disposeCredentialSubscription?.();
      modelSelectionConfigRepository.dispose();
      throw error;
    }
  } catch (error) {
    disposeCredentialSubscription?.();
    disposeRecovery?.();
    standaloneAccount?.dispose();
    runtime.dispose();
    throw error;
  }
}

/** Parse the protocol envelope into the third-layer Account Config Overlay used by the process Registry. */
export function parseProcessAccountProviderConfigSnapshot(input: {
  readonly revision: string;
  readonly basedOnSparkBuiltinRevision: string;
  readonly providers: unknown;
  readonly states?: AccountProviderStates;
}): AccountProviderConfigSnapshot {
  const revision = input.revision.trim();
  if (!revision) throw new Error("Account Config revision must not be empty");
  const basedOnSparkBuiltinRevision = input.basedOnSparkBuiltinRevision.trim();
  if (!basedOnSparkBuiltinRevision) {
    throw new Error("Account Config Built-in revision must not be empty");
  }
  const providers = parseAccountProviderConfigMap(input.providers);
  for (const [providerId, provider] of providers.entries()) {
    // Constrains only ordinary account envelopes of hosted Workers; standalone CLI, API, and idle time need no current.
    if (
      isBuiltinModelProviderId(providerId) &&
      provider.access?.type === "zhipu-account" &&
      provider.access.entitled &&
      typeof input.states?.[providerId]?.current !== "boolean"
    ) {
      throw new Error(`Account State is missing current: ${providerId}`);
    }
  }
  return Object.freeze({
    revision,
    basedOnSparkBuiltinRevision,
    providers,
    // Belongs to the same snapshot as the Overlay; never update the revision while dropping the current connection facts.
    ...(input.states ? { states: input.states } : {}),
  });
}
