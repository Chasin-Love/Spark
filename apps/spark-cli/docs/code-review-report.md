# zcode-cli End-to-End In-Depth Code Review Report

> Review scope: all 15 subpackages under `/apps/spark-cli/packages`
> Review date: 2026-06-04
> Code size: ~96K lines of source + ~49K lines of tests

---

## 1. Overall Architecture Assessment

### 1.1 Judgment of the Current Architecture Style

The project uses a **layered Monorepo + Port/Adapter** architecture, intending to achieve:

```
cli (entry) → bootstrap (orchestration) → core (business) → contracts (contracts)
                                        ↕
                                    adapters (infrastructure)
```

Package dependencies (actual):

```
contracts ← core ← bootstrap ← cli
              ↑        ↑         ↑
           shared-types  adapters ← bootstrap
              ↑
           tui ← cli
           i18n ← bootstrap, cli, tui
```

**There is a DDD tendency**: the contracts package defines Port interfaces, core depends on interfaces rather than implementations, and adapters provide concrete implementations. But **the actual landing deviates seriously from this intent**, and core has many structural problems inside.

### 1.2 Top 5 Main Structural Problems (by severity)

| # | Problem | Severity | Impact |
|---|------|----------|------|
| 1 | **AgentRuntime God Object**: 1 class carries 90+ methods and 40+ state fields, installed through prototype monkey patching | P0 | Any change has a ripple risk, and it cannot be tested independently |
| 2 | **Mixin via the `this: AgentRuntimeInternal` pattern**: 30+ method files are all bound to the same huge interface, forming a "fake split" | P0 | The files were split but the responsibilities were not, and all methods share all the state |
| 3 | **Duplicate type definitions between contracts and core**: `PermissionDecisionResult`, `ToolScheduleItem` and others are each defined twice, with inconsistent fields | P0 | A risk of runtime type mismatch |
| 4 | **deps.ts centralized re-exports**: a 209-line re-export file lets every methods file access any dependency | P1 | Implicit coupling, and the real dependency boundary cannot be seen |
| 5 | **The shared-types package is almost an empty shell**: only 35 lines, 4 types, overlapping with the responsibilities of contracts | P2 | Cognitive load, and new developers do not know where to put things |

### 1.3 Suggested Target Architecture Direction

Keep the Port/Adapter idea, but enforce it strictly:

1. **Split core internally into independent submodules**: agent-loop, compact, tool-execution and session-lifecycle each own independent state and interfaces
2. **Eliminate the God Object**: split AgentRuntime into several collaborating services that interact through explicit interfaces
3. **Make contracts the single type authority**: delete the duplicate definitions in core/runtime/types.ts, and move all runtime types into contracts
4. **Split deps.ts by submodule**: each submodule imports only the Ports it needs

---

## 2. Module-Level Review

### 2.1 @spark/core (36K lines of source)

#### 2.1.1 Module Positioning

- **Responsibilities it should carry**: agent loop orchestration, tool scheduling, context building, compact policy, permission decisions
- **Actual current responsibilities**: all of the above + session persistence + event reduction + message serialization + MCP management + memory management + workflow scheduling + subagent orchestration + retry policy + diagnostic logging
- **Deviation and consequence**: the core package has become an "everything" layer, any requirement adds methods here, and the single-point change risk is extremely high

#### 2.1.2 Dependencies and Call Chain

- Depends on: `@spark/contracts`, `@spark/shared-types`, `cheerio`, `diff`
- Depended on by: `@spark/bootstrap`, `@spark/tui`, `@spark/cli`
- **Unreasonable dependency**: core directly does `import cheerio` for HTML parsing (the webfetch handler); this is an infrastructure concern and should sink down into adapters

#### 2.1.3 Problem List

##### P0-1: AgentRuntime God Object — 1 class with 90+ methods

- **Evidence**: `agent-runtime.ts` defines a class with 40+ private fields, `internal.ts` defines an interface with 40+ fields, `internal-methods.ts` + `internal-turn-methods.ts` together define 90+ methods, and `methods/index.ts` installs all methods through `proto.xxx = xxx`
- **Risk**: any method change may affect shared state; submodules cannot be instantiated independently for testing; new features can only keep adding methods
- **Suggestion**: split into independent services such as `TurnOrchestrator`, `CompactManager`, `PersistenceService`, `ToolDispatcher`, `ContextManager`

