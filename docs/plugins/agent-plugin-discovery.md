# Agent official plugin discovery and install recommendation

## Product contract

The settings page 「插件自动推荐」 (Plugin auto-recommendation) defaults to off, and old configs missing the value are treated as off too. When off, the in-conversation plugin search and recommendation tools are completely unexposed, not callable even when the user explicitly asks; manual search and install on the settings page stay. When on, the Agent may proactively query the official marketplace when a task clearly benefits. The setting is saved in app settings, delivered through the existing runtime preference channel, captured on each input and effective from the next input; it does not retroactively interrupt an install confirmation in progress. Tool availability is controlled here at the trusted Host input boundary, not by prompting the model to comply; it does not change the manual confirmation of already-shown cards, existing plugin availability or auto reload. Search only returns trusted candidates and never installs; a recommendation card must be explicitly confirmed by an authorized user. The first valid answer in a session takes effect; skip and cancel do not trigger installation. Installation, session reload and plugin availability are three independent facts.

```text
SearchPlugins → official catalog snapshot → exact name first, BM25 → candidate summary
SuggestPluginInstall → current connection capability check → CLI pending confirmation → desktop/phone answer
   skip → record the tool result, continue the original task
   confirm → refresh and re-verify identity, action, scope → install/restore/enable inside the target storage root's lock
       → save the tool result → turn wrap-up, accepted input and active work complete
       → lifecycle controller synchronously acquires qualification → restart the same session
       → restore history and subscriptions; the next user input can use the new instance's actually-ready capabilities
```

## Tool exposure

Both tools are deferred tools (`shouldDefer`); like other deferred tools, ToolSearch announces their names and loads their schemas on demand, not resident in every request. The setting above and the trusted-input switch still decide whether they enter this round's candidate set. The plugin-recommendation hint in Session-specific guidance is not injected for now; the code keeps a comment for restoration.

## Business telemetry

