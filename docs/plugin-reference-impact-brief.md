# Plugin Conversation Reference Impact Brief

> Scan date: 2026-08-05
> Mode: implementation-handoff
> Product source of truth: [plugin-reference-mention.md](./plugin-reference-mention.md)

## Feature Summary

| Field | Value |
| --- | --- |
| Developer intent | Check Plugin references item by item per the requirement, tracing from the Composer and Plugin Store try entries to provider, persistence, recovery and remote/mobile boundaries, and fill the gaps |
| Capability | `capability.plugin-reference` |
| Change layer | option-source / validation / commit-effect / persistence / recovery |
| Operating mode | implementation-handoff |
| Primary seeds | `MentionPlugin`、`PluginStoreDetailView`、`PluginsSection`、`usePluginReferenceCatalog`、`plugins/referenceCatalog`、`injectPluginReferenceReminderFromTurn`、`sendConversationCommandV4` |
| Out of scope | Plugin App/Connector capabilities; building a separate Agent runtime for remote/mobile |

## UI Surface Matrix

| User scenario | UI entry | Shared implementation | Display/draft owner | Default/inherit source | Validation/gating | Commit action | Authority/persistence | Mode boundary | Must remain isolated from |
| --- | --- | --- | --- | --- | --- | --- | --- | --- | --- |
| New draft referencing a Plugin | Composer `@` first group | `MentionPlugin` + `usePluginsMentionProvider` | Lexical composer | workspace current catalog | enabled; conflicting items visible but unselectable; empty state when RPC is not ready | inserts `[@Label](plugin://stable-id)` | canonical user text; authority=`workspace` | desktop/mobile share the canonical carrier | does not enable/install/connect the Plugin, does not write selection state |
| Try an installed Plugin from the store detail page top | 「Try now」 primary button | `PluginStoreDetailView` + `PluginsSection` + Root `onCreateTask` | Root draft + V4 composer | current detail entry's stable ID, locale display name | installed; disabled can still prefill, but the Agent fails closed per the existing `disabled_in_session` rule; fails closed without a workspace | standard new task, only prefills `canonical`, does not send | root draft persistence + single composer insert | desktop continuous resets workbench; mobile/remote still land on the target shared-host workspace | no separate Agent runtime, no second Plugin selection state |
| Try an installed Plugin from the store detail page example prompt | example prompt capsule | same as the top 「Try now」 | Root draft + V4 composer | stable ID, locale display name, listing example prompt | same as the top entry | standard new task, prefills `canonical + space + prompt`, does not send | same as the top entry | same as the top entry | no forking of canonical or runtime semantics |
| Click an uninstalled Plugin prompt on the store detail page | same capsule | existing `handleInstall` | Plugin management store | current detail entry | not installed | install/resume only, stay on the detail page | existing plugin install persistence | local/remote use the existing Plugin management service | no new draft, no send, does not treat the reference as an install instruction |
| Reference a Plugin in an existing Session | Composer `@` first group | same as above | Lexical composer + current taskId | catalog frozen at Session creation | missing session is a protocol error, falling back to workspace is forbidden | inserts the same canonical link | authority=`session` | local/remote both go through the target workspace service | no hot-loading of Plugins added to the workspace later |
| Switch workspace/session/remote attachment | Picker reopen / task switch / remote reconnect | `usePluginReferenceCatalog` | request-scoped hook state | `workspaceIdentity?.trim() || workspacePath` + sessionId + remoteSessionId | new scope clears on first frame; seq/cancel drops late results | read-only catalog request | target host service | remote waiting/disconnect fails closed | does not show the previous authority's entries, does not read the local Plugin store |
| Send and model consumption | turn start after Send / retry / edit / queue drain | conversation command + runtime reminder injector | canonical `displayInput` | target Session catalog + current-turn live inventory | strict parser; tool visibility; permission unchanged | appends a model-only system reminder | session store append-only notice | desktop continuous / mobile replayable share Agent turn start | does not parse command-expanded prompts, does not modify canonical user text |
| History rendering and recovery | Transcript / cold resume / fork | mention markdown parser + lazy Session icon boundary + hydrator/fork message copy | transcript projection | persisted user + model-only notice; only visible Plugin user rows read the frozen Session catalog | `plugin://` gets its own render branch; only a valid stable ID associates a trusted HTTPS icon; the rest fall back to Cable; model-only does not enter the UI | no extra writes; identical Session catalog requests dedupe only while in-flight by workspaceKey + remoteSessionId + sessionId + runtime restart generation, released after settle | original message order and text | cold/hot/provider prefixes consistent; after a runtime restart wait for the new projection to go `live` before re-querying; rows without a Plugin do not mount the catalog hook | does not recompute historical reminders from the current workspace catalog, does not inject the icon map into high-frequency rowContext |

