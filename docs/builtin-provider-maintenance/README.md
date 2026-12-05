# Built-in provider template and model maintenance

This directory is the day-to-day maintenance entry for built-in Provider templates, model membership and model rules. The maintenance goal is to keep covering mainstream providers, prioritizing the latest flagship, lightweight/fast-tier and coding models; new, hot and free models are enabled by default aggressively. Whatever the existing protocols can take, we take, with no separate Agent eligibility review; missing Keys are listed separately pending live testing. Older models get less fine-grained maintenance, only removing members confirmed unusable. Full boundaries are in [Scope and principles](./scope.md); every config keeps its source, validation and delivery records.

This directory organizes the existing contracts and maintenance flow. Additions within scope and existing protocols may proceed directly; modifying, disabling or deleting existing config needs discussion and confirmation first. The Google native protocol is paused short-term; see the scope principles for exact boundaries. The current Git config version, inventory statistics and cumulative changes are all in [Current state](./current-state.md). Ark, StepFun, SiliconFlow and the standalone Bailian/Kimi/MiniMax plans have landed in config; real Key verification is listed separately as a todo.

This directory independently provides the background, concepts, rules, rationale and operating steps maintenance needs, without requiring other docs as prerequisite reading. In-directory links expand explanations; code links verify implementations; official material links check dated external evidence. Valid conclusions from historical material have been folded into the main text; unimplemented approaches are explicitly kept as candidates.

## Enter from a task

| What you want to do                            | Reading entry                                       |
| ---------------------------------------------- | --------------------------------------------------- |
| Decide which providers and models to maintain, how to expand and retire | [Scope and principles](./scope.md) |
| Understand templates, membership, rules, parameter mapping and prod/test config | [Configuration spec](./configuration.md) |
| Adjust template catalog order, insert brands or plans, distinguish personal ordering | [Provider display order](./configuration.md#供应商展示顺序) |
| See current templates, the full model list, default on/off and known gaps | [Current state](./current-state.md) |
| See Kimi K3.1 Pro's eight entry members and parameter differences | [K3.1 Pro spec](./kimi-k3-1-pro.md) |
| See MiniMax release, four entries and old-model handling | [M3.1 Flash spec](./minimax-m31-flash.md) |
| See OpenAI Terra additions and the pending Luna/Terra regression | [Terra maintenance spec](./openai-terra.md) |
| See the latest expansion proposals, rule differences and batching plan | [2026-10-14 expansion plan](./expansion-plan.md) |
| See this round's new scope, per-model evidence and validation gaps | [2026-10-15 implementation spec](./expansion-2026-10-15.md) |
| Keep tracking news, official catalogs and retirement notices | [Material tracking and this round's findings](./research.md) |
| Push a candidate to a config MR, assign human collaboration | [Maintenance workflow](./workflow.md) |
| Get API Keys, run real validation, leave reviewable evidence | [Validation spec](./validation.md) |
| Run capability-matched regressions, per-tier comparisons and reports | [Automated regression mechanism](./regression-testing.md) |
| Merge MRs, ship with releases, dynamically launch and roll back when needed | [Delivery spec](./delivery.md) |

## Fact boundaries

- **Config facts**: `config/provider/zcode-builtin.json` is the formal edit source; test config is derived by scripts. The Schema, Resolver and Adapter define what can actually be expressed and executed.
- **Maintenance decisions**: this directory records the intake scope, priorities, default on/off and operating rules; additions within the confirmed scope proceed directly; existing adjustments/deletions are discussed first; approaches beyond the current protocol capability are kept as candidates.
- **Validation facts**: config in the repo, official docs, an account that can call, and a shipped client are four different things. None substitutes for another.
- **History and present**: [Current state](./current-state.md) records this baseline and known differences; [Configuration spec](./configuration.md) explains the current rules and trade-offs. When an old list or historical todo conflicts with the code, re-verify; never auto-restore old config.

The model maintenance unit is **provider product entry x raw model ID x API protocol**. Same brand different plans, same model different aggregator entries, same endpoint different protocols: none may share a single validation conclusion.

## Completion conditions

A config maintenance item is complete when the scope is confirmed, prod/test config share one source, the related checks pass, real validation and gaps are clear, and the MR merge and delivery status are traceable. With a missing Key you may keep researching, adding tests and preparing the MR, but it must stay marked pending manual validation; never write it up as usable or live.

Fixed-account Providers share Release, model rules and environment conversion with ordinary templates. This directory explains the account entitlements, config ownership and effective boundaries maintenance must preserve; developing the account login product, session system or remote-control protocol is outside template maintenance scope.
