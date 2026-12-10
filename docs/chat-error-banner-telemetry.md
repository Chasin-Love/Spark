# Chat Error Banner Telemetry (V4 migration pending)

`chatErrorBannerTelemetry.ts` currently has only helpers/tests and no V4 production call sites; error banner impressions, CTA clicks and dismissals must not be treated as reported.

When rewiring, deduplicate by V4 error fingerprint and pane lifecycle; reporting must not repeat with render count, and it must be verified under both the desktop and mobile delivery profiles. Until production wiring is done, monitoring dashboards must mark this data as missing.