## Shared And Divergent Behavior

| Concern | Shared across surfaces | Deliberately different | Why it matters for this change |
| --- | --- | --- | --- |
| UI/component | `@`, the top 「Try now」 and example prompts all submit the same `plugin://stable-id` canonical link | `@` goes through Picker/chip; the top entry only prefills the mention; the example entry additionally prefills the listing prompt; `#` still only opens conversations, `$`/currency still only opens Skills | new entries must not close old candidate capabilities or fork Agent semantics |
| Option source | all provided by the target workspace's `plugins/referenceCatalog` | drafts take workspace authority, existing tasks take session authority | prevents hot-loading on existing Sessions or cross-workspace leaks |
| Default/inheritance | no implicit Plugin selection | conflicting items stay visible but unselectable | fail closed while keeping diagnosability |
| Validation | stable ID, identifier and live capability are all strictly validated | MCP additionally requires connected and at least one provider-visible tool; Subagent requires frozen declarations, live profile and Plugin-root provenance | capability hints must not bypass tool visibility or leak profile content |
| Commit effect | only canonical Markdown text is committed | the top 「Try now」 appends no text, the example entry additionally prefills the listing prompt; the runtime still only appends the system reminder on the Agent side | the UI does not carry authorization or runtime capability selection, trying does not auto-send |
| Persistence/recovery | both user text and reminder are append-only | user-visible, reminder model-only | guarantees prefix consistency across hot session/cold resume/fork |

## Feature Relationships

| Rank | From | Semantic edge | To | Condition | Why inspect it | Evidence |
| --- | --- | --- | --- | --- | --- | --- |
| must-inspect | plugin reference | renders-in | Composer Plugin surface | Plugin → file → session → whiteboard | entry ordering, disabled selection and canonical insertion | `MentionPlugin.tsx`, UI focused tests |
| must-inspect | plugin reference | renders-in | Plugin Store try surface | installed and has an example prompt; disabled runtime eligibility unchanged | canonical construction, standard new draft, no auto-send | `PluginStoreDetailView.tsx`, `PluginsSection.tsx`, Root new-task tests |
| must-inspect | plugin reference | served-by | catalog service | clear first and reject stale when request identity changes | authority isolation | `usePluginReferenceCatalog.ts`, protocol test |
| must-inspect | plugin reference | served-by | reminder injector | parses only `displayInput`, intersects by final tool visibility | prevents template privilege expansion and fake MCP hints | core runtime tests |
| must-inspect | reminder injector | persists-to | model-only history | appended after user, never written back | provider prefix caching | hydrator/provider projection tests |
| should-inspect | plugin reference | depends-on | workspace identity | identity uses workspaceKey, the path is still used for IO | remote same-path isolation | hook/service tests |
| invariant-only | plugin reference | constrained-by | web remote replayable | host trusted connection decides clientMode | does not let the renderer forge the delivery boundary | connection-scope tests |
| evidence-only | plugin reference | covered-by | PLG01–PLG17 | catalog + matrix kept in sync | item-by-item acceptance | conversation docs + tests |

## State Owners And Commit Sinks

| State/fact | Draft/display owner | Authoritative owner | Commit command/service | Persistence/cache | Evidence |
| --- | --- | --- | --- | --- | --- |
| Picker catalog | React hook | workspace Agent / Session runtime catalog | `getPluginReferenceCatalog` | request scope only, not reused across identities | hook/protocol tests |
| canonical Plugin link | Lexical composer | conversation user message | `sendConversationCommandV4` / turn input | session store user message | UI + Desktop E2E |
| store try draft | Plugin detail Try now / example prompt | Root workspace action + V4 root draft | `onCreateTask({ initialPrompt })` | root draft isolated by workspace identity; single composer backfill | focused + Desktop E2E |
| live Plugin capabilities | no UI owner | Agent runtime Skill/MCP/Subagent registry | turn-start injector | not persisted separately; frozen into the reminder when generated | core runtime tests |
| historical reminder | hidden from UI | session event store | `persistSyntheticUserNoticeForSession` | append-only model-only notice | hydrator tests |
| mobile delivery mode | renderer untrusted | host connection scope | trusted carrier | call-chain metadata only, not in canonical text | service scope tests |

