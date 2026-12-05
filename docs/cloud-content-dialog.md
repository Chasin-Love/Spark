# Shared Content Dialog and Hero Resources

Last updated: 2026-09-10. Scope: client shared components and Hero resources; production campaign integration and Banner semantics are in [marketing-touch-client.md](marketing-touch-client.md); the operations console is not covered.

## Current implementation

Banner presentation supports the host visual message `{channel:"zcode-cloud-hero-v1",type:"hover",instanceId,hovered:boolean}`, sent only after ready, and false when motion is reduced. It is not a business action; the iframe stays unfocusable, receives no native pointer, and ignores in-bundle actions. The dialog Hero does not receive this bridge and still uses native interaction. See the Marketing Touch Banner hover bridge spec for details.

The close button uses a media overlay color scheme independent of the Hero/App theme: a black 50% opacity background with a white X and no border; the hover background deepens to black 65%. It stays circular at its original size, and the focus/close/reporting paths are unchanged; no new server fields, and no changes to Banner or the global Dialog.

- `CloudContentDialog` is the shared display shell, consuming title, description, hero, buttons and actions. It is shared by Marketing Touch's standalone Popup and the success result dialog.
- The App no longer provides a temporary Mock entry or a delivery RPC; the test server independently provides valid payloads and ZIP fixtures.
- The Desktop local host downloads, verifies, safely extracts and caches, serving resources through a random-lease loopback URL; the iframe keeps `sandbox="allow-scripts"`.
- image/video/lottie/interactive_bundle are all implemented. Lottie uses the pinned 5.13.0 light canvas build, loaded on demand.
- The App's bottom-left entry now connects to Marketing Touch; the success dialog takes the campaign's `success_popup`, and the Hero ZIP comes from the server-granted URL/hash. The old Weekend Banner/result dialog adapter has been deleted, and Hero construction fixtures remain only in test/helpers, outside the App.
- `mocks/weekendPlanResultDialog.zh-CN.json` is a **content template** without bundle metadata; it becomes a valid HTTP response only after the mock server injects the real ZIP fields.

## Usage and verification

The App uses Marketing Touch GET delivery; there is no longer a "content Mock" button, and it does not read `CLOUD_CONTENT_MOCK_ORIGIN`. CloudContentService only handles readPublishedMedia / prepare / release of authorized resources, and no longer exposes the status / load / clear debug RPCs.

