# Spark Client Scenes API

## Goal

The App service layer registers the Spark Client Scenes API, letting later scene consumers read server-side scene config through the unified
`ApiClient` request exit, avoiding business code hardcoding test domains or bypassing Spark
common-parameter injection.

## Request Contract

- Method: `GET`
- Path: `/api/v1/client/scenes`
- Test environment example: `https://forge.z.ai/api/v1/client/scenes`
- The URL must be built with `buildRuntimeForgeApiUrl(process.env, path)`, so production, test and
  runtime endpoint override keep following the existing environment switching rules.
- The caller must issue the request through the injected `ApiClient`. `NodeApiClient` uniformly injects source common params, device identity and request id when a request hits the current Spark
  endpoint; the caller must not handwrite these again
  headers。
- This API requires no new query parameters or Authorization header.

## Response Boundary

A successful response uses `ClientSceneResponseBody<ClientSceneConfig[]>`: `{ code, msg, data }`.
`data` is the server-dynamically-delivered scene array, allowed to be empty. The Service layer does not interpret concrete scenes; each UI consumer
only matches the scenes and option keys it declares; unknown config must be ignored.

- `ClientSceneConfig`: `namespace`, `scene`, `options`; `created_at` / `updated_at` optional.
- `ClientSceneOption`: i18n `contents`; `prompts`, `items`, `templates` and cascade filtering's
  `refer` / `cascades` are optional per scene.
- `ClientSceneItem`: i18n `contents` / `labels`; `descs`, finish events, Lucide icon names, compat-kept
  `imgs` and share links optional per scene.
- `on_finish`, `img` may be absent or `null`; `imgs` and its `cn` / `en` are all optional fields.

## Scope

The App service layer exposes a read-only query via the standalone `clientScenesService.list()`; internally the service uses the unified
`ApiClient`; the UI does not call `fetch` directly, nor touch Host endpoint constants.

The Renderer's multiple React consumers read the same raw via the shared `useClientScenesResource()`
`ClientSceneConfig[]`. This resource uses SWR's renderer-memory cache, with the currently injected
`IClientScenesService` instance as the authority isolation boundary: concurrent mounts with the same Service instance issue only one
`list()`; after Service/Host attachment replacement a new cache key is used, old authority results are not reused.
The cache is not written to localStorage, automation, off-peak or session persistence.

Template config is low-frequency-update data. Successful results are directly reused within a 10-minute dedupe window; no polling, and window refocus or
network recovery lets SWR revalidate outside the window. On cold start without cache, consumers enter loading; with existing cache they immediately show
last-known-good data and revalidate in the background when needed, not falling back to a skeleton. Network errors or `code !== 0` both count as this revalidation failing:
keep the existing cache; only a cold-start failure degrades to an empty catalog, and must not block Composer or manual task creation entries.

On Desktop macOS, clicking the close button hides the main window instead of destroying it; the renderer and its in-memory cache stay alive. The shared resource layer
must listen to Page Visibility: only an actual `hidden -> visible` transition marks the current Scene cache stale, merged with
Service authority + SWR cache authority into one forced revalidation; ordinary focus without hiding still follows the 10-minute throttle.
Forced revalidation bypasses the dedupe window, but keeps showing last-known-good during the request, and failure does not clear the existing catalog. Web tabs and
phone browsers resuming from background use the same semantics; only-first visible, repeated hidden or repeated visible must all issue no extra request.

`ConversationDraftSuggestedPromptsContainer` calls
`clientScenesService.list()` after the current workspace RPC is ready, and maps `options.prompts.items` of `scene === "draft-suggestion"` into suggested prompts;
the old `ai-writing` is no longer a fallback for this entry.
Mapping details and failure boundaries are in `docs/ui/conversation-draft-suggested-prompts.md`.

`AutomationsSection` and `OffPeakNewTaskEntry` also consume two explicit scenes:

- `scheduled-task`: a prompt item's `labels` is the title, `contents` is description/instructions;
  `defaults.cronExpr` back-references `options.cronExpr.items`; cron only takes the referenced item's `contents`,
  the UI first validates Service legality and the Automation editor's lossless round-trip ability, then displays with the local schedule descriptor, ignoring cron item `labels`.
- `off-peak-task`: a prompt item's `labels` is the title; only the New task homepage card description prefers
  `descs` by locale, falling back to `contents` when the corresponding language is missing or blank; the Automations card description and the created draft's
  instructions always take `contents`;
  Automations only shows the remote catalog and shows "No available templates" when empty; the New task homepage appends local
  Customize after remote mapping, not appending again if the remote catalog already contains Customize.
  Customize's stable title and description only go through intl at render time via `offPeak.newTask.template.customize.title` /
  `.description`; the catalog mapping no longer keeps another copy of cn/en copy.

The prompt items of `draft-suggestion`, `scheduled-task` and `off-peak-task` all interpret `img` as a Lucide
canonical name (kebab-case, e.g. `file-text`), never again requested as an image URL. The homepage and Automations panel
dynamically load SVGs by name; icons use `currentColor` to inherit the semantic text color of their icon slot; when `img` is missing, blank, a name outside
the current Lucide version, or module loading fails, fall back to each entry's existing local Lucide semantic icons. `imgs` does not participate in these
entries' icon selection.

```text
ClientSceneItem.img
  -> trim + Lucide canonical name allowlist
     -> known name ----> dynamic Lucide SVG ----> currentColor
     -> missing/unknown/load failure ----------> surface-local Lucide fallback
```

Prompt items whose `labels.cn` / `labels.en` are both empty in either scene must be rejected, not entering cards or create forms.

Both only provide candidate templates. A click only copies the current locale's plain strings into the form draft; scene/item/default
metadata does not enter automation or off-peak persistence. Request failure must not block manual creation.

```text
React consumer mount / workspace attachment change
  -> useClientScenesResource(service authority)
     -> cache hit --------------------------> immediately return last-known-good scenes
     -> cold miss -> SWR dedupe -> clientScenesService.list()
                                  -> Host ApiClient + Spark common params
                                  -> GET /api/v1/client/scenes
  <- success: update shared in-memory cache -> each consumer maps its own scene independently
  <- failure: warm cache keeps old value; cold cache returns empty catalog
  -> Service authority switched: late results for the old key must not enter the new key
```

This round does not change the session, stream or workspace state chains of Desktop/Web/phone remote control. Desktop-local
workspaces and desktop-attached remote workspaces both use the desktop Host's app-global scenes
service; server remote uses the server-authoritative service.
