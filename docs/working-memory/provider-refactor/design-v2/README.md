# Provider Refactor Design V2

> Status: current design entry
> Baseline: the Provider Refactor branch implementation and decided rulings as of this directory's creation
> Scope: Provider / Model config, resolution, Registry, Model creation, account Overlay, settings projection and execution boundaries

## Why V2 exists

Provider Refactor went through many rounds of design, implementation, real-device feedback and boundary corrections. The old `design/`, `steps/`, `research/`,
`plan/` and implementation logs keep the full process, but they simultaneously contain:

- the current design that has landed;
- interim designs explicitly superseded by later Todos;
- research candidates only used to find problems, never adopted as design;
- historical records of finished implementations;
- deferred, draft or still-running work;
- old terminology and old Schemas that no longer match the current code facts.

This directory no longer continues the style of accumulating context by migration stage; it is reorganized into two lines:

1. [`design.md`](./design.md): only the core design, principles and boundaries currently in force;
2. [`evidence-and-contradictions.md`](./evidence-and-contradictions.md): records evidence sources, historical contradictions, rulings,
   staging differences and unfinished items, for study and audit.

## Order of authority

On conflict, judge in this order:

1. the latest explicit user rulings and accepted follow-up designs;
2. implementation facts proven by the current domain Schema, Resolver, Registry, ModelFactory and their tests;
3. the current design in this directory;
4. content in the old `design/` not yet superseded by later decisions or code;
5. final conclusions of completed Todos / Bugfixes;
6. Research, Draft, Deferred Todos, implementation logs and historical plans.

Item 2 can only prove "what is implemented now" and cannot overturn item 1. When the implementation disagrees with a decided design, record it as implementation drift and fix the implementation;
accidental code behavior must not be promoted to design.

## How to read

- To understand what Provider Refactor ultimately solves and why the system is layered this way: read [`design.md`](./design.md).
- To judge whether an old field, old term or old Todo is still valid: check
  [`evidence-and-contradictions.md`](./evidence-and-contradictions.md)。
- To replay a specific migration process, test evidence or historical incident: go back to the parent level's `steps/`, `research/` and `plan/`.

## Maintenance rules

- A new Provider core design decision updates `design.md` first, then the code is implemented.
- When old material newly conflicts with the current design, do not rewrite the historical material; add a ruling record to the evidence document.
- Only content that has been decided and entered the current goals may be written into `design.md`.
- Draft, Deferred, Research or in-progress-but-unverified implementations must stay in the unfinished section of the evidence document.
- This directory introduces no new domain objects; "V2" is only a documentation-organization version, not a runtime version, Config Schema version or migration protocol.
