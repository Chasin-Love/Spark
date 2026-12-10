/* eslint-disable max-lines -- OAuthService centrally maintains the OAuth session lifecycle and the provider switch boundary, and the current review fix only narrows the background migration write conditions. */
import { randomBytes } from "node:crypto";
import { Emitter } from "@spark/rpc";
import {
  ApiError,
  formatLogPrefix,
  type ApiClient,
  BIGMODEL_PROVIDER_ID,
  ZAI_PROVIDER_ID,
  ZAI_CN_PROVIDER_ID,
  isBuiltinOAuthProvider,
  isZaiOAuthProvider,
  type OAuthCallbackResult,
  type OAuthAccountAvailability,
  type OAuthCachedSessionRestoreResult,
  type OAuthProviderId,
  type OAuthProviderMeta,
  type OAuthSessionState,
  type OAuthStartResponse,
  type OAuthTokenSet,
  type OAuthUserProfile,
  type UserInfo,
  resolveJwtExpiration,
} from "@spark/shared";
import type { ICredentialService } from "../credential/credential.js";
import type { CredentialFileGuard } from "@spark/shared/node";
import { createServiceLogger } from "../logger/serviceLogger.js";
import { readApiJson } from "../providers/api/apiJson.js";
import type { IOAuthService } from "./oauth.js";
import { isCurrentOAuthCredentialRequest } from "#src/oauth/oauthUnauthorizedRequest.js";
import { hasOAuthAuthorizationCode, parseOAuthLoginAttribution } from "./callbackAttribution.js";
import {
  mergeOAuthDisplayProfile,
  refreshLegacyBigModelCachedProfile,
  withProviderProfileSchema,
} from "./oauthProfileSchema.js";
import {
  createOAuthProviderAdapters,
  readLinkedBigModel,
  type OAuthProviderAdapter,
} from "./providers/index.js";
import { OAuthCredentialRepo } from "./repo/oauthCredentialRepo.js";
import { createOAuthRuntimeConfig } from "./runtimeConfig.js";
import {
  buildDesktopOAuthRedirectUriFromEnv,
  buildSparkApiUrlFromEnv,
} from "./providers/configUtils.js";

/** OAuth timeout (5 minutes) */
const OAUTH_TIMEOUT_MS = 5 * 60 * 1000;
const OAUTH_PROFILE_TIMEOUT_MS = 10_000;
const COMPLETED_POLLING_STATE_GRACE_MS = 30 * 1000;
const SPARK_JWT_TOKEN_KEY = "sparkjwttoken";
const log = (...args: unknown[]) =>
  console.log(formatLogPrefix("oauthService", process.pid), ...args);
const serviceLog = createServiceLogger("oauthService");

interface PendingState {
  credentialGuard?: CredentialFileGuard;
  state: string;
  provider: OAuthProviderId;
  timeout: NodeJS.Timeout;
  phase: "awaiting-attribution-or-code" | "awaiting-code-after-attribution";
  completions?: Set<Promise<OAuthCallbackResult | null>>;
  expectedSession: Readonly<Record<string, string | null>>;
  redirectUri?: string;
  polling?: {
    flowId: string;
    nextPollAt: number;
    pollIntervalMs: number;
    pollToken: string;
    pollUrl: string;
  };
}

interface OAuthFlowEnvelope {
  code?: unknown;
  msg?: unknown;
  data?: unknown;
}

interface OAuthServiceDependencies {
  captureCredentialGuard?: () => Promise<CredentialFileGuard>;
  adapters?: OAuthProviderAdapter[];
  apiClient?: ApiClient;
  now?: () => number;
  monotonicNow?: () => number;
  env?: NodeJS.ProcessEnv;
  onProviderLogout?: (provider: OAuthProviderId, accountIdentity?: string | null) => Promise<void>;
}

function readTrimmedString(value: unknown): string | null {
  return typeof value === "string" && value.trim() ? value.trim() : null;
}

function isUnknownRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null;
}

function toUserInfo(profile: OAuthUserProfile): UserInfo {
  return {
    id: profile.id,
    username: profile.username,
    displayName: profile.displayName,
    ...(profile.avatarUrl ? { avatarUrl: profile.avatarUrl } : {}),
  };
}

function isSameOAuthProfile(left: OAuthUserProfile, right: OAuthUserProfile): boolean {
  return (
    left.id === right.id &&
    left.username === right.username &&
    left.displayName === right.displayName &&
    left.avatarUrl === right.avatarUrl &&
    JSON.stringify(left.rawProfile ?? null) === JSON.stringify(right.rawProfile ?? null)
  );
}

/**
 * OAuth authentication service implementation
 *
 * Runs in the host process and manages the complete lifecycle of the OAuth flow.
 */
export class OAuthService implements IOAuthService {
  private readonly sessionChanges = new Emitter<OAuthSessionState>();
  readonly onDidChangeSession = this.sessionChanges.event;
  private readonly credentialService: ICredentialService;
  private readonly captureCredentialGuard?: () => Promise<CredentialFileGuard>;
  private readonly repo: OAuthCredentialRepo;
  private readonly adapters = new Map<OAuthProviderId, OAuthProviderAdapter>();
  private readonly now: () => number;
  private readonly monotonicNow: () => number;
  private readonly onProviderLogout?: (
    provider: OAuthProviderId,
    accountIdentity?: string | null,
  ) => Promise<void>;
  private readonly apiClient?: ApiClient;
  private readonly env: NodeJS.ProcessEnv;
  private readonly profileRefreshes = new Map<string, Promise<OAuthAccountAvailability>>();
  private pendingState: PendingState | null = null;
  private oauthFlowStartGeneration = 0;
  private oauthFlowStartProvider: OAuthProviderId | null = null;
  private oauthSessionGeneration = 0;
  private sessionMutationQueue: Promise<unknown> = Promise.resolve();
  private recentlyCompletedPollingState: {
    credentialGuard?: CredentialFileGuard;
    generation: number;
    expiresAt: number;
    provider: OAuthProviderId;
    state: string;
  } | null = null;
  /** The initiating generation of the polling flow cleared by the Host timer; it naturally becomes invalid once a new login or cancel advances the generation. */
  private expiredPollingGeneration: number | null = null;

  constructor(credentialService: ICredentialService, dependencies: OAuthServiceDependencies = {}) {
    this.credentialService = credentialService;
    this.captureCredentialGuard = dependencies.captureCredentialGuard;
    this.now = dependencies.now ?? Date.now;
    this.monotonicNow = dependencies.monotonicNow ?? (() => performance.now());
    this.onProviderLogout = dependencies.onProviderLogout;
    this.apiClient = dependencies.apiClient;
    this.env = dependencies.env ?? process.env;

    const adapters =
      dependencies.adapters ??
      createOAuthProviderAdapters(createOAuthRuntimeConfig(dependencies.env), {
        apiClient: dependencies.apiClient,
      });

    for (const adapter of adapters) {
      this.adapters.set(adapter.providerId, adapter);
    }
    this.repo = new OAuthCredentialRepo(credentialService, {
      providerIds: adapters.map((adapter) => adapter.providerId),
      onCorruptOAuthSessionCleared: async (providers) => {
        this.sessionChanges.fire("signed-out");
        // A failure to decrypt local OAuth credentials is equivalent to a forced logout.
        // The repo can clear only the OAuth namespace, and the derived Start/Coding Plan provider keys must return to the service layer to be cleaned.
        await this.notifyProvidersLogout(providers);
      },
    });
  }

