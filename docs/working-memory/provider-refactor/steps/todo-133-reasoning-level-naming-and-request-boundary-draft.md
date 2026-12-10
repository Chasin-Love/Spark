# Todo133: Reasoning level naming and request construction boundary

> Status: **Draft, discussion notes only, implementation not authorized; the naming scheme is not yet ruled.**
>
> 2026-09-12: the user asked to record the draft first and turn to other issues. This item is not part of the previously delivered 19 items; the Goal is not auto-resumed, and no config, migration or SDK changes.
>
> Related: [Todo95 level cleanup](./todo-95-builtin-reasoning-map-simplification-and-fallback.md), [Todo113 round-2 catalog and config](./todo-113-round2-research.md).

## Background and verified facts

- The user cares whether old and new models use the same naming standard, not only whether the same model was renamed back and forth.
- Todo95 commit `2c1addd3d8` changed `off` in 24 rules and `nothink` in 1 rule to `disabled`; the existing GPT-5.6 `none` stayed. The current old-value conversion entry handles only source-qualified `off/nothink`.
- Todo113 commit `262c42e592` added dedicated value domains containing `none` for GPT-5.4/Mini/Nano and Qwen3.8 Omni. Before that, these models lacked dedicated config and could fall to the generic fallback with only `disabled`.
- Hence the mix of "old models use the normalized `disabled`, new models use the native `none`"; none of the unification commits was found to have changed a native `none` and later restored it. The mix fits the then-allowed native `none` exception, but whether to keep that exception needs fresh discussion.
- The current request main chain validates level legality first; only after the SDK builds the request body does `model-option-map-fetch.ts` apply the Reasoning Map to the final JSON. The self-owned execution main chain inspected shows no message-packing branch chosen on `reasoningLevel === "none"`; that neither proves every SDK interior lacks such a branch nor is a confirmed SDK fault.

```text
Selection level → domain validation → kept as Map input
                                 |
SDK builds messages/request body  |
          |                      |
          +----→ apply the Reasoning Map → send the request

If an SDK needs the reasoning state before packing: the final JSON Patch may not cover that stage's behavior.
```

## The user's concern

No insistence on using our own off name; following the vendor is also an option. But a vendor may have no string level to copy directly: off may be expressed via `thinking.type`, a boolean switch, field omission or a request-construction branch. Only unifying names or copying the vendor can never replace checking the execution semantics.

## Directions to discuss (none is an implementation ruling)

1. **Unify the internal off marker**: built-in config uniformly `disabled`, native parameters expressed by the Map; withdraw the native `none` exception. The impact on existing selections and personal Maps needs assessing.
2. **Prefer vendor naming**: keep native levels when they exist; agree a stable name only when there is just a boolean switch and no native off name. Cross-model selection value inconsistency must be accepted or resolved, with a clear standard for new models, never an ad-hoc call each time.
3. **Request-stage boundary**: first verify whether a specific SDK/interface needs to consume the reasoning state before packing; if so, pin down its correct adaptation point. It cannot be solved by renaming strings, and no global state or conversion layer gets built without evidence.

## Follow-up investigation and acceptance scope

- [ ] Against the existing model/API/site rules, list the off values, the actual request fields, and the difference between default/off/low-intensity reasoning; check models without an official off enum in particular.
- [ ] Trace the real construction process of the SDKs in use, verifying with discriminating request captures whether the Map is applied too late; never verifying only that the target field appears in the final JSON.
- [ ] Pin down the rules selection naming, UI copy and request parameters each follow, then decide whether to change config or adapt code.
- [ ] If renaming, assess the selections saved as `none` and the old fallback `disabled`, personal value domains and Maps; define a bounded conversion scope, never bulk-replacing historical data.
- [ ] After the scheme is ruled, update the spec and add failing tests first, then implement; organize verification by actual impact, never using the draft to launch a big regression.

## Boundaries

- `minimal/low` is not automatically off; omitting the parameter is not automatically off; a model that does not support off cannot gain an off capability just through naming unification.
- The generic Runtime never scatter-decides behavior by guessing vendor level strings; the current Map is responsible only for the request-body changes it can express, never claiming to cover every packing-stage difference.
- Never touch user-custom value domains/Maps, historical execution records or running Models without authorization; the old/new selection handling plan gets settled after this item is formally ruled.
- This currently records the problem and candidate schemes only; it declares no newly found request fault and implements no Kimi Code plan integration or other deferred features.
