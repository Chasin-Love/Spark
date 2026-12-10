# Browser authentication

This module owns the Web OAuth completion flow, browser credential storage, and login display. remote/share consume the same session and do not each save tokens or the primary user.

- A new login is admitted with an in-lock registered attempt and start snapshot, and after network waits one complete record commits conditionally in-lock. Old callbacks, cancels, and post-exit results have no effect.
- Regional login same-page redirect: the initiating page saves pending (including flow and poll credentials) and jumps to the authorization site; the callback page retrieves pending by server state, exchanges the authorization code via the backend callback, and polls the original flow. No popups, no dependence on the initiating page staying alive.
- The primary identity accepts only the server-side canonical user_id; business tokens are not saved, and profile fields do not derive identity.
- Same-origin auth changes emit events; consumers judge by current JWT and revision whether requests and connections must be dropped.
- Historically valid credentials stay read-compatible; without Web Locks, reading and logout still work, with no unsafe degradation to multi-tab non-atomic commits.
- Server protocol, spec, and acceptance scope: docs/forge-login-rework.md; real legal authorization is completed by the user.
