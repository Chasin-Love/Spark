export { SparkCliLoginError } from "./auth-login-contract.js";
export type {
  CodingPlanProviderId,
  LoginSparkCliOptions,
  LoginSparkCliResult,
  LoginBigmodelCodingPlanOptions,
  LoginBigmodelCodingPlanResult,
  ConfigureCodingPlanApiKeyOptions,
  ConfigureCodingPlanApiKeyResult,
  LogoutSparkCliOptions,
  LogoutSparkCliResult,
} from "./auth-login-contract.js";
import {
  SparkCliLoginError,
  type CodingPlanProviderId,
  type LoginSparkCliOptions,
  type LoginSparkCliResult,
  type LoginBigmodelCodingPlanOptions,
  type LoginBigmodelCodingPlanResult,
  type ConfigureCodingPlanApiKeyOptions,
  type ConfigureCodingPlanApiKeyResult,
  type LogoutSparkCliOptions,
  type LogoutSparkCliResult,
} from "./auth-login-contract.js";
import {
  CLI_OAUTH_INVALID_FLOW_CODE,
  CliOAuthError,
  createCodingPlanApiKeyResolver,
  createSharedSparkCredentialStore,
  createCliOAuthClient,
  createCliOAuthPollToken,
  openUrlInBrowser,
  SHARED_SPARK_CREDENTIAL_KEYS,
  type CliOAuthClient,
  type SharedSparkCredentialStore,
} from "@spark/adapters";
import { createConfig } from "@spark/adapters/config";
import { createNodeHttpClientAdapter } from "@spark/adapters/http";
import type { EnvRecord } from "@spark/adapters/model";
import { buildSparkEndpointUrls, resolveRuntimeSparkEndpointOrigin } from "@spark/shared";
import { setTimeout as delay } from "node:timers/promises";
import {
  createStandaloneAccountIdentityFromSecret,
  hasStandaloneCodingPlanAccess,
  readStandaloneCodingPlanProviders,
  resolveStandaloneCodingPlanProvider,
  standaloneAccountIdentityCredentialKey,
  standaloneAccountAuthSourceCredentialKey,
  standaloneAccountProviderCredentialKey,
} from "./app/standalone-account-provider-runtime.js";
import {
  NodeModelSelectionConfigRepository,
  NodePersonalProviderConfigRepository,
  PERSONAL_PROVIDER_CONFIG_FILE_NAME,
  SPARK_PERSONAL_PROVIDER_CONFIG_FILE_ENV,
} from "@spark/provider-node";
import { dirname, join } from "node:path";
import { readLegacyCliPersonalProviderConfig } from "./app/legacy-cli-personal-provider-config-importer.js";
import { throwIfAborted, waitWithAbort } from "./auth-login-abort.js";
import { pollUntilReady } from "./auth-login-polling.js";

const DEFAULT_LOGIN_TIMEOUT_MS = 5 * 60 * 1_000;

/**
 * Z.ai and BigModel share server-side polling login: init gets the authorization URL, polls until ready after browser authorization,
 * then resolves project access material and writes credentials and the default model. OAuth login persists no derived API Key;
 * at runtime, `authSource: "oauth"` exchanges the access token for request credentials.
 */