##### P0-2: Mixin via `this: AgentRuntimeInternal` — fake split

- **Evidence**: the function signatures in all `methods/*.ts` files are `export function xxx(this: AgentRuntimeInternal, ...)`, injected into the prototype through `installAgentRuntimeMethods`. The 30+ files look independent but actually share the same state
- **Risk**: the file split gives the illusion of "already decoupled", while the actual coupling is no different from a monolith; methods have implicit dependencies on shared fields
- **Suggestion**: encapsulate each group of methods as an independent class/module that takes explicit dependency injection

##### P0-3: Duplicate type definitions — `PermissionDecisionResult` and others

- **Evidence**:
  - `runtime/types.ts:266` defines `interface PermissionDecisionResult { allowed, reason, modifiedInput, permissionUpdates }`
  - `permission/service.ts:37` defines `interface PermissionDecisionResult { decision, allowed, reason, modifiedInput, escalated, mode, ruleId, riskLevel, sideEffectScope }`
  - The fields of the two places are completely different! The `runtime/types.ts` version has only 4 fields, and the `permission/service.ts` version has 9 fields
  - Likewise `ToolScheduleItem` has one copy each in `agent/turn-state.ts:126` and `tool/scheduler.ts:18`, with different fields (the former has no toolName, the latter does)
- **Risk**: at runtime a type mismatch may cause silent data loss
- **Suggestion**: unify into `@spark/contracts`, and delete the duplicate definitions inside core

##### P1-1: `deps.ts` centralized re-exports — implicit coupling

- **Evidence**: `runtime/deps.ts` has 209 lines, re-exporting 50+ values and 80+ types from `@spark/contracts`, as well as re-exporting from its own other modules
- **Risk**: when each methods file does `import { ... } from "../deps.js"` the real source cannot be seen, nor does it know what it actually depends on
- **Suggestion**: each submodule imports the types it needs directly from contracts, and the global deps.ts is deleted

##### P1-2: `modelAdapter?: any` — escaping the type system

- **Evidence**: `agent-runtime.ts:120` declares `private modelAdapter?: any; // AiSdkModelAdapter - avoid circular dep`
- **Risk**: type safety is lost, and the compiler cannot check whether the calls are correct
- **Suggestion**: define a `ModelPort` interface in contracts (it already exists but is not used), and replace `any` with `ModelPort`

##### P1-3: the context-usage methods should not be methods of AgentRuntime

- **Evidence**: `estimatedMetric`, `estimatedMetricFromKnown` and `sumMetrics` in `context-usage.ts` are all pure computation functions, bound through `this: AgentRuntimeInternal`, but actually use no instance state
- **Risk**: false coupling, cannot be tested independently, and adds to the size of the God Object
- **Suggestion**: extract into an independent module `@spark/core/src/context/usage-metrics.ts`, exported as pure functions

##### P1-4: the workflow module carries too much responsibility in core

- **Evidence**: the `workflow/` directory has `lifecycle.ts` (590 lines), `expert/` (10+ files) and `scheduler/` (8+ files), about 5000 lines of code in total
- **Risk**: workflow itself is an independent subsystem and should not be embedded in core
- **Suggestion**: consider splitting it into an independent `@spark/workflow` package that interacts with core through Ports

##### P2-1: files exceed the 400-line limit

