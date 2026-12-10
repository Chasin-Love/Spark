# Built-in plugin icons

The built-in plugins' store info is defined in
`apps/spark-cli/packages/bootstrap/src/app/official-plugin-definitions.ts`. Each
`listing.icon` uses the official plugin asset CDN:

```
https://cdn-forge.z.ai/forge/official-plugin/assets/<plugin-name>/icon.png
```

Exception: some official plugin icons ship with the client instead of the CDN: `packages/ui/src/lib/pluginIconSource.ts`'s
`OFFICIAL_PLUGIN_ICON_BY_ID` matches by full stable ID to `packages/ui/src/assets/plugin-icons/<name>.png`
(currently plugin creator, PDF, documents, slides, spreadsheets, image search, design, Visualize). The built-in 「设计」 (design) plugin
(`design@spark-plugins-official`) has no `listing.icon` and no `design/icon.png` on the CDN, relying only on the local asset here (2026-11-06).

Visualize (`visualize@spark-plugins-official`) uses the local `visualize.png`: blue-teal rounded bars with a rising curve, the image carries its own opaque light-blue background, and the outer rounding is still clipped by the shared container.
The store list, details and other shared icon entries use the same asset by full official identity; same-named plugins from personal sources do not match.
Keep the existing icon sizes and containers, keeping original image colors in both light and dark themes, no inversion. Acceptance checks at 390px / 1200px,
Zai Light / Zai Dark cover image loading, detail icons and small-size recognizability.

`computer-use` reuses the published `assets/forge-cua/icon.png`. After the plugin ID changed from `forge-cua`
to `computer-use`, the CDN asset directory keeps the old name; never build the not-yet-published
`computer-use/icon.png` from the plugin ID (it returns 404). Icon paths and plugin IDs can be maintained independently.

Asset files come from `assets/<plugin-name>/icon.png` in the `forge-plugins` repo; that repo's
`main` branch release pipeline syncs the assets directory to the CDN. Icons use HTTPS URLs to satisfy the client's
trusted image address validation. PNGs must use transparent backgrounds and keep the original Figma colors; the store uses the semantic
`bg-hover` container to host icons and no longer inverts the whole image for dark themes, avoiding brand colors like Android, iOS, Spark
being distorted under dark themes. The Installed Strip must also not apply transparency to the whole avatar based on plugin enabled state;
enabled state is expressed by the management view. If the asset request fails or no icon is configured, the plugin store keeps showing the default icon.

The Installed Strip in Figma node `5080:5352` defines the built-in icons' visual contract: a 36px rounded container
centering a 24px glyph inside. The built-in plugin definition order and the icon order must stay consistent:

1. `android-emulator` → `android`
2. `document-skills` → `dotpoints-01`
3. `ios-simulator` → `ios`
4. `restore-legacy-sessions` → `Frame` (arrow over archive box)
5. `skill-creator` → `Frame` (cube)
6. `forge-guide` → Spark logo
7. `design` → not in that Figma node (exception): the glyph is a swatch image provided separately by the designers, shipped with the client at
   `packages/ui/src/assets/plugin-icons/design.png`; see the 「随客户端打包」 (shipped with the client) exception above

When the Installed Strip sorts, built-in/inline plugins must rank as a group before marketplace-installed plugins, stably sorted by display name in the current
language; the remaining marketplace-installed plugins keep sorting by install time descending. Sorting relies on the runtime
`source`, never inferring built-in identity from a missing `installedAt`.

Current built-in plugins: `android-emulator`, `document-skills`, `ios-simulator`,
`restore-legacy-sessions`, `skill-creator`, `forge-guide`, `design` (icon is a client-local asset, see the exception above).