  async getProviders(): Promise<OAuthProviderMeta[]> {
    return [...this.adapters.values()]
      .map((adapter) => adapter.meta)
      .filter((meta) => meta.enabled)
      .sort((a, b) => a.order - b.order);
  }

  async getActiveProvider(): Promise<OAuthProviderId | null> {
    return this.repo.getActiveProvider();
  }

  async getAccountAvailability(): Promise<OAuthAccountAvailability> {
    return this.repo.loadAccountAvailability();
  }

  getWebsiteSession() {
    return this.repo.loadWebsiteSession();
  }

  async refreshAccountProfile(
    expected?: Pick<OAuthAccountAvailability, "loginProvider" | "userId" | "sessionRevision">,
  ): Promise<OAuthAccountAvailability> {
    const snapshot = await this.repo.loadSessionSnapshot();
    const provider = snapshot["oauth:active_provider"];
    const profile = provider ? this.repo.profileFromSnapshot(snapshot, provider) : null;
    const tokens = provider ? this.repo.tokenSetFromSnapshot(snapshot, provider) : null;
    const jwt = tokens?.forgeJwtToken;
    // Reject refreshes from old business requests: after classification, a re-login or logout may already have completed in another process.
    if (
      expected &&
      (expected.loginProvider !== provider ||
        expected.userId !== profile?.id ||
        expected.sessionRevision !== (snapshot["oauth:session_revision"] ?? null))
    ) {
      return this.getAccountAvailability();
    }
    if (!provider || !profile || !tokens || !jwt || !this.apiClient)
      return this.getAccountAvailability();
    const key = JSON.stringify([provider, profile.id, snapshot["oauth:session_revision"], jwt]);
    const existing = this.profileRefreshes.get(key);
    if (existing) return existing;
    const refresh = (async () => {
      const response = await readApiJson<OAuthFlowEnvelope>(
        this.apiClient!,
        buildSparkApiUrlFromEnv(this.env, "/api/v1/oauth/profile"),
        {
          headers: { Authorization: `Bearer ${jwt}` },
          authFailurePolicy: "caller-handled",
          timeoutMs: OAUTH_PROFILE_TIMEOUT_MS,
        },
      );
      const data = response.data;
      if (
        response.code !== 0 ||
        !isUnknownRecord(data) ||
        !isUnknownRecord(data.user) ||
        readTrimmedString(data.user.user_id) !== profile.id
      ) {
        throw new Error("The account link response is invalid or the subject does not match");
      }
      const linkedBigModel = readLinkedBigModel(data.bigmodel);
      // A missing association block cannot yet prove the association was released; accept only a clearly valid positive result, and do not clear the existing material.
      if (
        linkedBigModel &&
        JSON.stringify(linkedBigModel) !== JSON.stringify(tokens.linkedBigModel)
      ) {
        await this.runSessionMutation(async () => {
          // Backfilling the association must not preempt a new login the user is making; the whole-group CAS also defends against another process's logout or account switch.
          if (this.pendingState || this.oauthFlowStartProvider) return;
          if (
            await this.repo.commitSession(
              snapshot,
              provider,
              { ...tokens, linkedBigModel },
              profile,
            )
          )
            this.oauthSessionGeneration += 1;
        });
      }
      return this.getAccountAvailability();
    })();
    this.profileRefreshes.set(key, refresh);
    try {
      return await refresh;
    } finally {
      if (this.profileRefreshes.get(key) === refresh) this.profileRefreshes.delete(key);
    }
  }

  async restoreCachedSession(): Promise<UserInfo | null> {
    const result = await this.restoreCachedSessionState();
    return result.status === "authenticated" ? result.userInfo : null;
  }

  async restoreCachedSessionState(): Promise<OAuthCachedSessionRestoreResult> {
    return this.withCurrentCredentialStore(() => this.restoreCachedSessionStateInternal());
  }

  private async withCurrentCredentialStore<T>(operation: () => Promise<T>): Promise<T> {
    const guard = await this.captureCredentialGuard?.();
    return guard ? guard(operation) : operation();
  }

  private async restoreCachedSessionStateInternal(): Promise<OAuthCachedSessionRestoreResult> {
    const restoreGeneration = this.oauthSessionGeneration;
    const snapshot = await this.repo.loadSessionSnapshot();
    const activeProvider = snapshot["oauth:active_provider"];
    if (!activeProvider) {
      log("restoreCachedSession skipped: no active provider");
      return { status: "signed-out" };
    }

    const adapter = this.adapters.get(activeProvider);
    if (!adapter || !adapter.meta.enabled) {
      log(
        "restoreCachedSession aborted: provider unavailable, clearing active provider:",
        activeProvider,
      );
      if (!(await this.repo.clearActiveSession(snapshot))) return this.restoreCachedSessionState();
      return { status: "signed-out" };
    }

    const profile = this.repo.profileFromSnapshot(snapshot, activeProvider);
    if (!profile) {
      // OAuth tokens like zai / bigmodel have a very short lifetime, and if startup strongly depended on remote userinfo verification,
      // a user who had just logged in would be misjudged as not logged in because the access_token expired.
      // Here it is changed to prefer the user_info persisted at successful login, and as long as the user has not logged out manually, the display state is restored from the cache.
      log("restoreCachedSession skipped: missing cached user profile:", activeProvider);
      return { status: "signed-out" };
    }

    const tokens = [
      SPARK_JWT_TOKEN_KEY,
      ...(activeProvider === ZAI_CN_PROVIDER_ID ? [] : [`oauth:${activeProvider}:access_token`]),
    ].map((key) => ({
      key,
      value: snapshot[key]?.trim() ?? "",
    }));
    const expired = tokens.find(
      ({ value }) => value && resolveJwtExpiration(value, this.now()).kind === "expired",
    );
    const forgeJwtToken = tokens[0]?.value ?? "";
    if (expired) {
      serviceLog.info("cached session invalidated because login JWT expired", {
        provider: activeProvider,
        credentialKey: expired.key,
      });
      const invalidated = await this.invalidateExpiredCachedSession(
        restoreGeneration,
        activeProvider,
        profile,
        expired.value,
        snapshot,
        expired.key,
      );
      if (!invalidated) {
        return this.restoreCachedSessionState();
      }
      return { status: "reauthentication-required", reason: "jwt-expired" };
    }

    if (activeProvider === BIGMODEL_PROVIDER_ID) {
      const migrationGeneration = this.oauthSessionGeneration;
      void refreshLegacyBigModelCachedProfile({
        adapter,
        cachedProfile: profile,
        loadTokenSet: () =>
          this.loadBigModelCachedProfileMigrationTokenSet(migrationGeneration, profile),
        now: this.now,
        runWithAdapterError: (run) => this.runWithAdapterError(adapter, run),
        saveProfile: (nextProfile) =>
          this.saveBigModelCachedProfileMigration(
            migrationGeneration,
            profile,
            nextProfile,
            snapshot,
          ),
      })
        .then((migratedProfile) => {
          if (migratedProfile !== profile) {
            log(
              "restoreCachedSession migrated cached profile:",
              activeProvider,
              migratedProfile.id,
            );
          }
        })
        .catch((error: unknown) => {
          log(
            "restoreCachedSession background profile migration failed:",
            activeProvider,
            error instanceof Error ? error.message : String(error),
          );
        });
    }

    if (isZaiOAuthProvider(activeProvider)) {
      if (!forgeJwtToken) {
        // The sidebar login entry used to look only at the cached user_info, which would misjudge the state of "missing sparkjwttoken" as logged in.
        // Here the sparkjwttoken threshold is added, ensuring that with no backend JWT it is uniformly handled as not logged in.
        log("restoreCachedSession skipped: missing forgejwttoken:", activeProvider);
        return { status: "signed-out" };
      }
    }

    log("restoreCachedSession restored:", activeProvider, profile.id);
    return { status: "authenticated", userInfo: toUserInfo(profile) };
  }

