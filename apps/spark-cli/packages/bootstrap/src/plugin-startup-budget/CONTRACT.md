# Plugin Startup Budget

This module is the budget-state implementation of the process plugin preparation owner, and does not create a second plugin cache or persistent state. The entry `createPluginStartupBudget` only receives the timeout length and the cancel callback. `resolvePlugins` wraps the seed and discovery, and returns the full result or an empty plugin result with stable diagnostics.

Concurrent calls share the deadline; after all batches complete the timer is released. After any batch times out, degraded stays until the process is released, and later calls do not execute the resolve callback. A late result and rejection are observed, but cannot re-enable the plugins. dispose rejects the unfinished waits and clears the timer.

The budget is a soft cap when the event loop can be scheduled, and cannot terminate system kernel IO; the transaction wrap-up of a directory replacement/rollback is the responsibility of the original seed owner. The caller's onTimeout must cancel subsequent IO and safely publish a notice.

For the regression see bootstrap/tests/bundled-plugins-resilience.test.ts; for the product convention see docs/workspace-capability-discovery-cache.md.
