# Todo105–113 batch implementation and delivery re-review

2026-09-10. Scope: 105, 106, 107, 108, 110, 111, 112, 113; 109 keeps its completed migration semantics, 102 keeps its existing under-testing, and 101 Draft is not implemented.

## Per-item conclusions

| Todo | Implementation and evidence                                                                                                                     | Abstraction and boundary re-review                                                                                                                                   |
| ---- | ------------------------------------------------------------------------------------------------------------------------------ | ------------------------------------------------------------------------------------------------------------------------------------------------ |
| 105  | the four personal/team Account lists keep only 5.3/Flash; actual published config, Settings/Registry member tests              | model-specific rules are not deleted, manually added 5.2/Turbo still resolve; Start, idle-time, and historical selections unchanged                                                                        |
| 106  | Sonnet 5 no longer wrongly enables MCS; Opus 4.8 enables it model-level; plain-plan/Start/idle-time URLs each get independent rules; real SDK captures the system/search wire | Runtime does not restore domain special-casing; Personal can override; plan media capability is not extended to plain 5.3 or idle-time                                                                     |
| 107  | Provider outer enabled, three-color light, delete three-state feedback with retry, connection-test success close button, vertical drag, Key URLs for all 17 templates | the Resolver is the sole admission source; no per-model disabling, no unbinding, no selection clearing, no reclaiming bound Models; the Team menu queries the Settings View by concrete ID and does not use its inherited personal Provider        |
| 108  | the Verifier inherits the bound model's reasoning level, output uses the model's cap; 5 real Runtime/Adapter request tests     | other low-cost auxiliary calls unchanged, no special-casing in the generic Factory                                                                                                |
| 110  | Guide still re-resolves; comparing the old Loop Model with the new full Selection decides System rebuild; 9 real Runtime request tests | after a config change with the same selection the actual output cap updates, and System is not rebuilt by the switch logic; Session and Loop are not mixed; the existing frozen-output-style issue on real model switches is not expanded into this fix                          |
| 111  | plain/plan × BigModel/Z.ai four templates; added zhipu-coding-plan-api-key; dual-domain manual plans enter safety validation, plain API does not; SDK/switch/cache tests | existing instances are not migrated; plain API search stays off; Key saving keeps the new type; the existing safety validation, config dispatch, and account validation paths are still reused                                                |
| 112  | official GLM lists, exact rules, and Start list normalization; Subagent/Bot/Wiki imports get deterministic renaming; SQLite 0021 and App 0003 incremental migrations | old migrations/checksums untouched; old fields, times, bodies, historical sources, and idle-time Tickets untouched; bad JSON/missing fields do not crash, rollback-and-re-upgrade does not resurrect old selections; custom/unknown models are not guessed     |
| 113  | GPT-6 Astra, Fable 5.1, DeepSeek Flash; aggregation templates only add verified IDs; 16 SDK protocol/level cases               | new-model rules do not extend old Pro/proxy alias vision; Fable adaptive + auto tools + JSON Schema, reusing the cross-model thinking cleanup; no forced tool calls or new beta special-casing |

## Key chains

```text
toggle -> existing Personal Overlay transaction -> ProviderConfigRule.enabled
     -> same config snapshot serialized/dispatched -> Resolver -> Settings View / Registry
                                          |                 |
                                       gray/yellow/green  new Model admission
bound Model ---------------------------- keeps original execution

manual plan Key -> shared Key config/save -> explicit access type safety-validated admission
                                 -> existing toggle/official-version request safety validation -> SDK request
```

The config layer uniformly defaults to enabled=true; the UI only projects enabled/executable. No new sync system, send barrier, account query, or Runtime is added. The desktop continuous / phone replayable boundary is unchanged, and the remote still uses the target Host's config without falling back to local.

## Verification and limits

- Final merged batch: 105 test files, 1091 unit tests, all passing; covering Provider/Account services, config rules, database and file migrations, request safety validation, and the settings UI. Final typecheck, lint (41 pre-existing warnings, 0 errors), and architecture checks (0 for both baseline/new) passed.