The Hero ZIP and HTML source resources are now maintained by an independent production workspace, and the old resource directory in the App repo has been archived and removed; see [resource production migration](weekend-banner-resource-bundle.md#2026-09-12-制作工作区迁移) for the location and verification commands. The automation test server `packages/desktop/scripts/cloud-content-mock.mjs` and its fixtures are kept, invoked only by tests or run standalone, and are not part of the App startup path.

Interface fixture test: `node --test packages/desktop/scripts/cloud-content-mock.test.mjs`. App verification uses `marketing-touch-delivery.test.ts`, asserting both that the old entries are gone and that the authorized ZIP/reporting flow works. The old preview panel's dedicated UI unit tests and E2E are retired; the historical code can be recovered from Git.

## v1 field contract

The authoritative definition is the Zod schema in `packages/shared/src/cloudContent.ts`; UI types are derived from it, and no second set of wire types is maintained.

| Field | Consumers and constraints |
| ------------------------- | -------------------------------------------------------------------------- |
| schemaVersion | Must be 1 |
| id / revision | Non-empty content ID (up to 128 chars) / positive integer version; isolates Dialog instance async state |
| kind / locale | campaign, feature, notice / zh-CN, en-US; do not inject campaign business by kind |
| dialog.title | Plain text, 1-500 chars |
| dialog.description | format, text; text up to 20,000 chars |
| dialog.hero | Four-variant union, see the table below |
| dialog.buttons | Up to 4, unique IDs; label up to 200 chars; variant is primary/secondary/link |
| button.actionId / actions | References must exist; actions up to 16; only registered host handlers may execute |

| Hero type | Fields |
| ------------------ | -------------------------------------------------------------------------------------------- |
| image              | src、darkSrc?、alt、fit?                                                                     |
| video              | src、darkSrc?、poster、autoplay?、loop?、muted:true、fit?                                    |
| lottie             | src、darkSrc?、autoplay?、loop?、speed?（0.1–4）、fallback?                                  |
| interactive_bundle | runtime:zcode-hero-sandbox-v1、bundle、viewport:{aspectRatio:"4:3"}、data、events、fallback? |

A bundle must include `format:"zip"`, `url`, `entry` and `sha256` (64-char lowercase hex); `sizeBytes` is optional, and when present must be a positive integer matching the actual size. The server-side Marketing Touch has no size field; the actual byte caps on download and expansion are still enforced. The HTTP mock uses real computed metadata and cannot pass verification with a placeholder hash.

`resolvedUrl` is **not a cloud field**, and the shared schema strips it; only the host sets it after a successful prepare or a trusted resource adapter built into the App. An interactive Hero without resolvedUrl shows only the fallback/placeholder and never loads bundle.url directly.

data is a credential-free JSON object serialized to at most 64,000 chars; events is a display-event map of at most 16 entries. URLs must be absolute HTTP(S) without username/password; dev sources may use loopback HTTP, and production resources must match the URL/hash of a host-verified campaign grant.

### Description

- `plain_text`: displayed as plain text.
- `html`: simple HTML; supports p/br/b/strong/i/em/u/s/ul/ol/li/code/a/span/time, plus h1-h6/blockquote/pre/hr/del/table/thead/tbody/tr/th/td.
- `markdown`: supports paragraphs, headings, emphasis, lists, quotes, code, links and tables, rendered by the shared safe renderer; inline HTML is shown as text.
- Marketing-adapted `formattedTitle` / `formattedLabel` (UI-only fields) keep format/text and support the same three formats as description. Titles/buttons convert block nodes to spans and links do not become interactive; old title/label string calls stay compatible.
- class is kept and merged with the default Tailwind classes, and only compiled classes take effect; style is filtered by the cloudDescriptionStyle property/value rules. id, event attributes, images, script, iframe, forms and SVG are rejected. Unsupported elements and their subtrees are dropped.
- After inert template parsing, React whitelist nodes are rebuilt; remote DOM is never inserted directly into the visible page. Depth is capped at 32, falling back to plain text beyond that.
- Links keep only HTTP(S) href/title and open through the host open_external handler; without that capability they degrade to text.
- Default typography uses the client theme; allowed class/style values may override it. Weekend dynamic entitlement and time values are escaped before being composed into HTML.

### Actions

close closes the current instance; dismiss_content is handed to the injected handler and closes on success, and production account/revision rate limiting is not implemented. navigate only accepts model_settings/plugin_store/settings; copy_text, open_external and claim_plan all require host-injected capability, and the shared component does not directly access platform or business services.

Buttons display in payload order; a missing handler disables the button; single-flight per instance; failures give feedback and are retryable, and close always works. A successful copy shows the host-localized label without modifying the payload. After close/reopen, old Promises must not affect the new instance. Closing a controlled dialog restores focus to the open source still on the page.

## Architecture and sequence

```text
App -> Marketing Touch GET -> DTO/schema -> authorized URL/hash
  -> prepare(bundle) -> download -> SHA-256 -> safe extract -> host cache
  -> lease scoped URL -> shared Dialog -> sandbox iframe -> init -> ready
                              | title / HTML / buttons          | display interaction
                              v                           v
                         inject host handler             iframe internal DOM

close -> invalidate this instance's requests -> destroy/remove iframe -> release lease
late old request -> release its lease, do not reopen the dialog
host exit -> cancel download -> close resource HTTP -> release lease -> delete own cache dir
```

Main does not carry the resource download/extraction business. Services are injected through ServiceCollection/RPC, and the UI accesses them through hooks. Resources are unrelated to workspace/task: they are not written into project directories, not sent to remote workspaces, and do not create another Agent.

### Cache and resource URLs

The actual Desktop directory:

```text
<Spark data base>/.spark/v2/cache/content-bundles/<host-instance-uuid>/
  staging/<unique-attempt>/
  <sha256>/index.html
  <sha256>/.bundle.json
```

The normal user data base is the user directory; E2E uses the runner's isolated directory. Each host owns its root exclusively, and reopening the same host reuses it; different hosts do not share in-memory leases. **The cache does not promise reuse across App restarts.** A normal exit deletes its own directory, and crash leftovers are not casually cleaned by other active hosts.

- ZIP up to 8 MiB, expanded up to 32 MiB, single file up to 8 MiB, 128 entries, cache budget 128 MiB.
- Downloads take at most 30 seconds, at most 3 redirects, with per-hop origin verification; the actual byte count must match the declared one.
- Reject absolute paths, path traversal, backslashes, Windows reserved names, symlinks, duplicate paths/case conflicts, and cache manifests bundled inside the package.
- Independent staging, atomically promoted after full verification; a cache hit re-checks the manifest and file digests.
- acquire/read/release/clear are serialized inside the service; cleanup skips active leases; after release, cleanup runs by budget/LRU.
- HTTP listens only on a random 127.0.0.1 port, paths start with an unpredictable lease, and only files in the manifest are served. After release the original URL returns 404.
- CSP forbids connect/frame/object/form, and scripts run only in the sandbox without same-origin; responses carry the correct MIME, nosniff/no-referrer/no-store.
- yauzl stays a Desktop external runtime dependency, avoiding the startup failure that ESM-inlining its CommonJS require("fs") would cause; the packaging verification includes this module.

### Hero lifecycle and isolation

Fixed 4:3 Hero area, 480px dialog cap, narrow-screen adaptation and vertical scrolling. Video is muted/playsInline, and pauses when hidden/reduced-motion/closed; Lottie is destroyed on close, JSON is capped at 2 MiB, 50,000 nodes and 40 layers, and external images, fonts and expressions are forbidden.

The interactive resource keeps the starfield, ticket, entrance, idle pressure-sense, pointer tilt, click flip and Replay. After load it sends init (instanceId/theme/locale/reducedMotion/data); no ready within 5 seconds falls back. Messages are accepted only from the current contentWindow + instanceId + channel; unknown display events are dropped. iframe display events are not connected to the business action dispatcher.

The entitlement icon uses the user-provided Lucide Gift SVG (three paths and one rect), no longer the character ◇. The SVG is inlined into the resource template and cloned per entitlement row; 12×12px, stroke=currentColor, reusing the ticket-accent theme color, aria-hidden=true; copy keeps using textContent, and remote strings are never executed as SVG/HTML.

Historical Gift build artifact: `marketing-touch-weekend-v3/weekend-plan-hero-v3.zip` in the archive, 7041 bytes, SHA-256 `6cfaae6807b181c3c38eb1be1f3f8a348a2eb67e940495f864b35e3ccf8067c0`. The delivery example and old v1/v2 in the same directory are also kept in the resource production workspace archive, and still need the server URL/hash or asset_id replaced after upload; it is not the current build output.

Gift verification: the newly added SVG path assertion failed before the change and passed after, along with 10 related unit tests and 5 macOS App E2E tests. The visibility assertion waits for the entrance to finish, avoiding misjudging the front face temporarily hidden mid-flip as a missing icon; the dual-theme flip, replay and reporting regressions are kept. Type/E2E-type/architecture checks pass, Lint has 0 errors / 46 pre-existing warnings, and other platforms have not been accepted on real devices.

Weekend Hero animation fix: the in-bundle JS is the sole owner of animation state. When the entrance finishes or is interrupted by a click it cleans up is-entering, and the native Y-axis backplate is hidden only during the entrance, never permanently visibility:hidden; the front face, native back face and entrance backplate reuse the same background color and ticket-notch mask. Replay first cancels the previous animation and pressure-sense, then starts a new entrance; rapid repeated replays do not stack animations. When hidden or under reduced motion, no idle RAF is scheduled, and it resumes when visible again; destroy cancels animations, and resource messages are accepted only from the parent.

```text
init/replay -> cancel old animation -> entering -> animationend -> idle
entering/idle -> click -> clean up entering state -> rotateY(same-color backplate) -> idle
visibility=false/reducedMotion -> stop RAF; destroy -> stop all animations
```

This round does not redesign the starfield or change the marketing interface. It stays compatible with the existing init/data/theme protocol, and the App's plan display data mapping is kept for now; it does not claim pixel-level parity with the original React Hero. The output is a new-directory ZIP with matching metadata, and the old bundle is kept; after the server uploads the new bundle, the new URL/hash must be synced. Verification covers the left/right 180-degree mid-frames after entrance, dual-theme backplates, replay, and the App success dialog/reporting path.

Verification (2026-09-10): the old resource's 4 lifecycle unit tests failed, and the App test reproduced the entrance state not finishing; after the fix, 9 related unit tests, 2 HTTP fixture tests and 5 macOS App E2E tests pass. Light/dark themes and left/right 180-degree mid-frames all show a visible same-color backplate, and front/back masks match. Type, E2E-type and architecture checks pass, Lint has 0 errors / 46 pre-existing warnings. No Windows/Linux/phone real-device or manual pixel-level acceptance was done, and the E2E stays pending.

Historical artifact: `marketing-touch-weekend-v2/weekend-plan-hero-v2.zip` in the archive, 6707 bytes, SHA-256 `db3acb08ba1aae3f74e8735774217a5c8c295ecb34b9268b53f9a48b25ca2712`. The readable index.html, metadata, delivery example and old `marketing-touch-weekend` bundle in the same directory are all kept in the resource production workspace archive; the ZIP source matches the source at the time and no longer represents the latest source. The example CDN URL, plan_id and asset_id still need to be filled in after upload and do not mean they are deployed.

Campaign JSON fetch/validation failures follow Marketing Touch's failure policy; resource preparation failures still show the verified title/description/buttons. Runtime errors degrade the Hero without blocking close.

## Multi-platform and launch boundary

The shared UI and the App-bundled HTML can be reused by Desktop/Web/phone; phone narrow screens use the same components. The App's temporary development preview entry has been removed. Web/mobile **must not use the Desktop loopback URL**; unresolved remote bundles use the fallback/placeholder and do not execute the ZIP.

Real ZIP resource hosting for Web/phone is not integrated; the Desktop campaign client is connected to Marketing Touch, but the real backend is still pending joint debugging, so Desktop E2E passing must not be described as full-platform cloud launch. This does not change desktop continuous / web remote replayable, owner/lease, workspaceIdentity or the Agent protocol; the resource lease here is not the task owner lease.

Separately accepted before production: trusted HTTPS/CDN publishing auth, signing, account isolation, campaign rate limiting, gray release/rollback and Web resource hosting. SHA-256 only proves byte equality, not publisher trust.

For the full phase plan and acceptance records see [cloud-content-dialog-plan.md](./cloud-content-dialog-plan.md).