  private async invalidateExpiredCachedSession(
    expectedGeneration: number,
    expectedProvider: OAuthProviderId,
    expectedProfile: OAuthUserProfile,
    expectedJwt: string,
    expectedSnapshot: Readonly<Record<string, string | null>>,
    credentialKey = SPARK_JWT_TOKEN_KEY,
  ): Promise<boolean> {
    const invalidated = await this.runSessionMutation(async () => {
      const snapshot = await this.repo.loadSessionSnapshot();
      const currentProvider = snapshot["oauth:active_provider"];
      const currentProfile = this.repo.profileFromSnapshot(snapshot, expectedProvider);
      const currentJwt = snapshot[credentialKey]?.trim() ?? "";
      if (
        this.oauthSessionGeneration !== expectedGeneration ||
        currentProvider !== expectedProvider ||
        !currentProfile ||
        !isSameOAuthProfile(currentProfile, expectedProfile) ||
        currentJwt !== expectedJwt
      ) {
        // After startup recovery reads expired credentials, a new login or provider switch may already have completed;
        // an old recovery task may clean only a session still exactly identical to its snapshot, and must not delete by mistake the new auth state just written.
        serviceLog.info("skipped stale expired JWT session invalidation", {
          provider: expectedProvider,
        });
        return false;
      }
      if (!(await this.repo.clearActiveSession(expectedSnapshot))) return false;
      this.oauthSessionGeneration += 1;
      this.sessionChanges.fire("signed-out");
      return true;
    });
    if (!invalidated) {
      return false;
    }
    await this.cancelPending(expectedProvider);
    try {
      await this.notifyProviderLogout(expectedProvider, expectedProfile.id);
    } catch (error) {
      // When the JWT has expired, the primary auth fact must be invalidated first; a failure to clean the derived providers must not leave the UI in a fake logged-in state.
      serviceLog.warn("expired JWT derived provider cleanup failed", {
        provider: expectedProvider,
        error,
      });
    }
    return true;
  }

  private async loadBigModelCachedProfileMigrationTokenSet(
    expectedGeneration: number,
    expectedCachedProfile: OAuthUserProfile,
  ): Promise<OAuthTokenSet | null> {
    return this.runSessionMutation(async () => {
      if (this.oauthSessionGeneration !== expectedGeneration) {
        log("restoreCachedSession skipped stale BigModel token migration");
        return null;
      }

      const activeProvider = await this.repo.getActiveProvider();
      const currentProfile = await this.repo.loadUserProfile(BIGMODEL_PROVIDER_ID);
      if (
        activeProvider !== BIGMODEL_PROVIDER_ID ||
        !currentProfile ||
        !isSameOAuthProfile(currentProfile, expectedCachedProfile)
      ) {
        // The migration request target is fixed to BigModel, so the token must also be read fixedly from the BigModel namespace;
        // recheck the persisted snapshot before sending the request, to avoid sending another provider's token to BigModel after switching to ZAI.
        log("restoreCachedSession skipped stale BigModel token migration:", activeProvider);
        return null;
      }

      return this.repo.loadTokenSet(BIGMODEL_PROVIDER_ID);
    });
  }

  private async saveBigModelCachedProfileMigration(
    expectedGeneration: number,
    expectedCachedProfile: OAuthUserProfile,
    nextProfile: OAuthUserProfile,
    expectedSnapshot: Readonly<Record<string, string | null>>,
  ): Promise<void> {
    await this.runSessionMutation(async () => {
      if (this.oauthSessionGeneration !== expectedGeneration) {
        log("restoreCachedSession skipped stale BigModel profile migration");
        return;
      }

      const activeProvider = await this.repo.getActiveProvider();
      if (activeProvider !== BIGMODEL_PROVIDER_ID) {
        log("restoreCachedSession skipped stale BigModel profile migration:", activeProvider);
        return;
      }

      const currentProfile = await this.repo.loadUserProfile(BIGMODEL_PROVIDER_ID);
      if (!currentProfile || !isSameOAuthProfile(currentProfile, expectedCachedProfile)) {
        // The BigModel old cache migration completes in the background, during which the user may log out, switch to ZAI,
        // or log in to BigModel again. Only when the current cache is still the old cache from startup may the old migration result be persisted.
        log("restoreCachedSession skipped outdated BigModel profile migration");
        return;
      }

      if (!(await this.repo.saveUserProfile(BIGMODEL_PROVIDER_ID, nextProfile, expectedSnapshot)))
        throw new Error("OAuth session changed during cached profile migration");
    });
  }

  private runSessionMutation<T>(run: () => Promise<T>): Promise<T> {
    // Background profile migration, logout and provider switching all change OAuth credentials;
    // they must be serialized, to avoid an old migration writing user_info back after a logout or switch cleanup.
    const next = this.sessionMutationQueue.catch(() => undefined).then(run);
    this.sessionMutationQueue = next.catch(() => undefined);
    return next;
  }

  private async persistOAuthSession(
    provider: OAuthProviderId,
    tokenSet: OAuthTokenSet,
    profile: OAuthUserProfile,
    expected: Readonly<Record<string, string | null>>,
    isStillCurrent: () => boolean,
  ): Promise<void> {
    const committed = await this.repo.commitSession(
      expected,
      provider,
      tokenSet,
      withProviderProfileSchema(provider, profile),
      () => {
        if (!isStillCurrent()) throw new Error("The OAuth flow was canceled");
      },
    );
    // A condition failure means another writer has already changed the session; a rollback must not overwrite the other side's new login.
    if (!committed) throw new Error("The OAuth session changed. Start the sign-in again");
    this.oauthSessionGeneration += 1;
    this.sessionChanges.fire("signed-in");
  }