- The first pre-push full check found one old `legacyProviderUpgrade` test still requiring the template to return lowercase `glm-5.3`, contradicting Todo112's settled official ID. It was only updated to `GLM-5.3`, keeping the original assertions on Key, old files, later edits, and no duplicate import; old Provider migration semantics were not adjusted through this.

- The Provider/config/migration/settings first group's 507 tests passed; the extended services and UI set's original 523 passed, with 3 old expectations re-verified after this batch's adjustments. Account combinations and the Team status light have their own regressions.
- Adapter 6 files 42 tests passed (dual-domain safety validation, MCS, DB rollback, Verifier, new models); new-model auto tools/JSON Schema and reasoning history 2 files 41 tests passed. Guide 9 tests passed, and the previous batch's Runtime/tool-loop 186 passed. The sets overlap, so no independent total is claimed by addition.
- The shared request safety validation's Key isolation, concurrent merge, failure degradation, no-degradation on Abort/credential errors, and dynamic switch tests were re-verified; no real Keys or paid models were used.
- Added `packages/ui/test/browser/manual-review/pending/provider-settings-batch.test.mjs`: real components + isolated service adapters; 390px/Chinese/light and 1200px/English/dark passed, covering grouping, non-empty Key entries, enabled saving, dragging, delete-failure retry, and success close. It is not shared-host real-machine proof.
- Updated settings-ui-polish, pending provider-settings-write-recovery, and Guide GS/P06 expectations; the three Electron tests were not fully run this round. Pro SSH could not connect this time, so real-phone shared-host + SSH, live model responses, and console login state are not claimed verified; the user-deferred joint real-machine verification is not written as passing.
- `pnpm typecheck`, CLI adapters/core typecheck, and `pnpm lint` passed (lint has pre-existing warnings, no errors); a unified re-verification runs before the final commit, with the MR record authoritative. The architecture baseline is not updated, and unrelated existing issues are not expanded into fixes.

## Template Key URL check (2026-09-10)

URLs are maintained solely in the Built-in template metadata. For the four Zhipu entries see Todo111; the other new entries:

| Template        | Official entry                                                      | Level                           |
| --------------- | ------------------------------------------------------------------- | ------------------------------- |
| Kimi            | https://platform.kimi.com/console/api-keys                          | Key console                     |
| MiniMax         | https://platform.minimaxi.com/console/access?tab=api-keys           | Key console                     |
| Qwen China      | https://bailian.console.aliyun.com/cn-beijing?tab=model             | official regional console, no guessed user deep links |
| Qwen International | https://modelstudio.console.aliyun.com/ap-southeast-1?tab=dashboard | official international console |
| MiMo            | https://platform.xiaomimimo.com/                                    | official top-level entry, direct Key page not claimed |
| OpenRouter      | https://openrouter.ai/keys                                          | official Keys; redirects when logged out |
| OpenCode three protocols | https://opencode.ai/auth                                | official Zen login, shared Key |

DeepSeek/OpenAI/Anthropic/xAI keep their existing official console URLs; every template asserts an HTTPS link exists.

## Impact-only re-review

The actual diff's feature graph codeSeeds scan hit model-capabilities, model-selection, provider-templates, plan-entitlements, provider-registry, subagents, plus provider-settings / conversation-model-control. Settings Facade, Resolver, Access serialization, and ModelFactory/Adapter must be checked; Composer, Automation, Bot, Wiki, and Subagent candidates and independent commits get one-hop checks.

This branch also contains the previously committed DB109 and docs, so it hits task-index, session-model-timeline, assistant-message-model-provenance, plugin-reference-reminder-history, and conversation-share-context. This batch is not rewriting those features, and the DB109 rollback tests keep covering them. Tests, i18n, and docs belong to the evidence above; there is no diff remainder needing new product boundaries.

There is no codegraph service, so no full call-graph proof is claimed. Suggested graph delta: Start official-model normalization source, the new manual-plan Key access, and the exception that the Verifier is not a low-cost auxiliary call. No cross-layer runtime dependency is added; real phone and live endpoints are delivered under the limits above.
