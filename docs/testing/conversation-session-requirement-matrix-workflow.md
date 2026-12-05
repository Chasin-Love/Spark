# Conversation Session Requirement Matrix Workflow

This document defines the "requirement clarification branch" instance for the conversation session domain. The general entry is the `.agents/skills/feature-boundary-planner` skill: the user first describes the feature to add or adjust, the Agent finds related concepts from existing docs and code, formally enumerates state combinations, prunes them step by step with the user, and finally produces the case documentation to cover.

## Goals

- Turn "I want to change a feature" into a reviewable state space instead of writing E2E directly.
- Generate candidate combinations using the existing protocol, case catalog, coverage matrix, and formal-proof conventions.
- Document separately the combinations the product has confirmed, needs to confirm, explicitly prunes, and deliberately does not cover.
- Hand only `accepted` cases to the later E2E manual-review / promotion pipeline.

## Input

The user only needs to give a natural-language change first, for example:

```text
while running, a queued message can be clicked to send immediately
```

If the description is insufficient, the Agent only asks the minimum necessary questions first, such as "is this a fix to existing behavior, or a new entry point?"

## Context discovery

Prefer finding product semantics in documents first, then read code to confirm the current implementation and observable evidence:

1. Protocol layer: `docs/conversation-protocol-declaration.md`
2. case catalog：`docs/conversation-session-case-catalog.md`
3. Coverage matrix: `docs/testing/conversation-session-e2e-coverage-matrix.md`
4. Related specialized matrices: fork, goal, fault, tool cross-product, network/SSE, recovery/isolation, etc.
5. Current implementation: UI surface, store/runtime state, protocol events, fixtures/helpers

Output a concept map recording where each concept comes from and why it relates to this requirement.

## Dimension extraction

Only collect factors that change product outcomes or assertions. Common dimensions include:

| Type | Examples |
| --- | --- |
| Product state | `session.phase`, `queue.length`, `queue.autoDrain`, `goal`, `compact.origin` |
| Input events | send text, `/goal`, `/compact`, stop, edit, fork, queue send-now |
| Target objects | latest turn, old turn, assistant message, user query, queue item |
| Entry surface | composer, turn actions, queue actions, toolbar, goal control |
| Runtime forms | text streaming, tool call, compact pending, goal verification |
| Config/environment | model/provider/thought, desktop continuous, web remote replayable, Docker replay |
| Evidence layers | UI, runtime/store, protocol, network/SSE, files, logs |

If a dimension is entirely absorbed by an invariant, skip its full permutation, but record the pruning reason and a representative case.

## Enumeration and pruning

The enumeration view follows the formal-proof structure:

```text
state -> candidate -> guard -> effect -> case
```

First take the Cartesian product of the relevant dimensions, then prune by guards and invariants. Every candidate combination must be classified into one state:

| State | Meaning |
| --- | --- |
| `accepted` | product semantics clear, setup/action/assert writable |
| `undefined` | can genuinely happen, but product semantics unconfirmed |
| `pruned` | explicitly cut by a guard or invariant |
| `ignored` | exists but not covered by the current version; the scope reason must be written |
| `bug-candidate` | the current implementation appears to violate a confirmed protocol |

The Agent confirms with the user in only small batches of questions at a time, avoiding dropping a huge matrix at once. Questions must include candidate answers and their impact, and the document is written back after the user answers.

## Document output

One requirement clarification produces or updates at least:

1. `docs/conversation-session-case-catalog.md`: new/updated natural-language cases.
2. `docs/testing/conversation-session-e2e-coverage-matrix.md`: mark accepted-but-unimplemented cases as `missing` or `planned`.
3. If there are undefined items: add or update a decision worksheet/backlog, spelling out the question, candidate conventions, and write-back target.
4. For a specialized dimension: sync the corresponding specialized matrix instead of stuffing every combination into the main-path matrix.

An accepted case in the documents must contain setup, action, assertion, and at least one non-UI evidence layer. Merely passing through a state on some path does not count as coverage.

## E2E handoff

Only `accepted` cases enter the E2E landing flow:

1. Generate a `manual-review/pending` spec.
2. Run manual/capture and review manually.
3. Organize case-local provider/file fixtures.
4. After promotion, enter formal replay and the Docker suite.

That follow-up flow is owned by the `.agents/skills/e2e-case-lifecycle` skill. The requirement clarification branch neither generates formal E2E directly nor writes `undefined` items as test assertions.
