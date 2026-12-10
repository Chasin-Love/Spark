# Runtime Refactor

## Background

`packages/core/src/runtime.ts` already takes on many responsibilities such as session config, context initialization, model requests, the tool loop, compact, rewind, event persistence and background tasks. After the file grows too large, an agent can hardly locate the change boundary, and also can hardly judge whether side effects are concentrated in the right adapter or service layer.

## Goals

- The public exports of `./runtime.js` stay stable, and callers continue to use `AgentRuntime` and the existing public types.
- `AgentRuntime` keeps only the constructor, the public API types and the prototype method installation, and no longer carries all implementation details.
- The runtime is internally split by high-cohesion capability into `context`, `model`, `turn`, `tools`, `compact`, `rewind`, `persistence`, `background` and pure helper modules.
- Modules dispatch to each other only through explicit runtime internal contracts, and do not depend on file order or implicit global state.
- Newly added or refactored files default to no more than 400 lines; when a file is found to exceed the threshold it must be split further, or a clear follow-up split note left in the same change.

## Interface contract

The public contract is still provided by `packages/core/src/runtime.ts`:

- `AgentRuntime`
- `AgentRuntimeConfig`
- `AgentRuntimeDeps`
- public result types related to turn, resume, permission and checkpoint
- `RuntimeFactory`

The internal contract converges on `AgentRuntimeInternal`, which is used only inside `packages/core/src/runtime/*`, to describe runtime state fields and private collaboration methods. External packages must not import runtime internal modules.

## Errors and side effects

- External I/O such as models, files, child processes, MCP, artifacts and the session store must still enter through the existing ports/adapters.
- The split must not change error types, event payloads, trace propagation, permission broker behavior or session persistence semantics.
- Failure paths such as turn cancellation, model context exceeded, compact retry and rewind restore must keep the original event and log observability.

## Test coverage

- The existing runtime tests continue to serve as behavior regression coverage.
- Add a runtime module boundary test, to ensure `runtime.ts` does not bloat back into a giant implementation file.
- Run `npm run lint` and `npm test` before completing the change; if existing unowned changes in the repo cause failures, the failure points and risks must be recorded.
