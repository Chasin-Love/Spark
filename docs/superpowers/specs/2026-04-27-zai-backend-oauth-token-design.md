# ZAI backend OAuth token rework design

## Background

The desktop app already has a multi-provider OAuth architecture, and ZAI login exchanges an access token directly with the third-party ZAI token and userinfo interfaces through `ZaiProviderAdapter`. The new requirement has the desktop only open the ZAI authorization page and receive the deep link callback; after getting `code` and `state` it calls our own backend `https://zcode.z.ai/api/v1/oauth/token`, and the backend completes exchanging the token with z.ai, pulling userinfo, creating the user, and issuing a JWT.

The goal of this rework is to ultimately save the backend-returned JWT as the ZAI login token, while keeping the existing UI, deep link, credential storage, and multi-provider service architecture.

## Scope

- Only change the ZAI OAuth provider protocol contract.
- Do not change BigModel login behavior.
- Add no UI entries and adjust no login dialog visuals.
- Add no standalone login service; keep reusing the `OAuthService` and provider adapter mechanism.

## Data flow

1. The UI calls `oauthService.startOAuth("zai")`.
2. `ZaiProviderAdapter.buildAuthorizeUrl` builds the authorization URL:
   - `https://chat.z.ai/api/oauth/authorize`
   - `client_id=client_P8X5CMWmlaRO9gyO-KSqtg`
   - `redirect_uri=zcode://zai-auth/callback`
   - `state=<random-state>`
3. The desktop opens the browser through the platform layer.
4. After the user authorizes, the system deep link returns to:
   - `zcode://zai-auth/callback?code=<code>&state=<state>`
5. `OAuthService.handleCallback` validates the pending state, then calls the ZAI adapter.
6. The ZAI adapter calls the backend:

```http
POST https://zcode.z.ai/api/v1/oauth/token
Content-Type: application/json

{
  "code": "<code>",
  "redirect_uri": "spark://zai-auth/callback",
  "state": "<state>"
}
```

7. The backend returns:

```json
{
  "code": 0,
  "msg": "",
  "data": {
    "token": "eyJ...",
    "expires_in": 86400,
    "user": {
      "user_id": "u_xxxxx",
      "email": "user@example.com",
      "avatar": "https://...",
      "created_at": "2026-04-27T10:00:00Z"
    }
  }
}
```

8. The client saves:
   - `oauth:zai:access_token` = `data.token`
   - `oauth:zai:user_info` = the mapped user info
   - `oauth:active_provider` = `zai`

## Protocol mapping

ZAI provider config:

- `authorizeUrl`: `https://chat.z.ai/api/oauth/authorize`
- `tokenUrl`: `https://zcode.z.ai/api/v1/oauth/token`
- `userinfoUrl`: the config field is kept, but the login success path no longer calls it this round
- `appId`: use `client_P8X5CMWmlaRO9gyO-KSqtg`
- `redirectUri`: `zcode://zai-auth/callback`
- `legacyRedirectUri`: keep `zcode://oauth/callback` for compatibility with old deep link parsing

Token mapping:

- `OAuthTokenSet.accessToken` uses `data.token`
- `OAuthTokenSet.expiresAt` uses `now() + data.expires_in * 1000`
- The backend currently provides no refresh token, so `refreshToken` is not written this round

User mapping:

- `OAuthUserProfile.id` uses `data.user.user_id`
- `OAuthUserProfile.username` prefers `data.user.email`, falling back to the user id when missing
- `OAuthUserProfile.displayName` same as username
- `OAuthUserProfile.avatarUrl` uses `data.user.avatar`

## Error handling

- Non-2xx HTTP keeps being thrown by `readApiJson` as `ApiError`.
- A business response with `code !== 0` is treated as a token exchange failure, with the error message preferring `msg`.
- A response missing `data.token` throws a clear error, avoiding saving an empty login state.
- A response missing `data.user` does not block login, following the existing fallback profile; the reason is that this round's core goal is getting the backend JWT, and user display info can be filled in later.

## Tests

Update `packages/services/test/oauthService.test.ts`:

- The ZAI authorization URL uses the new authorize address and the unchanged client id.
- The ZAI token request uses a JSON body: `code`, `redirect_uri`, `state`.
- After ZAI login succeeds, `data.token` is saved to `oauth:zai:access_token`.
- `expires_in` is converted to `expiresAt`, usable later for expiry-judgment extensions.
- `code !== 0` and missing `data.token` fail.

Final verification must run:

- `pnpm typecheck`
- `pnpm lint`

## Docs

After the feature is done, update `docs/oauth/oauth-multi-provider-implementation.md` to record that ZAI login has switched to the backend JWT token exchange chain.
