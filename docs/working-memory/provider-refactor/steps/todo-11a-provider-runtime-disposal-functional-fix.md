# 11A Provider Runtime Full Disposal Functional Fix

> Status: complete
>
> Date: 2026-08-25
>
> Task nature: a functional fix found in the [`Todo 11`](./todo-11-provider-runtime-composition-boundary-cleanup.md) review
>
> Related design: [`../design/registry/runtime.md`](../design/registry/runtime.md)

## 0. Task Positioning

This doc only fixes the problem that the Agent Protocol process does not release the complete Provider process resources. It is a functional defect found by the Todo 11 review,
but it does not depend on Todo 11's later decisions on the Runtime composition boundary, naming and public API, and can be implemented on its own.

This task does not mask an architecture problem with a temporary patch. "Temporary" means: while Todo 11 is shelved as a whole, first restore the full disposal semantics already declared
by the current existing lifecycle objects; when Todo 11 later reorganizes the composition root, the new outermost owner continues to carry the same disposal responsibility.

## 1. Confirmed Problem

The outermost result returned by `startProcessProviderRegistryRuntime()` owns the following resources:

```text
Process Provider Registry Runtime
|- Credential Store subscription (Standalone Prompt/TUI only)
|- Model Selection Config Repository
|  `- Node fs.watch
`- Node Provider Registry Runtime
   |- Provider Registry Service
   `- Provider Config watchers/repositories
```

The outer `dispose()` releases all resources by ownership; the inner `runtime.dispose()` only releases the Registry and Provider Config resources.

The current entries behave inconsistently:

| Entry | Current disposal call | Result |
| -------------- | ------------------------------------------------ | ------------------------------- |
| Prompt CLI | Outer `providerRegistryRuntime.dispose()` | Complete |
| TUI | Outer `providerRegistryRuntime.dispose()` | Complete |
| Protocol Agent | Inner `providerRegistryRuntime.runtime.dispose()` | Misses the Model Selection Repository |

A normal Protocol Agent startup environment provides the Model Selection Config file path. After the Repository's first `read()` it creates a persistent
`fs.watch`; disposing only the inner Runtime does not close that watcher.

So the current exit chain is actually:

```text
Protocol transport closes
        |
        v
Protocol finally disposes inner Registry/Config
        |
        v
Model Selection fs.watch still alive
        |
        v
Node event loop cannot drain naturally
        |
        v
CLI exit watchdog forces process.exit on expiry
```

This does not change model selection results or corrupt config, but it wrongly turns a normal Protocol Agent exit into a forced exit that depends on the watchdog.

## 2. Fix Goals

1. On Protocol Agent exit, call the outermost `dispose()` of the result returned by `startProcessProviderRegistryRuntime()`;
2. One call disposes the Model Selection Repository, Registry and Config file resources together;
3. Keep the existing lifecycle behavior of Prompt CLI, TUI and Host unchanged;
4. After exit, the event loop is no longer kept from draining naturally by the Model Selection watcher this task covers;
5. Tests take the outermost owner as the disposal entry and no longer mask the ownership error by manually disposing the Repository and the inner Runtime separately.

## 3. Implementation Points

### 3.1 Add Failing Tests First

- Add a composition disposal test for the Process Provider Registry Runtime, proving the outer `dispose()` disposes the Model Selection
  Repository and keeps disposing the inner Registry/Config;
- Add an assertion for the Protocol Agent cleanup, proving finally calls the full owner's `dispose()` instead of disposing only its
  `runtime` member;
- Change the manual combination of `modelSelectionConfigRepository.dispose()` + `runtime.dispose()` in existing tests to the outer
  `dispose()`, so the tests follow the production ownership contract;
- Tests must not rely on the CLI's one-second exit watchdog to judge cleanup success.

### 3.2 Fix the Protocol Cleanup Entry

Change the inner disposal in the Protocol Agent finally:

```ts
providerRegistryRuntime?.runtime.dispose();
```

to the outermost owner disposal:

```ts
providerRegistryRuntime?.dispose();
```

Keep executing through the existing `runProtocolCleanupStep`, ensuring a single-item failure does not skip the later Telemetry shutdown and does not overwrite the original error.

### 3.3 Keep the Existing Disposal Order

This change does not redesign the outer `dispose()`. Keep the current order:

1. Stop receiving new Standalone Credential changes;
2. Close the Model Selection Repository watcher;
3. Release the Registry and Provider Config resources.

The Protocol entry currently creates no Standalone Credential subscription, so the only actual leak confirmed this time is the Model Selection
watcher; calling the full owner also guarantees that newly added outer resources in the future are not bypassed by Protocol again.

## 4. Non-Goals

- Do not do the Runtime flattening, renaming or composition-root restructure that Todo 11 candidate;
- Do not delete `NodeProviderConfigRuntime`, `NodeProviderRegistryRuntime` or the Services Runtime;
- Do not decide the final public API of Node Config resources;
- Do not change the status quo that Host and Agent each maintain an in-process Registry;
- Do not change the read, save, sync and default-value semantics of Model Selection;
- Do not adjust the CLI exit watchdog; the watchdog stays the last resort for unknown leftover handles and cannot replace a resource owner's normal disposal;
- Do not extend handling of the bounded async window where a Standalone Credential refresh has started and races shutdown, unless an implementation test proves it forms an
  independent functional failure.

## 5. Acceptance Criteria

- The Protocol Agent finally calls only the outermost `dispose()` of the Process Provider Registry Runtime;
- With a Model Selection file path configured and `read()` executed, a full dispose closes the corresponding watcher;
- After dispose, the Model Selection Repository is no longer readable or writable, and the inner Registry/Config is also released;
- The existing outer disposal behavior of Prompt CLI and TUI stays unchanged;
- When another resource fails in cleanup, the Provider full disposal and Telemetry shutdown still run by the existing bypass rules;
- Related unit tests pass;
- `pnpm typecheck`, `pnpm lint` and `pnpm fmt:check` pass;
- Commit as a Conventional Commit when done.

## 6. Implementation Results

- Protocol cleanup now disposes the full owner returned by `startProcessProviderRegistryRuntime()` and no longer bypasses it
  Model Selection Repository；
- The lifecycle test wraps the real Process Runtime and observes outer and inner dispose separately, proving Protocol only calls the outer owner;
- The composition test proves that after a full dispose, both the Model Selection Repository and the Node Provider Registry Runtime refuse further use;
- The manual `repository.dispose() + runtime.dispose()` in existing tests was unified into the owner dispose;
- The review also found the Standalone CLI importer still referenced the Effective→Personal projection that Todo 35 deleted; it has now been closed per
  Todo 35 with an independent test added, to avoid a real CLI legacy migration silently becoming an empty config;
- The Bootstrap targeted 27 tests, Bootstrap typecheck, root lint, the format check of target files and `git diff --check` all pass.