export async function loginSparkCli(
  options: LoginSparkCliOptions = {},
): Promise<LoginSparkCliResult> {
  const env = options.env ?? process.env;
  const providerId = options.providerId ?? "zai";
  const now = options.now ?? Date.now;
  const timeoutMs = options.timeoutMs ?? DEFAULT_LOGIN_TIMEOUT_MS;
  const deadlineMs = now() + timeoutMs;
  const timeoutController = new AbortController();
  const signal = options.abortSignal
    ? AbortSignal.any([options.abortSignal, timeoutController.signal])
    : timeoutController.signal;
  const timeoutError = () =>
    new SparkCliLoginError("auth_timeout", "Authorization timed out. Please retry login.");
  let timer = setTimeout(() => timeoutController.abort(timeoutError()), timeoutMs);
  try {
    throwIfAborted(signal);
    const pollToken = options.pollToken ?? createCliOAuthPollToken();
    const credentialStore = options.credentialStore ?? createSharedSparkCredentialStore({ env });
    // The CLI may also race Desktop restore: keep the generation before init; a late result must not refill a new empty store.
    const credentialGuard = await credentialStore.captureRecoveryGuard();
    const expectedSession = await credentialStore.loadOAuthSessionSnapshot();
    // Bug cause: the empty-store snapshot did not touch the system store, so store unavailability only surfaced when the user finished authorization and wrote credentials.
    // Confirm write capability before authorization; raw secure-storage errors throw straight up, consistent with snapshot decryption failure when a session already exists.
    await waitWithAbort(credentialStore.assertWritable(), signal);
    const oauthClient = createOAuthClient(options, env);
    const initData = await waitWithAbort(oauthClient.init({ pollToken }, { signal }), signal);
    // Bug cause: the old logic subtracted the server expires_at from local time; with the local clock X seconds fast, a 300-second flow only had
    // 300 - X seconds left, and about 5+ minutes fast meant every login timed out. expires_at and server_time from the same response share the server
    // clock; their difference is the remaining lifetime independent of the local clock; falls back to local time when the server returns no server_time.
    const serverNowMs =
      initData.server_time === undefined ? now() : initData.server_time * 1_000;
    const flowLifetimeMs = initData.expires_at * 1_000 - serverNowMs;
    const remainingMs = Math.min(deadlineMs - now(), flowLifetimeMs);
    if (remainingMs <= 0) throw timeoutError();
    const flowDeadlineMs = now() + remainingMs;
    clearTimeout(timer);
    timer = setTimeout(() => timeoutController.abort(timeoutError()), remainingMs);
    await options.onAuthorizeUrl?.(initData);
    throwIfAborted(signal);
    const browser = options.noBrowser
      ? undefined
      : await waitWithAbort(
          (options.openBrowser ?? openUrlInBrowser)(initData.authorize_url),
          signal,
        );
    if (browser) await options.onBrowserOpen?.(browser);
    const readyData = await pollUntilReady({
      abortSignal: signal,
      // pollUntilReady compares expires_at with local time; converting to the expiry time on the local clock, deviation no longer shortens the flow.
      initData: { ...initData, expires_at: flowDeadlineMs / 1_000 },
      now,
      oauthClient,
      onPollStatus: options.onPollStatus,
      pollToken,
      sleep: options.sleep ?? ((ms) => delay(ms, undefined, { signal })),
      timeoutMs: Math.max(0, flowDeadlineMs - now()),
      createError: (code) =>
        code === "auth_timeout"
          ? timeoutError()
          : new SparkCliLoginError(code, "Authorization failed. Please retry login."),
    }).catch((error: unknown) => {
      // The server ends the flow with 3004 (expired or invalid); hint re-login like a local expiry, without leaking the raw HTTP status.
      if (error instanceof CliOAuthError && error.businessCode === CLI_OAUTH_INVALID_FLOW_CODE)
        throw timeoutError();
      throw error;
    });
    const material = await waitWithAbort(
      resolveCodingPlanMaterial({
        accessToken: readyData.accessToken,
        env,
        httpClient: options.httpClient,
        family: providerId,
        resolver: options.apiKeyResolver,
        signal,
      }),
      signal,
    );
    // A cancelled or timed-out login must not write a late ready response into credentials.
    throwIfAborted(signal);
    // Z.ai uses the account user ID as the connection identity; BigModel project tokens are issued per organization and project,
    // so the connection identity follows the stable digest of organization and project, consistent with the runtime token cache scope.
    const accountIdentity =
      providerId === "zai"
        ? readyData.user.user_id
        : createStandaloneAccountIdentityFromSecret(
            JSON.stringify([material.organizationId, material.projectId]),
          );
    try {
      await credentialGuard.run(async () => {
        if (providerId === "zai") {
          await credentialStore.saveZaiLoginCredentials(
            {
              accessToken: readyData.accessToken,
              jwtToken: readyData.token,
              user: readyData.user,
            },
            expectedSession,
            () => throwIfAborted(signal),
          );
        } else {
          const displayName = readyData.user.name || readyData.user.email || readyData.user.user_id;
          const committed = await credentialStore.updateMany(
            {
              ...Object.fromEntries(
                Object.values(SHARED_SPARK_CREDENTIAL_KEYS).map((key) => [key, null]),
              ),
              [SHARED_SPARK_CREDENTIAL_KEYS.activeProvider]: providerId,
              [SHARED_SPARK_CREDENTIAL_KEYS.forgeJwtToken]: readyData.token,
              [SHARED_SPARK_CREDENTIAL_KEYS.bigmodelAccessToken]: readyData.accessToken,
              ...(readyData.refreshToken
                ? { [SHARED_SPARK_CREDENTIAL_KEYS.bigmodelRefreshToken]: readyData.refreshToken }
                : {}),
              [SHARED_SPARK_CREDENTIAL_KEYS.bigmodelUserInfo]: JSON.stringify({
                id: accountIdentity,
                username: displayName,
                displayName,
                rawProfile: readyData.user,
              }),
            },
            { expected: expectedSession, assertCurrent: () => throwIfAborted(signal) },
          );
          if (!committed) throw new Error("OAuth session changed before login commit");
        }
      });
    } catch (error) {
      throw new SparkCliLoginError(
        "credential_write_failed",
        "Login succeeded but writing credentials failed.",
        { cause: error },
      );
    }
    throwIfAborted(signal);
    let configPatch: StandaloneCodingPlanPersistenceResult;
    try {
      configPatch = await credentialGuard.run(() =>
        persistStandaloneCodingPlanConnection({
          accountIdentity,
          authSource: "oauth",
          commitGuard: credentialGuard.commit,
          credentialStore,
          env,
          personalProviderConfigPath: options.personalProviderConfigPath,
          providerId,
        }),
      );
    } catch (error) {
      throw new SparkCliLoginError(
        "config_update_failed",
        "Login succeeded but updating Spark config failed.",
        { cause: error },
      );
    }
    return {
      ...(browser ? { browser } : {}),
      configPath: configPatch.path,
      credentialsPath: credentialStore.filePath,
      model: configPatch.mainModel,
      providerId,
      user: readyData.user,
    };
  } finally {
    clearTimeout(timer);
  }
}

