# OAuth Avatar Integration

This implementation passes the login avatar together with user info from the provider side to the UI.

## Data flow

1. The provider's `fetchUserInfo()` reads the third-party `userinfo` endpoint.
2. The provider writes the avatar URL into `OAuthUserProfile.avatarUrl`.
3. `OAuthService` keeps `avatarUrl` when converting `OAuthUserProfile` into `UserInfo`.
4. `WorkspaceSidebarFooter` renders the avatar with `AvatarImage`, falling back to the initial letter or user icon on load failure.

## Current provider mapping

- BigModel: `userData.avatar` -> `avatarUrl`
- ZAI: `userData.picture` -> `avatarUrl`

## Constraints

- When an old login state only stored the username, the avatar field may be absent without affecting login restore.
- A new provider must first confirm the avatar field name in the userinfo response, then add it to `OAuthUserProfile`.
