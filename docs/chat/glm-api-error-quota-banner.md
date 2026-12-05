# GLM API Error Quota Banner (pending V4 migration)

The old chain offered model-settings, upgrade or recovery CTAs for GLM quota/API errors. The current V4 composer uses the generic `ChatErrorBanner` and has not yet reconnected those dedicated CTAs and suppression rules.

So the current behavior is to show the generic error from the projection and allow local dismiss; the dedicated quota experience in this document's title cannot be promised. A later implementation should use structured fault codes and provider/entitlement state, not error-copy matching.