export async function loginBigmodelCodingPlan(
  options: LoginBigmodelCodingPlanOptions = {},
): Promise<LoginBigmodelCodingPlanResult> {
  return {
    ...(await loginSparkCli({ ...options, providerId: "bigmodel" })),
    providerId: "bigmodel",
  };
}

export async function configureCodingPlanApiKey(
  options: ConfigureCodingPlanApiKeyOptions,
): Promise<ConfigureCodingPlanApiKeyResult> {
  const apiKey = options.apiKey.trim();
  if (!apiKey) {
    throw new SparkCliLoginError("config_update_failed", "API key must not be empty.");
  }
  const credentialStore =
    options.credentialStore ?? createSharedSparkCredentialStore({ env: options.env });
  // Manually entered Keys may also wait for the config lock; the entry generation must be followed, avoiding submitting an old default model after restore.
  const credentialGuard = await credentialStore.captureRecoveryGuard();
  const configPatch = await credentialGuard.run(() =>
    persistStandaloneCodingPlanConnection({
      accountIdentity: createStandaloneAccountIdentityFromSecret(apiKey),
      apiKey,
      commitGuard: credentialGuard.commit,
      credentialStore,
      env: options.env ?? process.env,
      personalProviderConfigPath: options.personalProviderConfigPath,
      providerId: options.providerId,
    }),
  );
  return {
    configPath: configPatch.path,
    model: configPatch.mainModel,
    providerId: options.providerId,
  };
}

function createOAuthClient(options: LoginSparkCliOptions, env: EnvRecord): CliOAuthClient {
  return createCliOAuthClient({
    baseUrl:
      options.baseUrl ?? buildSparkEndpointUrls(resolveCliSparkEndpointOrigin(env)).apiBaseUrl,
    providerId: options.providerId ?? "zai",
    httpClient: options.httpClient ?? createDefaultHttpClient(env),
  });
}

function resolveCliSparkEndpointOrigin(env: EnvRecord): string {
  return resolveRuntimeSparkEndpointOrigin(env);
}

function createDefaultHttpClient(env: EnvRecord) {
  const config = createConfig({ env });
  return createNodeHttpClientAdapter({
    env,
    proxyUrl: config.config.network.httpProxy,
    noProxy: config.config.network.noProxy,
    caCertFile: config.config.network.caCertFile,
    timeoutMs: config.config.network.timeout,
  });
}

async function resolveCodingPlanMaterial(input: {
  accessToken: string;
  env: EnvRecord;
  httpClient?: Parameters<typeof createCodingPlanApiKeyResolver>[0]["httpClient"];
  family: CodingPlanProviderId;
  signal?: AbortSignal;
  resolver?: ReturnType<typeof createCodingPlanApiKeyResolver>;
}) {
  const resolver =
    input.resolver ??
    createCodingPlanApiKeyResolver({
      httpClient: input.httpClient ?? createDefaultHttpClient(input.env),
    });
  return resolver.resolveMaterial(
    {
      accessToken: input.accessToken,
      family: input.family,
    },
    { signal: input.signal },
  );
}

interface StandaloneCodingPlanPersistenceResult {
  readonly mainModel: string;
  readonly path: string;
}

