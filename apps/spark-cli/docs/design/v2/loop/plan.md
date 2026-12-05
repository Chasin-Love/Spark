# Core implementation plan

## Goal

Implement the minimal usable core of the Agent Loop: the Turn state machine + event-driven state transitions.

## Minimal CLI entry

Before the TUI and interactive input are done, the CLI first provides `zcode --prompt "<text>"` as the thinnest headless entry.

The call chain is fixed as:

```text
packages/cli
  -> packages/bootstrap
  -> AgentRuntime.executeTurn()
```

`executeTurn()` belongs to the application/runtime layer of `core`: it is the business orchestration entry of one user turn, responsible for advancing session events, turn state, context builder, model request and the tool loop. The CLI/TUI/SDK do not assemble context directly, do not execute tools, and do not call providers directly; they only hand user input to the runtime assembled by bootstrap.

The current `--prompt` entry only requires the minimal chain to work: create session, append turn event, call `executeTurn()`, output the turn result. After context builder, model adapter and tool executor are wired in, keep the same entry unchanged.

## Milestones

### M1: Basic data structures

**Goal**: define core types such as TurnState, SessionState, TurnPhase

**Outputs**:
```
packages/contracts/src/
├── interfaces/
│   └── session.port.ts      # SessionEventStorePort, EventReducerPort
├── events/
│   └── session.events.ts    # SessionEvent types
├── errors/
│   └── index.ts            # CoreError types
```

**Tests**: type checking + snapshot tests

---

### M2: Event and EventReducer

**Goal**: implement the append-only event log and projection updates

**Outputs**:
```
packages/contracts/src/events/
├── session.events.ts        # complete Event types
├── event-reducer.ts        # EventReducer implementation
```

**Tests**:
- EventReducer unit tests: given an event sequence, verify projection correctness
- Event immutability tests: verify that modifying an event throws

---

### M3: Turn state machine

**Goal**: implement the TurnPhase state transition logic

**Outputs**:
```
packages/core/src/
├── agent/
│   ├── turn-state.ts       # TurnState, TurnPhase
│   ├── turn-machine.ts      # state transitions
│   └── index.ts
├── session/
│   ├── session-state.ts    # SessionState
│   └── session.ts          # Session management
```

**Tests**:
- TurnMachine unit tests: verify all legal/illegal state transitions
- Session creation/resumption tests

---

### M4: Tool Scheduler

**Goal**: implement dependency-based tool scheduling

**Outputs**:
```
packages/core/src/tool/
├── scheduler.ts            # ToolScheduler
├── types.ts               # ToolSchedule, ToolScheduleItem
```

**Tests**:
- Topological sort tests
- Parallel grouping tests
- Circular dependency detection

---

### M5: Agent Runtime skeleton

**Goal**: integrate all components and implement the minimal AgentRuntime

**Outputs**:
```
packages/core/src/
├── agent/
│   ├── runtime.ts          # AgentRuntime
│   └── index.ts
├── permission/
│   └── service.ts          # PermissionService (skeleton)
```

**Tests**:
- Simulated Turn flow: input → state transitions → event generation
- Hook point tests

---

## Test strategy

### Test layers

```
┌─────────────────────────────────────────────────────────────┐
│                    Integration tests                                  │
│  AgentRuntime end-to-end: simulate a complete Turn flow                       │
│  Mock: ProviderAdapter, ToolRuntime, Storage                 │
└─────────────────────────────────────────────────────────────┘
                           │
                           ▼
┌─────────────────────────────────────────────────────────────┐
│                    Unit tests                                  │
│  EventReducer / TurnMachine / ToolScheduler                 │
│  No external dependencies, pure function logic                                      │
└─────────────────────────────────────────────────────────────┘
                           │
                           ▼
┌─────────────────────────────────────────────────────────────┐
│                    Type tests                                  │
│  TypeScript type correctness                                        │
│  tsd or type snapshots                                           │
└─────────────────────────────────────────────────────────────┘
```

### Mock strategy

```typescript
// Replace all ports defined in contracts with Mocks
class MockSessionEventStore implements SessionEventStorePort {
  events: SessionEvent[] = [];

  append(event: SessionEvent): Promise<void> {
    this.events.push(event);
  }

  getEvents(sessionId: SessionId): Promise<SessionEvent[]> {
    return this.events.filter(e => e.sessionId === sessionId);
  }

  rebuildProjection(sessionId: SessionId): Promise<SessionProjection> {
    return this.events
      .filter(e => e.sessionId === sessionId)
      .reduce(reduce, initialProjection);
  }
}
```

### Test frameworks

- **Vitest**: unit + integration tests
- **tsd**: type tests
- **Custom Mocks**: simple and direct

---

## Implementation order

```
Week 1: M1 + M2 (data types + EventReducer)
         ↓
Week 2: M3 (Turn state machine)
         ↓
Week 3: M4 (Tool Scheduler)
         ↓
Week 4: M5 (Agent Runtime integration)
```

---

## Verification criteria

After each milestone completes:

1. `pnpm typecheck` passes
2. `pnpm test` passes (0 failures)
3. Key paths have unit test coverage
4. Code is readable and explainable to others

---

## Dependencies

- `@spark/contracts` - M1 must be completed first
- Test framework - vitest (needs to be added to the workspace)
- No external I/O dependencies

---

## Open questions

- [ ] Whether @spark/contracts needs to be a separate package or defined directly inside core
- [ ] Dependency detection algorithm details for ToolScheduler
- [ ] Public API design for AgentRuntime