  private async runPendingSessionCompletion(
    pending: PendingState,
    complete: () => Promise<{ tokenSet: OAuthTokenSet; profile: OAuthUserProfile }>,
    preserveAttribution?: () => Promise<void>,
  ): Promise<OAuthCallbackResult | null> {
    // The recovery generation is fixed when the flow is initiated; the admission write attribution and the final commit both follow it, and a late result must not be written back into the recovered new store.
    const guarded = <T>(operation: () => Promise<T>): Promise<T> =>
      pending.credentialGuard ? pending.credentialGuard(operation) : operation();
    const completion = (async (): Promise<OAuthCallbackResult | null> => {
      const admitted = await this.runSessionMutation(() =>
        guarded(async () => {
          if (this.pendingState !== pending) {
            if (
              !this.pendingState &&
              this.recentlyCompletedPollingState?.state === pending.state &&
              this.recentlyCompletedPollingState.generation === this.oauthFlowStartGeneration
            )
              await preserveAttribution?.();
            return false;
          }
          await preserveAttribution?.();
          return true;
        }),
      );
      if (!admitted) {
        return !this.pendingState &&
          this.recentlyCompletedPollingState?.state === pending.state &&
          this.recentlyCompletedPollingState.generation === this.oauthFlowStartGeneration
          ? { kind: "duplicate", provider: pending.provider }
          : null;
      }
      // The network does not occupy the session queue, and cancel need not wait for a slow request; only the final commit and cancel are linearized in enqueue order.
      const { tokenSet, profile } = await complete();
      return this.runSessionMutation(() =>
        guarded(async () => {
          if (this.pendingState !== pending) {
            return !this.pendingState &&
              this.recentlyCompletedPollingState?.state === pending.state &&
              this.recentlyCompletedPollingState.generation === this.oauthFlowStartGeneration
              ? { kind: "duplicate", provider: pending.provider }
              : null;
          }
          await this.persistOAuthSession(
            pending.provider,
            tokenSet,
            profile,
            pending.expectedSession,
            () => this.pendingState === pending,
          );
          this.clearPendingState();
          this.recentlyCompletedPollingState = {
            credentialGuard: pending.credentialGuard,
            generation: this.oauthFlowStartGeneration,
            expiresAt: this.now() + COMPLETED_POLLING_STATE_GRACE_MS,
            provider: pending.provider,
            state: pending.state,
          };
          return { kind: "session", provider: pending.provider, userInfo: toUserInfo(profile) };
        }),
      );
    })();
    // A single "last candidate" would miss a slow request that arrived first, and a failure arriving later would cancel it early.
    // Record all in-flight candidates; what is awaited is the original candidate and not each other's error handling, avoiding waiting on each other.
    const completions = (pending.completions ??= new Set());
    completions.add(completion);
    void completion.then(
      () => completions.delete(completion),
      () => completions.delete(completion),
    );
    try {
      return await completion;
    } catch (error) {
      if (
        !this.pendingState &&
        this.recentlyCompletedPollingState?.state === pending.state &&
        this.recentlyCompletedPollingState.generation === this.oauthFlowStartGeneration
      )
        return { kind: "duplicate", provider: pending.provider };
      if (this.pendingState !== pending) return null;
      serviceLog.warn(undefined, "OAuth completion candidate failed", {
        provider: pending.provider,
      });
      while (completions.size > 0 && this.pendingState === pending) {
        await Promise.allSettled(completions);
        if (
          !this.pendingState &&
          this.recentlyCompletedPollingState?.state === pending.state &&
          this.recentlyCompletedPollingState.generation === this.oauthFlowStartGeneration
        ) {
          return { kind: "duplicate", provider: pending.provider };
        }
        if (this.pendingState !== pending) return null;
      }
      throw error;
    }
  }

  async restoreSession(): Promise<UserInfo | null> {
    return this.withCurrentCredentialStore(() => this.restoreSessionInternal());
  }

  private async restoreSessionInternal(): Promise<UserInfo | null> {
    const snapshot = await this.repo.loadSessionSnapshot();
    const activeProvider = snapshot["oauth:active_provider"];
    if (!activeProvider) {
      log("restoreSession skipped: no active provider");
      return null;
    }

    log("restoreSession started:", activeProvider);

    const adapter = this.adapters.get(activeProvider);
    if (!adapter || !adapter.meta.enabled) {
      log(
        "restoreSession aborted: provider unavailable, clearing active provider:",
        activeProvider,
      );
      await this.repo.clearActiveSession(snapshot);
      return null;
    }

    let tokenSet = this.repo.tokenSetFromSnapshot(snapshot, activeProvider);
    if (!tokenSet && adapter.loadLegacyTokenSet) {
      log("restoreSession fallback: trying provider legacy token set:", activeProvider);
      tokenSet = await adapter.loadLegacyTokenSet((key) => this.credentialService.load(key));
    }

    if (!tokenSet || !adapter.fetchUserInfo) {
      log(
        "restoreSession failed: missing token or user-info capability, logging out:",
        activeProvider,
      );
      await this.logoutActiveSession(
        async () =>
          JSON.stringify(await this.repo.loadSessionSnapshot()) === JSON.stringify(snapshot),
      );
      return null;
    }

    try {
      log("restoreSession validating token with provider userinfo endpoint:", activeProvider);
      const fetchedProfile = await this.runWithAdapterError(adapter, () =>
        adapter.fetchUserInfo!(tokenSet, {
          providerId: activeProvider,
          state: "",
          redirectUri: adapter.redirectUri,
          now: this.now,
        }),
      );

      const cachedProfile = this.repo.profileFromSnapshot(snapshot, activeProvider);
      // Explicit recovery and background profile migration share a boundary: the upstream userinfo may only update display and cannot replace the primary identity.
      // When there is no trusted cache, the Spark login must be completed again, and the primary user is not constructed from customerNumber or sub.
      if (
        (activeProvider === BIGMODEL_PROVIDER_ID || activeProvider === ZAI_PROVIDER_ID) &&
        (!cachedProfile || cachedProfile.id === "unknown")
      )
        return null;
      const profile =
        activeProvider === BIGMODEL_PROVIDER_ID || activeProvider === ZAI_PROVIDER_ID
          ? mergeOAuthDisplayProfile(cachedProfile!, fetchedProfile)
          : fetchedProfile;

      // A profile may only supplement the original principal, and must not combine an old JWT with another user ID into a new login.
      if (
        activeProvider === ZAI_CN_PROVIDER_ID &&
        profile.id !== this.repo.profileFromSnapshot(snapshot, activeProvider)?.id
      ) {
        throw new Error("The account returned by the profile does not match the current session");
      }
      if (
        !(await this.repo.commitSession(
          snapshot,
          activeProvider,
          {
            ...tokenSet,
            forgeJwtToken: tokenSet.forgeJwtToken ?? snapshot[SPARK_JWT_TOKEN_KEY] ?? undefined,
          },
          withProviderProfileSchema(activeProvider, profile),
        ))
      )
        return null;
      log("restoreSession validated:", activeProvider, profile.id);
      return toUserInfo(profile);
    } catch (error) {
      const normalized = adapter.normalizeError(error);

      // Startup recovery looking only at local credentials would misjudge an "expired token" as logged in.
      // When the remote explicitly returns unauthorized (401/403), clean the local login state at once by the logout flow.
      if (activeProvider !== ZAI_CN_PROVIDER_ID && this.isUnauthorizedError(normalized)) {
        log("restoreSession unauthorized, logging out:", activeProvider, normalized.message);
        await this.logoutActiveSession(
          async () =>
            JSON.stringify(await this.repo.loadSessionSnapshot()) === JSON.stringify(snapshot),
        );
        return null;
      }

      log("restoreSession validation error:", activeProvider, normalized.message);

      throw normalized;
    }
  }

