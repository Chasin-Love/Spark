# M2 Provider Config / Registry Impact Brief

> Status: historical implementation contract
>
> Scope: impact surface, boundaries and test handoff at the start of the first pure-domain slice of M2
>
> This doc keeps the planning evidence of that time, so "this batch", "later integration" and open items in the body do not represent the current M2 state.
> For the current implementation status see [`02-provider-config-and-registry.md`](./02-provider-config-and-registry.md), for remaining retirement items see
> [`02-provider-config-and-registry-cleanup.md`](./02-provider-config-and-registry-cleanup.md), and for the current design see
> [`../design/registry/registry.md`](../design/registry/registry.md)。

## Feature Summary

| Field            | Value                                                                                                             |
| ---------------- | ----------------------------------------------------------------------------------------------------------------- |
| Developer intent | Build a Provider config resolution and Registry domain core reusable by Host, Worker, Prompt CLI and TUI |
| Capability       | Provider registry、model capabilities、model selection option source                                              |
| Change layer     | option-source、validation、persistence boundary                                                                   |
| Operating mode   | planning                                                                                                          |
| Primary seeds    | `IModelProviderService`、`ModelProviderConfig`、`ModelConfigSelect`、Workspace Model Catalog、M1 `Model` contract |
| Out of scope     | UI changes, physical config storage, watcher, account network requests, Submission, Adapter, remote sync migration |

## UI Surface Matrix

This batch does not integrate the UI. The table below records the consumption boundaries that must be kept during later integration.

| User scenario | UI entry                                          | Shared implementation                        | Display/draft owner     | Default/inherit source              | Validation/gating       | Commit action            | Authority/persistence            | Mode boundary                  | Must remain isolated from            |
| ------------- | ------------------------------------------------- | -------------------------------------------- | ----------------------- | ----------------------------------- | ----------------------- | ------------------------ | -------------------------------- | ------------------------------ | ------------------------------------ |
| Edit Provider | Model Provider Settings | ProviderConfigResolver; future Settings Facade | Settings page draft | Official + Personal + draft overlay | Resolver issues | Future Config Service save | Personal Provider Config | Host-owned Environment | Model selection state, active Agent Loop |
| Select model | Conversation/Automation/Subagent/Repo Wiki picker | Registry View; each Surface organizes its own candidates | Each Surface's own draft | Each Surface's own default/inheritance rules | Registry only provides selectable models | Each Surface's original submit chain | Each one's Selection owner | local/remote Registry each independent | Drafts and commit sinks of other Surfaces |
| Execute model | Core Worker / Prompt CLI / TUI | Registry lookup; later ModelFactory | Agent Loop | Submission/Session ModelSelection | Registry Selection validation | create Model | Worker-owned Environment Registry | Worker does not depend on Renderer | Host draft, App Recent, settings page state |

## Shared And Divergent Behavior

| Concern              | Shared across surfaces                        | Deliberately different                                    | Why it matters for this change            |
| -------------------- | --------------------------------------------- | --------------------------------------------------------- | ----------------------------------------- |
| Option source        | ProviderConfigResolver and Registry View | The settings page also needs invalid items and explicit Personal values | Registry must not keep greyed-out unavailable models for the settings page |
| Validation           | Schema, three-layer Overlay and integrity validation | accessId auth, quota and network errors are still handled by the execution chain | Registry does not take on account permission judgment |
| Commit effect        | None | Settings save, model selection and Agent execution each keep their original owner | Shared resolution must not unify different product semantics |
| Persistence/recovery | Config types and plain Object serialization format | Physical files, remote services, cache and watcher are decided by the Source Service | The pure domain package owns no IO |

## Feature Relationships

| Rank           | From                   | Semantic edge           | To                           | Condition              | Why inspect it                          | Evidence                                                               |
| -------------- | ---------------------- | ----------------------- | ---------------------------- | ---------------------- | --------------------------------------- | ---------------------------------------------------------------------- |
| must-inspect   | Provider Config        | resolves-through        | ProviderConfigResolver       | All entries            | Avoid Host and Worker each writing their own Overlay/filter | Working Memory registry design; `packages/services/src/model-provider` |
| must-inspect   | ProviderConfigResolver | publishes-valid-view-to | ProviderRegistry             | Static facts complete and selectable | Registry only contains bindable candidates | `design/registry/registry.md`                                          |
| should-inspect | ProviderRegistry       | options-from            | Each model selection Surface | Later UI integration   | Shared candidate source but not shared draft/commit | feature graph `capability.model-selection`                             |
| conditional    | ProviderRegistry       | creates-model-through   | ModelFactory                 | From M2.4              | This batch does not create execution Models | `design/registry/model-creation.md`                                    |
| invariant-only | Registry update        | must-not-mutate         | Already-created Model / active Loop | All processes   | New config only affects Models created later | `design/registry/runtime.md`                                           |
| invariant-only | Provider domain package | must-not-own           | file/network/account runtime | All modes             | Keep the domain core IO-free and independently testable | User-confirmed M2 boundary                                             |

## State Owners And Commit Sinks

