# Coding Plan WebView Bridge

The official site's `/coding-plan` page only allows embedded access inside the Spark App WebView; the App must carry `embedded=app` when opening it, and inject the current provider's purchase credentials through the WebView.

Sync chain:

```text
user clicks upgrade/renew
  -> CodingPlanUpgradeDialog receives providerId, audience and the optional teamPlanKey
  -> the App resolves the official-site address
     - local dev:        http://localhost:3000
     - test environment: https://zcode.z.ai
     - production:       https://zcode.z.ai
     - explicit override: VITE_CODING_PLAN_WEBVIEW_ORIGIN
  -> the WebView opens /coding-plan?provider={zai|bigmodel}&audience={personal|team}&teamPlanKey={optional}&embedded=app&lang={cn|en}&theme={zai-light|zai-dark}
  -> after dom-ready, read the token from credentialService
  -> executeJavaScript first cleans old provider tokens, then writes them into the WebView origin's localStorage, and syncs the App theme class
  -> dispatch zcode-coding-plan-auth-ready
  -> the official-site page re-fetches batch-preview / preview / purchase
```

`lang` and `theme` are both first-screen hints: the official site uses them to render the correct language and theme before the App's injected script runs. `theme` in particular avoids the first-open flash between the official site's SSR default dark and the App's light theme; the real runtime theme still follows the `zcode-theme` and class written by the later injected script.

`audience` and `teamPlanKey` express the user's plan intent when clicking upgrade. Z.ai/BigModel decide the official-site family only by Provider ID; a personal plan passes `audience=personal`, a team plan passes `audience=team` with the current team connection key. They do not participate in authentication, and do not replace the official site's judgment of the actual plan and team permissions.

The WebView shell keeps the App purchase page's original structure: full-screen overlay, the top 「升级套餐」 (Upgrade Plan) title bar, the close button on the right, and the 150% quota campaign hint below the title bar. The official-site page only carries the plan body and the subsequent payment flow.

The WebView integration layer hides the host scroll container and the guest page's native scrollbars, but does not disable page scrolling. The App injects the `zcode-coding-plan-hide-scrollbar` style after every `dom-ready`, covering the official-site page and subsequent third-party payment/callback pages, avoiding extra visual noise when official-site content stacks with the App's global scrollbar styling.

The injection keys stay consistent with the App purchase interface:

| Provider             | WebView localStorage key      |
| -------------------- | ----------------------------- |
| Z.ai                 | `oauth:zai:access_token`      |
| Z.ai Start Plan fallback | `zcodejwttoken`               |
| BigModel             | `oauth:bigmodel:access_token` |

Tokens are not put into the URL query, avoiding leaks through browser history, logs, analytics and Referer. The WebView page can only read injected values from the current origin's localStorage.

## Load-Failure Fallback

Per the user's decision, when the WebView is unavailable it **does not fall back to the old React Dialog**, only reporting the error and guiding the user to purchase on the official site:

- Listen to the `<webview>`'s `did-fail-load` (main frame) and `render-process-gone` events.
- When triggered, show the error state: `settings.modelProvider.codingPlan.webview.loadFailed` + error details.
- In the error state the webview element is `hidden`, with two actions:
  - **「前往官网购买」 (Go to Official Site to Purchase)**: `IPlatformService.openExternal(webviewUrl)` opens the system browser.
  - **「重试」 (Retry)**: `webview.reload()`.
- Credential injection failure (`executeJavaScript` throwing) uses a separate `authInjectFailed` retry bar, distinguished from load failure.

## Purchase-Completion Callback

After a successful purchase on the official-site page, it notifies the App in real time through the **preload + ipc-message** channel; the App refreshes the plan state and then automatically closes the webview.

### Protocol

