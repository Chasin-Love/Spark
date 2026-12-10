# SelectedKey Migration E2E Network Isolation Design

## Problem and goal

I32–I34 of `conversation-session-model-provider-selected-key-migration.test.ts`
only verify the local `modelProviderFamilySelectedKeys` startup migration, but the default WDIO fixture writes
`oauth:active_provider=zai`, a Z.AI access token, and `forgejwttoken`. After app reload this triggers
OAuth restore refresh, using the fake `e2e-oauth-token` to call the real Z.AI provider, API Key, and entitlement endpoints.

This fix makes I32–I34 fully independent of external networks while keeping the real app reload and local settings migration
chain unchanged. The post-OAuth-restore remote refresh semantics are independently covered by existing UI unit tests and are not repeated in these three migration cases.

## Chosen approach

Add an explicit startup credential policy for the selectedKey migration spec:

- Keep the fake `auth_token`, compatible with generic E2E helper chains that still read the legacy token.
- Do not write `oauth:active_provider`.
- Do not write `oauth:zai:access_token`, OAuth user info, or `forgejwttoken`.
- Keep using the existing fake settings, model provider, and replay fixtures.

The credential selection logic is extracted into a side-effect-free pure function called by WDIO `seedE2EStartupState()`. A unit test directly asserts
the selectedKey migration spec's result contains no credential that could trigger a restore refresh or Plan network request.

## Startup timing

Before the fix:

```text
fake active OAuth session
  -> restoreCachedSession
  -> refreshCodingPlanApiKey(Z.AI Coding + Start)
  -> real provider/API Key/entitlement requests
  -> refresh again by selectedKey
  -> local selectedKey migration
```

After the fix:

```text
fake local settings/providers + legacy auth_token
  -> restoreCachedSession: active provider does not exist
  -> skip OAuth provider family refresh
  -> local selectedKey migration
  -> I32/I33/I34 read setting.json assertions
```

## State combinations and pruning

| Combination | Handling | Reason |
| --- | --- | --- |
| local mode/selectedKey conflict + no active OAuth | kept | the minimal product semantics of I32–I34 |
| local migration + Z.AI OAuth restore success | pruned | OAuth restore refresh is already covered by `rootOAuthCallbackHandling.test.ts` |
| local migration + real Z.AI network success/failure/timeout | pruned | unrelated to the selectedKey migration algorithm and would introduce external uncertainty |
| BigModel Team complete/malformed identity | kept | the core boundaries of I33/I34 respectively |

## Code and test scope

- Add a pure-function helper: build a default or network-isolated credentials fixture from the worker specs.
- The WDIO startup seed switches to this helper; other specs' default OAuth fixtures stay compatible.
- The unit test first verifies the current implementation wrongly produces active OAuth credentials, then the helper is implemented to pass.
- Run the I32–I34 target E2E, confirming the cases complete and the run log shows no
  `model-provider.refreshCodingPlanApiKey` or real `billing/balance` request.
- Run the project-mandated `pnpm typecheck` and `pnpm lint`.

## Non-goals

- No changes to product OAuth, provider refresh, retry, or timeout logic.
- No shortening of real network request timeouts.
- No full OAuth HTTP mock server built for this migration spec.
- No changes to desktop continuous, phone remote replayable, workspace identity, or Agent runtime semantics.
