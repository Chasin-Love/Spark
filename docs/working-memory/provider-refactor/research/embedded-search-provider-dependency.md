# Embedded Search and Provider dependency research

> Status: research complete; no production code changed yet
> Date: 2026-08-10
> Corresponding stage design: [`../steps/01-model-and-request.md`](../steps/01-model-and-request.md)

## Conclusion

Embedded Search is a tool capability provided by the Environment, unrelated to the Model Provider. Although the current code resolves the model connection through `ModelConnectionPort`, the branch result only depends on the feature switch and Bash availability. The Provider dependency can be removed without moving to the new `Model` interface.

The target entry point can converge to:

```ts
resolveEmbeddedSearchBranchCapability({
  bashAvailable,
  embeddedSearchBranchEnabled,
})
```

## Code facts

`resolveEmbeddedSearchBranchCapability()` currently takes the Bash state, shell selection, model ref and `ModelConnectionPort`. The function resolves the Connection and puts model, provider kind, base URL and the credential-stripped Connection into the decision context.

What actually decides the result is only:

```text
embedded-search feature flag
             +
       Bash available
             |
             v
 useEmbeddedSearchBranch
```

model ref, provider kind, base URL, Provider options and shell selection all play no part in the decision. When Connection resolution fails, the function still returns the same result.

This result is consumed in three places:

```text
Main Runtime tool exposure
└─ decides whether to hide direct Glob / Grep

Tool executor
└─ writes embeddedSearch.enabled

Subagent Runtime
└─ decides the child tool surface
```

All three callers ultimately only read `useEmbeddedSearchBranch`.

The decision function lives at `apps/spark-cli/packages/core/src/embedded-search/capability.ts`; the three call sites are `runtime/methods/embedded-search-branch.ts`, `tool/executor/call-runner.ts` and `runtime/methods/subagent.ts`.

Existing tests require keeping part of the Provider context, on the grounds of possible future per-model branching; historical design also explicitly stated first-party is currently fixed-on, not differentiated by provider, source or variant. These prove the Provider Connection is reserved information, not a current behavior dependency.

## Cleanup boundaries

Implementation needs to change the capability input type, main Runtime, Tool executor, Subagent call sites and related tests together. Whether the shell supports prelude injection stays with the execution/adapter layer and does not affect the embedded tool surface the Agent sees.

This cleanup has no UI, persistence or protocol change and does not depend on the new `Model` interface landing. The behavior that must hold: hide direct Glob/Grep when the feature switch is on and Bash is available; keep exposing direct tools when Bash is unavailable or the switch is off.