## Must-Preserve Invariants

| Invariant | Surfaces/modes | Proof needed | Evidence |
| --- | --- | --- | --- |
| Plugin is only a capability hint | all | does not trigger install/connect/OAuth, does not change permission | reminder/core tests + fixed template |
| canonical text is the only carrier | Composer, queue, retry/edit, mobile | no selection state, text round-trips verbatim | UI/command scope/runtime tests |
| history append-only and cache breakpoints stable | hot/cold/fork/compact | user → reminder → assistant order consistent | provider projection + hydrator tests |
| workspace/session/remote authorities do not cross | local/SSH/WSL/Docker/mobile | first-frame clear, late-result drop, identity/remoteSession passthrough | hook/service tests |
| desktop continuous and mobile replayable do not pollute each other | desktop/mobile | host truth decides clientMode, the shared host creates no new runtime | connection-scope tests |
| old candidate capabilities kept | `@`, `#`, `$`, `/`, action menu | changes to the `@`/`/` main entries do not delete the old panels | composer routing focused + formal E2E |
| store try only prefills, never sends | Plugin detail, desktop/mobile/remote; installed enabled/disabled | the top entry contains only canonical, the example entry contains canonical+prompt, the provider sees no new request; disabled does not change draft behavior | focused + formal Desktop E2E + PLG12/PLG15 |

## Codegraph Evidence

| Seed | Query | Direct callers / key path | Depth | Interpretation |
| --- | --- | --- | --- | --- |
| `MentionPlugin` | callers/rg | Session composer → mention providers → panel/chip | 2 | UI grouping and keyboard disabled-selection share the landing point |
| `PluginStoreDetailView` / `handleUsePrompt` | callers/rg | Settings → Plugin detail Try now / example prompt → Root onCreateTask → root draft | 3 | the two store entries share the second canonical commit surface, not a second runtime |
| `usePluginReferenceCatalog` | callers/rg | plugins provider → workspace services → plugin management | 3 | request scope is the UI boundary of catalog authority |
| `injectPluginReferenceReminderFromTurn` | callers/rg | `executeTurn` → displayInput → runtime inventory → persistence | 2 | canonical parsing, live intersection and persistence all belong to turn start |
| `sendConversationCommandV4` | callers/rg | renderer/adapter → connection facade → base service → CLI V4 command | 3 | the delivery boundary of mobile trusted mode and canonical payload |
| `plugin_reference` | affected tests/rg | source descriptor, provider projection, hydrator, formal Desktop spec | 3 | the lifecycle already has cross-layer deterministic evidence |

## Graph Drift Candidates

| Candidate | Live-code evidence | Missing/stale graph relation | Proposed follow-up |
| --- | --- | --- | --- |
| Plugin Store try surface | the detail page already has example prompts, but the feature graph only registers the Composer surface | missing the second canonical commit surface and the standard new-draft relationship | add `surface.plugin-store-example-prompt-try` with its associated edge |

## Graph Delta

| Status | Node/edge | Semantic reason | Evidence | Action |
| --- | --- | --- | --- | --- |
| confirmed | plugin reference → catalog service | catalog state must fail closed by request identity | hook regression tests | edge condition updated |
| confirmed | plugin reference → reminder service | the parse source is canonical displayInput, MCP relies on final provider visibility | runtime regression tests | edge condition updated |
| confirmed | plugin reference → web remote replayable | command mode comes from the host trusted carrier | connection-scope regression tests | edge condition updated |
| confirmed | plugin reference → Plugin Store try | the detail page reuses the canonical builder and Root standard new task, no auto-send | focused + Desktop E2E | new surface node/edge |

## Unresolved Questions

| Question | Candidate answers | Scope difference | Owner |
| --- | --- | --- | --- |
| none | all current PLG01–PLG17 product semantics confirmed | none | — |

## Planning Handoff

| Item | Destination | Status |
| --- | --- | --- |
| Spec update | `docs/plugin-reference-mention.md` | complete |
| Case catalog | `docs/conversation-session-case-catalog.md` PLG | complete |
| Coverage matrix | `docs/testing/conversation-session-e2e-coverage-matrix.md` PLG | complete |
| Plugin Store try | example prompt capsules reuse the canonical reference and Root standard new task | complete |
| E2E handoff | formal `conversation-session-plugin-reference.test.ts`、`conversation-session-plugin-reference-subagent.test.ts` + pending `conversation-session-plugin-store-try-states.test.ts` | ready |