Agent search, recommendation card publication, user answers and post-confirmation install terminal states reuse `plugin_discovery` / `plugin_lifecycle` (`entry=agent_recommendation`); CLI facts are reported through the desktop Host single point, without uploading query terms or recommendation reasons. The contract is in [plugin telemetry - Agent recommendation chain](../monitoring/plugin-lifecycle-telemetry.md#agent-推荐链路).

## Retrieval and pagination

Each call reads the candidate array only once. Personal-source, hidden, retired and identity-conflicting entries are excluded before counting; install state adds no score. At most 10 per page, returning bounded summaries, status, stale and cursor. The official catalog refresh throttle and in-flight request merging are reused; on failure a stale catalog is searchable, while a forced-refresh failure before install writes nothing.

The name field consists of the name, default and all-language display names, with deduplicated tokens; the detail field uses descriptions and translations, categories and example prompts, with identical normalized field values deduplicated and actual term frequencies kept. Lowercase after NFKC; consecutive Han characters are segmented into adjacent bigrams, not crossing punctuation or field boundaries; other consecutive letters/digits match as whole words. Query tokens are deduplicated; a single Han character only exact-matches names. Full IDs do not participate in ordinary term-frequency statistics. Full-ID or canonical-name exact matches rank first, then display-name exact matches, other candidates by score descending, ties in stable original-ID order. Each field uses non-empty document counts and average field length: idf = ln(1+(N-df+0.5)/(df+0.5)), contribution idf × tf × (k1+1)/(tf+k1×(1-b+b×len/avgLen)). Name and detail are computed separately with weight 4:1, k1=1.2, b 0 and 0.75 respectively. Empty fields contribute 0. Only exact or positive-score results are kept. The cursor binds the algorithm version, the full normalized query and a stable candidate snapshot, rejecting cross-query, expired and out-of-range cursors. No persistent index; ToolSearch and the page pinyin search are unmodified.

## Multilingual payload boundary

Each translation table of plugin names and descriptions has at most 16 entries; language keys at most 64 UTF-16 code units, each text at most 4,000 code units and its JSON string UTF-8 encoding at most 4 KiB; each translation table serialized at most 24 KiB. The default text is kept and does not count into the translation-table budget, but is still subject to the existing independent field-length validation.
Catalog-to-candidate conversion and install-interaction creation use the same trimmer, and protocol validation uses the same limits. Exact matches or language-prefix fallbacks of all supported UI languages are kept first, so the desktop and phone of the same session need not fight over one "current language". Other languages fill the remaining budget in original order; overlong keys are dropped, texts are truncated to budget without splitting valid surrogate pairs, and over-budget entries do not enter the event. Oversized payloads bypassing the trimmer are rejected by the schema. This boundary does not change plugin identity, install confirmation or retirement policy.

## Install, capability and reload boundaries

- Auto-reload is registered for the initiating session only when a card actually changes state; already-enabled, failed, skipped and store manual installs do not trigger it. The real write decides the trigger, not lock-free pre-read guesses. scope, authorization and the official stable ID are verified by the target Host; the client does not specify download URLs or credentials. Plugin packages are still managed by the existing user install entry; session confirmation authorizes enabling for the current workspace by default, without modifying other workspaces' overrides.
- All cooperating writers mutually exclude across processes on the same actual plugin storage root; reading current state, re-verification, cache activation and config write-back are all inside the mutual-exclusion boundary. Cancellation is re-checked after waiting for the lock. The same lock must not be acquired recursively. Different Hosts and different storage roots are independent.
- The CLI lifecycle is the sole owner of reload, merging pending intents per instance; before reload it must confirm tool results persisted, turn and protocol wrap-up finished, and no accepted queue, pending interactions, background work or conflicting operations. Viewers do not block reload. An earlier accept lease wins; after acquiring the regeneration qualification, old-instance admission is closed. Idle is not guessed by timers. Old requests are invalidated after manual restart/instance release; failures follow lifecycle errors, without restart loops or widening to a workspace restart.
- Refresh only shares requests that still have callers. The last caller cancelling → immediately remove and abort the old request → later calls may refresh again. An old request ending late does not update the cached result and does not count as a throttle attempt.
- The default install card explicitly shows "install and enable in the current workspace"; one confirmation authorizes install plus current-workspace enablement, adding no settings switch. `action=install, scope=workspace` expresses this combined action; the plugin package is still installed into the user store. The CLI re-verifies and installs inside the same storage lock, then writes `true` for the current workspace through the existing enable entry, keeping user-level explicit disable and other workspaces' config. When installed but disabled, only the current workspace is enabled.
- Historical `install/user` cards keep their original copy; the new execution side re-validates action and scope, and does not upgrade an old confirmation into workspace-enable authorization. A post-install enable failure must clearly report installed-but-not-enabled, not claiming ready; retry continues from the current installed state. On success, only one safe reload is registered; OAuth/required config is still completed separately.
- Missing config also registers a safe reload and returns needsConfiguration; other not-ready cases return refreshRequired, and the tool result body only writes `Plugin is installed.`, no longer telling the model "do not use the new capability this turn": skill and MCP catalogs hot-update with the install record, visible at the next step of the same turn (see [Skill live catalog](../skills-live-catalog.md)); other capabilities like hooks still take effect via the auto reload after this turn ends. Do not wait for restart inside the old tool call, and do not fake ready. Install side effects are not rolled back because a refresh fails. No new user message is sent, and the previous turn is not replayed. skip is restored from the session tool result; reconsider only on an explicit new user message.
- Old and new clients' capabilities are governed by the current trusted connection, not inferred from historical tool calls. The new tools are only open to authorized inputs on card-supporting clients when the plugin auto-recommendation switch is on; old/read-only ends must not borrow another end's capability to initiate or approve. Snapshot, delta and replay project per connection; capability-tier changes re-fetch the snapshot. Desktop continuous, phone replayable, workspaceIdentity and remoteSessionId are kept. A supporting end keeps pending confirmations across same-instance disconnects; an old end sees ordinary session frames. Unknown CLIs are not sent new strict fields.
- Acceptance: a real ZIP Skill executes successfully in the next input of the same session; no synthetic input, lost old input or duplicate execution; after dual-process concurrent success, install records, caches and enable entries all survive; capability up/downgrade, cold resume and multi-end retry leak no interactions. Freeze the real catalog and at least 60 labeled queries; holdout Recall@10 and nDCG@10 not below the old rules and improving the scheduled weak cases; real-catalog pure-search p95 <= 50 ms, additionally measured at 1,000 / 10,000 entries.

## Impact Brief

Changed layers: option-source / validation / commit-effect / presentation / recovery. The workspace has no CodeGraph index; a depth-2 static scan used source symbols and direct callers.

| Scenario            | Entry and shared implementation                                  | Authoritative owner / commit target      | Defaults and validation      | Platform boundary / isolation           |
| ------------------- | ---------------------------------------------------------------- | ----------------------------------------- | ---------------------------- | --------------------------------------- |
| Agent discovers plugins | runtime tools -> PluginDiscoveryPort -> plugins overview      | official canonical catalog               | official ID, store visibility, pagination | target Host; no personal-market mixing  |
| recommend install     | V4InteractionDialogs -> plugin card -> resolveInteraction        | CLI interaction registry / plugin storage | explicit install or skip; User install | desktop continuous, phone snapshot/gap recovery |
| original store and recommendation Prompt | PluginStoreListView / ConversationDraftSuggestedPromptsContainer | existing plugin management      | keep existing install/restore/enable behavior | draft and auto-send semantics unchanged |

| Rank           | Relationship and evidence                                     | Handling                           |
| -------------- | -------------------------------------------------------------- | ---------------------------------- |
| must-inspect   | runtime-tools -> handlers -> executor context                  | port wired through, registered per host capability |
| must-inspect   | V4 registry -> product-projection -> pendingInteractions -> UI | dedicated interaction, no auto-end, both ends answer once |
| must-inspect   | plugins.ts -> marketplace adapter / storage lock               | reuse install/restore/enable and SHA checks |
| should-inspect | Store Listing / official refresh / store hiding rules          | same source, cache state, hiding rules single point |
| invariant-only | session plugin catalog / CommandInbox / owner route            | safe reload of the current instance, no new queues |

Shared behavior: catalog, storage, install primitives, V4 delivery. Differences: the new entry waits for the current session's confirmation; the old recommendation Prompt only modifies an unsent draft. Mutable state is held by the CLI; Host/Renderer only route and project. No existing storage format is migrated.

Graph delta: new capability.agent-plugin-discovery, with semantic relations to the official marketplace source, V4 interaction and plugin storage; the original graph did not cover this capability, so it is a new node and no old capability definitions need changing. Undecided product questions: none; execute per the confirmed plan.

## Accepted acceptance scenarios

| ID    | Setup -> Action -> Assertion                                                                                                         | Evidence                                                       |
| ----- | ------------------------------------------------------------------------------------------------------------------------------------ | -------------------------------------------------------------- |
| APD01 | zh/English official entries/personal entries/hidden entries -> query -> only relevant visible official entries returned; pagination lossless and duplicate-free                                                       | bootstrap unit tests                                                 |
| APD02 | concurrent queries/expiry/offline catalog -> refresh -> single-flight, 10-minute throttle, explicit stale                                                             | bootstrap unit tests                                                 |
| APD03 | missing / disabled / restorable -> recommendation confirmed -> corresponding install/Workspace enable/built-in restore                                                      | adapter unit tests and Desktop E2E                                     |
| APD04 | confirm card -> wait/skip/cancel/both-end clicks -> no auto-install, at most one mutation, skip recoverable                                                     | registry/projection/runtime and E2E                             |
| APD05 | forged ID / hidden / delisted / refresh failure -> recommend or confirm -> no install side effect                                                                       | bootstrap unit tests                                                 |
| APD06 | card actually installs -> tool result reports only installed -> same turn directly calls the ZIP Skill -> current work wraps up and reloads the same session -> next user input calls the ZIP Skill again | bootstrap/core unit tests and PLM-LC-021 desktop E2E                      |
| APD07 | new/old clients, standalone CLI, sub-Agent -> create/execute -> only clients with the switch on and interaction support get the recommendation tools                                           | registration and protocol tests                                                 |
| APD08 | desktop/phone same session -> phone disconnect and reconnect -> card restores from the same snapshot, answered only once                                                          | V4 profile/schema/registry regression passed; actual phone relay E2E pending verification |
| APD09 | tasks needing external services vs ordinary code tasks -> real model -> queries when helpful, no over-recommendation for ordinary tasks                                                           | not run: no test model config; independent of replay                        |

The state dimension takes high-risk combinations of catalog availability, plugin lifecycle, interaction decision, client capability and delivery profile. Auto-install, third-party catalogs, same-turn hot loading and unattended install are pruned as out-of-scope; manual approval has no timed approval. New E2E cases stay manual-review/pending and do not enter formal CI without human review.

## 2026-11-04 settings switch acceptance

「Settings → Agent capabilities → Behavior & Tools → Plugin auto-recommendation」 defaults to off. The entry migrated on 2026-11-06; the run records below correspond to the pre-migration control behavior. macOS Desktop E2E 1/1 passed, run `desktop-e2e-20261104033807665-p58349-3fcf657995c2b204`: with default off, even explicit requests got no search or recommendation tools; after enabling, the tools appeared and post-install auto reload worked; after disabling again, new inputs in the same session no longer got the tools. The switch persisted across settings-page reopens, reviewed in zh dark and English light narrow screens. Actual phone relay was not in this run.

## 2026-11-03 acceptance

This acceptance is based on the merged `staging@9e6d2f72d4`. 15 affected CLI test files, 423 items passed; the desktop was rebuilt and the following cases run, with screen recording via system FFmpeg.

- PLM-LC-021 (macOS Desktop): 1/1 passed, run `desktop-e2e-20261103124904313-p61172-59e756836ce2d8a0`. First skip and confirm not installed, then confirm install with another task. That task's generation increased by only 1, and the main conversation replay had only three requests: query, recommendation, install result; the next user input called the real ZIP Skill, and the tool result contained the archive's body. Title generation is background work, independent of the main conversation request count. This case does not auto-promote to CI.
- P2: CLI / Core targeted regression, 6 files, 150 items passed, covering SQLite cold resume, capability switching on later inputs, snapshot/delta/replay of two client kinds in the same instance, and old-client answers not approving installs. Protocol tests are not equivalent to old-client or phone relay real-machine acceptance.
- P1: dual-process real ZIP install regression covers two records, two caches and two enable entries. BM25's frozen catalog, labeled queries and metrics are in [search evaluation](../../apps/spark-cli/packages/bootstrap/tests/data/plugin-discovery-search/README.md). Fixed-model replay only proves the tool chain, not the model's autonomous recommendation quality.

Review-fix re-verification: immediate retry after the last reader cancels, old refresh arriving late, and user-level install keeping explicit disable all have CLI regressions. After rebuilding the CLI, PLM-LC-021 was replayed, run `desktop-e2e-20261103131023883-p21774-062cb58fecfdf9b2`, 1/1 passed.

## Previous full-flow visual evidence (does not prove auto reload)

The candidate E2E records the Electron window continuously from before the requirement input, covering query, confirmation card, skip result, new-task install confirmation, install result and the settings page installed details; numbered screenshots are saved at each key action. Recording uses the existing `electron_capture_page` collector, with `finally` stopping and outputting the video and step list. The recording and screenshots come from real app execution; model decisions are still driven by case-local replay, not serving as real-model recommendation quality or phone relay acceptance.

2026-09-16 supplementary recording passed: run `desktop-e2e-20260916132529990-p47686-fae27eb93008b51f`, 1/1 E2E; 21.8-second video, 109 frames, 11 numbered screenshots, the settings page actual enable switch true. Artifacts are at `packages/desktop/.e2e-artifacts/plugin-management/plm-lc-021/`: `full-flow.webm`, compat-playback `full-flow.mp4`, `full-flow-screenshots.zip`, step timestamps `full-flow.json`. Video frame count and duration were decoded and verified, and the narrow-screen and ending detail frames re-checked. After the supplementary recording, root typecheck/lint, Desktop typecheck:e2e, fixture check and architecture check pass, with existing warnings kept.

## Verification commands

Root typecheck/lint/architecture, CLI typecheck/lint and contracts/core/bootstrap affected tests; Desktop E2E typecheck, plugin recommendation candidate E2E and phone interaction verification. Verification records write actual commands and results; when real-model verification is unavailable, record it explicitly, not substituting fixed replay for model-selection capability proof.

### 2026-09-16 implementation verification

Implementation baseline: `origin/staging@c32957bdad0002b0bebb42d87ddfa257288f94a4`; an isolated feature branch was used. The following commands ran in the repo-pinned mise Node/pnpm environment.

| Check                                               | Actual result                                                                                                          |
| --------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------- |
| `pnpm architecture:check --changed`                 | passed, 0 architecture violations                                                                                      |
| `pnpm typecheck`                                    | passed                                                                                                                   |
| `pnpm exec pnpm --dir apps/spark-cli typecheck`     | passed, 24 tasks                                                                                                         |
| `pnpm lint`                                         | passed, 51 existing warnings, 0 errors                                                                                   |
| full CLI `pnpm exec pnpm --dir apps/spark-cli lint` | failed: pre-existing max-lines violations at baseline. Comparing this round's CLI files with HEAD under the same rules, all 6 over-limit files already were at baseline, 0 new diagnostics; rules not disabled |
| CLI affected regression                             | 13 files / 378 tests passed; final incremental check 5 files / 27 tests passed, with overlap                                             |
| Protocol adapter targeted tests                     | 4 tests passed: restore entry, Workspace enable override, missing config, activation workspace identity passthrough                            |
| App protocol/connection/UI regression               | 10 files / 121 tests passed                                                                                              |
| `pnpm --filter @spark/desktop typecheck:e2e`        | passed                                                                                                                   |
| candidate fixture check                             | passed; 2 warnings of completion markers not serving as request matchers kept                                                                  |
| Desktop candidate E2E                               | macOS 1/1 passed, actual ZIP install and state reads; still pending                                                                  |
| `git diff --check`                                  | passed                                                                                                                   |

Desktop final run ID: `desktop-e2e-20260916115741578-p84753-08fac10243dccf5a`. Used `SPARK_E2E_SOURCE_EVIDENCE=1`, `SPARK_E2E_MANUAL_REVIEW=1` and case-local replay fixtures. The report is at `packages/desktop/.e2e-artifacts/<run-id>/summary.md`, screenshots at `packages/desktop/.e2e-artifacts/plugin-management/plm-lc-021/`.

The actual run covered querying the official catalog, card waiting, no install after skip, English dark install confirmation, actual install success, and the tool result keeping `refreshRequired`. 390px zh light screenshots were reviewed for card and button viewport boundaries. Late requests of an old round do not re-pop the card in a new round; the registry only accepts the first answer matching the session, and waiting 10 minutes does not auto-approve.

Missing necessary evidence: real-model proactive-recommendation / no-random-recommendation evaluation (the current test environment has no E2E model credentials configured); phone `/remote` dual-end click and disconnect-reconnect E2E through an actual relay. Existing tests prove the shared component, negotiation, snapshot schema and first-answer-wins semantics, but are not phone actual-chain acceptance. Windows/Linux not real-machine verified. Per root AGENTS.md, workspace changes are kept and no auto-commit happens while necessary verification is incomplete.
