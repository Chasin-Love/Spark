# Store Listing metadata lives in the marketplace catalog layer; at display time the catalog wins and the manifest is the fallback

The plugin store redesign needs display metadata such as icon, hero image, example prompts and privacy/terms links. We decided to put these fields in the **marketplace catalog** (the marketplace.json entries) rather than in the plugin package's plugin.json: the official CDN can adjust the store presentation (including the featured list) by changing only the catalog JSON, with no need to repackage and release zips; the built-in plugins' catalog is generated from the in-repo `official-plugin-definitions.ts`, with fields likewise filled in-repo. At display time the catalog listing fields win, and when missing they fall back to the author/homepage already in plugin.json -- so even plugins from personal sources that never wrote a listing get a developer/website info row for free.

## Considered Options

- **Embedded in the manifest** (listing written into plugin.json): changing one author name or one image means re-releasing the zip + changing the sha256, an unacceptable operating cost; personal-source plugins still would have no icon, so the problem is not solved.
- **A standalone listing service/API**: one more network dependency and failure mode; the catalog JSON is already the place that describes each plugin, so it is unnecessary.

## Consequences

- The CDN marketplace.json and the built-in seed generation logic become the source of truth for store presentation; the wire types (AvailablePluginSummary etc.) must pass the listing fields and the manifest fallback fields all the way through to the UI.
- The same information may exist in both places and disagree (the catalog says author A, the manifest says B) -- per this decision, the UI always trusts the catalog.
