> **Todo103 / G09: kept as a historical audit, not the current refactor contract.** This document comes from the staging commit
> `846b31c21b`; every "current" below means `baffd62dcf`. Code links/line numbers also match only that baseline;
> to inspect old files use `git show baffd62dcf:<repo-relative path>`, and do not treat the same-named file
> on the current branch as the original evidence. The old model-provider / preset / family paths have been replaced by the current Account, Provider
> Runtime and Model Selection boundaries; do not restore old interfaces from this document. The G09 401 fix is at
> [the current contract](../oauth/jwt-401-auto-logout.md), including in-queue credential rechecks and accountIdentity cleanup.
> The existing CLI, MCP, encryption and cross-process transaction issues listed here do not automatically become fix tasks on merge.
> The single-connection transition state and the Todo101 deferral ruling are unchanged. The original audit content and verification records below are kept as-is
> and do not count as Todo103 current-code verification passes.

# credentials.json credential and lifecycle code walkthrough

Audit date: 2026-09-08. Code baseline: `baffd62dcf7e5762b24bee9d0003128793101a11` (`origin/staging`).

This document records code facts at that baseline for later inspection and fixes; it does not mean the issues in it are already fixed. Examples and runtime verification all use synthetic credentials and contain no real tokens, user profiles or decrypted local data. Source links in the text start from `docs/analysis/`, and line numbers match the baseline above.

