# Todo 28: Model Rule precedence and Provider/Model order canonicalization closeout

> Status: done
>
> Date: 2026-08-27
>
> Source: reverse implementation review after Todo 21/23 were completed
>
> Related tasks: [`Todo 21`](./todo-21-zcode-builtin-config-ownership-and-model-activation-order.md),
> [`Todo 23`](./todo-23-provider-refactor-decision-gap-closure.md)、
> [`Bugfix 02`](./bugfix-02-provider-reorder-drop-flicker.md)

## 1. Task scope

Todo 21 already established that Model Rules override later and the three-segment Provider/Model order; Todo 23 already completed the Host Preview
and atomic save for Model editing. A review after completion found two mechanical implementations that still do not fully meet the ruled semantics:

1. Effective Model Rules still concatenate the raw Personal Rule array directly, so Personal exact Rules are not guaranteed to come last;
2. Provider/Model write-side canonicalization puts the requested order first and then appends missing members, which is inconsistent with the Resolver's three-segment semantics of \"unordered
   Built-in first\".

This Todo is a closeout Bugfix of an existing design, and does not redesign Rules, Overlay, Settings Preview or drag interaction.

## 2. Boundary with recent Todos

After checking, there is no product design conflict, and the boundary is fixed as follows:

- Todo 23 already completed the Host Preview: the Host reads the real Effective Provider values from `providerId`,
  `api.type/baseURL`, and moves the Personal exact Rule first in preview state; this Todo keeps only regression proof and does not build a second
  Preview interface;
- Todo 25 already completed the retirement of the ZAPI product entry and is not part of this Todo;
- Todo 26 only changes the Zhipu Access Type/Mode, and does not change Model Rule precedence or ordered-member semantics;
- Todo 27 handles Model Overlay visuals, success feedback, Team state and Runtime Headers, and does not change the domain algorithm of this Todo;
- Bugfix 02 only manages the short-lived optimistic projection between drag release and Host View confirmation; this Todo only fixes the authoritative order finally written
  to Personal Config, and does not build a second UI Pending state.

## 3. Model Rule precedence

The only composition order of Effective Model Rules is fixed as:

```text
Spark Built-in Rules（完整保留 Built-in 内部顺序）
                       +
Personal Match Rules（保留 Personal Match 内部顺序）
                       +
Personal provider-model Rules（保留 Personal 精确 Rule 内部顺序）
```

This order is used for all of the following:

- The Registry/Resolver producing the Effective Model Config;
- The Settings new-model Preview;
- Settings Personal Model Draft Preview；
- Connection tests, ModelFactory and other chains that consume the Effective Model Config indirectly.

Spark Built-in Rules themselves are not reordered; the generic, API, Provider and Endpoint specializations inside Built-in are still decided by the author order of the Built-in file.
Do not implement precedence by rewriting the physical layout of the Personal JSON; do one deterministic grouping at the domain boundary where the Effective Rule
array is composed.

## 4. The single algorithm for the Provider/Model three-segment order

For any ordered set that has Built-in and Personal members, the result is fixed as:

```text
未出现在 requestedOrder 中的 Built-in 成员
                       +
requestedOrder 中仍然有效的成员
                       +
未出现在 requestedOrder 中的 Personal 成员
```

It must also follow:

- When Built-in and Personal share an ID, Built-in wins, and there is only one member;
- Duplicate IDs in the member array and in the requested order keep only the first occurrence;
- A stale ID is dropped directly;
- The result is the complete order of all currently valid members;
- `modelOrder` and `providerOrder` only sort; they do not create members, enable members or change source ownership.

For example:

```text
Built-in = [A, B]
Personal = [P, Q]
Requested = [P, B, stale, P]

Canonical = [A, P, B, Q]
```

For Provider, this algorithm acts only on the sortable `standard-builtin/standard-personal` segment; the Z.ai/BigModel Family
Providers keep the fixed front segment and are not written into Personal `providerOrder`. Model has no extra fixed segment.