  async startOAuth(provider: OAuthProviderId): Promise<OAuthStartResponse> {
    if (provider === ZAI_CN_PROVIDER_ID) return this.startOAuthWithPolling(provider);
    return this.startOAuthInternal(provider);
  }

  async startOAuthWithPolling(provider: OAuthProviderId): Promise<OAuthStartResponse> {
    if (!isBuiltinOAuthProvider(provider)) {
      return this.startOAuthInternal(provider);
    }

    const adapter = this.getEnabledAdapter(provider);
    if (!this.apiClient) {
      throw new Error("ApiClient is not injected: OAuth polling must receive apiClient through Providers");
    }
    // When two inits are concurrent, an old response sent first but returned later would overwrite the newer pending flow.
    // The generation lets the last user action own the flow, and an old response ends only its own caller.
    const { startGeneration, expectedSession, credentialGuard } = await this.runSessionMutation(
      async () => {
        const startGeneration = ++this.oauthFlowStartGeneration;
        this.oauthFlowStartProvider = provider;
        this.clearPendingState();
        // Fix the recovery generation first and then read the session snapshot, ensuring both come from the same generation of the credential store.
        const credentialGuard = await this.captureCredentialGuard?.();
        return {
          startGeneration,
          credentialGuard,
          expectedSession: await this.repo.loadSessionSnapshot(),
        };
      },
    );
    if (this.oauthFlowStartGeneration !== startGeneration)
      throw new Error("The OAuth flow was replaced by a newer sign-in request");
    const pollToken = randomBytes(32).toString("hex");
    const initUrl = buildSparkApiUrlFromEnv(this.env, "/api/v1/oauth/cli/init");
    const envelope = await readApiJson<OAuthFlowEnvelope>(this.apiClient, initUrl, {
      method: "POST",
      headers: {
        Authorization: `Bearer ${pollToken}`,
        "Content-Type": "application/json",
      },
      body: JSON.stringify({ provider }),
    });
    if (this.oauthFlowStartGeneration !== startGeneration) {
      throw new Error("The OAuth flow was replaced by a newer sign-in request");
    }
    this.oauthFlowStartProvider = null;
    const data = envelope.data;
    if (
      envelope.code !== 0 ||
      !isUnknownRecord(data) ||
      !readTrimmedString(data.flow_id) ||
      !readTrimmedString(data.authorize_url) ||
      !Number.isFinite(data.expires_at) ||
      !Number.isFinite(data.poll_interval_sec)
    ) {
      throw new Error(readTrimmedString(envelope.msg) || "The OAuth flow init response is invalid");
    }

    const flowId = readTrimmedString(data.flow_id)!;
    const authorizeUrlString = readTrimmedString(data.authorize_url)!;
    const expiresAt = (data.expires_at as number) * 1_000;
    const pollIntervalMs = (data.poll_interval_sec as number) * 1_000;
    let authorizeUrl: URL;
    try {
      authorizeUrl = new URL(authorizeUrlString);
    } catch {
      throw new Error("The OAuth flow init response is invalid");
    }
    if (provider === BIGMODEL_PROVIDER_ID) {
      // The failure page of the BigModel CLI callback would cut off the original Desktop deep link callback experience.
      // The flow is still polled by the Host, but the browser callback is restored to the website relay page and then passed through to spark://oauth/callback.
      authorizeUrl.searchParams.set("redirect", buildDesktopOAuthRedirectUriFromEnv(this.env));
    } else if (isZaiOAuthProvider(provider)) {
      // The domestic channel once missed the relay rewrite; pass the channel explicitly, so the website does not send a domestic authorization code to the overseas callback.
      // Only the callback address is changed; the authorization site, client_id and state are still decided by the server.
      const redirectUri = new URL(buildDesktopOAuthRedirectUriFromEnv(this.env));
      if (provider === ZAI_CN_PROVIDER_ID) redirectUri.searchParams.set("provider", provider);
      authorizeUrl.searchParams.set("redirect_uri", redirectUri.toString());
    }
    const state = authorizeUrl.searchParams.get("state")?.trim();
    // Bug cause: expires_at is an absolute time on the server clock, and the old logic subtracted the local Date.now() directly. The server flow lifetime is
    // 300 seconds, and when the local clock runs X seconds fast the remaining lifetime is only 300 - X seconds; a Windows user whose clock ran 394 seconds fast had every initialization
    // judged "initialization response invalid", and could never log in. expires_at and the server_time of the same response both belong to the server clock,
    // and subtracting them gives a remaining lifetime independent of the local clock; only when the server returns no numeric server_time does it fall back to local time.
    const remainingLifetimeMs = Number.isFinite(data.server_time)
      ? expiresAt - (data.server_time as number) * 1_000
      : expiresAt - this.now();
    if (
      authorizeUrl.protocol !== "https:" ||
      !state ||
      !Number.isFinite(expiresAt) ||
      !Number.isFinite(pollIntervalMs) ||
      remainingLifetimeMs <= 0 ||
      pollIntervalMs < 1_000 ||
      pollIntervalMs >= remainingLifetimeMs
    ) {
      throw new Error("The OAuth flow init response is invalid");
    }

    const timeoutMs = Math.min(OAUTH_TIMEOUT_MS, remainingLifetimeMs);
    // A whole-store recovery may happen during initialization; an old flow must not regain write eligibility after the recovery.
    await credentialGuard?.(() => this.credentialService.inspectStore());
    if (this.oauthFlowStartGeneration !== startGeneration)
      throw new Error("The OAuth flow was replaced by a newer sign-in request");
    const timeout = setTimeout(() => {
      const pending = this.pendingState;
      // A polling flow timeout must be closed out immediately and cannot wait for the next UI poll; flowId is also checked, to avoid an old timer clearing a new flow.
      void this.runSessionMutation(async () => {
        if (
          this.pendingState === pending &&
          pending?.state === state &&
          pending.polling?.flowId === flowId
        ) {
          this.clearPendingState();
          // Bug cause: here only the flow was cleared, after which pollPendingOAuth returned null because pending was empty,
          // and the UI treated null as keep waiting, so the login page stayed in the waiting state forever. Record the fact of this generation expiring, and the next poll throws an expiry error.
          this.expiredPollingGeneration = startGeneration;
        }
      });
    }, timeoutMs);
    this.pendingState = {
      credentialGuard,
      state,
      expectedSession,
      provider: adapter.providerId,
      timeout,
      phase: "awaiting-attribution-or-code",
      ...(provider === ZAI_CN_PROVIDER_ID
        ? { redirectUri: authorizeUrl.searchParams.get("redirect_uri") ?? undefined }
        : {}),
      polling: {
        flowId,
        nextPollAt: this.monotonicNow(),
        pollIntervalMs,
        pollToken,
        pollUrl: buildSparkApiUrlFromEnv(
          this.env,
          `/api/v1/oauth/cli/poll/${encodeURIComponent(flowId)}`,
        ),
      },
    };

    serviceLog.info("OAuth polling flow started", {
      expiresInMs: timeoutMs,
      pollIntervalMs,
      provider,
    });
    return { provider, authorizeUrl: authorizeUrl.toString(), state };
  }

