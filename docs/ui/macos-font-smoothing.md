# macOS Font Smoothing

Under Settings → Appearance → below UI font size, a "font smoothing" toggle shows, visible only on macOS desktop, with settings search using the same visibility condition. On by default (unsaved and invalid values count as on; a saved off choice stays off). Off sets no font smoothing property, letting the system decide; on applies `-webkit-font-smoothing: antialiased`. It does not disable all antialiasing and does not use `none`.

Note: when on, grayscale smoothing is used and text may look thinner. The effect varies by display.

No separate font preview row is added. The toggle takes effect immediately with no restart, and theme switching does not change the preference. It only changes the smoothing of the current app's DOM text, promising no effect on Canvas, terminal, PDF or embedded pages' own rendering.

## State and Platform Boundaries

```text
Toggle → local UI Store → local localStorage
                  ├→ Root element display marker → only macOS desktop CSS takes effect
                  └→ state: broadcast → other local windows' Stores (loop-guarded)
Reload → read the same local preference → restore the display marker
```

It reuses the existing Store's preference persistence and BroadcastService, writing no Host settings, syncing no account, delivering nothing through the remote protocol. Non-macOS desktop (including Web/mobile) never applies font smoothing even if the stored value exists or the same broadcast arrives, and shows no entry. CSS uses the local renderer's `platform-mac-desktop` marker as the effect boundary, not the remote Host's OS.

## Acceptance

- macOS desktop: on by default, on/off changes computed style immediately, preserved across reload, findable in settings search.
- Multiple local windows: changes follow the same preference, and a received broadcast is not re-sent.
- Windows/Linux/Web: the entry is hidden and a leftover preference does not affect computed style.
- Operable in Chinese and English, dark and light themes and narrow layouts; the note text does not overflow horizontally.
- Desktop candidate case `settings/appearance/manual-review/pending/macos-font-smoothing.test.ts`; browser acceptance only proves the component and platform-marker isolation, not other operating systems' GUI or real phones.

Verified: macOS desktop run `desktop-e2e-20261111-082725-093` 1/1 passed, covering default on, settings search locate, off and reload. Browser acceptance covered the real Store and appearance component toggle, multi-window broadcast loop-guard, theme/language/width and non-macOS platform-marker isolation; other OS GUIs and real phones were not tested.

Repeatable command (this scenario calls no model):

```bash
node --test packages/ui/test/browser/manual-review/pending/font-smoothing.test.mjs
E2E_PROVIDER_HTTP_MODE=replay E2E_PROVIDER_REPLAY_FIXTURE_PATH=packages/desktop/test/e2e/fixtures/upstream/common.json pnpm --filter @spark/desktop exec wdio run wdio.conf.ts --spec ./test/e2e/settings/appearance/manual-review/pending/macos-font-smoothing.test.ts
```