| State/fact                      | Draft/display owner | Authoritative owner               | Commit command/service | Persistence/cache                  | Evidence                          |
| ------------------------------- | ------------------- | --------------------------------- | ---------------------- | ---------------------------------- | --------------------------------- |
| Official/Personal Config Object | Source Service      | The owning Environment's Config Source | Later Config Service | Current v2 config / management service; refined in M5 | M2 design                         |
| Account Provider Access         | Account Service     | Current account/entitlement Source | Account refresh chain | Source-owned cache | M2 design; plan entitlement graph |
| Effective Provider resolution   | Resolver return value | Rebuildable derived fact | None | Not persisted | M2 design                         |
| Registry View / index           | In-process Registry | Current Registry instance | `replace()`            | Memory only | M2 runtime design                 |
| Surface draft / Selection       | Each product Surface | Each one's own state owner | Original command/service | Each persists its own | feature graph surface edges       |

## Must-Preserve Invariants

| Invariant                                                               | Surfaces/modes             | Proof needed           | Evidence               |
| ----------------------------------------------------------------------- | -------------------------- | ---------------------- | ---------------------- |
| Official keys keep Official order; Personal-only keys are appended in Personal order | Config, Settings, Registry | Overlay unit test | configuration design |
| Nested ConfigOverlay overrides recursively, plain fields are replaced whole, inputs are not modified | All consumers | Unit test | configuration design |
| Account Source produces the third-layer ProviderConfig only for account kind; API Providers have no such layer | Host/Worker/CLI/TUI | Resolver unit test | registry design |
| Registry only publishes complete, enabled, statically selectable models | Model selection and execution | Resolver/Registry unit test | Confirmed product conclusion |
| Replacing the Registry View does not change old Views/Models already held by callers | Active Loop | Immutable snapshot unit test | runtime design |
| This batch's code does not read or write files, send network requests or depend on UI/Services/SDK | All processes | Package dependency review | User-confirmed pure domain package boundary |

## Codegraph Evidence

The current environment has no callable codegraph tool, so per the skill convention it falls back to the seeds declared by the feature graph and direct-caller checks with `rg`, with depth limited to 2.

| Seed                                           | Query                     | Direct callers / key path                            | Depth | Interpretation                                                |
| ---------------------------------------------- | ------------------------- | ---------------------------------------------------- | ----- | ------------------------------------------------------------- |
| `IModelProviderService`                        | declarations / callers    | Settings, model selection hook, Host registry snapshot | 2     | The current service mixes config, Registry and runtime projection, and will gradually integrate the new domain package |
| `ModelProviderConfig`                          | references                | shared schema, services storage, protocol projection | 2     | The current full-copy structure is migration input and does not directly become the new Overlay type |
| `ModelConfigSelect` / `buildModelSelectGroups` | graph seeds + references  | Conversation, Automation, Subagent, Repo Wiki        | 2     | The candidate source can be shared; draft/commit must be separate |
| M1 `Model`                                     | declarations / references | Core, Bootstrap, Adapter wrapper                     | 2     | M2-A does not change the execution contract; ModelFactory is only integrated in M2.4 |

## Graph Drift Candidates

| Candidate          | Live-code evidence           | Missing/stale graph relation                    | Proposed follow-up                                         |
| ------------------ | ---------------------------- | ----------------------------------------------- | ---------------------------------------------------------- |
| Pure Provider domain package | `packages/provider` added in this batch | `capability.provider-registry` has no such code seed yet | After the code lands, add the package seed to the existing capability/service node |

## Graph Delta

| Status    | Node/edge                                                                 | Semantic reason                                | Evidence       | Action                                    |
| --------- | ------------------------------------------------------------------------- | ---------------------------------------------- | -------------- | ----------------------------------------- |
| confirmed | `capability.provider-registry` adds the `packages/provider/src/index.ts` seed | The new package carries the shared Config/Resolver/Registry domain core | User confirmation and implementation | After implementation update the graph seed; no new product surface |

## Unresolved Questions

| Question                           | Candidate answers                           | Scope difference                                                                       | Owner             |
| ---------------------------------- | ------------------------------------------- | -------------------------------------------------------------------------------------- | ----------------- |
| Final static Schema of `reasoningMapping` | Continue the current compatible structure / switch to the formal structure after the Adapter topic | Does not block Properties, Option Specs, Resolver and Registry; blocks full ModelFactory integration in M2.4 | Later Adapter design |
| Publish policy on Source failure | Keep last-known-good / publish partial results | Belongs to Source and Registry Service assembly, not to this batch's pure Registry | Later M2 implementation |

## Planning Handoff

| Item             | Destination                          | Status     |
| ---------------- | ------------------------------------ | ---------- |
| Spec update      | `02-provider-config-and-registry.md` | complete   |
| Case catalog     | accepted cases below this doc | complete   |
| Coverage matrix  | Pure domain package unit tests | complete   |
| Decision backlog | Open items of the M2 step | complete   |
| E2E handoff      | No UI/protocol behavior change | not-needed |

## Clarification Log

