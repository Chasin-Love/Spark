# Provider Research

Research holds the code facts that back design and implementation judgment. It does not define the target architecture; as code keeps evolving, each research note should keep its investigation date and applicable scope.

| Topic | Status | Purpose |
| --- | --- | --- |
| [`todo154-start-plan-independence-impact.md`](./todo154-start-plan-independence-impact.md) | Pre-implementation investigation archived; new implementation and verification moved to Todo154 §8 | Records current/auth restrictions, Session/draft writeback and standalone-config differences, I27 correction and the submit-recommendation entry, backing Todo154 |
| [`builtin-online-release-review-2026-09-11.md`](./builtin-online-release-review-2026-09-11.md) | Research complete, fix pending | Live CDN field measurements, Standalone update stalls, body-timeout reproduction, cache/version/per-end effect review; implementation belongs to Todo117 |
| [`embedded-search-provider-dependency.md`](./embedded-search-provider-dependency.md) | Research complete | Proves Embedded Search's Provider Connection dependency can be removed |
| [`reasoning-config-to-wire.md`](./reasoning-config-to-wire.md) | Research complete, migration not implemented | Restores the full current-state mapping of reasoning level, provider options and final request fields |
| [`m2-registry-aggregation-and-refresh.md`](./m2-registry-aggregation-and-refresh.md) | Historical current-state research; conclusions entered Design/M2, remnants in Cleanup | Restores the pre-M2 Registry build, push, cache and refresh chains across Host, Core Worker and Renderer |
| [`account-provider-facts-and-auth.md`](./account-provider-facts-and-auth.md) | Historical current-state research; Account boundary decided and implemented | Separates Plan static config, account access scope and request auth, and locates the account access identity Model must pin |
| [`legacy-model-provider-service-call-map.md`](./legacy-model-provider-service-call-map.md) | Historical call surface; main consumers migrated, remnants in M2 Cleanup | Groups old IModelProviderService methods by Settings, Selection, Account, Connectivity and Worker Bridge |
| [`provider-config-schema-and-builtin-glm-draft.md`](./provider-config-schema-and-builtin-glm-draft.md) | Historical design draft; config structure entered Design | Summarizes the Provider access/api dual dimensions, Account Access Overlay, each Builtin Provider, plus GLM-5.2, GLM-5.3,GLM-5-Turbo 的协议配置 |

When reading candidate names and historical judgments in research notes, follow the "conclusion destination" at the top of each note; the currently valid target is always maintained by [`../design/design.md`](../design/design.md).