- **Evidence**: the following files exceed the 400-line upper limit set by the project's AGENTS.md:
  - `workflow/lifecycle.ts`: 590 lines
  - `subagent/runner.ts`: 557 lines
  - `permission/service.ts`: 453 lines
  - `runtime/types.ts`: 431 lines
  - `runtime/helpers/model-errors.ts`: 422 lines
  - `runtime/helpers/turn-errors.ts`: 408 lines
  - `agent/session-history-hydrator.ts`: 403 lines
  - All runtime/methods/*.ts files (23) average 300 lines, but several are close to 400
- **Suggestion**: split per the project rules

#### 2.1.4 Refactoring Suggestions

**Phase 1 — Extract pure computation modules (can be done immediately)**

```
core/src/context/
  usage-metrics.ts     <- extract estimatedMetric/sumMetrics from runtime/methods/context-usage.ts
  token-estimator.ts   <- extract estimateTokens/estimateMessageTokens from compact/index.ts
```

**Phase 2 — Split AgentRuntime into collaborating services**

```typescript
// Target structure (illustrative)
class TurnOrchestrator {
  constructor(
    private contextManager: ContextManager,
    private toolDispatcher: ToolDispatcher,
    private compactManager: CompactManager,
    private persistence: PersistenceService,
  ) {}
}

class CompactManager {
  constructor(
    private messageHistory: MessageHistory,
    private modelPort: ModelPort,
    private persistence: PersistenceService,
  ) {}
  // autoCompactIfNeeded, compactActiveConversation, etc.
}

class PersistenceService {
  constructor(
    private sessionStore: SessionStorePort,
    private eventStore: SessionEventStorePort,
  ) {}
  // persistUserPrompt, persistAssistantMessage, etc.
}
```

**Phase 3 — Migrate methods to the corresponding services**

Migrate the functions in each existing `methods/*.ts` to the same-named methods of the corresponding service, keeping function signatures unchanged (only removing `this: AgentRuntimeInternal`, replaced by explicit dependency parameters).

---

### 2.2 @spark/contracts (11K lines of source)

#### 2.2.1 Module Positioning

- **Responsibilities it should carry**: define all cross-package shared interface contracts, Port definitions, event schemas, tool schemas
- **Actual current responsibilities**: the above + the workflow script DSL + goal formatting functions + compact boundary parsing functions + model catalog constants
- **Deviation and consequence**: contracts contains business logic functions (such as `formatGoalCompletionVerificationPrompt`, `formatTodoStateForModel`), violating the "no logic in the contract layer" principle

#### 2.2.2 Dependencies and Call Chain

- Depends on: `zod`, `zod-to-json-schema`
- Depended on by: almost all other packages
- **Reasonable**: no circular dependency, and the dependency direction is correct

#### 2.2.3 Problem List

##### P0-4: contracts contains business logic functions

- **Evidence**:
  - `contracts/src/memory/index.ts` exports formatting functions such as `formatGoalCompletionVerificationPrompt`, `formatGoalCompletionVerificationFailurePrompt`, `escapeGoalPromptText`
  - `contracts/src/compact/index.ts` contains policy functions such as `getAutoCompactThreshold`, `shouldAutoCompact`
  - `contracts/src/rewind/index.ts` contains decision functions such as `evaluateRewindTarget`
- **Risk**: a contracts change may affect all downstream; business logic mixed into the contract layer raises the cost of understanding
- **Suggestion**: move the policy/formatting functions into the corresponding core modules, and keep only pure types and schemas in contracts

##### P1-5: the contracts package is too large (11K lines)

- **Evidence**: 60+ source files, including complete tool schema definitions, the workflow script DSL, the model catalog, etc.
- **Risk**: compilation gets slower; changing a tool schema causes the whole of contracts to recompile
- **Suggestion**: split the `tools/` directory into an independent `@spark/tool-schemas` package, or use the existing sub-path export `@spark/contracts/tools` for logical isolation

##### P2-2: session-store.port.ts is 750 lines

- **Evidence**: a single file defines all the session storage interfaces, including message, session, todo, checkpoint, usage, etc.
- **Risk**: does not meet the 400-line rule; changing any sub-interface affects the whole
- **Suggestion**: split by domain into `message-store.port.ts`, `session-meta.port.ts`, `todo-store.port.ts` and so on

#### 2.2.4 Refactoring Suggestions

```typescript
// contracts should keep
export interface SessionStorePort { ... }       // Port interface
export const WebFetchInputSchema = z.object()  // Zod schema
export type WebFetchInput = z.infer<>          // derived type

// contracts should move out
export function formatGoalCompletionVerificationPrompt()  // → core/context/
export function shouldAutoCompact()                        // → core/compact/policy.ts
export function evaluateRewindTarget()                     // → core/runtime/helpers/rewind.ts
```

---

### 2.3 @spark/adapters (23K lines of source)

#### 2.3.1 Module Positioning

- **Responsibilities it should carry**: provide concrete implementations for the Ports defined in contracts
- **Actual current responsibilities**: Port implementations + model catalog management + model runner (including retry, streaming, diagnostics, etc.) + auth OAuth + MCP connections + config merging + plugin loading
- **Deviation and consequence**: the model subdirectory (30+ files, about 8K lines) carries too much runtime logic

#### 2.3.2 Dependencies and Call Chain

- Depends on: `@spark/contracts`, `ai`, `@ai-sdk/anthropic`, `@ai-sdk/openai`, `cheerio`, `jimp`, `proxy-agent`, `ripgrep`, `zod`
- Depended on by: `@spark/bootstrap`, `@spark/cli`
- **Unreasonable**: adapters directly depends on `cheerio` (webfetch HTML parsing) and `jimp` (image processing); these are called through Ports by the tool handlers in core, but currently core imports cheerio directly

#### 2.3.3 Problem List

##### P1-6: the model/runner split is excessive — 30 files but highly coupled

- **Evidence**: `model/` has `runner.ts`, `runner-generate.ts`, `runner-stream.ts`, `runner-retry.ts`, `runner-runtime.ts`, `runner-status.ts`, `runner-debug.ts`, `runner-diagnostics.ts`, `runner-normalization.ts`, `runner-options.ts`, `runner-record.ts` and others, 12 runner-* files in all
- **Risk**: the split granularity is too fine, making it hard to trace logic across files; runner.ts is only 200 lines but orchestrates the other 11 files
- **Suggestion**: merge into 3-4 cohesive modules: `runner-core.ts` (main loop), `runner-stream.ts` (stream handling), `runner-retry.ts` (retry policy), `runner-normalization.ts` (input/output normalization)

##### P1-7: authentication logic is scattered

- **Evidence**: `auth/` has 8 files: `bigmodel-oauth.ts`, `browser.ts`, `cli-oauth.ts`, `coding-plan-api-key.ts`, `credential-cipher.ts`, `localhost-callback.ts`, `shared-credentials.ts`, `index.ts`
- **Risk**: each authentication method is implemented independently, with no unified abstraction
- **Suggestion**: define an `AuthProvider` interface, with each implementation following a unified contract

##### P2-3: the storage/session-store file hierarchy is too deep

- **Evidence**: `storage/session-store/repositories/` has 9 files, plus codecs, migration and so on, 20+ files in total
- **Risk**: simple SQLite storage is split into too many fragments
- **Suggestion**: merge by aggregate root, for example `message-repository.ts` + `session-repository.ts` + `migration.ts`

---

### 2.4 @spark/bootstrap (11K lines of source)

#### 2.4.1 Module Positioning

- **Responsibilities it should carry**: assemble core + adapters, provide the app-level API, orchestrate the startup flow
- **Actual current responsibilities**: the above + the Spark Protocol server + the custom command system + the workflow script runner + model selection + plugin management + session management
- **Deviation and consequence**: the script-workflow related code takes 11 files (~3000 lines) and is an independent subsystem

#### 2.4.2 Problem List

##### P1-8: the script-workflow subsystem is embedded in bootstrap

- **Evidence**: `app/script-workflow-*.ts` has 11 files
- **Risk**: bootstrap's assembly responsibility is mixed with workflow runtime logic
- **Suggestion**: split into an independent `@spark/workflow-runner` package

##### P1-9: the zcode-protocol subsystem is embedded in bootstrap

- **Evidence**: `zcode-protocol/` has 13 files (~4000 lines), containing a complete JSON-RPC server
- **Risk**: the protocol layer is coupled with bootstrap
- **Suggestion**: split into an independent `@spark/protocol-server` package

---

### 2.5 @spark/tui (7.3K lines of source)

#### 2.5.1 Module Positioning

- **Responsibilities it should carry**: terminal UI rendering, user input handling, presentation-layer state
- **Actual current responsibilities**: the above are basically reasonable, but `state.ts` carries too much presentation logic

#### 2.5.2 Problem List

##### P1-10: tui depends on @spark/core — cross-layer call

- **Evidence**: `"@spark/core": "workspace:*"` in `tui/package.json`
- **Risk**: the TUI layer should not depend directly on the business core layer, and should depend only on the types in contracts
- **Suggestion**: the TUI interacts with the runtime through interfaces in contracts, and does not import the core implementation directly

##### P2-4: the app-*.ts naming is messy

- **Evidence**: 88 `app-*.ts` files, with naming that has no hierarchy
- **Risk**: hard to locate the code of a specific feature
- **Suggestion**: build subdirectories by feature domain: `components/`, `panels/`, `keyboard/`, `state/`

---

### 2.6 @spark/cli (6.8K lines of source)

#### 2.6.1 Module Positioning

- **Responsibilities it should carry**: CLI entry, argument parsing, command routing
- **Actual current responsibilities**: the above + TUI startup + runtime loading + command center + login flow

#### 2.6.2 Problem List

##### P1-11: the cli package has too many tui-* files

- **Evidence**: `cli/src/` has `tui-command.ts`, `tui-command-data.ts`, `tui-command-state.ts`, `tui-login-state.ts`, `tui-prompt-handler.ts`, `tui-runtime-loader.ts`, `tui-startup-locale.ts`, `tui-stderr.ts`, `tui-submit-metadata.ts`, `tui-workflow-panel.ts`, `tui-workspace-git.ts`, `tui-workspace-paths.ts`, 12 tui-* files in all
- **Risk**: the CLI package carries responsibilities that belong in the tui package
- **Suggestion**: move the tui-* files into the `@spark/tui` package, and let cli only handle entry orchestration

##### P2-5: test files are too large

- **Evidence**: `cli/tests/cli.unit.test.ts` is 4573 lines
- **Risk**: a single file is too large, and tests are hard to locate
- **Suggestion**: split the test files by feature domain

---

### 2.7 @spark/shared-types (35 lines of source)

#### 2.7.1 Problem List

##### P1-12: shared-types overlaps with contracts in responsibility

- **Evidence**: `shared-types/src/index.ts` defines only 5 types: `JsonValue`, `RunContext`, `GlobalLocale`, `GlobalOptions`, `RuntimeInfo`. Of these, `RuntimeInfo` also has a `getRuntimeInfo` function in core's `environment.ts`
- **Risk**: new developers do not know whether a type goes in shared-types or contracts
- **Suggestion**: merge shared-types into contracts, and delete the shared-types package

---

### 2.8 @spark/i18n (961 lines of source)

#### 2.8.1 Module Positioning

- Basically reasonable, only provides internationalization strings

##### P2-6: no test coverage

- **Evidence**: only 75 lines of tests
- **Suggestion**: add basic tests to ensure key completeness

---

### 2.9 Plugin Packages

- `@spark/android-emulator-plugin`、`@spark/ios-simulator-plugin`、`@spark/document-skills-plugin`、`@spark/skill-creator-plugin`
- Basically reasonable, connected through the MCP protocol, decoupled from the main system
- **Problem**: no test coverage

---

## 3. Dead Code and Redundancy Review

### 3.1 Dead Code Candidate List

| Candidate | Location | Basis | Suggestion |
|------|------|----------|------|
| `PermissionDecisionResult` (runtime/types.ts) | `runtime/types.ts:266` | Duplicates the definition in permission/service.ts and has fewer fields (4 vs 9), and the actual consumers use the service.ts version | Delete the runtime/types.ts version |
| `ToolScheduleItem` (turn-state.ts) | `agent/turn-state.ts:126` | Duplicates the definition in tool/scheduler.ts and has fewer fields (3 vs 8) | Delete the turn-state.ts version |
| `core/src/output.ts` | `output.ts` | Exports only `color`, `formatJson`, `supportsColor`, which are CLI-layer concerns | Move to the cli package or delete |
| `core/src/environment.ts` | `environment.ts` | Exports only `getRuntimeInfo`, whose return type duplicates `RuntimeInfo` in shared-types | Move to bootstrap or delete |
| The `PermissionDecisionResult` import in the `AgentRuntime` declaration merge | `agent-runtime.ts:79` | Imports the runtime/types.ts version from deps, but should actually use the permission/service.ts version | Use the contracts version uniformly |

### 3.2 Duplicate Logic Map

| Duplicate logic | Location A | Location B | Difference | Suggested keep |
|----------|--------|--------|------|----------|
| `PermissionDecisionResult` type | `runtime/types.ts` | `permission/service.ts` | Different field counts | Move into contracts, unify into one |
| `ToolScheduleItem` type | `agent/turn-state.ts` | `tool/scheduler.ts` | Different field counts | Move into contracts, unify into one |
| `estimateTokens` | `context/index.ts` | `compact/index.ts` | Implementations may differ | Unify into `context/token-estimator.ts` |
| `formatLocalIsoDate` | `contracts/time/local-date.ts` | Used by `runtime/helpers/` | Single definition | Keep the contracts version |
| Provider business error parsing | `runtime/helpers/model-errors.ts` (422 lines) | `adapters/src/model/provider-finish-business-error.ts` | Both places parse provider business errors | Unify into contracts or core |

### 3.3 Redundancy Patterns

**Pattern 1: every methods/*.ts function is a method of `this: AgentRuntimeInternal`**

30+ function files all declare `this: AgentRuntimeInternal`, then install through `proto.xxx = xxx`. This means:
- every function can access all 40+ state fields
- every function can call all 90+ methods
- the actual dependency is only a small part of that

**Suggestion**: group the functions by real dependencies and encapsulate them as independent services.

**Pattern 2: the WebFetch handler is split into 8 files**

```
webfetch.ts → webfetch-cache.ts, webfetch-constants.ts, webfetch-content.ts,
              webfetch-errors.ts, webfetch-network.ts, webfetch-processing.ts,
              webfetch-trace.ts, webfetch-types.ts, webfetch-url.ts
```

9 files handle one tool, but the actual logic is about 300 lines. Over-splitting raises the navigation cost.

**Suggestion**: merge into 3 files under the `webfetch/` directory: `handler.ts`, `network.ts`, `types.ts`.

---

## 4. Refactoring Roadmap and Priorities

### P0 — Highest impact on correctness/stability/maintenance cost (must change)

#### P0-A: Unify duplicate type definitions

- **Scope of change**: `core/src/runtime/types.ts`, `core/src/permission/service.ts`, `core/src/agent/turn-state.ts`, `core/src/tool/scheduler.ts`
- **Migration steps**:
  1. Define the authoritative `PermissionDecisionResult` and `ToolScheduleItem` in `@spark/contracts`
  2. All consumers in core change to import from contracts
  3. Delete the duplicate definitions in core
- **Risk**: low — a pure type migration, and the compiler will catch omissions
- **Verification**: `pnpm run typecheck`
- **PR granularity**: 1 PR

#### P0-B: Fix the `modelAdapter?: any` type escape

- **Scope of change**: `core/src/runtime/agent-runtime.ts`, `core/src/runtime/types.ts`
- **Migration steps**:
  1. Confirm the `ModelPort` interface (already defined in contracts) meets all of core's call needs
  2. Change `modelAdapter?: any` to `modelAdapter?: ModelPort`
  3. Fix all type errors
- **Risk**: medium — need to confirm the ModelPort interface covers everything
- **Verification**: `pnpm run typecheck` + related integration tests
- **PR granularity**: 1 PR

#### P0-C: Move the business logic functions out of contracts

- **Scope of change**: `contracts/src/memory/index.ts`, `contracts/src/compact/index.ts`, `contracts/src/rewind/index.ts`
- **Migration steps**:
  1. Identify all non-pure-type/schema exports in contracts
  2. Create corresponding modules in core to receive these functions
  3. contracts keeps a re-export for a while (a transition period), marked `@deprecated`
  4. Delete the re-export in contracts in the next version
- **Risk**: medium — all downstream import paths need updating
- **Verification**: `pnpm run typecheck` + full tests
- **PR granularity**: split by subdomain into 3 PRs (memory, compact, rewind)

### P1 — Affects extensibility/collaboration efficiency (suggested to change soon)

#### P1-A: Split the AgentRuntime God Object

- **Scope of change**: all of `core/src/runtime/`
- **Migration steps**:
  1. **Phase 1**: extract pure computation modules (no state dependency)
     - `context-usage.ts` → `context/usage-metrics.ts`
     - the threshold calculation in `compact/policy.ts` → `compact/calculator.ts`
  2. **Phase 2**: extract PersistenceService
     - extract all `persist*` methods from methods
     - inject `SessionStorePort` + `SessionEventStorePort`
  3. **Phase 3**: extract CompactManager
     - extract `compact*.ts`, `microcompact.ts` from methods
     - inject `MessageHistory`, `ModelPort`, `PersistenceService`
  4. **Phase 4**: extract TurnOrchestrator
     - extract `turn.ts`, `turn-loop.ts`, `turn-model-step.ts`, `turn-tools.ts` from methods
     - orchestrate CompactManager, ToolDispatcher, ContextManager
  5. **Phase 5**: AgentRuntime becomes a thin Facade
     - only holds references to each service
     - the public API is unchanged, and internally delegates to each service
- **Risk**: high — a core architecture change that needs to be advanced step by step
- **Rollback strategy**: each Phase can be rolled back independently; the AgentRuntime Facade keeps API compatibility
- **Verification**: run full tests + a manual smoke test after each Phase
- **PR granularity**: 1-2 PRs per Phase

#### P1-B: Eliminate the deps.ts centralized re-exports

- **Scope of change**: `core/src/runtime/deps.ts`, all `methods/*.ts`
- **Migration steps**:
  1. Each methods file changes to import the needed types directly from `@spark/contracts`
  2. Import the needed implementations from its own module
  3. Shrink deps.ts gradually, and finally delete it
- **Risk**: low — a pure import path change
- **Verification**: `pnpm run typecheck`
- **PR granularity**: 2-3 PRs (in batches by methods file)

#### P1-C: Split the subsystems out of bootstrap

- **Scope of change**: `bootstrap/src/app/script-workflow-*.ts`, `bootstrap/src/zcode-protocol/`
- **Migration steps**:
  1. script-workflow → `@spark/workflow-runner` package
  2. zcode-protocol → `@spark/protocol-server` package
  3. bootstrap references them through dependencies
- **Risk**: medium — inter-package dependencies need adjusting
- **Verification**: `pnpm run typecheck` + `pnpm run test:unit`
- **PR granularity**: 2 PRs

#### P1-D: Move the tui-* files in the cli package into the tui package

- **Scope of change**: `cli/src/tui-*.ts` (12 files), `@spark/tui`
- **Migration steps**:
  1. Identify the dependencies of the tui-* files on other modules of the cli package
  2. Decouple through interfaces/events
  3. Migrate one by one
- **Risk**: low
- **Verification**: `pnpm run typecheck` + `pnpm run test:unit`
- **PR granularity**: 1 PR

#### P1-E: TUI does not depend directly on core

- **Scope of change**: the import statements of `@spark/tui`
- **Migration steps**:
  1. Audit all of tui's imports of core
  2. Replace one by one with importing types from contracts + interacting through events/interfaces
- **Risk**: medium — new contracts interfaces may be needed
- **Verification**: `pnpm run typecheck`
- **PR granularity**: 1 PR

#### P1-F: Merge shared-types into contracts

- **Scope of change**: `@spark/shared-types`, all referencing parties
- **Migration steps**:
  1. Move `JsonValue`, `RunContext`, `GlobalLocale`, `GlobalOptions`, `RuntimeInfo` into contracts
  2. shared-types keeps a re-export marked deprecated
  3. Update all imports
- **Risk**: low
- **Verification**: `pnpm run typecheck`
- **PR granularity**: 1 PR

### P2 — Style and engineering conventions (can be addressed gradually)

| P2 item | Scope of change | PR granularity |
|-------|----------|---------|
| P2-A: Split files over 400 lines | 8+ files | 1 PR each |
| P2-B: Organize TUI app-*.ts into subdirectories | `@spark/tui/src/` | 1 PR |
| P2-C: Merge adapters/model/runner-* | `adapters/src/model/runner-*.ts` | 1 PR |
| P2-D: Merge the 9 webfetch files into 3 | `core/src/tool/handlers/webfetch*.ts` | 1 PR |
| P2-E: Split the cli test file | `cli/tests/cli.unit.test.ts` (4573 lines) | 1 PR |
| P2-F: Split contracts/session-store.port.ts | 750 lines | 1 PR |

---

## 5. Recommended Engineering Enhancements

### 5.1 Directory Structure and Layering Rules

Suggested core package directory structure:

```
core/src/
  agent/
    turn-orchestrator.ts     # replaces methods/turn.ts + turn-loop.ts
    turn-state.ts            # keep
    message-history.ts       # keep
    session-history-hydrator.ts  # keep
  compact/
    manager.ts               # replaces methods/compact*.ts + microcompact.ts
    policy.ts                # policy functions moved in from contracts
    calculator.ts            # pure computation functions
  context/
    builder.ts               # keep
    usage-metrics.ts         # extracted from methods/context-usage.ts
    sections/                # keep
  permission/
    service.ts               # keep
    broker.ts                # keep
  persistence/
    service.ts               # extracted from methods/message-persistence.ts + events.ts
  tool/
    dispatcher.ts            # replaces methods/tools.ts
    executor/                # keep
    handlers/                # keep
    registry.ts              # keep
    scheduler.ts             # keep
  subagent/                  # keep
  workflow/                  # to be split into an independent package in the long term
  runtime-facade.ts          # AgentRuntime thin Facade
  types.ts                   # contains only the Facade public types
```

### 5.2 Code Conventions and Static Checks

- `oxlint` + `oxfmt` already exist, covering basic conventions
- **Suggested additions**:
  - `eslint-plugin-max-lines` or a custom lint rule: a single file must not exceed 400 lines
  - `eslint-plugin-boundaries`: forbid tui from importing the core implementation directly
  - `tsc --noEmit` as a CI gate (already configured)
  - `knip` to detect unused exports (already configured but not run in CI)

### 5.3 Test Strategy

| Layer | Current | Suggestion |
|------|------|------|
| contracts | ~2K lines, mainly testing schemas | Add Port interface compatibility tests |
| core | ~23K lines, mainly integration tests | After the split add unit tests for each service |
| adapters | ~12K lines | Add model runner unit tests |
| bootstrap | ~6.6K lines | Add assembly logic unit tests |
| cli | ~5K lines | Split the 4573-line test file |
| tui | ~5.5K lines | Basically reasonable |

**Key suggestion**: after the AgentRuntime split, each sub-service (CompactManager, PersistenceService, etc.) should have independent unit tests, no longer depending on the implicit state of `this: AgentRuntimeInternal`.

### 5.4 Observability

- `TraceContext` propagation and structured logging already exist, and are well designed
- **Suggested additions**:
  - after each Phase 1-5 split is complete, add an independent `module` identifier for the new service
  - record method delegation logs in `runtime-facade.ts`, to ease tracing the call chain
  - add a call-timing metric for `modelAdapter` (currently only `runner-record.ts` has partial recording)

---

## Appendix: Quick Wins (can be fixed immediately, no architecture adjustment needed)

| # | Fix | Effort | Impact |
|---|--------|--------|------|
| 1 | Delete the duplicate `PermissionDecisionResult` in `runtime/types.ts`, and use the `permission/service.ts` version uniformly | 0.5h | Removes the type inconsistency risk |
| 2 | Delete the duplicate `ToolScheduleItem` in `turn-state.ts`, and use the `scheduler.ts` version uniformly | 0.5h | Removes the type inconsistency risk |
| 3 | Extract the pure functions such as `estimatedMetric`/`sumMetrics` in `context-usage.ts` into an independent module | 1h | Reduces the number of God Object methods |
| 4 | Change `modelAdapter?: any` to `modelAdapter?: ModelPort` | 2h | Restores type safety |
| 5 | In each methods file change `import { ... } from "../deps.js"` to import directly from `@spark/contracts` | 3h | Improves readability |
| 6 | Merge `shared-types` into `contracts` | 1h | Reduces the number of packages |
