# User Community Entry Configuration

> Todo103: this doc keeps staging's established behavior and historical acceptance records; historical pass counts do not count as passing this time.
> This integration's evidence is recorded separately in todo103-staging-integration-ledger.md, with no change to the Provider/Selection boundary.

The Help menu's "User Community" entry and the platform's "Feedback" are both read uniformly from the current endpoint's
`client/configs.data.configs.feedbackUrl`; the built-in `config/default.json` serves as the default.

## Config Format

```json
{
  "feedback_url": "https://example.com/feedback",
  "community_urls": {
    "zh-CN": "https://example.com/zh-community",
    "en-US": "https://example.com/en-community"
  }
}
```

## Resolution Rules

- Current language is `zh-CN`: read remote `zh-CN`, then built-in `zh-CN`, in order
- Current language is `en-US`: read remote `en-US`, then built-in `en-US`, in order
- Neither the remote nor the built-in entry exists for the current language: the UI does not show the "User Community" entry

Languages do not fall back to each other, to avoid Chinese users landing in Discord or English users in Feishu.

```text
Switch language
   |
   v
Click User Community
   |
   +--> remote current language --> built-in current language --> entry not shown
                              |
                              v
                           open entry
```

## Current Default Entries

- The `zh-CN` default entry uses a Feishu add-friend link: `https://applink.feishu.cn/client/chat/chatter/add_by_link?link_token=47ag983c-8fcb-4d6d-814b-5395193a712c&qr_code=true`
- The `en-US` default entry uses a Discord invite link: `https://discord.gg/z9aBcQXZQ3`

So users of the Chinese UI enter the Feishu community and users of the English UI enter Discord; when the matching language is not configured, no entry is shown.

## Implementation Locations

- shared resolution: `packages/shared/src/remoteAppConfig.ts`
- Desktop platform resolution and local config fallback: `packages/desktop/src/main/desktopCommandHandlers.ts`
- Web platform resolution: `packages/web/src/communityUrl.ts`
- Help menu display: `packages/ui/src/WorkspaceHelpMenuButton.tsx`

## 2026-09: Migration to client/configs

The new Help config uniformly reads the current endpoint's `GET /api/v1/client/configs`, carrying the existing
`app_version` and `platform` parameters, strictly validating `code=0` before reading
`data.configs.feedbackUrl`. It includes `community_urls`, `feedback_url` and
`feedback_use_external_form`. The old CDN file is kept for old clients, the built-in
`config/default.json` is kept, Desktop keeps shipping it in the package, and Web keeps bundling the import.

```text
Visibility check / click entry
          |
   platform-injected HTTP request (no-store, 10-second timeout)
          |
   in-memory cache for current endpoint + version + platform (1 hour / concurrent merge)
          |
   code=0 → feedbackUrl → parse by field
          |
   valid remote value → built-in same-language default → hide community / do not open a form without an address
```

The shared reader does not write the disk HTTP cache, localStorage or a database. The Help config is a public request, carrying no
user authentication; the cache is isolated by the full request URL, and failures are not cached. Switching endpoint during a request must not write the old result
into the new endpoint's cache. Missing fields, invalid types and empty links all fall back; boolean false is a valid override value.
The desktop native Help menu and command palette keep choosing the built-in popup or the external form by the switch; the question-mark menu and the Windows
custom-drawn menu keep directly opening the built-in form. The Web's platform feedback action still opens an external address.

Web uses the same deployment endpoint config as the existing OAuth / relay, adding no remote-control RPC, Host or
Agent, and not changing the desktop continuous / web remote replayable session chains.

Verification: unit tests cover envelope, fields and language fallback, false override, HTTP/JSON/timeout failures, concurrent merge,
TTL and endpoint isolation; interaction verification covers the community external link and platform feedback actions. typecheck and lint must run,
keeping runtime request evidence. Items not run on other systems and real mobile devices must be noted at delivery.

Runtime verification: the server does not accept `platform=web` (HTTP 400 / code 3001); Web omits the optional
platform, and measurement shows the production endpoint returns HTTP 200 / code 0. Desktop keeps platform-arch.

### This Verification Result

- Shared parsing/cache, Web parsing and desktop config unit tests total 36 pass.
- `pnpm typecheck` and `pnpm lint` pass (lint has only the repo's pre-existing warnings).
- macOS Electron HC-01 passed: runtime mock of the new interface, community external link, no-store request options,
  false does not open the external form, and after switching endpoint true opens the specified feedback form.
- Windows/Linux and mobile browsers were not run on real devices; Web currently passes via request-parsing unit tests and real-interface verification.
  A cross-origin custom Web endpoint still needs the server to allow CORS, otherwise the built-in default is used by convention.
- The first E2E run in parallel with typecheck risked overwriting the out/host artifacts; after a separate rebuild the Host is normal.
  Interaction assertions wait for the actual external-link call, avoiding mistaking command dispatch completion for async action completion.

### Old CDN Chain Cleanup

The new version no longer exports the old CDN address constants and versioned URL construction function; the corresponding obsolete unit tests are deleted.
The field-parsing functions in `remoteAppConfig.ts` that are still used, and their tests, are kept.
The built-in `config/default.json` content and the Desktop/Web packaging are both unchanged; the old CDN file online still serves old versions.
This round only cleans up dead code and notes, with no interaction change; the formal HC-01 to HC-05 (8 cases) continue to cover the new chain.
