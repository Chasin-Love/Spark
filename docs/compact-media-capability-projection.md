# Compact media capability projection

## Problem

A normal model request projects history messages by the execution model's input capabilities before the provider call; when
`properties.input_format.support_image === false` or `support_pdf === false`, the matching media blocks are replaced by explicit
text placeholders. Although the Compact summary request reuses the MCS / system-reminder provider-message
projection, it previously skipped the media capability projection, so a text-only model failed with
`invalid_model_request` when it received historical media blocks.

## Semantics

```text
RuntimeMessageEntry history
        |
        v
prepareRuntimeProviderRequest (with the compact prompt passed in)
  - attachment / reminder ordering
  - MCS or <system-reminder> projection
  - compact prompt and cache control
        |
        v
project media capabilities by the compact execution model
  - support_image === false -> image replaced with the standard omitted text
  - support_pdf === false   -> PDF replaced with the standard omitted text
  - true                    -> first request keeps the media
        |
        v
existing media_too_large degradation (retry only after failure)
        |
        v
Compact ModelRequest event and provider request
```

- Manual, automatic and Reactive Compact must pass through the same projection boundary.
- Capabilities must come from this run's `compactModel.properties`, never falling back to the conversation default model or the parent turn's old snapshot.
- The `ModelRequest` event must record the projected provider-visible messages.
- Capability projection happens before the first request; it must not rely on retrying after an `invalid_model_request` failure.
- The existing `media_too_large` retry semantics are unchanged: with capability `true` the first request keeps the media,
  and only after the provider explicitly reports media too large does it retry with the compact-specific short placeholder.
- Compact keeps its own stream/non-stream fallback, summary output cap, tool surface,
  cache-control and prompt-too-long reselection logic, and is not wholesale moved onto the normal turn's model request function.

## Acceptance

- When a text-only model faces an automatic Compact with historical images, the request contains no `image` block and includes the standard
  `Media omitted from provider request` text, and Compact completes normally.
- With `input_format.support_image: true`, the first Compact request still keeps images. Active Model Properties are the full truth;
  there is no “能力未知” (capability unknown) runtime state.
- Image and PDF capability projections both use the shared helper; the existing `media_too_large` two-phase request tests keep passing.
