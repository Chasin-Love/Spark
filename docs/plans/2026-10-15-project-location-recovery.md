# Project Location Recovery Implementation Plan

**Goal:** Rebuildable location cache anomalies self-heal locally first, keeping valid logins; no expansion of login-invalidation conditions.

**Architecture:** ProjectAccessTokenClient owns pending/generation/location rebuild; CredentialService owns
conditional recovery inside the shared file lock. OAuthService stays the identity authority, reusing the existing business auth verification.

**Tech Stack:** TypeScript, Vitest, Electron/WDIO, local HTTP synthetic fixtures.

## Implementation order

1. Update `docs/oauth/jwt-401-auto-logout.md` and the auth-config case list.
2. First add the shared client's failure-branch, single-flight, and storage concurrency tests, run them, and confirm they fail.
3. Remove the global logout wiring; implement the Host-private `recoverUnreadable` cache port and the shared client's one-shot rebuild.
4. Modify the pending Electron case, verify automatic recovery and kept login after 503, and record runtime file/HTTP/UI evidence.
5. Run type, Lint, format, architecture, and affected tests; review the diff, squash into one commit, and create the staging MR.

## Impact Brief（planning）

### Feature Summary

- Capability: `capability.provider-registry`; change layers: persistence / recovery / validation.
- Seeds：ProjectAccessTokenClient、createAccountProjectTokenClient、createCredentialService。
- Non-goals: changing key derivation, the login protocol, the account-wide transaction model, platform 403 semantics, or Standalone CLI behavior.

### UI Surface Matrix

| Scene / UI entry                    | Shared implementation / display owner   | Validation and commit           | authority / landing                 | Modes and isolation                         |
| ----------------------------------- | --------------------------------------- | ------------------------------- | ----------------------------------- | ------------------------------------------- |
| Settings plan connection / ModelProviderSection | Account Provider → ProviderSettingsView | request-time Token resolution, location-anomaly rebuild | Host Token owner / credentials.json | desktop, shared-host; must not log out a valid login |
| Sidebar avatar / useRootOAuthEffects | OAuth cached session / Root user        | re-login only after the original auth confirmation | OAuthService / oauth:\*             | identity preserved, no new UI state       |
| Usage and model requests            | Account request auth / Token client     | re-credential before requests, never replay an established model stream | Host runtime / in-memory Token | personal/team namespace isolation; remote keeps its original authority |

### Shared And Divergent Behavior

All Host entries consuming the location cache share one rebuild and file lock. The Renderer never reads or writes the cache; a
Standalone CLI without the recovery port keeps its original error semantics. This round changes no UI components, themes, copy, or phone replayable routes.

### Feature Relationships

- must-inspect: `capability.provider-registry` → `surface.provider-settings`; plan availability and config are independent.
- must-inspect: OAuth/Credential → Account Token client; identity must not be revoked backward by a derived cache.
- should-inspect: personal/team usage, official MCP, request-time auth; all consume the Host project Token.
- invariant-only: `service.oauth`, `state.oauth-pending-callback`; successful recovery changes neither login nor pending.

### State Owners And Commit Sinks

Location pending / generation: ProjectAccessTokenClient; OAuth: OAuthService; ciphertext file changes: CredentialService
and the existing withFileLock; the UI only reads the existing ProviderSettingsView, with no timers or a second cache added.

### Must-Preserve Invariants

Plain IO deletes nothing; only the target cache that still cannot decrypt is deleted; inside the lock a re-check reuses an already-fixed cache; old tasks do not recover after clear;
recovery failure keeps OAuth; no Token, account ID, or ciphertext is logged; no short-term Token is written; model requests are not auto-replayed.

### Codegraph Evidence

No codegraph tool or index is currently available, so dep:refs and rg verified direct calls two layers out:
node.ts → accountProjectTokenClient → ProjectAccessTokenClient; personal/team runtime → the same client;
CredentialService → withFileLock → atomic file replacement; the Root OAuth broadcast chain serves only as an invariant boundary.

### Graph Drift Candidates / Graph Delta

The graph's provider-registry does not list precise seeds for the project Token and credential store; add the confirmed seeds
and the cache-recovery isolation invariant, adding no capability or UI surface. Other static calls serve only as evidence.

### Unresolved Questions

Extra reconciliation: the historical reasoning Map's new-model matching rules were missing from the new-model list, so the test exclusion list was completed; the remote old-task assertion was corrected per the current first-migration spec. Both places only fixed tests, with no model config or migration implementation changes.
The original user anomaly's trigger is still undetermined; that does not block fixing the already-reproduced local recovery gap, and the MR must not claim the root cause is settled.

### Accepted Cases / Planning Handoff

Accepted: corrupted cache auto-recovers; 503 keeps the login; fix committed first; multiple recoveries merge; post-clear failures have no side effects.
Pruned: theme/language do not change Host conditional recovery, with the existing bilingual UI and unchanged rendering rules as invariants; platform differences are
handled by the original async file lock, this round on macOS Electron, with other platforms and real phones honestly listed as unverified.
The spec and case list are the two documents above; E2E stays pending, with no promotion or CI admission.

## Review fix scope

Baseline `6546165b3e`; only the approved SG-01 pre-diagnostic event, unit tests, and the SG-02 contract reference are handled.
First verify in shared-client tests the event ordering of in-recovery IO / later query failures and that plain read errors report no recovery,
then add the fixed event and Host log tag; no new recovery result type and no change to recovery/login behavior.
The two baseline tests only add paths covered by the spec and existing independent coverage, with assertions unchanged. After completion, run the targeted and affected tests,
type, Lint, and architecture checks, replay the existing Electron recovery case to check the logs, and after commit and push wait for the same-commit review.
The review graph starts at 48 affected files / 466 impacted nodes; the 53 testGaps are only verification candidates.
