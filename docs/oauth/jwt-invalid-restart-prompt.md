# Spark JWT Invalidation Prompt and Restart

When the Host detects through the unified `NodeApiClient` that a Spark JWT request returns 401, it first reuses OAuth logout to clear local credentials, then notifies the Renderer through Broadcast. The Renderer uses the unified AlertDialog to show "登录已过期" ("login expired"); after the user confirms, it writes a one-time restart marker and executes `RelaunchApp`. The new Renderer consumes and deletes the marker at startup and force-enters the login page with the `session-expired` reason.

```text
401 + current Spark JWT
        ↓
Host logout clears credentials and derived providers
        ↓
auth:forge-jwt-invalid broadcast
        ↓
Renderer AlertDialog
        ↓ user confirms
write one-time restart marker
        ↓
Electron RelaunchApp
        ↓
consume marker and enter the login page
```

When the current platform's userinfo/customerInfo, enterprise pricing or team subscription detail requests carry the current business access_token and return HTTP 401 or HTTP 200 + a JSON numeric `code: 401`, the same flow is reused; the exact scope is in [401 auto logout](jwt-401-auto-logout.md). Empty responses, other business errors, plain API Keys and payment/API key management requests are not covered by the new check. Web has no `RelaunchApp`; after the user confirms, it writes the marker and calls `location.reload()`, and after the refresh it likewise consumes the marker and enters the `session-expired` login page.