async function persistStandaloneCodingPlanConnection(input: {
  readonly accountIdentity: string;
  readonly apiKey?: string;
  readonly authSource?: "oauth";
  readonly credentialStore: SharedSparkCredentialStore;
  readonly commitGuard?: (write: () => Promise<void>) => Promise<void>;
  readonly env: EnvRecord;
  readonly personalProviderConfigPath?: string;
  readonly providerId: CodingPlanProviderId;
}): Promise<StandaloneCodingPlanPersistenceResult> {
  const configuredProvider = await resolveStandaloneCodingPlanProvider(input.providerId, input.env);
  const providerId = configuredProvider.providerId;
  const modelId = configuredProvider.modelId;
  const credentialKey = standaloneAccountProviderCredentialKey({
    providerId,
    accountIdentity: input.accountIdentity,
  });
  await input.credentialStore.saveMany({
    [standaloneAccountIdentityCredentialKey(providerId)]: input.accountIdentity,
    [standaloneAccountAuthSourceCredentialKey(providerId)]: input.authSource ?? "manual",
    ...(input.apiKey ? { [credentialKey]: input.apiKey } : {}),
  });
  const path =
    input.personalProviderConfigPath ??
    input.env[SPARK_PERSONAL_PROVIDER_CONFIG_FILE_ENV]?.trim() ??
    join(dirname(input.credentialStore.filePath), PERSONAL_PROVIDER_CONFIG_FILE_NAME);
  // Login and the runtime share the file and transaction; the first write still keeps the old user Provider, not writing only defaults.
  const personalRepository = new NodePersonalProviderConfigRepository({
    filePath: path,
    commitGuard: input.commitGuard,
    importLegacy: () => readLegacyCliPersonalProviderConfig({}),
    pollingIntervalMs: false,
  });
  const repository = new NodeModelSelectionConfigRepository({
    personalRepository,
  });
  try {
    await repository.saveConfiguredDefault({ providerId, modelId });
  } finally {
    repository.dispose();
    personalRepository.dispose();
  }
  return {
    mainModel: `${providerId}/${modelId}`,
    path,
  };
}

export async function hasConfiguredStandaloneCodingPlan(
  options: {
    credentialStore?: SharedSparkCredentialStore;
    env?: EnvRecord;
  } = {},
): Promise<boolean> {
  const credentialStore =
    options.credentialStore ?? createSharedSparkCredentialStore({ env: options.env });
  return hasStandaloneCodingPlanAccess(credentialStore, options.env ?? process.env);
}

export async function logoutSparkCli(
  options: LogoutSparkCliOptions = {},
): Promise<LogoutSparkCliResult> {
  const credentialStore =
    options.credentialStore ?? createSharedSparkCredentialStore({ env: options.env });
  const providerIds = (await readStandaloneCodingPlanProviders(options.env ?? process.env)).map(
    ({ providerId }) => providerId,
  );
  const identityKeys = providerIds.map(standaloneAccountIdentityCredentialKey);
  const sourceKeys = providerIds.map(standaloneAccountAuthSourceCredentialKey);
  const identities = await credentialStore.loadMany([...identityKeys, ...sourceKeys]);
  const dynamicApiKeyKeys = providerIds.flatMap((providerId) => {
    // OAuth logout cannot decrypt the old derived Key; bad ciphertext must not block cleaning the current login state.
    if (identities[standaloneAccountAuthSourceCredentialKey(providerId)] !== "manual") return [];
    const identity = identities[standaloneAccountIdentityCredentialKey(providerId)]?.trim();
    return identity
      ? [
          standaloneAccountProviderCredentialKey({
            providerId,
            accountIdentity: identity,
          }),
        ]
      : [];
  });
  const keys = [
    ...Object.values(SHARED_SPARK_CREDENTIAL_KEYS),
    ...identityKeys,
    ...sourceKeys,
    ...dynamicApiKeyKeys,
  ];
  // Spark: manually entered API keys are the user's own data. Ask before removing
  // them (warn, never block: --yes skips); a declined answer aborts the whole logout.
  const manualApiKeyCount = dynamicApiKeyKeys.length;
  if (manualApiKeyCount > 0 && !options.assumeYes && options.confirmManualKeyRemoval) {
    const confirmed = await options.confirmManualKeyRemoval(manualApiKeyCount);
    if (!confirmed) {
      return {
        credentialsPath: credentialStore.filePath,
        cancelled: true,
        manualApiKeyCount,
      };
    }
  }
  const current = await credentialStore.loadMany(keys);
  // Compare the whole group, then delete the whole group; per-key comparison would wrongly delete identical user profiles in the new session.
  const committed = await credentialStore.updateMany(
    Object.fromEntries(Object.keys(current).map((key) => [key, null])),
    { expected: current },
  );
  if (!committed) throw new Error("OAuth session changed during logout; retry logout");
  return {
    credentialsPath: credentialStore.filePath,
    manualApiKeyCount,
  };
}