| Round | Question                  | User answer                                                 | Boundary fixed               | Follow-up needed |
| ----- | ------------------------- | ----------------------------------------------------------- | ---------------------------- | ---------------- |
| 1     | Where shared code lives | Create a new pure domain package | Shared implementation for Host/Worker/CLI/TUI | no               |
| 2     | JSON and runtime shape | JSON/RPC plain Object; after parsing, ConfigOverlay Class + ordered Map | Serialization and runtime boundary | no               |
| 3     | Account Personal override | The domain layer adds no special restriction; the settings page is expected not to offer some interactions | Resolver does not hard-code UI policy | no               |
| 4     | Whether Registry is IO-free | Yes; the Source Service owns IO, Registry maintains the in-memory View | IO ownership | no               |

## Boundary Decisions

| Boundary              | Decision                          | Includes                                             | Excludes / prunes                                   | Source      |
| --------------------- | --------------------------------- | ---------------------------------------------------- | --------------------------------------------------- | ----------- |
| M2-A                  | Config + Resolver + in-memory Registry | schema, overlay, order, filter, issues, index, event | storage, watcher, account request, UI, ModelFactory | user/design |
| Registry availability | Only models with complete config and enabled | complete, enabled, three-layer Provider Config | Whether accessId can authenticate, network health, quota, transient token | user/design |
| View ownership        | Registry atomically replaces an immutable View | New queries use the new View | Modifying the old View / active Model | user/design |

## Accepted Cases

| Case ID          | Setup                                      | Action               | Assertions                                             | Evidence layers  | E2E status |
| ---------------- | ------------------------------------------ | -------------------- | ------------------------------------------------------ | ---------------- | ---------- |
| M2A-OVERLAY-01   | Official `[A,B,C]`, Personal `[Y,C',X,A']` | overlay              | Result `[A',B,C',Y,X]`; inputs unchanged | unit             | not-needed |
| M2A-OVERLAY-02   | Nested Properties + plain array/Record | overlay              | Nested Config inherits field by field; arrays/Records replaced whole | unit             | not-needed |
| M2A-MODEL-01     | Multiple Official/Personal regex rules | resolve model        | Full-string match; later-matching rules override earlier ones | unit             | not-needed |
| M2A-ACCESS-01    | API and Account Provider both exist | overlay Account Config | Only fills in the accessId/models of the Account Provider; API unchanged | unit             | not-needed |
| M2A-VALID-01     | Incomplete, disabled, complete Provider/model | resolve              | Registry View only contains complete enabled items; issues are kept in the Resolver result | unit             | not-needed |
| M2A-REGISTRY-01  | Registry already holds v1 | replace v2           | revision/event updated; the old v1 snapshot stays unchanged | unit             | not-needed |
| M2A-SELECTION-01 | provider/model present or missing | validate             | Returns a stable success/error result | unit             | not-needed |
| M2B-SOURCE-01    | Config/Account Source both have a current snapshot | service start        | Subscribe first then read; publish one complete Registry Snapshot | unit             | not-needed |
| M2B-REFRESH-01   | Source updates to v2 while v1 is being read | source invalidation  | Discard the stale generation, publish only v2 | unit             | not-needed |
| M2B-REFRESH-02   | Neither Source revision changed | Repeated invalidation | Do not rebuild the View or increase the Registry revision | unit             | not-needed |
| M2B-FAILURE-01   | v1 published, the next Source read fails | source invalidation  | v1 stays available; report the refresh error; a later success can recover to v2 | unit             | not-needed |
| M2C-SETTINGS-01  | Official, Personal, invalid and Account-filtered items | project settings     | Returns Personal explicit values, Effective values, issues and reorderable flags | unit             | not-needed |
| M2C-SELECTION-01 | Settings still contains unpublishable items | project selection    | Selection View only contains Providers/Models the Registry has published | unit             | not-needed |
| M2D-CONFIG-01    | Official or Personal Source updates | config source event  | Config Service notifies Registry to read the latest snapshots of both | unit             | not-needed |
| M2D-CONFIG-02    | Settings saves, deletes or reorders Personal config | repository update    | Modifies only the Personal layer within the Repository atomic boundary | unit             | not-needed |
| M2D-CONFIG-03    | Save an exact Provider/Model ID with regex metacharacters | settings model save  | Exact rule is escaped; does not unexpectedly match other IDs | unit             | not-needed |
| M2E-MIGRATE-01   | New Personal Config file absent, old config present | repository read      | One-way import, validate and atomically write the current schemaVersion file | unit/integration | not-needed |
| M2E-MIGRATE-02   | Personal Config is a supported old schemaVersion | repository read      | Migrate step by step across adjacent versions and write back the latest | unit             | not-needed |
| M2E-MIGRATE-03   | File version higher than the range the current program supports | repository read      | Error and do not overwrite the original file | unit             | not-needed |
| M2E-MIGRATE-04   | Old config conversion or atomic write of the new file fails | repository read      | Error and keep the old file; do not publish a half-migrated Snapshot | integration      | not-needed |

## E2E Handoff Notes

- Provider fixture: not-needed
- File-system fixture: not-needed
- Timing strategy: synchronous pure-domain unit tests
- Docker preset: not-needed
- Review risks: the production chain is not integrated yet; later integration must redo the Host/Worker/remote impact scan