  async pollPendingOAuth(): Promise<OAuthCallbackResult | null> {
    const apiClient = this.apiClient;
    if (!apiClient) {
      return null;
    }
    const pending = this.pendingState;
    const polling = pending?.polling;
    if (!pending || !polling) {
      if (this.expiredPollingGeneration === this.oauthFlowStartGeneration)
        throw new Error("The OAuth flow expired");
      return null;
    }
    // Expiry is handled only by the timer of startOAuthWithPolling (a monotonic clock) clearing the flow, and system time is not used to recheck here:
    // neither a forward jump of system time nor local clock skew may end a valid flow early, and the 3004 the server returns after expiry is handled as a 4xx terminal state.
    // A system time rollback would keep intervals based on absolute time from expiring for a long time; polling is scheduled only by the monotonic clock.
    const pollNow = this.monotonicNow();
    if (pollNow < polling.nextPollAt) {
      return null;
    }
    polling.nextPollAt = pollNow + polling.pollIntervalMs;

    let envelope: OAuthFlowEnvelope;
    try {
      envelope = await readApiJson<OAuthFlowEnvelope>(apiClient, polling.pollUrl, {
        headers: { Authorization: `Bearer ${polling.pollToken}` },
      });
    } catch (error) {
      if (this.pendingState !== pending) return null;
      if (
        error instanceof ApiError &&
        error.status &&
        error.status >= 400 &&
        error.status < 500 &&
        error.status !== 408 &&
        error.status !== 429
      ) {
        try {
          return await this.runPendingSessionCompletion(pending, async () => {
            throw error;
          });
        } catch (terminalError) {
          await this.runSessionMutation(async () => {
            if (this.pendingState === pending) this.clearPendingState();
          });
          throw terminalError;
        }
      }
      // Polling is the reliable path when a deep link is lost, and a single network drop or 5xx must not cancel the flow immediately.
      // Keep the query interval issued by the server and continue trying in the next round; high-frequency states are logged only at debug, to avoid production log bloat.
      serviceLog.debug("OAuth polling request will retry", {
        error: error instanceof Error ? error.message : String(error),
        provider: pending.provider,
      });
      return null;
    }
    if (this.pendingState !== pending) {
      return null;
    }
    if (
      envelope.code === 0 &&
      isUnknownRecord(envelope.data) &&
      readTrimmedString(envelope.data.status) === "pending"
    ) {
      return null;
    }
    try {
      const result = await this.runPendingSessionCompletion(pending, async () => {
        const pollData = envelope.data;
        if (envelope.code !== 0 || !isUnknownRecord(pollData)) {
          throw new Error(readTrimmedString(envelope.msg) || "The OAuth flow query response is invalid");
        }
        const status = readTrimmedString(pollData.status);
        if (status === "failed") {
          throw new Error("The OAuth flow authorization failed");
        }
        if (status !== "ready") {
          throw new Error("The OAuth flow query response is invalid");
        }

        const ready = pollData;
        const user = isUnknownRecord(ready.user) ? ready.user : null;
        const zai = isUnknownRecord(ready.zai) ? ready.zai : null;
        const bigmodel = isUnknownRecord(ready.bigmodel) ? ready.bigmodel : null;
        const providerAccessToken = isZaiOAuthProvider(pending.provider)
          ? readTrimmedString(zai?.access_token)
          : readTrimmedString(bigmodel?.access_token) || readTrimmedString(bigmodel?.accessToken);
        const forgeJwtToken = readTrimmedString(ready.token);
        const userId = readTrimmedString(user?.user_id);
        if (!forgeJwtToken || !providerAccessToken || !userId) {
          throw new Error("The OAuth flow query response is invalid");
        }
        const username = readTrimmedString(user?.name) || readTrimmedString(user?.email) || userId;
        const avatarUrl = readTrimmedString(user?.avatar);
        const profile: OAuthUserProfile = {
          id: userId,
          username,
          displayName: username,
          ...(avatarUrl ? { avatarUrl } : {}),
          rawProfile: user,
        };
        const adapter = this.getAdapter(pending.provider);
        const refreshToken =
          pending.provider === BIGMODEL_PROVIDER_ID
            ? readTrimmedString(bigmodel?.refresh_token) ||
              readTrimmedString(bigmodel?.refreshToken)
            : undefined;
        const linkedBigModel = isZaiOAuthProvider(pending.provider)
          ? readLinkedBigModel(ready.bigmodel)
          : undefined;
        const tokenSet = adapter.normalizePolledTokenSet
          ? await adapter.normalizePolledTokenSet({
              accessToken: providerAccessToken,
              forgeJwtToken,
              linkedBigModel,
              ...(refreshToken ? { refreshToken } : {}),
            })
          : {
              accessToken: providerAccessToken,
              forgeJwtToken,
              linkedBigModel,
              ...(refreshToken ? { refreshToken } : {}),
            };
        return { tokenSet, profile };
      });
      if (result?.kind === "session") {
        serviceLog.info("OAuth polling flow completed", { provider: pending.provider });
      }
      return result;
    } catch (error) {
      await this.runSessionMutation(async () => {
        if (this.pendingState === pending) this.clearPendingState();
      });
      throw error;
    }
  }

  private async startOAuthInternal(provider: OAuthProviderId): Promise<OAuthStartResponse> {
    const adapter = this.getEnabledAdapter(provider);

    // When different providers are clicked in quick succession in the same window, if the old state is not canceled first,
    // two concurrent flows would share the same callback channel, so a later callback preempts an earlier one and triggers a state mismatch.
    const start = await this.runSessionMutation(async () => {
      this.oauthFlowStartGeneration += 1;
      this.oauthFlowStartProvider = null;
      this.clearPendingState();
      // Fix the recovery generation first and then read the session snapshot, ensuring both come from the same generation of the credential store.
      const credentialGuard = await this.captureCredentialGuard?.();
      return {
        generation: this.oauthFlowStartGeneration,
        credentialGuard,
        expectedSession: await this.repo.loadSessionSnapshot(),
      };
    });
    if (start.generation !== this.oauthFlowStartGeneration)
      throw new Error("The OAuth flow was replaced by a newer sign-in request");

    const state = randomBytes(32).toString("hex");
    const timeout = setTimeout(() => {
      void this.runSessionMutation(async () => {
        if (this.pendingState?.state === state) this.clearPendingState();
      });
    }, OAUTH_TIMEOUT_MS);

    this.pendingState = {
      credentialGuard: start.credentialGuard,
      state,
      expectedSession: start.expectedSession,
      provider: adapter.providerId,
      timeout,
      phase: "awaiting-attribution-or-code",
    };

    const authorizeUrl = adapter.buildAuthorizeUrl({
      providerId: adapter.providerId,
      state,
      redirectUri: adapter.redirectUri,
      now: this.now,
    });

    return {
      provider: adapter.providerId,
      authorizeUrl,
      state,
    };
  }