Reading order: storage and permission boundaries → OAuth fields and consumers → CLI/MCP lifecycle → Bot/remote/relay → [audit conclusions and verification records](#audit-conclusions-and-verification-records).

## Scope and aligned rules

The App's ZAI and BigModel logins are mutually exclusive: completing a login must clear the old platform's login credentials, keeping only the current platform's login state and new JWT. `forgejwttoken` is the shared field of the current App session, not one credential per platform.

Given that, deleting the old JWT is not itself a problem. The checkpoints are whether the old login is fully cleared, whether the new credentials come from the same login, and whether any active provider or login credentials remain after logout. The cancel flow must not be "fixed" as "restore the old JWT" without confirmation either.

```text
current platform session
    |
    +-- new login completes --> clear old login credentials --> new session on the current platform
    |
    +-- log out --------------------> no App active provider / login credentials

other credential domains: MCP authorization / Bot / remote connections / relay device auth
    `-- each has its own update, invalidation and deletion flows; the current App logout does not empty the whole file
```

The single-platform rule applies to the App login identity. MCP, Bot, SSH and relay credentials are stored in the same file, but the current code does not include them in the full-deletion scope of an App login switch. Whether to add an account-bound cleanup policy is a separate design decision.

## Storage implementation and access boundaries

### File location

| Entry                  | Path rule                                                                                                                              | Code basis                                                                                            |
| ---------------------- | ------------------------------------------------------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------- |
| Desktop / Node service | `{dataBaseDir}/.spark/v2/credentials.json`                                                                                            | [credentialService.ts](../../packages/services/src/credential/credentialService.ts#L27)             |
| service's dataBaseDir | `setDataBaseDir()` override > `SPARK_DATA_BASE_DIR` read at module init > `HOME` > `os.homedir()`; the first three are trimmed of leading/trailing whitespace | [paths.ts](../../packages/services/src/paths.ts#L57)                                                |
| CLI / MCP shared store | explicit `filePath` wins; otherwise `{baseDir ?? env.SPARK_DATA_BASE_DIR ?? os.homedir()}/.spark/v2/credentials.json`; supports `~`, `~/` and absolutization | [shared-credentials.ts](../../apps/spark-cli/packages/adapters/src/auth/shared-credentials.ts#L257) |

So the premise of a "shared file" is that both ends resolve the same data directory. The CLI does not call the App's `setDataBaseDir()`, and whitespace-path handling differs too; the filename alone cannot prove all processes use the same file.

### Accessors and the real persistence locations

```text
Desktop renderer
    `-- hook / RPC --> ICredentialService (Host) ---------+
Desktop main's relay / telemetry service ---------------+--> local credential file
CLI login / MCP --> SharedForgeCredentialStore -----------+
                         (shared when resolved to the same path)

SSH / WSL / Docker workspace
    `-- local OAuth / credential service --------------------> local credential file

Server remote
    `-- connectionServices.credentialService RPC -----------> Server's credential file

browser's own OAuth
    `-- BrowserOAuthCredentialRepo --------------------------> localStorage
        pending login (nonce/provider/callback address) ------> localStorage
```

- `ICredentialService` exposes `load/save/delete`; the UI uses hooks like `useCredentials()`. The generic storage layer does not understand OAuth providers, accounts or workspaces, and only accepts key/value. [Interface](../../packages/services/src/credential/credential.ts#L11), [hook](../../packages/ui/src/hooks/useCredentials.ts#L8).
- Local services create and register the credential service in `createLocalServices`; Desktop main also creates the same kind of file service for relay and telemetry, so it cannot be described as only one Host instance accessing the file. [services/node.ts](../../packages/services/src/node.ts#L1213), [main/index.ts](../../packages/desktop/src/main/index.ts#L675).
- The SSH/WSL/Docker workspace service collection explicitly creates a local credential/OAuth service; Server remote instead forwards the connection target's services. These are two different ownership boundaries. [remoteWorkspaceServiceCollection.ts](../../packages/desktop/src/host/remoteWorkspaceServiceCollection.ts#L83), [Server branch](../../packages/desktop/src/host/remoteWorkspaceServiceCollection.ts#L315).
- Although browser OAuth reuses the names `oauth:active_provider`, `forgejwttoken`, `oauth:zai:*`, its local storage is not `credentials.json`. The browser's own login state and the connected Host's services should be tracked separately. [browserOAuthCredentialRepo.ts](../../packages/web/src/auth/browserOAuthCredentialRepo.ts#L11).
- This document does not change the desktop continuous or mobile replayable message-recovery boundaries; credential ownership cannot be inferred from them as a reason to build a separate mobile Agent/runtime.

### File format, encryption and compatibility

The top level is `Record<string, string>`. Complex values are first serialized to JSON strings, then the whole value is encrypted; key names stay in plaintext. The file has no top-level version, global account id or token type labels; semantics are decided by each key's callers.

```text
business value / JSON string
    --> AES-256-GCM
    --> "enc:v1:<base64url(iv)>.<base64url(authTag)>.<base64url(cipherText)>"
    --> credentials.json[key]
```

| Item             | Current behavior                                                                                                                |
| ---------------- | ----------------------------------------------------------------------------------------------------------------------- |
| Algorithm             | AES-256-GCM; 12-byte random IV, 16-byte auth tag                                                                          |
| Key             | `SHA-256(secret)`; prefers `SPARK_CREDENTIAL_SECRET`, otherwise `forge-credential-fallback:<platform>:<homedir>:<username>` |
| Desktop/CLI difference | Desktop uses a non-empty env var as-is; CLI `trim()`s first and falls back to the default when it is all whitespace                                                     |
| Old plaintext           | Values not starting with `enc:v1:` are returned directly and are not automatically re-encrypted on a read                                                             |
| Normal read         | missing key returns `null`; a missing file is treated as an empty object                                                                             |
| Corrupt file         | on invalid JSON/schema, keeps a `.corrupt-<hash>.bak` named by content hash, then throws; overwriting with an empty object is forbidden                                |
| Decrypt failure         | Desktop throws a structured credential decrypt error; the CLI cipher throws a plain `Error`. The business layer decides whether to clean up the OAuth session                     |

Code basis: [Desktop cipher](../../packages/services/src/credential/providers/credentialCipherProvider.ts#L6), [CLI cipher](../../apps/spark-cli/packages/adapters/src/auth/credential-cipher.ts#L4), [schema](../../packages/shared/src/validation.ts#L365), [backup](../../packages/shared/src/node/privateFilePersistence.ts#L109).

The current default key is derived from system information, not a random key managed by the OS keychain; the AES-GCM format does not mean Electron `safeStorage` is used. Changing the key source requires a separately designed old-ciphertext migration, not just replacing the key derivation function.

The two ends' whitespace-handling difference for `SPARK_CREDENTIAL_SECRET` was verified with the real cipher implementations and synthetic values: plain strings decrypt both ways; identical strings with leading/trailing whitespace and identical all-whitespace strings both make Desktop/CLI cross-decryption fail. A fix should also consider historical ciphertext already written under the old rules, avoiding invalidating old credentials just to unify new writes.

### Atomic writes are not a complete login transaction

Both stores reuse the same cross-process file lock and atomic file replacement utility:

```text
same-process write requests queue
    --> <credentials path>.lock directory lock
    --> read the latest file --> modify the needed keys
    --> same-directory 0600 temp file --> rename replace --> release lock
```

The lock has an owner, a process-liveness check, orphan reclamation and a default 8-second wait ceiling; rename retries common Windows busy errors. Corrupt backups are also created with `0600`. Permission semantics still depend on the filesystem per platform; a POSIX mode cannot be equated with a Windows ACL. [privateFilePersistence.ts](../../packages/shared/src/node/privateFilePersistence.ts#L46), [atomicFileLock.ts](../../packages/shared/src/node/atomicFileLock.ts#L177).

| Layer                         | Existing guarantee                                                               | Beyond the guarantee                                                         |
| ---------------------------- | ---------------------------------------------------------------------- | -------------------------------------------------------------------- |
| Desktop `save/delete`        | one key change covers a full read-modify-write, not losing other processes' independent key updates | multiple `save/delete`s within one login are not one cross-process transaction                      |
| CLI `saveMany` / login save    | multiple key changes in the same callback are published at once                                      | the network call before and the config update after are not in the file transaction                         |
| CLI conditional delete                 | `deleteIfValue`, `deleteManyIfValue` compare the old value inside the lock before deleting              | per-key `deleteIfValues` is not conditional deletion of a whole credential group                    |
| Desktop OAuth mutation queue | serializes one OAuthService instance's login completion, logout and similar operations                     | not a login-level queue shared across multiple windows, multiple Hosts and the CLI                        |
| Read                         | atomic replacement means readers usually see one complete file; CLI `loadMany` reads multiple keys in one pass    | multiple independent `load`s can still straddle another process's write and cannot be assumed to be one session snapshot |

Code basis: [Desktop store](../../packages/services/src/credential/credentialService.ts#L90), [CLI store](../../apps/spark-cli/packages/adapters/src/auth/shared-credentials.ts#L88), [OAuth queue](../../packages/services/src/oauth/oauthService.ts#L366). This is a concurrency-boundary fact; it alone does not assert that live cross-talk has happened.

The CLI also exports `loadSharedForgeCredentialSync`: any error during the synchronous read returns `undefined`, without preserving corruption evidence the way the async read path does. This search found no production callers, so it cannot be described as the behavior of all current CLI reads. [Sync compatibility entry](../../apps/spark-cli/packages/adapters/src/auth/shared-credentials.ts#L234).

### Whole-file deletion and data directory migration

- **Clear All Data is the whole-file deletion entry.** After a Desktop user confirms clearing all data, `clearAllDataAndRelaunch` recursively deletes the passed `credentialsDir`; that directory comes from the current `getAppConfigDir()`, defaults to `~/.spark/v2`, and can follow a custom data directory. The operation removes the App OAuth, MCP, Bot, remote connection, relay and other credentials and configs in that directory together, not only the OAuth fields; it then clears browser storage and relaunches. The command also invokes purchase WebView partition cleanup. This differs from a normal App logout's targeted deletion, and it does not delete a remote Server's data. [Clear implementation](../../packages/desktop/src/main/desktopCommandHandlers.ts#L162), [directory source](../../packages/desktop/src/main/desktopRuntimeEnv.ts#L81), [command dispatch](../../packages/desktop/src/main/desktopCommandHandlers.ts#L763).
- **Changing the data directory copies the credential file.** The Setting service calls `copyDataDirectory` to copy the old `.spark/v2` to the new location. The filter excludes `setting.json` and its temp siblings and symlinks; it does not specifically exclude credentials.json, nor decrypt and re-encrypt its values; the helper is a copy and does not delete the original directory. So the new path resolving successfully does not mean the old file copy is destroyed, and a cross-user/cross-system copy may be undecryptable because the key material differs. [Caller](../../packages/services/src/setting/settingService.ts#L452), [copy implementation](../../packages/services/src/paths.ts#L587).

### Logging and archive boundaries

- The RPC middleware's normal success logs record only channel, command and duration, not credential request parameters or return values; failure logs attach the error object. [logging-middleware.ts](../../packages/rpc/src/logging-middleware.ts#L40).
- Desktop log export excludes `credentials.json` and `.credentials.json` by filename; the feedback fallback archive uses path matching that includes `credentials.json`. Other business logs should still be checked caller by caller; these two places cannot prove that no token ever enters the logs. [Desktop export](../../packages/desktop/src/main/exportLogs.ts#L716), [feedback archive](../../packages/services/src/feedback/compactLogArchive.ts#L15).

## OAuth / Spark platform login credentials: code facts

"Platform" in this chapter means the Z.AI / BigModel identity domains, not macOS / Windows / Linux.

### The confirmed single-platform constraint and the existing implementation

This walkthrough adopts the user-confirmed rule: **login clears all old-platform JWTs, and after login completes only one platform identity may be in effect.** Old-platform JWTs are not kept as coexisting accounts. The user has not yet specified whether cleanup happens on clicking login or on commit after ready/token exchange; the old-session handling on cancel or failure also needs to follow that commit boundary, so "clear old on login" must not be self-interpreted as "log out immediately on click". The OAuth cleanup scope is defined separately from the lifecycles of independent credentials like SSH, bots and remote-control pairing.

The existing source already comments `oauth:active_provider` as "the single source of truth for the mutually exclusive provider domain", and clears the opposite platform before a successful persist; clearing happens in `persistOAuthSession` after the token exchange completes, initiating a login only replaces the pending flow, and canceling during persist still has a rollback that restores the old session. These are current timing facts; keeping the old session during the pending phase cannot itself be judged a violation of the user's rule. The normal success path clears the opposite platform's namespaced fields but does not clear the legacy `auth_token/refresh_token`, so it cannot be claimed that "all old-platform credentials are already cleared".

Basis: [oauthCredentialRepo.ts:172](../../packages/services/src/oauth/repo/oauthCredentialRepo.ts#L172); [oauthService.ts:374](../../packages/services/src/oauth/oauthService.ts#L374), `:554`, `:791`.

```text
target identity relationship
  signed out
    -> start a platform P login
    -> clear all old-platform login JWTs at a well-defined login commit boundary
       (on click or on ready commit: not yet decided)
    -> P login completes: only P's platform business token + the current Spark JWT are saved
    -> oauth:active_provider = P

  at any moment: Z.AI identity XOR BigModel identity
  forbidden: P's active provider + the other platform's business JWT + a previous-generation Spark JWT

current code's success path
  startOAuth / startOAuthWithPolling
    -> only creates or replaces the pending flow; the old persisted session may still exist
    -> deep link or polling obtains the new token
    -> persistOAuthSession
       -> stashes the old two-domain token / profile / active provider (for rollback)
       -> clearProvider(opposite platform): business token, refresh token, user_info, shared JWT
       -> saveTokenSet(current platform): business token, optional refresh token, new shared JWT
       -> saveUserProfile(current platform)
       -> saveActiveProvider(current platform)
```

### Fields in credentials.json

Field values are saved as strings through `ICredentialService`; user profiles and attribution are JSON-serialized first. The credential file's encryption, key, permissions, lock and paths are covered in the storage chapter. The OAuth provider type allows extension strings, but the current built-in domains are `zai` and `bigmodel`; the known-corruption cleanup set always contains both and can include other registered adapter IDs.

Basis: [oauth.ts:56](../../packages/shared/src/oauth.ts#L56), `:132`; [oauthCredentialRepo.ts:13](../../packages/services/src/oauth/repo/oauthCredentialRepo.ts#L13), `:36`.

| key                            | Actual semantics / data source                                                                          | Normal write                                                                | Normal read / cleanup                                                                                                                                                                                           |
| ------------------------------ | -------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `oauth:active_provider`        | the current App platform identity, built-in values `zai` / `bigmodel`; not a token                                   | written as the last login step; managed by `saveActiveProvider`                          | decides which platform cached restore, models/official MCP/off-peak plans use; deleted on active logout, all logout and corruption recovery                                                                                                                 |
| `forgejwttoken`                | the Spark backend `data.token`; the shared JWT of the current platform login identity, the key is not split per platform                        | saved as `OAuthTokenSet.forgeJwtToken` after the ZAI / BigModel adapter exchange      | Spark business, Start Plan, official MCP, feedback, etc.; `clearProvider` of either built-in platform deletes it                                                                                                                         |
| `oauth:zai:access_token`       | **Z.AI business token / MaaS login JWT**: the result of converting the raw Z.AI OAuth access token through the business login interface | the Desktop ZAI adapter converts before saving on both the deep link and polling paths      | `/api/biz/*`, `/api/pay/*`, plan items and business API key retrieval, official MCP plan identity, reset; deleted on logout or switch                                                                                                         |
| `oauth:bigmodel:access_token`  | **BigModel business token / MaaS login JWT**: the BigModel business access token in the backend response               | saved after normalization by the Desktop BigModel adapter / polling                         | BigModel customer, plans, project API key retrieval, official MCP plan identity, reset; deleted on logout or switch                                                                                                                      |
| `oauth:bigmodel:refresh_token` | the optional BigModel refresh token, from `data.bigmodel.refresh_token` / `refreshToken`             | saved when deep link / polling returns a value, the old value is deleted when absent                          | the generic refresh interface reads it, but the built-in BigModel adapter currently has no refresh implementation; deleted with platform cleanup                                                                                                                 |
| `oauth:zai:refresh_token`      | a same-named field supported by the generic Repo; **the current ZAI adapter produces no refresh token**                        | the generic `saveTokenSet` can accept it; a normal ZAI login deletes the old value for lack of a refreshToken | currently no built-in renewal use; deleted with platform cleanup                                                                                                                                                                        |
| `oauth:zai:user_info`          | user profile JSON; when rawProfile exists, the backend `data.user` is saved as-is                                   | written at login; on read, `user_id/name/email/avatar` are converted to display profile             | cached login, account ID / display; not a token; deleted with platform cleanup                                                                                                                                                      |
| `oauth:bigmodel:user_info`     | normalized user profile JSON with display fields; the current profile schema marker is added when saved at login                      | login / legacy profile background migration                                          | cached login display; not a token; deleted with platform cleanup                                                                                                                                                                  |
| `oauth:login_attribution`      | JSON: `channel_id`, `utm_source`, `utm_campaign`; not a token                                 | written by the attribution callback / an authorization callback carrying attribution; only non-empty strings are saved                         | only these three fields are accepted on read, with compatibility for the old `{params, expiresAt}`; currently no TTL, logout does not clean it; deleted if unparseable or all valid fields empty                                                                                               |
| `auth_token`                   | the old BigModel access token key                                                                 | not written by current normal OAuth logins; only historical compatibility reads remain                             | read by `BigModelProviderAdapter.loadLegacyTokenSet` and `useAuthToken.getToken`; `restoreSession` backfills the namespaced key; current OAuth logout / corrupt cleanup does not delete it, `useAuthToken.clearToken` specially deletes it for BigModel |
| `refresh_token`                | the old BigModel refresh token key                                                                | not written by current normal OAuth logins                                                 | compatibility read by the BigModel legacy loader; neither normal OAuth cleanup nor useAuthToken.clearToken deletes it; not an alias write of the current namespaced field                                                                                     |

Basis: [oauthCredentialRepo.ts:151](../../packages/services/src/oauth/repo/oauthCredentialRepo.ts#L151), `:226`, `:284`, `:292`, `:321`, `:398`, `:415`; [bigmodelProviderAdapter.ts:196](../../packages/services/src/oauth/providers/bigmodelProviderAdapter.ts#L196), `:274`; [zaiProviderAdapter.ts:364](../../packages/services/src/oauth/providers/zaiProviderAdapter.ts#L364); [oauthService.ts:476](../../packages/services/src/oauth/oauthService.ts#L476), `:753`; [useCredentials.ts:28](../../packages/ui/src/hooks/useCredentials.ts#L28). The login-save entry for profile schema handling is at [oauthService.ts:420](../../packages/services/src/oauth/oauthService.ts#L420).

The `OAuthTokenSet` type has `expiresAt`, and the ZAI adapter also computes it from the backend `expires_in`; **OAuthCredentialRepo does not persist expiresAt and does not restore it in loadTokenSet**. Do not add `oauth:*:expires_at` to the field list based on the type alone. Code basis: [oauth.ts:132](../../packages/shared/src/oauth.ts#L132); [zaiProviderAdapter.ts:389](../../packages/services/src/oauth/providers/zaiProviderAdapter.ts#L389); [oauthCredentialRepo.ts:292](../../packages/services/src/oauth/repo/oauthCredentialRepo.ts#L292), `:321`.

The following values from a normal Desktop login are not stored in credentials.json (the CLI's deviation of persisting the raw ZAI OAuth token is covered in the CLI chapter): the one-time authorization `code/authCode`, `state`, polling's `flowId/pollToken/expiresAt`, and the pre-conversion raw ZAI OAuth access token. Pending data lives only in `OAuthService.pendingState`; the business token resolver's cache lives only in adapter instance memory. Basis: [oauthService.ts:43](../../packages/services/src/oauth/oauthService.ts#L43), `:568`, `:638`; [zaiBusinessTokenResolver.ts:17](../../packages/services/src/providers/zaiBusinessTokenResolver.ts#L17), `:35`.

### The three credentials cannot be mixed

1. **Spark JWT**: `forgejwttoken`, identifying the current Spark login identity.
2. **Platform business token / MaaS JWT**: `oauth:<platform>:access_token`, identifying that platform's business login identity, used for business APIs and plan identity checks.
3. **Model / Coding Plan / Team Plan API key**: used for model and monitor requests; obtainable through business APIs with the business token, but is not that business token itself.

ZAI's business token may itself be a JWT, and the code explicitly allows it to be string-equal to the Spark JWT; judgment should be based on source, field and consumer, not on token shape or equality alone. BigModel has dedicated defense against historical mis-writes: if `oauth:bigmodel:access_token === forgejwttoken`, the plan entry rejects that old polluted state.

Basis: [modelProviderService.ts:968](../../packages/services/src/model-provider/modelProviderService.ts#L968); [bigmodelCodingPlanSubscriptionProvider.ts:813](../../packages/services/src/coding-plan-subscription/bigmodelCodingPlanSubscriptionProvider.ts#L813); [official-mcp-auth.ts:15](../../packages/shared/src/official-mcp-auth.ts#L15).

The App model config reads/serializes `provider[id].options.apiKey` in `config.json`; only an explicit Coding Plan key refresh obtains the real API key through business APIs, and normal preset sync does not treat the Spark JWT as a Coding Plan API key. `model-provider:<id>:api-key` is currently written to the CLI workspace model catalog's in-memory secrets Map, not a credentials.json persisted key; see the CLI chapter.

Basis: [modelProviderServiceStorage.ts:93](../../packages/services/src/model-provider/modelProviderServiceStorage.ts#L93), `:942`, `:1137`; [oauthPresetProviderRepo.ts:535](../../packages/services/src/model-provider/repo/oauthPresetProviderRepo.ts#L535).

### Token sources and conversion chains

```text
Desktop ZAI deep link
  browser authorization code + state
    -> POST Spark /api/v1/oauth/token
       body = { provider: "zai", code, redirect_uri, state }
       data.token ---------------------------> sparkjwttoken
       data.zai.access_token (raw OAuth token)
          -> POST ZAI /api/auth/z/login
             body = { token: raw OAuth token }
             data.access_token / accessToken -> oauth:zai:access_token (business token)
       data.user ----------------------------> oauth:zai:user_info

Desktop BigModel deep link
  browser authCode/code + state
    -> POST Spark /api/v1/oauth/token
       body = { provider: "bigmodel", code, redirect_uri, state }
       data.token ---------------------------> sparkjwttoken
       data.bigmodel.access_token/accessToken -> oauth:bigmodel:access_token
       data.bigmodel.refresh_token/refreshToken -> optional refresh_token
    -> BigModel getCustomerInfo ----------------> user_info

Desktop polling (both platforms share the completion persist logic)
  client random pollToken
    -> POST /api/v1/oauth/cli/init, Authorization: Bearer pollToken
    -> GET /api/v1/oauth/cli/poll/<flowId>, same pollToken
    -> ready.token + ready.<platform>.access_token + ready.user
       ZAI: still converts to the business token first
       BigModel: reads the optional refresh_token, uses the business access token directly
    -> runPendingSessionCompletion -> persistOAuthSession
```

The deep link BigModel access token parsing keeps compatibility with historical response shapes: it reads `data.bigmodel.access_token`, `data.bigmodel.accessToken`, `data.access_token`, `data.accessToken` in order; the polling branch only accepts the two keys inside `ready.bigmodel`. The BigModel one-time code is only handed to the Spark token route; it is not consumed by `tokenByAuthCode` first, and the access token is not re-exchanged for a JWT during the Start Plan balance check.

Basis: [zaiProviderAdapter.ts:318](../../packages/services/src/oauth/providers/zaiProviderAdapter.ts#L318), `:364`; [zaiBusinessTokenResolver.ts:70](../../packages/services/src/providers/zaiBusinessTokenResolver.ts#L70); [bigmodelProviderAdapter.ts:130](../../packages/services/src/oauth/providers/bigmodelProviderAdapter.ts#L130), `:301`; [oauthService.ts:554](../../packages/services/src/oauth/oauthService.ts#L554), `:683`, `:729`; [bigmodelStartPlanForgeJwt.ts:31](../../packages/services/src/model-provider/bigmodelStartPlanForgeJwt.ts#L31).

Endpoints are built per environment by runtime config; production examples are `forge.z.ai`, `chat.z.ai`, `api.z.ai`, `bigmodel.cn`, and test environments or explicit env overrides change the domains. Do not treat the example domains as the only allowed deployment environment. Basis: [zaiProviderConfig.ts:30](../../packages/services/src/oauth/providers/zaiProviderConfig.ts#L30); [bigmodelProviderConfig.ts:25](../../packages/services/src/oauth/providers/bigmodelProviderConfig.ts#L25).

### Main consumers and real auth headers

| Consumption scenario                                        | Credentials used                                                               | Real headers / boundary                                                                                                                                             | Code basis                                                                                                                                                                                                                                                                                |
| ----------------------------------------------- | ------------------------------------------------------------------------ | --------------------------------------------------------------------------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| ZAI business plan, project, payment and similar APIs                  | the `oauth:zai:access_token` business token                                      | `Authorization: <token>`, no Bearer added                                                                                                                   | [bigmodelCodingPlanSubscriptionProvider.ts:963](../../packages/services/src/coding-plan-subscription/bigmodelCodingPlanSubscriptionProvider.ts#L963), `:1206`                                                                                                                           |
| BigModel customer, plan and project business APIs         | `oauth:bigmodel:access_token`                                            | `Authorization: <token>`; detects old Spark JWT mis-writes                                                                                                           | [bigmodelProviderAdapter.ts:245](../../packages/services/src/oauth/providers/bigmodelProviderAdapter.ts#L245); [bigmodelCodingPlanSubscriptionProvider.ts:813](../../packages/services/src/coding-plan-subscription/bigmodelCodingPlanSubscriptionProvider.ts#L813), `:1197`            |
| ZAI adapter's userinfo compensation request                | `OAuthTokenSet.accessToken`, currently on Desktop already the converted business token          | `Authorization: Bearer <token>`, not the bare header of the business APIs above; reuses the profile first when a backend user already exists                                                                 | [zaiProviderAdapter.ts:398](../../packages/services/src/oauth/providers/zaiProviderAdapter.ts#L398)                                                                                                                                                                                     |
| Spark billing preview / claim / Start Plan balance | `forgejwttoken`                                                          | `Authorization: Bearer <JWT>`                                                                                                                             | [bigmodelCodingPlanSubscriptionProvider.ts:258](../../packages/services/src/coding-plan-subscription/bigmodelCodingPlanSubscriptionProvider.ts#L258), `:322`; [bigmodelUsageQuotaProvider.ts:491](../../packages/services/src/usage-stats/providers/bigmodelUsageQuotaProvider.ts#L491) |
| Start Plan model runtime config                         | the current runtime projection of the Spark JWT                                               | the current credentialService's JWT overrides the old provider/runtime header; `Authorization: Bearer <JWT>`                                                               | [modelProviderService.ts:707](../../packages/services/src/model-provider/modelProviderService.ts#L707), `:1163`, `:1215`                                                                                                                                                                |
| Coding Plan reset / reset history               | Spark JWT + **the selected family's business JWT**                                   | `Authorization: Bearer <Forge JWT>`; `X-Bigmodel-Authorization: <business JWT>` (bare token), optionally with organization/project/target type                             | [bigmodelUsageQuotaProvider.ts:673](../../packages/services/src/usage-stats/providers/bigmodelUsageQuotaProvider.ts#L673), `:1045`                                                                                                                                                      |
| Official Server MCP and its quota credential resolution                | Spark JWT + the selected Coding Plan family's business JWT                           | `Authorization: Bearer <Forge JWT>`; `X-Bigmodel-Authorization: Bearer <business JWT>`; Bearer is actually added here, unlike reset                                     | [officialMcpCredentials.ts:216](../../packages/services/src/official-mcp/officialMcpCredentials.ts#L216), `:330`, `:382`; [official-mcp-auth.ts:22](../../packages/shared/src/official-mcp-auth.ts#L22)                                                                                 |
| Coding Plan monitor usage / Team Plan usage       | the real Coding Plan / project API key                                          | uses the selected provider's or team project's API key; no fallback to OAuth, plain API keys, the other platform or env vars                                                                    | [bigmodelUsageQuotaProvider.ts:708](../../packages/services/src/usage-stats/providers/bigmodelUsageQuotaProvider.ts#L708), `:834`, `:853`                                                                                                                                               |
| Team Plan project API key retrieval                     | the corresponding family's business token                                                 | first uses the business login identity to obtain the concrete organization/project API key; the latter is then used for team models/monitor                                                                      | [bigmodelUsageQuotaProvider.ts:869](../../packages/services/src/usage-stats/providers/bigmodelUsageQuotaProvider.ts#L869)                                                                                                                                                               |
| Off-peak plan runs                                    | Spark JWT + Coding Plan API key                                          | `Authorization: Bearer <JWT>`; `X-Coding-Plan-Api-Key: <model business key>`; plus ticket and plan identity headers. This is still the API key channel; the official MCP's MaaS JWT rules do not apply | [offPeakRuntimeModel.ts:251](../../packages/services/src/session/offPeakRuntimeModel.ts#L251), `:403`                                                                                                                                                                                   |
| Feedback interface                                        | `forgejwttoken`, added only when present                                            | `Authorization: Bearer <JWT>`; plus `X-Device-Mid`                                                                                                        | [feedbackService.ts:76](../../packages/services/src/feedback/feedbackService.ts#L76)                                                                                                                                                                                                    |
| Repo snapshot upload                              | the current active tokenSet; prefers the Spark JWT, falls back to the platform accessToken when missing in current code | ultimately `Authorization: Bearer <token>`; this fallback exists; whether it is allowed must be judged against the backend contract, not declared a bug merely because the token types differ                                  | [node.ts:1288](../../packages/services/src/node.ts#L1288); [repoSnapshotUploadClient.ts:117](../../packages/services/src/repo-snapshot/repoSnapshotUploadClient.ts#L117)                                                                                                                |

Official MCP validates `settings.providerFamilyDomain === oauth:active_provider` at resolution time, and re-checks the identity snapshot and business JWT when async resolution finishes; the off-peak plan also checks the selected family against the active provider. Both avoid splicing credentials of different generations or platforms. Some historical consumption entries still allow a cached provider.apiKey as a Start Plan JWT fallback, or read the shared JWT when no active provider exists; this cannot prove "any JWT in the current file is valid".

Basis: [officialMcpCredentials.ts:222](../../packages/services/src/official-mcp/officialMcpCredentials.ts#L222), `:341`; [offPeakRuntimeModel.ts:251](../../packages/services/src/session/offPeakRuntimeModel.ts#L251); [bigmodelStartPlanForgeJwt.ts:18](../../packages/services/src/model-provider/bigmodelStartPlanForgeJwt.ts#L18); [oauthPresetProviderRepo.ts:587](../../packages/services/src/model-provider/repo/oauthPresetProviderRepo.ts#L587); [bigmodelUsageQuotaProvider.ts:491](../../packages/services/src/usage-stats/providers/bigmodelUsageQuotaProvider.ts#L491).

### Renderer read entries, purchase auth and the WebView copy

**`useAuthToken` is an access token hook, not a Spark JWT hook.** `getToken()` first checks the active provider, then reads `oauth:<active>:access_token`; only when active is BigModel and the namespaced token is missing does it fall back to the legacy `auth_token`. `setToken()` only writes the active platform's access token; `clearToken()` only deletes that access token, additionally deleting `auth_token` for BigModel, and does not delete `forgejwttoken`, refresh tokens, user_info or the active provider. So `clearToken` is not an OAuth logout and cannot serve as the implementation of "clear all old-platform JWTs". It is a publicly exported hook, and the current repo search found no call sites; this fact states the read/write API exists, not that the current UI is calling it.

Basis: [useCredentials.ts:28](../../packages/ui/src/hooks/useCredentials.ts#L28); [index.ts:43](../../packages/ui/src/hooks/index.ts#L43); [index.ts:70](../../packages/ui/src/index.ts#L70).

**The purchase page's authenticated is a local availability judgment.** `readCodingPlanPurchaseTokenState` reads the active provider and the two business access tokens in parallel, and only marks "active exactly matches the family and that business token is non-empty" as authenticated, mapping to that family's Coding Plan and Start Plan entries. It does not read the Spark JWT, does not check `exp`, and does no remote validation. `ModelProviderSection.refreshCodingPlanPurchaseTokenState` has the same local judgment. This boolean cannot be interpreted as proof that the platform token, JWT and plan entitlements are all valid.

Basis: [codingPlanPurchaseAuth.ts:25](../../packages/ui/src/settings/model-provider-section/codingPlanPurchaseAuth.ts#L25); [ModelProviderSection.tsx:648](../../packages/ui/src/settings/ModelProviderSection.tsx#L648).

**The purchase WebView copies Host credentials into a separate persistent partition's localStorage.** `getCodingPlanCredentialKeys` returns `oauth:zai:access_token` and `forgejwttoken` for ZAI, and only `oauth:bigmodel:access_token` for BigModel. So the BigModel purchase page does not get the shared Spark JWT from this injection entry. The dialog reads these values from credentialService and generates a script injected into the current trusted purchase page; it selects fields by the purchase target provider, and the injection function itself does not read `oauth:active_provider`, so identity correctness depends on the surrounding selection and old-credential cleanup.

```text
Host credentials.json / CredentialService
  -> Renderer CodingPlanEmbeddedWebviewDialog.injectAuth
     -> verifies the webview's current URL is a trusted coding-plan page
     -> reads the target provider's credentials
     -> first clears the three credential keys in the webview localStorage
     -> writes the current provider's values, dispatches forge-coding-plan-auth-ready
        ZAI:      zai access token + Spark JWT; deletes the BigModel token
        BigModel: BigModel access token; deletes the ZAI token + Spark JWT
     -> the official site completes the purchase with the current partition's credentials

persistent partition: persist:forge-coding-plan (independent of App renderer / Web browser storage)
```

The trust check targets the **current navigation URL**, not just the initial src; leaving the trusted page only runs that origin's cleanup, without injecting App credentials. PayPal's trusted `/coding-plan/payment/callback` redirect back stays injectable through the same-origin returnTo rule. The pre-injection cleanup and the injection run in order in the same `executeJavaScript`. On close it tries to clear the three token keys and the report context, but failure is allowed when the WebView is already destroyed; an explicit Root logout and the settings page provider unlink additionally send `ClearCodingPlanWebviewStorage`, with Main clearing the whole persistent partition; Clear All Data also explicitly clears that partition.

Basis: [CodingPlanEmbeddedWebviewDialog.tsx:149](../../packages/ui/src/settings/CodingPlanEmbeddedWebviewDialog.tsx#L149), `:386`, `:540`; [codingPlanEmbeddedWebview.ts:60](../../packages/ui/src/settings/model-provider-section/codingPlanEmbeddedWebview.ts#L60), `:124`, `:175`, `:257`, `:310`; [useRootWorkspaceActions.ts:298](../../packages/ui/src/root/useRootWorkspaceActions.ts#L298), `:315`; [ModelProviderSection.tsx:1087](../../packages/ui/src/settings/ModelProviderSection.tsx#L1087); [desktopCommandHandlers.ts:213](../../packages/desktop/src/main/desktopCommandHandlers.ts#L213), `:763`.

The purchase-complete message closes the purchase page and refreshes the current provider's key/entitlements/team projects; it does not write the purchase site's new token back to credentials.json. Basis: [CodingPlanEmbeddedWebviewDialog.tsx:340](../../packages/ui/src/settings/CodingPlanEmbeddedWebviewDialog.tsx#L340); [CodingPlanUpgradeDialog.tsx:52](../../packages/ui/src/settings/CodingPlanUpgradeDialog.tsx#L52), `:66`, `:108`.

**The legacy cleanup boundary must be listed separately.** The current normal login switch, `clearProvider`, OAuth logout and corrupt recovery do not delete the on-disk legacy `auth_token/refresh_token`; only `useAuthToken.clearToken`'s BigModel-specific logic deletes `auth_token`, still not the old `refresh_token`. The WebView's three-key cleanup is not on-disk legacy cleanup either. When the user asks to "clear all old JWTs", the cleanup policy for these historical compatibility fields should be settled explicitly; correct namespaced switching alone cannot be claimed as legacy fully cleared.

Basis: [oauthCredentialRepo.ts:415](../../packages/services/src/oauth/repo/oauthCredentialRepo.ts#L415), `:432`; [bigmodelProviderAdapter.ts:274](../../packages/services/src/oauth/providers/bigmodelProviderAdapter.ts#L274); [useCredentials.ts:63](../../packages/ui/src/hooks/useCredentials.ts#L63); [codingPlanEmbeddedWebview.ts:257](../../packages/ui/src/settings/model-provider-section/codingPlanEmbeddedWebview.ts#L257).

### Expiry, refresh, 401 and corruption recovery

**Expiry.** The shared `resolveJwtExpiration` only decodes the JWT's `exp` without verifying the signature; by default it treats the token as expired 30 seconds early. Missing `exp`, malformed formats and the like return `unknown`, leaving the decision to the server. Desktop cached restore reads the active provider, user_info and shared JWT; when clearly expired it re-compares generation/provider/profile/JWT inside the mutation queue, clears the current login and derived providers, and returns `reauthentication-required: jwt-expired`. ZAI returns signed-out when the JWT is missing; BigModel currently has no equivalent missing-JWT gate and can still restore authenticated from user_info.

Basis: [oauth.ts:164](../../packages/shared/src/oauth.ts#L164); [oauthService.ts:177](../../packages/services/src/oauth/oauthService.ts#L177), `:253`, `:266`.

**Refresh.** `OAuthService.refreshToken` is only a generic adapter extension entry: it requires the adapter to have a refreshToken, the target to be the current active provider and an existing refresh token, then exchanges and saves. Neither the current ZAI nor BigModel adapter implements this method, so saving a BigModel refresh token does not mean automatic renewal is implemented, nor that the platform business JWT or Spark JWT will be renewed. `ZaiBusinessTokenResolver`'s 5-minute offset only controls the in-process cache of converting the same raw OAuth token to a business token; it is not persisted and is not a background login renewer.

Basis: [oauthService.ts:913](../../packages/services/src/oauth/oauthService.ts#L913); [providerAdapter.ts:31](../../packages/services/src/oauth/providers/providerAdapter.ts#L31); [zaiBusinessTokenResolver.ts:4](../../packages/services/src/providers/zaiBusinessTokenResolver.ts#L4), `:44`, `:99`.

**401.** At the audit baseline, the Node API client recognizes invalidation by whether the outbound `Authorization` exactly equals the **then-current local** `Bearer forgejwttoken`. The 2026-09-08 minimal fix additionally matches the current active platform's userinfo/customerInfo business `access_token` (bare token or Bearer), limited to the current environment's origin/path; payment, API key management and other business paths are not included in the new judgment. On a match, the Host still deduplicates and runs `oauthService.logout()`, clears derived providers and broadcasts `auth:forge-jwt-invalid`. The mechanism does not refresh tokens, does not handle business errors inside HTTP 200, and does not automatically cover WebView or Agent transport. The detailed scope is in the [401 auto-logout spec](../oauth/jwt-401-auto-logout.md); the implementation is at [oauthUnauthorizedRequest.ts](../../packages/services/src/oauth/oauthUnauthorizedRequest.ts).

`restoreSession` is another active network-validation path: it calls the provider userinfo; when the error text matches 401/403/unauthorized/forbidden it logs out, other errors keep throwing.

Basis: [nodeApiClient.ts:134](../../packages/services/src/providers/api/nodeApiClient.ts#L134); [node.ts:1226](../../packages/services/src/node.ts#L1226), `:1872`; [oauthService.ts:518](../../packages/services/src/oauth/oauthService.ts#L518), `:1061`.

**Decryption corruption.** OAuthCredentialRepo catches the stable `CredentialDecryptError` when reading the active provider, tokenSet and user_info: it clears both built-in platforms' and other registered platforms' access/refresh/user_info, the shared JWT and the active provider, then notifies derived model key cleanup; derived cleanup exceptions are only logged as warn. This path does not delete non-OAuth keys like SSH and bots, nor the old `auth_token/refresh_token` or the attribution key. The model-provider OAuth-aware wrapped reads also reuse this Repo behavior.

An attribution key decryption failure only returns null and does not trigger a full account logout. The current cached restore reads `forgejwttoken` directly, bypassing the Repo's unified recovery, so a standalone JWT decryption corruption still throws; see the deviation table.

Basis: [oauthCredentialRepo.ts:159](../../packages/services/src/oauth/repo/oauthCredentialRepo.ts#L159), `:241`, `:292`, `:346`, `:432`; [modelProviderService.ts:136](../../packages/services/src/model-provider/modelProviderService.ts#L136); [oauthService.ts:206](../../packages/services/src/oauth/oauthService.ts#L206).

### Logout, cancel and concurrency boundaries

| Operation                         | Current code behavior                                                                                                      | Meaning for the single-platform constraint                                                                         |
| ---------------------------- | ----------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------ |
| starting a normal login                 | clears pending inside the mutation queue and generates a new state; does not clear the persisted login                                                           | cleanup currently happens at completion commit; the user has not yet decided whether to move it earlier to initiation                                     |
| starting a polling login            | bumps the flow generation and replaces pending; the generation is validated when init returns asynchronously                                                | an old init does not overwrite a new flow; it is not responsible for clearing the old persisted login                                                  |
| deep link / polling completing at the same time | the same pending shares a completionPromise; entry into the mutation queue is serialized; pending validity is re-checked before and after the exchange and before each persist segment         | avoids duplicate completion and late login write-back; the multi-key IO itself is not one OAuth transaction                              |
| successful login                     | clears the opposite platform's namespace and the shared JWT, then saves the current tokenSet/profile/active provider                                         | there is single-platform intent on normal completion; the process still passes through intermediate states of multiple independent IOs                               |
| `logout()`                   | looks up the current active provider, clears the current platform's access/refresh/user_info/JWT, then deletes active; then cancels that platform's pending and clears derived keys | not a full sweep of all leftover platform fields; an orphaned JWT is not deleted when active is missing                            |
| `logout(provider)`           | only clears the login and notifies derived cleanup when the argument equals the active provider; also cancels the matching pending                                         | unlinking a non-current platform must not wrongly delete the current shared JWT; it also does not actively sweep non-current leftover fields                       |
| `logoutAll()`                | clears all platforms of registered adapters, deletes active, cancels pending and clears derived keys                                             | the scope is decided by registered adapters; unlike the Repo corrupt cleanup, which always contains both built-in domains                           |
| `cancelPending()` / timeout  | invalidates the pending or flow generation; a normal cancel does not directly clear the persisted old session                                                    | it must not be read as a logout; canceling during persist enters the current rollback, and cancel semantics should be settled together with the final login commit boundary |

Basis: [oauthService.ts:367](../../packages/services/src/oauth/oauthService.ts#L367), `:374`, `:431`, `:554`, `:630`, `:791`, `:948`, `:980`, `:990`; [oauthCredentialRepo.ts:284](../../packages/services/src/oauth/repo/oauthCredentialRepo.ts#L284), `:424`.

The standard `onProviderLogout` handler also clears the corresponding family's Coding Plan and Start Plan API keys, so the runtime config does not keep derived credentials after the OAuth fields alone are deleted. It does not automatically equate a manually configured plain model API key with an OAuth session key. Basis: [oauthProviderLogout.ts:14](../../packages/services/src/oauth/oauthProviderLogout.ts#L14).

### The independent boundary of same-named fields in the Web browser

The Web `BrowserOAuthCredentialRepo` puts the same-named ZAI fields in **localStorage**, not the on-disk credentials.json; in-progress logins are recorded as `oauth_pending_logins`, also in localStorage, distinguished by nonce. The current browser implementation only supports a ZAI active provider. The browser token exchange saves the backend `data.zai.access_token` directly, without the Desktop `ZaiBusinessTokenResolver` business conversion, so the same-named `oauth:zai:access_token` in the two stores does not have the same source semantics.

The browser cached restore requires active to be zai and JWT/access/user_info all present; any incomplete state or invalid user JSON triggers clearAll; a clearly expired JWT returns reauthentication-required. The browser logout only clears its own localStorage; it is not an OAuth logout of the Desktop credentialService. Remote-control attachment / Host authority and credential forwarding limits are covered in the remote-control chapter.

Basis: [browserOAuthCredentialRepo.ts:11](../../packages/web/src/auth/browserOAuthCredentialRepo.ts#L11), `:58`, `:94`, `:137`; [zaiWebOAuthProvider.ts:102](../../packages/web/src/auth/zaiWebOAuthProvider.ts#L102), `:180`; [webAuthService.ts:128](../../packages/web/src/auth/webAuthService.ts#L128), `:160`.

### Current deviations and follow-up checks

The following includes confirmed implementation problems, current compatibility leftovers and boundaries that need settling; undecided cleanup timing is not listed as an established bug. This chapter made no implementation changes.

| Item                                                        | Evidence / current result                                                                                                                                             | Classification and boundary                                                                                                                                                                              |
| ----------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| the commit point of login-clears-old and cancel semantics to be settled                          | `oauthService.ts:554`, `:791` only replace the flow; `:390` rollback writes back the old two-domain session                                                                                     | **Boundary to settle**. What the user confirmed is the clear-old result and single-platform identity, not immediate cleanup on click; the other platform's JWT must not be designed as a normal coexisting login, and cancel behavior must not change without confirmation                                                 |
| inconsistent rollback session fields after canceling a same-platform re-login                  | `oauthService.ts:391` restores the JWT, `:397` clears the opposite platform again; Repo `:420` deletes the shared JWT                                                                          | **Runtime evidence obtained with in-memory fake credentials**: both ZAI and BigModel restore the old access/user/active but lose the JWT. The existing rollback produces an incomplete session; the concrete fix should match the final login commit/cancel semantics and must not lead to both platforms' JWTs coexisting |
| standalone Spark JWT decryption corruption bypasses unified recovery                         | `oauthService.ts:206`, `:275` call credentialService directly; the Repo's unified cleanup is at `oauthCredentialRepo.ts:432`                                                      | **Runtime evidence obtained with a controlled decrypt error**: cached restore throws `SPARK_CREDENTIAL_DECRYPT_FAILED` directly, active not cleared; the single-field JWT corruption scenario should be brought in                                                     |
| BigModel restores authenticated even with a missing JWT                      | the cached restore missing-JWT check at `oauthService.ts:253` covers only ZAI, `:262` returns success uniformly                                                                             | **The two platforms' restore conditions are currently inconsistent**. The new single-platform complete-session rule needs to explicitly eliminate incomplete states                                                                                                                    |
| old BigModel `auth_token/refresh_token` can remain after a normal platform switch | `oauthCredentialRepo.ts:415` does not delete legacy; `bigmodelProviderAdapter.ts:274` still reads it; `useCredentials.ts:63` only specially deletes `auth_token`                         | **Statically confirmed compatibility leftover, cleanup boundary to be settled**. A normal switch's synthetic success only proves namespaced key cleanup, not full legacy cleanup; when the user asks to clear all old JWTs these two items must be checked separately, without expanding into deleting the whole credentials.json   |
| orphaned OAuth fields and adapter cleanup sets are inconsistent                    | logout only clears active; all-clear takes the adapters list; corrupt cleanup always contains both built-in platforms                                                                                  | **The cleanup set needs settling**. Leftover fields when active is missing or an adapter is disabled/unregistered should be covered independently                                                                                                           |
| generic refresh lacks generation / mutation queue protection            | after the async exchange at `oauthService.ts:936`, `:945` saves against the latest active                                                                                                  | **Extension interface hazard**. The built-in adapters currently have no refresh, so this cannot be described as cross-writing already happening in the current built-in auto-refresh                                                                                             |
| some consumers have cross-type / copy fallbacks                          | repo snapshot `node.ts:1294` falls back to the business accessToken; the Start Plan JWT helper allows a provider.apiKey copy                                                          | **Statically confirmed audit item**. Under the new clear-old semantics, check whether these copies can keep serving the old account's requests; it cannot be asserted outright that the fallbacks are using wrong credentials                                                                        |
| `expiresAt` not persisted, no auto-refresh chain for the business JWT                 | the Repo only saves access/refresh/JWT; the official MCP comment also states the business JWT has no refresh chain                                                                                      | **Capability boundary**. Currently relies on re-login or server-side rejection; whether to add refresh is a later design choice                                                                                                                |
| historical document misstates the ZAI token semantics                                 | [oauth-multi-provider-implementation.md:99](../../docs/oauth/oauth-multi-provider-implementation.md#L99), `:105` write it as `data.token`; `:173` describes conversion at consumption time | **Documentation fact drift**. The current Desktop converts at login and saves the business token, with the Spark JWT saved separately                                                                                                       |

The prior runtime evidence in this round used only in-memory fixtures and functions loaded from current source, without reading real tokens; this chapter does not rerun them. A formal fix still needs tests/specs first per repo requirements, covering login-clears-old, cancel/failure, two-platform switching, standalone JWT corruption, derived key cleanup and the desktop / web remote-control boundaries.

## CLI and MCP usage of credentials.json

This section follows the 2026-09-08 current source and states only code facts plus this round's completed synthetic runtime verification. All examples are structural illustrations without real tokens. The product rule adopts the user's instruction this round: "only one platform may be logged in, and login must delete all old JWTs"; that rule targets the Spark App's ZAI/BigModel login session and cannot be automatically extended to deleting unrelated third-party MCP OAuth, SSH, Bot or standalone model API keys.

Storage paths, encryption and the file lock are covered above; the following focuses on CLI and MCP business behavior.

### Complete list of CLI app login fields

The field constants and CLI write entries are at [shared-credentials.ts:11](../../apps/spark-cli/packages/adapters/src/auth/shared-credentials.ts#L11), [shared-credentials.ts:215](../../apps/spark-cli/packages/adapters/src/auth/shared-credentials.ts#L215). The table below describes the **decrypted values**.

| Full key                  | Value structure/semantics                                                                                                      | Current CLI behavior                          | Status                                          |
| ------------------------- | ---------------------------------------------------------------------------------------------------------------- | -------------------------------------- | --------------------------------------------- |
| `oauth:active_provider`   | provider string; a CLI ZAI login writes `zai`. It is an identity selection marker, not a token                                                | overwritten on login; logout deletes it only when the value is `zai` | current main path                                    |
| `oauth:zai:access_token`  | the desktop requires the MaaS business JWT returned by `/api/auth/z/login`; the CLI currently actually stores the raw OAuth token `ready.data.zai.access_token` | overwritten on ZAI login; deleted on logout              | current main path, with a semantic split                      |
| `forgejwttoken`           | the backend ready response `data.token`, the Spark app identity JWT; ZAI/BigModel share this same key                                      | overwritten on ZAI login; logout deletes it unconditionally        | current main path                                    |
| `oauth:zai:user_info`     | `JSON.stringify(user)`; the CLI user is `{user_id: string, avatar?: string, email?: string, name?: string}`          | overwritten on ZAI login; deleted on logout              | current main path, not a token                          |
| `oauth:zai:refresh_token` | a refresh token string that history/other writers may leave                                                                   | neither produced nor cleared by a CLI login; deleted on logout    | CLI only cleans up the compatibility field; not an output of a current CLI new login |

The CLI OAuth ready response's source type contains only `status`, `token`, `user`, `zai.access_token`, with no refresh token and no persisted expiry field: [cli-oauth.ts:32](../../apps/spark-cli/packages/adapters/src/auth/cli-oauth.ts#L32). The CLI login storage method also has no `expiresAt` parameter, so app JWT auto-refresh management cannot be inferred from that method.

The following three BigModel keys are defined by the desktop OAuth repo; neither the current CLI ZAI login nor logout touches them. They are old-session state that must be considered together when checking "single-platform login", not the persisted output of the current CLI BigModel Coding Plan setup:

| Full key                       | Decrypted value                     | Code basis                                                                                       |
| ------------------------------ | ------------------------------ | ---------------------------------------------------------------------------------------------- |
| `oauth:bigmodel:access_token`  | BigModel business access token/JWT | [oauthCredentialRepo.ts:24](../../packages/services/src/oauth/repo/oauthCredentialRepo.ts#L24) |
| `oauth:bigmodel:refresh_token` | optional refresh token string      | [oauthCredentialRepo.ts:28](../../packages/services/src/oauth/repo/oauthCredentialRepo.ts#L28) |
| `oauth:bigmodel:user_info`     | user profile JSON string           | [oauthCredentialRepo.ts:32](../../packages/services/src/oauth/repo/oauthCredentialRepo.ts#L32) |

### CLI login, logout and model key lifecycle

#### ZAI CLI login

The actual sequence of [loginForgeCli](../../apps/spark-cli/packages/bootstrap/src/auth-login.ts#L130):

```text
generate a temporary poll_token
  |
  +--> POST /oauth/cli/init (Bearer poll_token)
  +--> show/open authorize_url
  +--> GET /oauth/cli/poll/:flow_id (Bearer the same poll_token)
          |
          +--> pending: keep waiting
          +--> failed/timeout/cancel: ends; this method has not written shared credentials yet
          +--> ready
                |
                +--> save active=zai + raw ZAI OAuth access + Spark JWT + user
                |      old BigModel namespace and old ZAI refresh are not cleared currently
                |
                +--> POST api.z.ai/api/auth/z/login (exchange the raw OAuth access for a MaaS JWT)
                +--> use the MaaS JWT to query orgs/projects, find or create forge-api-key, copy secret
                +--> the final model API Key is written to ~/.spark/cli/config.json
```

- The init/poll `poll_token` only serves as the request credential of the current device's authorization flow and is not written to `credentials.json`: [cli-oauth.ts:88](../../apps/spark-cli/packages/adapters/src/auth/cli-oauth.ts#L88), [cli-oauth.ts:106](../../apps/spark-cli/packages/adapters/src/auth/cli-oauth.ts#L106).
- The shared credentials are persisted before the business token exchange and config update: [auth-login.ts:165](../../apps/spark-cli/packages/bootstrap/src/auth-login.ts#L165).
- The MaaS business token is used inside the resolver, which currently returns only the final model API Key, not to the shared store: [coding-plan-api-key.ts:96](../../apps/spark-cli/packages/adapters/src/auth/coding-plan-api-key.ts#L96), [coding-plan-api-key.ts:111](../../apps/spark-cli/packages/adapters/src/auth/coding-plan-api-key.ts#L111).
- The model API Key is written to config by the config adapter, not the credential store: [file-config.adapter.ts:331](../../apps/spark-cli/packages/adapters/src/config/file-config.adapter.ts#L331).

#### CLI BigModel Coding Plan setup / manual API Key setup

`loginBigmodelCodingPlan()` is the "obtain a model API Key and configure the CLI" flow: a localhost callback receives the auth code, exchanges it for a BigModel access token, obtains the API Key, writes config and closes the callback server. This method **has no shared credential store and writes neither `oauth:bigmodel:*` nor `forgejwttoken`**, so it cannot be treated as another entry to the desktop BigModel app login. [auth-login.ts:212](../../apps/spark-cli/packages/bootstrap/src/auth-login.ts#L212), [auth-login.ts:254](../../apps/spark-cli/packages/bootstrap/src/auth-login.ts#L254).

Manual API Key setup likewise only validates non-emptiness and writes the provider config, without writing app OAuth state: [auth-login.ts:279](../../apps/spark-cli/packages/bootstrap/src/auth-login.ts#L279).

#### CLI logout

`logoutForgeCli()` only calls `clearZaiLoginCredentials()`. The latter deletes the ZAI access/refresh/user and the shared `forgejwttoken` in a single file-lock transaction, but the active marker is deleted only when it equals `zai`; the BigModel namespace is fully preserved. [auth-login.ts:298](../../apps/spark-cli/packages/bootstrap/src/auth-login.ts#L298), [shared-credentials.ts:70](../../apps/spark-cli/packages/adapters/src/auth/shared-credentials.ts#L70).

This CLI logout path does not delete the model API Key in `~/.spark/cli/config.json`, nor does it walk or delete `mcp:oauth:*`. App account logout, CLI model-call credentials and third-party MCP authorization are three different lifecycles in the current code.

### MCP OAuth namespace and isolation scope

Only MCP authorization-code OAuth uses this shared store. The current runtime entry `createOAuthClientProvider()` returns `createMcpOAuthTokenProvider()` for HTTP/SSE authorization-code; stdio and official auth do not go through this provider; client-credentials mode directly creates the SDK `ClientCredentialsProvider` without injecting this store. [mcp/index.ts:1527](../../apps/spark-cli/packages/adapters/src/mcp/index.ts#L1527).

The namespace function is at [oauth.ts:558](../../apps/spark-cli/packages/adapters/src/mcp/oauth.ts#L558):

```text
serverName
serverUrl (full original string)
config.clientId or ""
config.scope or ""
config.redirectPath or ""
        |
        +-- joined with "\n"
        +-- SHA-256, first 24 hex chars
        +-- P = "mcp:oauth:" + hash
```

The actual isolation scope:

- Within the same credential file, all CLI/Host/sessions with the same `serverName + serverUrl + clientId + scope + redirectPath` share the OAuth pair, refresh lock and authorization lease.
- `workspacePath`, `workspaceIdentity`, the current Spark provider/account, the OAuth issuer, `clientSecret` and `clientName` do not participate in this hash.
- Changing the server name/URL/scope/client ID/redirect path switches the namespace, and the old namespace is not automatically deleted because the key changed.
- `issuer` is additionally stored in canonical and participates in discovery cache consistency checks, **not in the credential namespace**.
- So the current isolation is "shared file + MCP config authorization semantics", not "workspace + app login account". Whether to add the latter is a product/architecture decision and cannot be declared a bug merely because workspace is absent.

### All MCP OAuth persisted fields

`P` below means the previous section's `mcp:oauth:<hash>`. All JSON is `JSON.stringify`ed first, then written as one encrypted string into the outer dictionary.

| Full key template                  | Decrypted structure and purpose                                                                                                               | Current status/write source                                   |
| ------------------------------ | ------------------------------------------------------------------------------------------------------------------------------ | --------------------------------------------------- |
| `P:authorization_credentials`  | the canonical whole credential pair, see the next structure table                                                                                             | the current main record; published on interactive authorization/refresh success                   |
| `P:client_information`         | SDK `OAuthClientInformationMixed` JSON; has at least `client_id`, may contain `client_secret` and registration-returned fields                              | a legacy-reader mirror still maintained, not garbage that can simply be deleted  |
| `P:tokens`                     | SDK `OAuthTokens` JSON; contains `access_token`, `token_type`, may have `refresh_token`, `expires_in`, scope and other SDK/server fields           | a legacy-reader mirror still maintained                          |
| `P:discovery_state`            | bare SDK `OAuthDiscoveryState` JSON; the current code reads `authorizationServerUrl`, `authorizationServerMetadata`, `resourceMetadata`, etc. | the current metadata cache, not a business token                    |
| `P:discovery_state_fetched_at` | `String(Date.now())`, a decimal string of the millisecond epoch                                                                                | the current discovery cache timestamp                           |
| `P:pending_authorization`      | `{attempt_id, authorization_url, baseline_generation?, expires_at, state}` JSON                                                | the current authorization transaction's shared state, not a long-term refresh/access token |
| `P:code_verifier:<state>`      | the raw PKCE verifier string                                                                                                       | the old provider's persisted form; the current Phase 2 keeps it memory-only     |

The first three keys' constants, types and atomic publish are at [oauth-credentials.ts:6](../../apps/spark-cli/packages/adapters/src/mcp/oauth-credentials.ts#L6), [oauth-credentials.ts:143](../../apps/spark-cli/packages/adapters/src/mcp/oauth-credentials.ts#L143). The latter four kinds are at [oauth-shared.ts:5](../../apps/spark-cli/packages/adapters/src/mcp/oauth-shared.ts#L5), [oauth-lease.ts:82](../../apps/spark-cli/packages/adapters/src/mcp/oauth-lease.ts#L82), [oauth.ts:535](../../apps/spark-cli/packages/adapters/src/mcp/oauth.ts#L535).

The full local wrapper structure of `authorization_credentials`:

| Field                 | Meaning                                                                                                        |
| -------------------- | ----------------------------------------------------------------------------------------------------------- |
| `version`            | readers support 1 and 2; the current writer is 2                                                                          |
| `client_information` | the client information object from the same authorization as the token                                                                       |
| `tokens`             | the token object from the same authorization as the client                                                                           |
| `published_by`       | the authorization publisher/transaction identifier; refresh writes `refresh:<P>`                                                               |
| `generation?`        | 16 random bytes hex newly generated per publication; not a token. When missing on an old record, a generation can be derived from the canonical raw hash |
| `obtained_at?`       | the millisecond epoch when the token was obtained                                                                                     |
| `expires_at?`        | `obtained_at + expires_in * 1000`; absent when the server returns no usable `expires_in`                                     |
| `issuer?`            | the authorization server issuer/URL, used for discovery metadata consistency, does not change the key                                                     |

Types and read rules are at [oauth-credentials.ts:19](../../apps/spark-cli/packages/adapters/src/mcp/oauth-credentials.ts#L19), [oauth-credentials.ts:62](../../apps/spark-cli/packages/adapters/src/mcp/oauth-credentials.ts#L62). Fully storing the SDK objects does not mean a separate local schema is defined for every SDK extension field; the current canonical shape checker mainly checks the version, `published_by`, client ID, access token and token type.

### MCP OAuth authorization, refresh, invalidation and historical compatibility

#### The current main path is two-phase

```text
Phase 1: pure AuthProvider (runtime requests)
  token()
    +-- read canonical + mirrors, derive a pair
    +-- not near expiry: deliver the access token
    +-- near expiry with refresh: enter the independent refresh lock
    +-- no token: request without a token, classify on 401
  onUnauthorized()
    +-- has refresh: refresh inside the lock
    +-- no refresh: require interactive authorization

Phase 2: interactive authorization transaction
  acquire the authz lease isolated by P
    +-- follower: observe the shared pending/generation
    +-- leader: fresh localhost listener -> discovery -> fresh DCR/static client
                     -> pending URL/state -> wait for callback -> code exchange
                     -> atomically write canonical + two mirrors
                     -> close the listener, delete pending by attempt, release the lease
```

Phase 1 is at [oauth-provider.ts:47](../../apps/spark-cli/packages/adapters/src/mcp/oauth-provider.ts#L47). The near-expiry margin is 30 seconds; a missing `expires_at` also counts as near expiry, but without a refresh token the existing access token is used while waiting for the resource server to finally return 401: [oauth-credentials.ts:179](../../apps/spark-cli/packages/adapters/src/mcp/oauth-credentials.ts#L179).

Phase 2 waits up to 5 minutes for the authorization transaction by default, and leader/follower use the authz lease; the pending TTL only decides display/readability and does not carry lock ownership. The DCR-registered client and PKCE verifier are kept in the current transaction's memory, and the whole client/token pair is published only when the token is obtained; the callback wait can time out or be canceled, and the lease is released after the code exchange stage settles, avoiding the token being written back while an old transaction releases the lock early. [oauth-interactive.ts:37](../../apps/spark-cli/packages/adapters/src/mcp/oauth-interactive.ts#L37), [oauth-interactive.ts:77](../../apps/spark-cli/packages/adapters/src/mcp/oauth-interactive.ts#L77), [oauth-interactive.ts:168](../../apps/spark-cli/packages/adapters/src/mcp/oauth-interactive.ts#L168), [oauth-interactive.ts:246](../../apps/spark-cli/packages/adapters/src/mcp/oauth-interactive.ts#L246).

#### Refresh and token deletion

Refresh uses a lock path independent of the credentials file, with a 45-second wait budget. It observes the generation first, then re-reads after taking the lock: if another process has already rotated, the result is reused, avoiding multiple processes consuming the same rotation refresh token at once. On success it regenerates the generation and atomically updates canonical and both mirrors in one `saveMany`. [oauth-refresh.ts:70](../../apps/spark-cli/packages/adapters/src/mcp/oauth-refresh.ts#L70), [oauth-refresh.ts:127](../../apps/spark-cli/packages/adapters/src/mcp/oauth-refresh.ts#L127).

| Trigger                                                                        | Current handling                                                                                       |
| ------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------- |
| `invalid_grant` with a canonical raw snapshot                                         | uses the canonical raw as the CAS guard, deletes canonical and the tokens mirror, keeps the client mirror; goes interactive |
| `invalid_client` / `unauthorized_client` for a dynamic client, with a canonical raw snapshot | under the same canonical CAS guard, deletes canonical, the tokens mirror and the client mirror; goes interactive          |
| `invalid_client` / `unauthorized_client` for a static client                         | reported as a configuration error, avoiding endless re-authorization with the same invalid client                                         |
| network/5xx/discovery transient errors                                                     | not treated as a definitely invalid grant; proactive may keep the current token, reactive throws a transient refresh error                       |
| legacy-only pair without canonical `raw`                                          | the canonical deletion helpers above do not run; error classification still routes to interactive authorization/configuration error                           |

Code: [oauth-refresh.ts:173](../../apps/spark-cli/packages/adapters/src/mcp/oauth-refresh.ts#L173), [oauth-refresh.ts:190](../../apps/spark-cli/packages/adapters/src/mcp/oauth-refresh.ts#L190), [oauth-credentials.ts:207](../../apps/spark-cli/packages/adapters/src/mcp/oauth-credentials.ts#L207). Here `tokens` invalidation deletes the stored record; it does not send a revoke request to the OAuth server.

#### metadata, pending and lock files

- The discovery metadata TTL is 24 hours; when there is no valid cache, it is expired or the issuer mismatches, it returns undefined and triggers re-discovery; an expired read itself does not delete the key, and the next save overwrites state + timestamp. [oauth-shared.ts:43](../../apps/spark-cli/packages/adapters/src/mcp/oauth-shared.ts#L43).
- pending is written when the leader provides the authorization URL; at the end it is only compare-and-deleted by its owning attempt. An expired read is only treated as absent, not physical cleanup; a process crash can leave expired pending, and a later authorization overwrites/cleans it. [oauth-lease.ts:108](../../apps/spark-cli/packages/adapters/src/mcp/oauth-lease.ts#L108), [oauth-lease.ts:148](../../apps/spark-cli/packages/adapters/src/mcp/oauth-lease.ts#L148).
- The authz/refresh locks sit in the same directory as credentials, deriving `<sanitized-P>.authz` / `<sanitized-P>.refresh` as lock resource paths from the prefix with colons and similar characters removed; the underlying lock directory then appends `.lock`. These locks are process mutual-exclusion metadata, not `credentials.json` fields or business tokens. [oauth-lease.ts:33](../../apps/spark-cli/packages/adapters/src/mcp/oauth-lease.ts#L33), [oauth-refresh.ts:285](../../apps/spark-cli/packages/adapters/src/mcp/oauth-refresh.ts#L285).
- This round found no business entry in the current CLI/MCP adapter, bootstrap and service MCP/plugin code that walks and deletes a whole `mcp:oauth:<hash>` namespace. It cannot be claimed that disconnecting, disabling or removing an MCP necessarily clears all authorization material; what is currently clearly visible is successful overwrite, definitive-invalidation CAS and pending/verifier cleanup.

#### mirrors are not abandoned credentials; the old provider is not the current main path

`loadCredentialPair()` reads canonical and both mirrors in one pass and stays compatible with old readers/writers by version and content. A v1 without mirrors is a normal state; a v2 deleted tokens mirror means the old writer has been invalidated and the token must not be resurrected from canonical; when the client is unchanged but the legacy tokens changed, an old process's refresh can be accepted; when both client and token changed and cannot be proven to be the same transaction, it does not guess and splice. [oauth-credentials.ts:239](../../apps/spark-cli/packages/adapters/src/mcp/oauth-credentials.ts#L239), [oauth-credentials.ts:289](../../apps/spark-cli/packages/adapters/src/mcp/oauth-credentials.ts#L289).

`oauth.ts` still contains the complete old `ForgeMcpAuthorizationCodeProvider` and `createMcpAuthorizationCodeOAuthSession()`, but in the current repo call search only `mcp-oauth.e2e.test.ts` uses this session factory; the production creation point has switched to the pure token provider. That old provider still writes the PKCE verifier to `P:code_verifier:<state>` and tries to clean it on close, and still has per-key CAS compatibility code. Do not describe the current production Phase 2 as persisting the verifier based on this, and do not treat the old provider's per-key CAS risk as a proven production main-path bug. [oauth.ts:67](../../apps/spark-cli/packages/adapters/src/mcp/oauth.ts#L67), [oauth.ts:289](../../apps/spark-cli/packages/adapters/src/mcp/oauth.ts#L289), [oauth.ts:361](../../apps/spark-cli/packages/adapters/src/mcp/oauth.ts#L361), [mcp/index.ts:1537](../../apps/spark-cli/packages/adapters/src/mcp/index.ts#L1537).

### Tokens read by official MCP and actual request carriers

Official MCP does not add a separate `official-mcp:*` credential key and does not use third-party MCP's canonical OAuth pair. The source is the Host service resolving shared credentials by the current app login and model plan selection:

```text
Host setting's provider family / selected connection
  + oauth:active_provider
  + sparkjwttoken
  + oauth:<current family>:access_token (MaaS JWT)
        |
        +-- reads the identity snapshot before and after, checking selection, active provider and both tokens match
        +-- builds the identity headers
        +-- official auth port, replies to the CLI over the existing protocol
              +-- HTTP official MCP: request headers
              +-- stdio official MCP: params._meta["com.forge/official-mcp-auth"]
```

The Host requires `oauth:active_provider` to match the current setting family and a Spark JWT to exist; it cannot fall back across families to find another MaaS token; the full plan path also compares the MaaS JWT before and after. Without a plan there is an identity-only branch that can carry just the Spark JWT and let the server decide entitlements; with a plan provider but a missing MaaS JWT it returns unavailable. [officialMcpCredentials.ts:216](../../packages/services/src/official-mcp/officialMcpCredentials.ts#L216), [officialMcpCredentials.ts:283](../../packages/services/src/official-mcp/officialMcpCredentials.ts#L283), [officialMcpCredentials.ts:330](../../packages/services/src/official-mcp/officialMcpCredentials.ts#L330).

| Header                     | Source                                                | When sent                                                       |
| -------------------------- | --------------------------------------------------- | -------------------------------------------------------------- |
| `Authorization`            | `Bearer <forgejwttoken>`                            | sent after the app identity resolves successfully                                         |
| `X-Bigmodel-Authorization` | `Bearer <oauth:<family>:access_token>`, the MaaS JWT | when the full Coding Plan identity is available; ZAI also uses this historically named header |
| `Bigmodel-Target-Type`     | `PERSONAL` / `TEAM`                                 | when wire scope exists                                              |
| `Bigmodel-Organization`    | the selected Team connection's organization ID                    | when scope is TEAM and the organization/project pair can be determined                             |
| `Bigmodel-Project`         | the selected Team connection's project ID                         | same as above                                                           |

Constants and construction: [official-mcp-auth.ts:22](../../packages/shared/src/official-mcp-auth.ts#L22), [officialMcpCredentials.ts:382](../../packages/services/src/official-mcp/officialMcpCredentials.ts#L382). `X-Coding-Plan-Api-Key` is an old server compatibility channel; the current client no longer sends it, and plugins are still forbidden to inject it via static headers: [official-mcp-auth.ts:41](../../packages/shared/src/official-mcp-auth.ts#L41).

The HTTP adapter goes through the auth port again on every request; when the endpoint/origin is untrusted it resolves no credentials and sends no network request. **Identity resolution failure and an untrusted origin are different branches**: the current HTTP implementation sends an anonymous request for the former, letting the server authoritatively decide, and does not use old tokens; an identified request meeting 401 re-fetches the identity and retries at most once, which is not an OAuth refresh token exchange and does not delete credentials. 403 and redirects are classified as failures separately. [official-auth.ts:115](../../apps/spark-cli/packages/adapters/src/mcp/official-auth.ts#L115), [official-auth.ts:155](../../apps/spark-cli/packages/adapters/src/mcp/official-auth.ts#L155), [official-auth.ts:296](../../apps/spark-cli/packages/adapters/src/mcp/official-auth.ts#L296).

A stdio official MCP injects the same-named namespace into every outbound protocol message through `requestMetaProvider`; ordinary third-party stdio MCPs get no injection. When the auth port is missing it explicitly returns `{ok:false, reason:"official_auth_unavailable"}` and does not look for a fallback identity through env or the credentials file. [mcp/index.ts:568](../../apps/spark-cli/packages/adapters/src/mcp/index.ts#L568), [mcp/index.ts:599](../../apps/spark-cli/packages/adapters/src/mcp/index.ts#L599), [mcp/index.ts:1428](../../apps/spark-cli/packages/adapters/src/mcp/index.ts#L1428).

A standalone CLI does not automatically build official MCP identity headers just because a local credentials file exists; the protocol auth port needs the Host context and workspace to request the service resolver. [official-mcp-auth-port.ts:48](../../apps/spark-cli/packages/bootstrap/src/forge-protocol/official-mcp-auth-port.ts#L48).

### Which related secrets are not written to credentials.json through this path

| Secret/field                                                           | Where it is currently saved or passed                                                                                            | Basis and boundary                                                                                                                                                                                                                                                                                                   |
| ------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| the CLI's final model API Key                                                | the provider config in `~/.spark/cli/config.json`                                                                   | [file-config.adapter.ts:331](../../apps/spark-cli/packages/adapters/src/config/file-config.adapter.ts#L331); desktop provider storage is covered in the master document, and CLI rules are not generalized to the desktop                                                                                                                                           |
| model env-var API Key                                                | read at runtime from the provider's `apiKeyEnv` or the default env name                                                                 | [registry.ts:493](../../apps/spark-cli/packages/adapters/src/model/registry.ts#L493); an explicit provider `apiKey` wins, with no shared credential fallback                                                                                                                                                              |
| app-server model `session-secret`                                    | the `catalog.secrets` in-memory Map isolated by `workspace.workspaceKey`, with keys like `model-provider:<providerId>:api-key` | [workspace-model-catalog.ts:1275](../../apps/spark-cli/packages/bootstrap/src/forge-protocol/workspace-model-catalog.ts#L1275), [workspace-model-catalog.ts:1446](../../apps/spark-cli/packages/bootstrap/src/forge-protocol/workspace-model-catalog.ts#L1446); this credential-key-looking name is not a key in this file |
| app-server model `env` secret reference                              | keeps the env reference, read from the passed-in env at resolution time                                                                          | [workspace-model-catalog.ts:1523](../../apps/spark-cli/packages/bootstrap/src/forge-protocol/workspace-model-catalog.ts#L1523)                                                                                                                                                                               |
| ZAI CLI `poll_token`, flow/state                                    | the current login method's memory and the init/poll requests                                                                             | [cli-oauth.ts:88](../../apps/spark-cli/packages/adapters/src/auth/cli-oauth.ts#L88); not a long-term access/refresh token                                                                                                                                                                                           |
| the CLI BigModel setup's intermediate access token                                | an in-memory variable after the callback exchange, used to obtain the final model API Key                                                                | [auth-login.ts:254](../../apps/spark-cli/packages/bootstrap/src/auth-login.ts#L254)                                                                                                                                                                                                                          |
| the current MCP Phase 2's PKCE verifier and the DCR client that has not yet exchanged a token | the current interactive authorization provider's memory                                                                                    | [oauth-interactive.ts:246](../../apps/spark-cli/packages/adapters/src/mcp/oauth-interactive.ts#L246), [oauth-interactive.ts:409](../../apps/spark-cli/packages/adapters/src/mcp/oauth-interactive.ts#L409); on success the client enters canonical/mirror                                                              |
| MCP client-credentials config `clientId/clientSecret`                 | the MCP config object is passed to the SDK `ClientCredentialsProvider`                                                              | [mcp/index.ts:1547](../../apps/spark-cli/packages/adapters/src/mcp/index.ts#L1547); this branch does not inject the shared store, so it cannot be claimed to write `P:tokens`                                                                                                                                                                       |
| MCP static headers / stdio env                                        | passed directly through the MCP config / process startup environment                                                                                 | [mcp/index.ts:1423](../../apps/spark-cli/packages/adapters/src/mcp/index.ts#L1423); not credentials auto-expanded from the shared store                                                                                                                                                                                       |
| `SPARK_CREDENTIAL_SECRET`                                           | local encryption key material in the environment                                                                                 | [credential-cipher.ts:87](../../apps/spark-cli/packages/adapters/src/auth/credential-cipher.ts#L87); not a business JWT                                                                                                                                                                                            |

Model registry replacement clears old `model-provider:*` in-memory secrets, and removing a provider deletes the corresponding secret: [workspace-model-catalog.ts:245](../../apps/spark-cli/packages/bootstrap/src/forge-protocol/workspace-model-catalog.ts#L245), [workspace-model-catalog.ts:370](../../apps/spark-cli/packages/bootstrap/src/forge-protocol/workspace-model-catalog.ts#L370). This is not the same as modifying the credentials file.

### The three CLI problems verified this round

#### CLI-1: the token-type split of the same ZAI access key

The CLI writes the ready raw OAuth access token into `oauth:zai:access_token`; the desktop has made clear this key must hold the MaaS JWT returned by `/api/auth/z/login`, and normalizes it in its own polling adapter. The CLI does obtain the MaaS JWT later but only uses it inside the API Key resolver. The impact is that a CLI login can overwrite the MaaS token that desktop/official MCP/business usage consumers depend on. [auth-login.ts:166](../../apps/spark-cli/packages/bootstrap/src/auth-login.ts#L166), [zaiProviderAdapter.ts:307](../../packages/services/src/oauth/providers/zaiProviderAdapter.ts#L307).

This round's synthetic harness executed the real CLI login, OAuth adapter, API Key resolver, encrypted storage and lock with synthetic HTTP responses injected, and the final config writer as a stub that only records parameters; result: business requests use the MaaS JWT=true, the shared store holds the raw OAuth token=true, the shared store holds the MaaS JWT=false, final model API Key configured successfully=true. No real network login was performed.

The existing [auth-login.test.ts:95](../../apps/spark-cli/packages/bootstrap/tests/auth-login.test.ts#L95) already provides different OAuth token and business JWT responses, but [auth-login.test.ts:176](../../apps/spark-cli/packages/bootstrap/tests/auth-login.test.ts#L176) wrongly asserts the raw OAuth token lands in the shared key. A later fix should first update that regression test and the contract coverage of cross-desktop consumers.

#### CLI-2: a successful login does not wholly replace the old platform session

`saveZaiLoginCredentials()` only overwrites four keys; it clears neither the BigModel access/refresh/user nor the old ZAI refresh. Under the user's contract of "only one platform may be logged in, old JWTs cleared", this is a direct inconsistency after a successful publish; swapping only the active marker to zai cannot be counted as cleanup complete. [shared-credentials.ts:215](../../apps/spark-cli/packages/adapters/src/auth/shared-credentials.ts#L215).

#### CLI-3: CLI logout from a current BigModel session clears only half

`clearZaiLoginCredentials()` unconditionally deletes the shared Spark JWT while keeping active=bigmodel and the whole BigModel namespace. The problem is that **the global single session is not fully exited**; under the user's latest rule, the fix suggestion must not be written as "keep the other platform's login". [shared-credentials.ts:70](../../apps/spark-cli/packages/adapters/src/auth/shared-credentials.ts#L70).

CLI-2/3 were executed with two independent temp files, the real shared storage source and the real encryption/lock. Only the active provider and key existence are output:

| key / marker                   | after BigModel -> CLI ZAI login publish | after BigModel -> CLI logout |
| ------------------------------ | ------------------------------ | ------------------------- |
| `oauth:active_provider`        | `zai`                          | `bigmodel` remains           |
| `forgejwttoken`                | present (new value overwrites the same-named record)       | absent                    |
| `oauth:bigmodel:access_token`  | present, old session remains               | present, old session remains          |
| `oauth:bigmodel:refresh_token` | present, old session remains               | present, old session remains          |
| `oauth:bigmodel:user_info`     | present, old session remains               | present, old session remains          |
| `oauth:zai:access_token`       | present                           | absent                    |
| `oauth:zai:refresh_token`      | present, old value remains                 | absent                    |
| `oauth:zai:user_info`          | present                           | absent                    |

**Confirmed problems are separate from pending timing:** that a successful publish must guarantee a consistent single-platform credential set, and that logout must fully clear the current app session, can already be confirmed by the rules and the run results. "Exit the old session as soon as login is clicked", "whether a user cancel keeps the exit", and "whether a failed API Key/config update rolls back the app login" are cleanup timing and transaction boundaries that cannot be derived from the single-platform rule alone. This round does not decide those behaviors on its own, and does not include third-party MCP OAuth or standalone model keys in the app login JWT cleanup set.

## Bot, remote connection and Relay credentials

Values in the tables all mean decrypted business values. ICredentialService is a generic dictionary; this section lists the key families defined by current producers, not a whitelist limiting historical file contents.

### Bot credentials: same key, content interpreted per provider

| Key rule                                                   | Decrypted content                                 | Source                                                             | Main consumers                                                              |
| -------------------------------------------------------- | -------------------------------------------- | ---------------------------------------------------------------- | ----------------------------------------------------------------------- |
| `bot:<botId>:credential`, provider=`telegram`            | Telegram Bot token                           | the token the user submits in the Bot credential input; usually from BotFather            | Telegram `getMe`, menu sync, message sending, long polling                            |
| `bot:<botId>:credential`, provider=`feishu` / `lark`     | the Feishu/Lark app secret, not an access token | hand-entered, or the `client_secret` from the QR-code registration result                           | app secret exchanged for `tenant_access_token`, Feishu WebSocket and app APIs          |
| `bot:<botId>:credential`, provider=`weixin`              | Weixin iLink Bot token                       | the QR-code login response `bot_token`, with `token` as a compatibility field; the generic service also accepts hand-entered values | the `Authorization: Bearer ...` of iLink requests and polling                         |
| `bot:<botId>:webhook-secret`, provider=`webhook`         | custom webhook shared secret                 | provided by the caller of `saveBot({ webhookSecretValue })`                   | inbound callback comparison; outbound uses a custom header name, default `x-forge-bot-secret` |
| `bot:<botId>:webhook-secret`, provider=`feishu` / `lark` | event callback verification token                  | provided by the caller of `saveBot({ webhookSecretValue })`                   | compared against the payload top-level `token` or `header.token`                          |

Keys are generated by [config.ts:70](../../packages/services/src/bots/config.ts#L70), `:74`. The `botId` is trimmed in `saveBot`; keys have no workspace or user OAuth provider dimension; each Bot is isolated by its ID. `BotConfig` saves `credentialRef` / `webhookSecretRef`, and the real values are stored separately in the credential repo. The current service accepts any existing ref, and reads/deletes follow the ref itself, so a record cannot be judged useless just from a non-standard key name ([bots.ts:96](../../packages/shared/src/bots.ts#L96), [botsService.ts:6127](../../packages/services/src/bots/botsService.ts#L6127), `:6221`).

Source and usage code evidence:

- Generic UI save: [BotsDialog.tsx:347](../../packages/ui/src/BotsDialog.tsx#L347); hand-entered submit: `:816`. After QR completion the same save entry is shared, Feishu `appSecret` at `:438` / `:445`, Weixin `botToken` at `:564` / `:572`.
- Feishu registration returns `pollResponse.client_secret` as `appSecret`: [feishuAppRegistration.ts:164](../../packages/services/src/bots/providers/feishuAppRegistration.ts#L164). Weixin reads `bot_token` / `token` from the response: [weixinRegistration.ts:167](../../packages/services/src/bots/providers/weixinRegistration.ts#L167).
- Telegram reads the ref and puts it into `https://api.telegram.org/bot${token}/getMe`: [telegramProvider.ts:323](../../packages/services/src/bots/providers/telegramProvider.ts#L323), `:327`.
- The Feishu app secret exchanges for a tenant access token: [feishuProvider.ts:1093](../../packages/services/src/bots/providers/feishuProvider.ts#L1093). The exchanged token lives in the module-internal `accessTokenCache`, not a new `credentials.json` key (`:1105`, `:1130`).
- Weixin read and Authorization header: [weixinProvider.ts:97](../../packages/services/src/bots/providers/weixinProvider.ts#L97), `:105`.
- Webhook/Feishu callback validation: [botsService.ts:3273](../../packages/services/src/bots/botsService.ts#L3273), `:3284`. Webhook outbound header: [webhookProvider.ts:211](../../packages/services/src/bots/providers/webhookProvider.ts#L211).
- The current `BotsDialog`'s `saveBot` wrapper only passes `credentialValue` ([BotsDialog.tsx:347](../../packages/ui/src/BotsDialog.tsx#L347)); `webhookSecretValue` is a service API capability and should not be written as something every current Bot UI offers for editing.

```text
user hand-entry / secret returned by QR-code registration
            |
            v
BotsDialog -> IBotsService.saveBot
            |
            +-> credentialValue / webhookSecretValue non-empty -> trim
            |      -> credentialService.save(fixed bot key, secret)
            |      -> BotConfig saves only the ref
            |
            +-> resolveName -> normalize -> validate -> repo.writeConfig
                   -> refresh the provider runtime

provider runtime / provider adapter
    -> call credentialService.load by BotConfig.ref
    -> the decrypted value is used for third-party auth
```

Updates and reclamation:

1. `saveBot` overwrites the same bot key with a non-empty new value; without a non-empty new value nothing is written and the caller-passed BotConfig/ref is kept. The order of writing the secret, resolving the name, validating and writing the config is at [botsService.ts:6127](../../packages/services/src/bots/botsService.ts#L6127), `:6140`, `:6171`, `:6174`.
2. After saving, the Telegram, Weixin and Feishu runtimes are refreshed; the runtime fingerprint incorporates the actual credential behind the ref, so a value change under the same ref is also detected ([botsService.ts:6175](../../packages/services/src/bots/botsService.ts#L6175); `telegramChannelRuntime.ts:64`, `weixinChannelRuntime.ts:46`, `feishuChannelRuntime.ts:51`, all in the same directory).
3. `removeBotSecret` stops the related runtime, removes both refs and the bound identity, clears state, then deletes the credentials the refs point to; the Bot itself is kept for rebinding ([botsService.ts:6183](../../packages/services/src/bots/botsService.ts#L6183), `:6199`, `:6221`).
4. `deleteBot` deletes the config and state, and deletes the credentials pointed to by both refs ([botsService.ts:6229](../../packages/services/src/bots/botsService.ts#L6229)). A plain disable does not go through these two deletion entries, so it is not equivalent to revoking/deleting credentials.
5. `saveConfig` directly replaces the normalized Bot config and refreshes the runtime, without scanning removed Bots' credentials for differential reclamation ([botsService.ts:6099](../../packages/services/src/bots/botsService.ts#L6099)). No generic orphan-credential GC walking `bot:*` has been seen so far. Cleanup relies on calling the dedicated deletion entries and keeping refs.
6. The Bot's main credential itself has no expiresAt/refresh token structure; after invalidation a new value is provided or the QR code is scanned again. The Feishu short-lived tenant token's cache/re-exchange belongs to the provider memory layer and should not be counted in the persisted key list.

### Remote connection credentials: isolated by workspace identity

| Key rule                                                   | Value                                         | Associated config field                               |
| -------------------------------------------------------- | ------------------------------------------ | ------------------------------------------ |
| `remote-workspace:<workspaceKey>:password`               | SSH password, kept as the raw value, not trimmed            | `target.passwordCredentialKey`             |
| `remote-workspace:<workspaceKey>:private-key-passphrase` | SSH private key passphrase, kept as the raw value                   | `target.privateKeyPassphraseCredentialKey` |
| `remote-workspace:<workspaceKey>:server-token`           | the token for connecting to a full Spark Server, kept as the raw value | `target.tokenCredentialKey`                |

The constructors are at [remoteWorkspaceHistory.ts:30](../../packages/ui/src/lib/remoteWorkspaceHistory.ts#L30), `:34`, `:38`. `workspaceKey = resolvedWorkspaceIdentity?.trim() || workspacePath` (`:402`); the connection identity is derived by the unified `buildRemoteWorkspaceIdentity` (`:202`), with SSH containing host, port, username and workspace path, WSL containing distro/optional user, Docker containing container, and Server reusing `buildServerRemoteWorkspaceIdentity`. WSL/Docker currently have none of the password/token keys above.

The source is the `RemoteTarget.password`, `privateKeyPassphrase` and `token` submitted on connect/reconnect. `createRemoteTargetSnapshot` converts these plaintexts into refs and puts only non-sensitive connection parameters and refs into the persisted history ([remoteWorkspaceHistory.ts:237](../../packages/ui/src/lib/remoteWorkspaceHistory.ts#L237)). Refs of existing same-kind snapshots are reused, so early or custom refs may also stay valid; it cannot be forcibly assumed that every ref in history can be recomputed by the current formula.

```text
connection input RemoteTarget (password / passphrase / server token)
   -> buildRemoteWorkspaceSessionMutation
      +-> snapshot (host/path/identity + credential refs)
      +-> credentialsToSave
      +-> credentialKeysToDelete
   -> commitRemoteWorkspaceSessionMutation
      -> try deleting old keys -> write new keys -> update lastWorkspaceSession

restore/reconnect
   -> the ref in lastWorkspaceSession.target
   -> credentialService.load
   -> createRemoteTargetFromSnapshot
   -> connectRemoteWorkspaceTarget
```

Reads and reclamation:

- The UI restores the SSH password, private key passphrase and Server token: [reconnectRemoteWorkspaceHistoryEntry.ts:121](../../packages/ui/src/root/reconnectRemoteWorkspaceHistoryEntry.ts#L121), `:132`; after rebuilding the target it calls the connect entry (`:136`). A Bot's restore of a remote SSH workspace also reads by the ref in the settings history, see [botRemoteWorkspaceBridge.ts:115](../../packages/services/src/bots/botRemoteWorkspaceBridge.ts#L115), `:141`; that helper's explicit credential-rebuild branch currently covers only SSH.
- On change, refs no longer used in the old snapshot join the deletion list; entries evicted past the 20-item history cap also have their refs join the deletion list ([remoteWorkspaceHistory.ts:13](../../packages/ui/src/lib/remoteWorkspaceHistory.ts#L13), `:344`, `:429`, `:440`). The saved values are at `:451`.
- The concrete persistence entry tries deleting first, then writes the new values, and saves settings last; a deletion failure is logged as warn and continues, a write failure throws ([useRemoteWorkspaceHistory.ts:746](../../packages/ui/src/root/useRemoteWorkspaceHistory.ts#L746)). This is multiple single-key operations plus one settings write, not a cross-file transaction.
- When a remote workspace/tab is explicitly removed, the post-removal history is saved first, then the referenced credentials are deleted, with failures logged as warn ([useRemoteWorkspaceHistory.ts:1358](../../packages/ui/src/root/useRemoteWorkspaceHistory.ts#L1358), `:1382`, `:1397`). A plain disconnect/temporary bridge detachment does not equal history removal and does not automatically delete credentials.
- There is no independent remote-credential expiry/refresh protocol; updates happen when new connection input is saved; there is no generic GC scanning all `remote-workspace:*`.

### External Relay pairing credentials

The only fixed key: `web-remote-control:external-relay:pass_hash` ([webRemoteControlRelayAuthStorageProvider.ts:4](../../packages/desktop/src/main/webRemoteControlRelayAuthStorageProvider.ts#L4)). The value is a `passHash` string; although named a hash, it is used to generate authentication proofs and is authentication material. `deviceSid` is the accompanying non-sensitive identity, stored in settings' `webRemoteControlExternalRelayDevice.deviceSid`, not another credential key.

Source: first registration generates a 24-byte random password, SHA-256 hashes it and base64-encodes it as the passHash; the authentication proof is `HMAC-SHA256(passHash, nonce|role|deviceSid)`, base64url-encoded ([webRemoteControlRelayAuthProvider.ts:15](../../packages/desktop/src/main/webRemoteControlRelayAuthProvider.ts#L15)). The random raw password is not separately stored in credentials.json.

```text
Main manager.start
   -> authStorage.load
       +-> complete {deviceSid, passHash} exists: persisted auth
       +-> missing: random password -> passHash -> relay registration
   -> transport ready + registeredAuth
   -> settings writes deviceSid
   -> credentialService writes passHash

relay challenge -> generate the proof with passHash
invalid persisted auth / resetPairing
   -> clear settings deviceSid + delete pass_hash
   -> re-register on next start
```

Call chain and lifecycle:

- Main injects the credential/settings services: [index.ts:931](../../packages/desktop/src/main/index.ts#L931). Startup reads and selects persisted/register: [webRemoteControlManager.ts:1327](../../packages/desktop/src/main/webRemoteControlManager.ts#L1327); saved after a new registration succeeds and is ready: `:1446`.
- `load` reads both settings/deviceSid and credential/passHash; when both are missing it returns undefined, and when only one side exists it clears first and then returns undefined ([webRemoteControlRelayAuthStorageProvider.ts:54](../../packages/desktop/src/main/webRemoteControlRelayAuthStorageProvider.ts#L54)).
- `save` patches settings first, then writes passHash (same file `:80`); `clear` clears settings first, then deletes passHash (`:44`); the public `rotate` is clear-then-save (`:96`). Again not a two-file transaction, but load repairs one-sided-missing states.
- The manager calls clear on invalid persisted auth ([webRemoteControlManager.ts:1398](../../packages/desktop/src/main/webRemoteControlManager.ts#L1398)); a user resetPairing stops the old runtime, clears, then starts (`:1537`). A normal start reuses the complete pairing material, so closing one runtime should not be described as deleting the pairing credentials.
- This key has no workspace isolation suffix and belongs to the desktop app's external relay pairing state. It is unrelated to model service OAuth tokens, Bot tokens and Server workspace tokens.

### Ownership boundaries of desktop, mobile Web and remote hosts

```text
Desktop local workspace  -------------------------> local credentialService
Desktop SSH/WSL/Docker workspace -----------------> local credentialService
Mobile /remote -> shared-host attachment ---------> the attached scope's service
                                                    |
                                     local/SSH/WSL/Docker: local credentials
                                     Server remote: the Server's own credentials
Desktop Main external relay auth ------------------> local credentialService

server-token needed to connect to a Server:
  stored in the connecting side's remote history credentials; after the connection, the Server's business credentials are provided separately by the Server.
```

- The desktop base services create the credential service at [node.ts:1213](../../packages/services/src/node.ts#L1213) and inject it into Bots (`:1919`).
- The SSH/WSL/Docker host scope explicitly keeps the local settings/credential services while proxying remote files/tasks; [remoteWorkspaceServiceCollection.ts:83](../../packages/desktop/src/host/remoteWorkspaceServiceCollection.ts#L83), `:239`, `:247`, `:255`. The corresponding renderer merge only covers workspace services, keeping the base credential/Bot services: [remoteWorkspaceSessionServices.ts:3](../../packages/desktop/src/renderer/src/remoteWorkspaceSessionServices.ts#L3). Bot/connection auth must not be written to the remote machine just because the current workspace path is remote.
- Server remote is the exception: the full Server is the business state authority, and the credential/Bot services forward directly to the Server ([remoteWorkspaceServiceCollection.ts:316](../../packages/desktop/src/host/remoteWorkspaceServiceCollection.ts#L316), `:334`, `:339`; the renderer's Server merge entry in the same file is at [remoteWorkspaceSessionServices.ts:53](../../packages/desktop/src/renderer/src/remoteWorkspaceSessionServices.ts#L53)).
- Mobile Web obtains services through the protocol after establishing a bridge, see [main.tsx:1838](../../packages/web/src/main.tsx#L1838); `RemoteServiceAccess` turns the credential/Bot services into RPC proxies, see [remoteServiceAccess.ts:113](../../packages/client/src/remoteServiceAccess.ts#L113), `:134`. In the unconnected home-only state, credential load returns null ([main.tsx:1109](../../packages/web/src/main.tsx#L1109)) and no browser-side credentials.json is created.
- Mobile `/remote` attaches to the window's existing shared-host scope; credential file ownership follows the attachment, and no separate credential store/Agent is created for the mobile replayable stream. Desktop `desktop-continuous` and mobile `web-remote-replayable` are message-delivery boundaries, not this file's key-naming rules. Current fact sources: [task-realtime-sync.md:9](../../docs/web-remote-control/task-realtime-sync.md#L9), `:22`; [web-remote-control-task-command-queue.md:20](../../docs/web-remote-control-task-command-queue.md#L20).

### Verified behaviors and problems still to verify

| Item                                       | Evidence level                   | Observation and impact                                                                                                                                                                                                                                                                                                                                               |
| ------------------------------------------ | -------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Webhook provider.test reports success despite a missing stored value | reproduced by an executed synthetic run         | Directly importing the real `createWebhookBotProvider` with Node v24: with the ref present, no webhookUrl, and load always returning null, it returns `{ok:true,message:"Webhook bot is enabled for inbound callbacks."}`, with 0 credential reads. Source: [webhookProvider.ts:172](../../packages/services/src/bots/providers/webhookProvider.ts#L172). Only the test-connection branch was verified, not the full inbound service. |
| Bot callback may skip verification when the secret is missing    | high-confidence static candidate, not fully run | [botsService.ts:3273](../../packages/services/src/bots/botsService.ts#L3273), `:3284` only reject when expectedSecret/expectedToken is truthy and unequal; a ref whose load returns null/empty string skips the check. The previous row's provider.test reproduction must not be passed off as this row being reproduced.                                                                                                                  |
| A rejected Bot save may still update the credential or leave an orphan     | static candidate, not run           | `credentialService.save` (`botsService.ts:6127`) happens before `validateBotConfig` (`:6171`). For example a duplicate providerUserId validation failure can come after the secret write; needs a full service fixture to verify and to set the fix's transaction boundary.                                                                                                                                                             |
| A failed remote reconnect may overwrite existing correct credentials           | static candidate, not run           | `remoteWorkspaceHistory.ts:404` keeps the old snapshot on failed/currentEntry, but `:451` still builds credentialsToSave from the submitted target. Needs a real connection-failure/persistence call-chain test; not treated as reproduced on this basis.                                                                                                                                                                          |

## Audit conclusions and verification records

### Synthetic runtime evidence obtained

| Scenario                                            | Result                                                                                | Scope of the conclusion                                                                                                 |
| ----------------------------------------------- | ----------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------- |
| Desktop ZAI → BigModel, BigModel → ZAI successful commits | both directions deleted the opposite platform's namespaced keys; JWT operation order was delete → save; the new JWT was kept     | synthetic verification of the current Repo and persistOAuthSession source methods. Legacy key full cleanup was not verified, and this is not a real UI E2E pass    |
| CLI ZAI login                                    | business requests used the exchanged MaaS JWT, but the shared access key still held the raw OAuth token                 | CLI-1 confirmed: the shared field's write semantics are split                                                                     |
| CLI ZAI login from an old BigModel session                  | active became zai and the new JWT overwrote; old BigModel access/refresh/user and old ZAI refresh remained | CLI-2 confirmed: old credential cleanup is incomplete; the leftovers must not be described as two active providers being in effect at once                    |
| CLI logout from a BigModel session                    | the JWT disappeared; active=bigmodel and the BigModel namespace remained                                | CLI-3 confirmed: the session was only half-cleared; the correct problem is not that an old JWT that should be kept was deleted                                             |
| Desktop cached restore hitting a standalone JWT decrypt error    | threw, and the active marker was not cleared through the Repo's unified recovery logic                                  | the real restore method with error injection; a corresponding corruption recovery case needs to be added                                                    |
| Desktop same-platform re-login canceled mid-persist                | rollback wrote back the old access/profile, and the previously restored old JWT was then deleted again by the other domain's clearProvider    | what is confirmed is the current rollback state inconsistency. Whether the old session should be kept or the exit should stand depends on the commit/cancel contract; restoring the old JWT cannot be taken as the fix directly |
| Desktop/CLI encryption env var containing whitespace                  | plain values decrypt both ways; both leading/trailing-whitespace and all-whitespace cases fail both ways                                | synthetic interop verification with the real cipher, no real tokens or keys                                                        |
| inbound-only Webhook test                    | the ref exists but loadCredential is never called before success is returned                                          | only the test branch was verified; it was not passed off as a secret-verification reproduction of the full callback service                                             |

The table above used Node 24 executing current source or actual methods extracted from source; HTTP, config writes or peripheral dependencies were injected as fixtures per scenario. They prove the results of the corresponding function paths and cannot replace desktop, mobile, real-server and cross-OS end-to-end verification.

### Boundaries still needing verification or settlement

- **Login transaction timing:** clicking start, ready/exchange completion, credential publishing and model API key/config update are not the same moment; the final state on user cancel or any step's failure should be settled together with the commit boundary.
- **Old-session cleanup set:** legacy `auth_token/refresh_token`, orphaned JWTs when active is missing, leftovers of unregistered providers, and the built-in Coding Plan / Start Plan credentials and WebView copies corresponding to old OAuth sessions should all be checked in cleanup scenarios ([derived cleanup implementation](../../packages/services/src/oauth/oauthProviderLogout.ts#L14)). Plain hand-entered model API keys are not thereby included in the App login cleanup scope. Clearing old JWTs must not be implemented as emptying the whole credential file.
- **Cross-process consistency:** the file write lock exists, but multiple independent key operations, multiple reads and multiple OAuthService instances do not form a global login transaction. Whether batch publish/snapshot reads are needed should be decided together with interleaving reproductions.
- **Bot and remote candidates:** callback skipping verification when the secret is missing, secrets written before Bot validation fails, and failed reconnects still queueing new credential saves are currently static candidates; the full call chains have not been executed.
- **MCP vs App account relationship:** the MCP namespace currently has no App account/workspace dimension, and App logout does not automatically revoke MCP authorization. Whether it should follow App account cleanup is an independent design choice.
- **Local encryption migration:** the default key source and the two ends' whitespace difference need to account for old files; the new key derivation cannot simply replace the old. Plaintext compatibility and unknown encryption prefixes should also be defined with the version migration policy.
- **Archive variants:** Desktop currently excludes credentials.json by exact filename, and the feedback fallback excludes by path substring; the actual handling of corrupt backups and temp files in the two archive paths needs its own cases, and this document does not claim all credential copies are excluded.

### Existing test and documentation check entries

| Coverage direction                                | Currently checkable test files                                                                                                                                                                                                         |
| --------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| generic storage encryption, concurrent writes, corrupt JSON retention    | [credentialService.test.ts](../../packages/services/test/credentialService.test.ts), [CLI auth.test.ts](../../apps/spark-cli/packages/adapters/tests/auth.test.ts)                                                           |
| Desktop login platform switching, expiry/corruption recovery, cancel | [oauthService.test.ts](../../packages/services/test/oauthService.test.ts)                                                                                                                                                    |
| CLI login exchange and field persistence                  | [auth-login.test.ts](../../apps/spark-cli/packages/bootstrap/tests/auth-login.test.ts); the assertion that the raw OAuth token lands in the shared key needs correcting with the contract                                                                                 |
| MCP OAuth, cross-process authorization/refresh              | [mcp-oauth-refresh.test.ts](../../apps/spark-cli/packages/adapters/tests/mcp-oauth-refresh.test.ts), [mcp-oauth-cross-process.e2e.test.ts](../../apps/spark-cli/packages/adapters/tests/mcp-oauth-cross-process.e2e.test.ts) |
| official MCP identity selection                     | [officialMcpCredentials.test.ts](../../packages/services/test/officialMcpCredentials.test.ts)                                                                                                                                |
| browser's independent login storage                      | [browserOAuthCredentialRepo.test.ts](../../packages/web/test/browserOAuthCredentialRepo.test.ts)                                                                                                                             |
| Desktop interaction regression entry                    | [desktop-auth-config-e2e-cases.md](../testing/desktop-auth-config-e2e-cases.md); actual login-interaction changes need corresponding E2E additions, not only private-method coverage                                                                                        |

Existing documents cannot replace current code facts: for example the [OAuth implementation notes](../oauth/oauth-multi-provider-implementation.md) still describe the old ZAI token source and conversion timing, and [CLI auth-login](../../apps/spark-cli/docs/design/v2/auth-login.md) records the current CLI raw OAuth token persistence, inconsistent with the Desktop same-file consumption contract. Later changes should unify these specs and tests, avoiding keeping contradictory conventions after fixing code alone.

This work only added the walkthrough document and implemented no fixes. The baseline freshness check passed; `pnpm typecheck` and `pnpm lint` were executed but the current worktree has no node_modules, so they could not run because tsc / oxlint do not exist. No Vitest, Desktop E2E, mobile remote-control E2E or Windows/Linux regression passes are claimed.