The read-side Resolver and the write-side Config Service must reuse the same Provider domain pure function or share the same set of tested
vectors, and must not keep two similar-looking algorithms that place missing members differently.

## 5. Write boundary

The above canonicalization must cover all Personal Config operations that change members or order:

- Adding a Built-in Provider Personal Overlay;
- Creating a Personal-only Provider;
- Provider reorder and deletion;
- Canonicalizing historical/hand-written members and order when saving a Provider;
- Adding, renaming, deleting and reordering a Personal Model;
- Membership/order updates in the atomic save of a Model Draft.

After any write completes, the physical `providerOrder/modelOrder` should already be the complete, deduplicated canonical result with no stale IDs.
The read side still keeps fault-tolerant canonicalization, to handle hand-written or abnormal intermediate states; no migration or dual-read is built for an unreleased branch.

## 6. Implementation principles

- First prove the Personal Match/Exact precedence and three-segment write differences with failing tests, then change production code;
- Prefer deleting duplicate algorithms, and do not add Resolver-only and ConfigService-only helpers;
- Do not build a new Rule Registry, Order DTO, conflict object, shadow Config or Renderer ordering authority;
- Do not change the internal order of Personal Match Rules, and do not change the internal order of exact Rules;
- Do not change Model `enabled`, Provider visibility, executable/selectable, Active Model freezing or ModelSelection semantics;
- Do not affect the Local/Remote Host authority boundary, and do not touch the Desktop continuous or Mobile replayable chains.

## 7. Test plan

### 7.1 Rule precedence

- When a Personal exact Rule sits before a Match Rule in the physical array, the effective resolution is still Match first, exact last;
- Multiple Personal Match Rules keep their original internal override order;
- Multiple Personal exact Rules keep their original internal override order;
- The Built-in Rule array keeps its complete order, and Personal still only overrides after Built-in;
- Registry resolution, the new-model Preview and the Personal Draft Preview give consistent results for the same input.

### 7.2 Order canonicalization

- Unordered Built-in goes before the requested order, and unordered Personal goes after it;
- Stale/duplicate IDs in the requested order are removed;
- When Built-in/Personal share an ID, only the Built-in position is kept;
- Provider and Model use the same three-segment semantics;
- After adding, renaming, deleting, dragging and saving a Model Draft, the complete canonical order is persisted;
- On a save error the UI Pending of Bugfix 02 rolls back, and is not broken by the domain algorithm of this Todo.

### 7.3 Authority regression

- `baseURLMatch` keeps hitting correctly in the Host Preview;
- A Provider with an incomplete API returns a real validation issue, and the Renderer does not guess `anthropic-messages`;
- Preview does not modify the Personal Config, order or Registry revision.

## 8. Completion criteria

- Effective Rules obey `Built-in + Personal Match + Personal provider-model` on every resolution surface;
- The Resolver and Config Service no longer have two order helpers with different semantics;
- All order write boundaries produce a complete, deduplicated canonical order with no stale IDs;
- The Host Preview boundary already completed by Todo 23 stays unchanged;
- `configuration.md`, the configuration system overview and the related Feature Graph are updated together, and no longer claim that write canonicalization
  is done while the code still uses another algorithm;
- Provider targeted unit tests, `pnpm typecheck`, `pnpm lint`, the format check on modified files and `git diff --check`
  pass;
- Submit a Conventional Commit after completion.

## 9. Implementation result

- `ModelConfigRules.composeEffective()` became the only Effective Rule composition boundary for the Resolver and the two Settings Previews,
  and the physical Personal JSON no longer changes Match/exact precedence;
- `resolveOwnedOrder()` serves both the read-side Resolver and Provider/Model write canonicalization, and the write-side requested-first
  duplicate algorithm was deleted; Family Providers stay outside the fixed segment;
- Added regression tests for a Personal exact Rule placed physically first, the Provider three-segment write, and Facade/Registry consistency;
- `@spark/provider` 155 tests, typecheck, lint and `git diff --check` pass.