  async handleCallback(url: string): Promise<OAuthCallbackResult | null> {
    const pending = this.pendingState;
    if (!pending) {
      const callbackState = new URL(url).searchParams.get("state")?.trim();
      const completed = this.recentlyCompletedPollingState;
      if (
        callbackState &&
        completed?.state === callbackState &&
        completed.generation === this.oauthFlowStartGeneration &&
        this.now() < completed.expiresAt
      ) {
        const attribution = parseOAuthLoginAttribution(new URL(url).searchParams);
        await this.runSessionMutation(async () => {
          // Fix reason: when polling succeeds first, the browser attribution must still be saved, and login dedup must not be treated as dropping the whole callback.
          if (
            !this.pendingState &&
            this.recentlyCompletedPollingState === completed &&
            completed.generation === this.oauthFlowStartGeneration &&
            attribution
          ) {
            const save = () => this.repo.saveLoginAttribution(attribution);
            await (completed.credentialGuard ? completed.credentialGuard(save) : save());
          }
        });
        return { kind: "duplicate", provider: completed.provider };
      }
      throw new Error("The OAuth state does not match or has expired");
    }

    const parsedUrl = new URL(url);
    const state = parsedUrl.searchParams.get("state");
    if (!state || state !== pending.state) {
      throw new Error("The OAuth state does not match or has expired");
    }

    const attribution = parseOAuthLoginAttribution(parsedUrl.searchParams);
    if (attribution && !hasOAuthAuthorizationCode(parsedUrl.searchParams)) {
      if (pending.phase === "awaiting-code-after-attribution") {
        throw new Error("The OAuth attribution callback was already handled");
      }

      // Fix reason: an attribution-only callback is a relay step before the final authorization code, and must not clear the state still needed to continue the login;
      // but if the phase is not advanced explicitly, the same state could repeatedly write attribution and implicitly reuse the pending lifecycle.
      pending.phase = "awaiting-code-after-attribution";
      try {
        // An ordinary save claims the new generation after recovery; an attribution-only one must also follow the old generation of pending, to avoid a late callback writing back into the new store.
        const save = () => this.repo.saveLoginAttribution(attribution);
        await (pending.credentialGuard ? pending.credentialGuard(save) : save());
      } catch (error) {
        if (this.pendingState === pending) {
          pending.phase = "awaiting-attribution-or-code";
        }
        throw error;
      }
      return {
        kind: "attribution",
        provider: pending.provider,
        attribution,
      };
    }

    if (pending.provider === ZAI_CN_PROVIDER_ID && pending.polling) {
      // The website has already handed the domestic authorization code to the backend; the client exchanging it again would fight over the one-time code.
      // The wake-up only fills in attribution, and login is still committed by the polling of the same flow; an old callback must not write into a new session.
      const generation = this.oauthFlowStartGeneration;
      return this.runSessionMutation(async () => {
        const completed = this.recentlyCompletedPollingState;
        const sameFlow =
          this.oauthFlowStartGeneration === generation &&
          (this.pendingState === pending ||
            (!this.pendingState &&
              completed?.state === pending.state &&
              completed.generation === generation &&
              this.now() < completed.expiresAt));
        if (sameFlow && attribution) {
          const save = () => this.repo.saveLoginAttribution(attribution);
          await (pending.credentialGuard ? pending.credentialGuard(save) : save());
        }
        return null;
      });
    }

    const adapter = this.getAdapter(pending.provider);
    const fallbackProfile: OAuthUserProfile = {
      id: "unknown",
      username: "user",
      displayName: "User",
    };

    return this.runPendingSessionCompletion(
      pending,
      async () => {
        const callback = adapter.parseCallbackParams(url);
        const context = {
          providerId: adapter.providerId,
          state: callback.state,
          redirectUri: pending.redirectUri ?? adapter.redirectUri,
          now: this.now,
        };
        const tokenSet = await this.runWithAdapterError(adapter, () =>
          adapter.exchangeToken(callback, context),
        );
        let profile = fallbackProfile;
        if (adapter.fetchUserInfo) {
          try {
            profile = await this.runWithAdapterError(adapter, () =>
              adapter.fetchUserInfo!(tokenSet, context),
            );
          } catch {
            // A failure to fetch user info does not block login
          }
        }
        return { tokenSet, profile };
      },
      attribution ? () => this.repo.saveLoginAttribution(attribution) : undefined,
    );
  }

  async refreshToken(provider?: OAuthProviderId): Promise<void> {
    return this.withCurrentCredentialStore(() => this.refreshTokenInternal(provider));
  }

  private async refreshTokenInternal(provider?: OAuthProviderId): Promise<void> {
    const generation = this.oauthSessionGeneration;
    const targetProvider = await this.resolveProvider(provider);
    if (!targetProvider) {
      throw new Error("There is no sign-in provider available");
    }

    const adapter = this.getEnabledAdapter(targetProvider);
    if (!adapter.refreshToken) {
      throw new Error(
        `${adapter.meta.displayName} OAuth does not offer a refresh token exchange yet. Sign in again`,
      );
    }

    const snapshot = await this.repo.loadSessionSnapshot();
    const activeProvider = snapshot["oauth:active_provider"];
    if (targetProvider !== activeProvider) {
      throw new Error("Only the provider the app is signed in with can be refreshed. Sign in again");
    }

    const tokenSet = this.repo.tokenSetFromSnapshot(snapshot, targetProvider);
    if (!tokenSet?.refreshToken) {
      throw new Error("The current account has no refresh_token. Sign in again");
    }

    const refreshed = await this.runWithAdapterError(adapter, () =>
      adapter.refreshToken!(tokenSet, {
        providerId: targetProvider,
        state: "",
        redirectUri: adapter.redirectUri,
        now: this.now,
      }),
    );

    await this.runSessionMutation(async () => {
      if (this.oauthSessionGeneration !== generation) return;
      await this.repo.saveTokenSet(
        targetProvider,
        {
          ...tokenSet,
          ...refreshed,
          forgeJwtToken: refreshed.forgeJwtToken ?? tokenSet.forgeJwtToken,
        },
        snapshot,
      );
    });
  }