```text
[official-site page] purchase success (Alipay polling / Stripe / enterprise order onSuccess)
    │
    │ window.zcodeBridge?.notifyPurchaseComplete?.({ provider })   ← no-op guard
    ▼
[preload: packages/desktop/src/preload/codingPlanWebview.ts]
    │ ipcRenderer.sendToHost("spark:coding-plan-purchase-complete", {
    │   provider: "zai" | "bigmodel",
    │   timestamp: number,            ← client timestamp, only for logging/dedupe
    │ })
    ▼
[host renderer: CodingPlanEmbeddedWebviewDialog]
    │ webview.addEventListener("ipc-message", ...)
    │   if (event.channel !== CodingPlanWebviewChannels.PurchaseComplete) return
    │   validate payload.provider ∈ {"zai","bigmodel"}
    │   onPurchaseCompleteRef.current?.()
    ▼
[CodingPlanUpgradeDialog.handlePurchaseComplete]
    │ closeAndRefreshCodingPlanUpgradeFromWebview(...)
    │   1. onClose()   ← close the webview first, avoiding a weak-network refresh blocking the user's return to the main UI
    │   2. refreshCodingPlanUpgradeCompletion(...)
    │      ├─ refreshCodingPlanApiKey (per provider)
    │      ├─ refreshModelProviders
    │      ├─ refreshCodingPlanEntitlements
    │      └─ codingPlanSubscriptionService.getEnterprisePricing({
    │           authenticated: true,
    │           family: teamPlanFamily,   ← "zai" | "bigmodel"
    │         })
```

### Channel and Payload

- Channel name: `zcode:coding-plan-purchase-complete` (defined as `CodingPlanWebviewChannels.PurchaseComplete` in `packages/shared/src/channels.ts`)
- Payload type: `CodingPlanPurchaseCompletePayload`
  - `provider`: `"zai" | "bigmodel"`, isomorphic to the auth-ready event's `detail.provider`
  - `timestamp`: `number`, a client timestamp; the App side only uses it for logging/dedupe, not equality checks

### preload Routing

`desktopWindowChrome.ts`'s `will-attach-webview` hook routes by `params.src`:

- `/coding-plan?...&embedded=app` (http/https) → `codingPlanWebviewPreloadPath` (mounts `window.zcodeBridge`)
- other webviews (built-in browser etc.) → `embeddedBrowserJavaScriptDialogPreloadPath` (the original alert/confirm bridge)

Both have identical webPreferences (contextIsolation=true / sandbox=true / nodeIntegration=false).

### Official-Site Call Sites

Three places in `components/coding-plan/coding-plan-page.tsx` (the helper `notifyZcodeBridgePurchaseComplete(provider)` has a built-in no-op guard, zero impact when the official site runs standalone):

| Payment scenario                        | Location                    | provider   |
| --------------------------------------- | --------------------------- | ---------- |
| Alipay QR polling success (bigmodel personal) | alipay-qr useEffect   | `bigmodel` |
| Enterprise order polling onSuccess (bigmodel team) | `pollEnterpriseOrderStatus` | `bigmodel` |
| Stripe payment success (zai personal + overseas team) | `onStripePay`     | `zai`      |

### Security

- After receiving `ipc-message`, the host renderer validates the `provider` field, accepting only `zai`/`bigmodel` and ignoring illegal payloads.
- The official-site page is an external https site; `will-attach-webview` still applies the protocol whitelist per `isAllowedEmbeddedBrowserUrl`.
- The preload-exposed `window.zcodeBridge` contains only the minimal business surface: `notifyPurchaseComplete`, `getLang`, `onLangChange`, `openExternal`; it does not expose `ipcRenderer` / Node primitives; `openExternal` allows only `http:` / `https:` in both preload and the main process.
- The WebView uses the `persist:zcode-coding-plan` independent persistent partition. Before injecting credentials and when closing the purchase page, the App cleans `oauth:zai:access_token` / `zcodejwttoken` / `oauth:bigmodel:access_token`; logout or Clear All Data cleans the entire partition through the desktop command, avoiding the official site's first screen reading an old token after an account switch.