  /** Host-local 401 commit entry, not extending the cross-end contract of IOAuthService. */
  logoutIfCurrentCredentialRequest(input: string | URL, headers: Headers): Promise<boolean> {
    return this.withCurrentCredentialStore(() =>
      this.logoutActiveSession(() =>
        isCurrentOAuthCredentialRequest({
          input,
          headers,
          credentialService: this.credentialService,
          env: this.env,
        }),
      ),
    );
  }

  private async logoutActiveSession(isCurrent?: () => Promise<boolean>): Promise<boolean> {
    const result = await this.runSessionMutation(async () => {
      // A true from the async classification is not cleanup authorization; credential recheck and cleanup must share the queue with login writes.
      const snapshot = await this.repo.loadSessionSnapshot();
      if (isCurrent && !(await isCurrent())) return null;
      const activeProvider = snapshot["oauth:active_provider"];
      // Merge boundary: keep the original account identity before cleanup, and must neither fall back to cleaning by platform only nor guess the identity after logout.
      const accountIdentity = activeProvider
        ? (this.repo.profileFromSnapshot(snapshot, activeProvider)?.id ?? null)
        : null;
      if (!(await this.repo.clearActiveSession(snapshot))) return null;
      this.oauthSessionGeneration += 1;
      // The logout has taken effect: even if later provider/settings cleanup fails, the authenticated remote-control connection must be revoked first.
      this.sessionChanges.fire("signed-out");
      return { activeProvider, accountIdentity };
    });
    if (!result) return false;
    if (result.activeProvider) {
      await this.cancelPending(result.activeProvider);
      try {
        await this.notifyProviderLogout(result.activeProvider, result.accountIdentity);
      } catch (error) {
        if (!isCurrent) throw error;
        // The credentials are already cleaned, and a failure of derived config must not swallow the original expiry hint; a manual logout still keeps the original error semantics.
        serviceLog.warn("Unauthorized session provider cleanup failed", { error });
      }
    }
    return true;
  }

  async logout(provider?: OAuthProviderId): Promise<void> {
    return this.withCurrentCredentialStore(() => this.logoutInternal(provider));
  }

  private async logoutInternal(provider?: OAuthProviderId): Promise<void> {
    if (!provider) {
      if (!(await this.logoutActiveSession())) throw new Error("The OAuth session changed. Sign out again");
      return;
    }

    const loggedOutIdentity = await this.runSessionMutation(async () => {
      const snapshot = await this.repo.loadSessionSnapshot();
      const activeProvider = snapshot["oauth:active_provider"];
      if (provider !== activeProvider) {
        return undefined;
      }
      const accountIdentity = this.repo.profileFromSnapshot(snapshot, provider)?.id ?? null;
      // Unlink of the ZAI/BigModel provider has been converged into App logout.
      // Only the current active provider represents the fact of login, to avoid the old unlink path deleting by mistake the token of a non-current provider.
      if (!(await this.repo.clearActiveSession(snapshot)))
        throw new Error("The OAuth session changed. Sign out again");
      this.oauthSessionGeneration += 1;
      this.sessionChanges.fire("signed-out");
      return accountIdentity;
    });
    if (loggedOutIdentity !== undefined) {
      await this.notifyProviderLogout(provider, loggedOutIdentity);
    }
    await this.cancelPending(provider);
  }

  async logoutAll(): Promise<void> {
    return this.withCurrentCredentialStore(() => this.logoutAllInternal());
  }

  private async logoutAllInternal(): Promise<void> {
    const providers = [...this.adapters.keys()];
    const accountIdentities = await this.runSessionMutation(async () => {
      const snapshot = await this.repo.loadSessionSnapshot();
      const identities = new Map<OAuthProviderId, string | null>();
      for (const provider of providers) {
        identities.set(provider, this.repo.profileFromSnapshot(snapshot, provider)?.id ?? null);
      }
      if (!(await this.repo.clearSession(snapshot)))
        throw new Error("The OAuth session changed. Sign out again");
      this.oauthSessionGeneration += 1;
      this.sessionChanges.fire("signed-out");
      return identities;
    });
    if (!accountIdentities) return;
    await this.cancelPending();
    await this.notifyProvidersLogout(providers, accountIdentities);
  }

  async cancelPending(provider?: OAuthProviderId): Promise<void> {
    await this.runSessionMutation(async () => {
      if (!this.pendingState) {
        if (provider && this.oauthFlowStartProvider && this.oauthFlowStartProvider !== provider)
          return;
      } else if (provider && this.pendingState.provider !== provider) return;
      this.oauthFlowStartGeneration += 1;
      this.oauthFlowStartProvider = null;
      this.clearPendingState();
    });
  }

  private clearPendingState(): void {
    if (!this.pendingState) {
      return;
    }

    clearTimeout(this.pendingState.timeout);
    this.pendingState = null;
  }

  private async notifyProviderLogout(
    provider: OAuthProviderId,
    accountIdentity?: string | null,
  ): Promise<void> {
    if (!this.onProviderLogout) {
      return;
    }

    await this.onProviderLogout(provider, accountIdentity);
  }

  private async notifyProvidersLogout(
    providers: readonly OAuthProviderId[],
    accountIdentities: ReadonlyMap<OAuthProviderId, string | null> = new Map(),
  ): Promise<void> {
    await Promise.all(
      providers.map((provider) =>
        this.notifyProviderLogout(provider, accountIdentities.get(provider)),
      ),
    );
  }

  private getAdapter(provider: OAuthProviderId): OAuthProviderAdapter {
    const adapter = this.adapters.get(provider);
    if (!adapter) {
      throw new Error(`Unsupported OAuth provider: ${provider}`);
    }

    return adapter;
  }

  private getEnabledAdapter(provider: OAuthProviderId): OAuthProviderAdapter {
    const adapter = this.getAdapter(provider);
    if (!adapter.meta.enabled) {
      throw new Error(`The OAuth provider is not enabled: ${provider}`);
    }

    return adapter;
  }

  private async resolveProvider(provider?: OAuthProviderId): Promise<OAuthProviderId | null> {
    if (provider) {
      return provider;
    }

    return this.repo.getActiveProvider();
  }

  private async runWithAdapterError<T>(
    adapter: OAuthProviderAdapter,
    run: () => Promise<T>,
  ): Promise<T> {
    try {
      return await run();
    } catch (error) {
      throw adapter.normalizeError(error);
    }
  }

  private isUnauthorizedError(error: Error): boolean {
    const lowerMessage = error.message.toLowerCase();
    return (
      /\b401\b|\b403\b/.test(lowerMessage) ||
      lowerMessage.includes("unauthorized") ||
      lowerMessage.includes("forbidden")
    );
  }
}

/**
 * Factory function: creates an OAuthService instance
 */
export function createOAuthService(
  credentialService: ICredentialService,
  dependencies: Omit<OAuthServiceDependencies, "adapters"> = {},
): OAuthService {
  return new OAuthService(credentialService, {
    ...dependencies,
    adapters: createOAuthProviderAdapters(createOAuthRuntimeConfig(dependencies.env), {
      apiClient: dependencies.apiClient,
    }),
  });
}
