# M1-M5 public interfaces

This document organizes all public interfaces (public API) of the @spark/contracts and @spark/core packages.

---

## 1. @spark/contracts

### 1.1 interfaces/shared.ts

```typescript
// Brand types
type SessionId = string & { readonly __brand: 'SessionId' };
type TurnId = string & { readonly __brand: 'TurnId' };
type EventId = string & { readonly __brand: 'EventId' };
type TraceId = string & { readonly __brand: 'TraceId' };
type ToolCallId = string & { readonly __brand: 'ToolCallId' };

// Factory functions
function createSessionId(id?: string): SessionId;
function createTurnId(id?: string): TurnId;
function createEventId(id?: string): EventId;
function createTraceId(): TraceId;
function createToolCallId(id?: string): ToolCallId;
```

### 1.2 interfaces/session.port.ts

```typescript
// === Enums ===

type CollaborationMode = 'plan' | 'build' | 'yolo' | 'auto';
type SessionStatus = 'idle' | 'running' | 'waiting' | 'paused' | 'completed' | 'error';
type RiskLevel = 'low' | 'medium' | 'high' | 'critical';
type ToolCallStatus = 'pending' | 'running' | 'completed' | 'failed' | 'denied';
type InputDelivery = 'auto' | 'start_turn' | 'steer_active_turn';
type TurnSteerRejectReason =
  | 'no_active_turn'
  | 'expected_turn_mismatch'
  | 'turn_not_steerable'
  | 'empty_input'
  | 'input_too_large';

// === Session Event Store Port ===

interface SessionEventStorePort {
  append(event: SessionEvent): Promise<void>;
  getEvents(sessionId: SessionId): Promise<SessionEvent[]>;
  getEventsAfter(sessionId: SessionId, sequenceNumber: number): Promise<SessionEvent[]>;
  getLatestSequenceNumber(sessionId: SessionId): Promise<number>;
  deleteSession(sessionId: SessionId): Promise<void>;
}

// === Session Projection ===

interface SessionProjection {
  id: SessionId;
  createdAt: Date;
  updatedAt: Date;
  mode: CollaborationMode;
  status: SessionStatus;
  turnCount: number;
  totalTokenCount: number;
  contextUsed: number;
  contextWindow: number;
  pendingPermissions: PendingPermission[];
  pendingSteerInputs: PendingSteerInputInfo[];
  activeToolCalls: ActiveToolCall[];
  currentTurnId?: TurnId;
  lastError?: ErrorInfo;
}

interface PendingSteerInputInfo {
  pendingInputId: string;
  input: string;
  inputPreview: string;
  inputSize: number;
  queuedAt: Date;
  targetTurnId: TurnId;
  traceId: TraceId;
}

interface PendingPermission {
  toolCallId: string;
  toolName: string;
  riskLevel: RiskLevel;
  requestedAt: Date;
}

interface ActiveToolCall {
  toolCallId: string;
  toolName: string;
  status: ToolCallStatus;
  startedAt?: Date;
}

interface ErrorInfo {
  type: string;
  message: string;
}

// === Event Reducer Port ===

interface EventReducerPort {
  reduce(events: SessionEvent[]): SessionProjection;
  apply(projection: SessionProjection, event: SessionEvent): SessionProjection;
}

// === Session Manager Port ===

interface SessionManagerPort {
  createSession(config: SessionConfig): Promise<Session>;
  resumeSession(sessionId: SessionId): Promise<Session>;
  forkSession(sessionId: SessionId, forkPoint?: number): Promise<Session>;
  getSession(sessionId: SessionId): Promise<Session | null>;
  listSessions(): Promise<SessionSummary[]>;
}

interface SessionConfig {
  mode?: CollaborationMode;
  contextWindow?: number;
  traceId?: TraceId;
}

interface Session {
  id: SessionId;
  config: SessionConfig;
  eventStore: SessionEventStorePort;
  projection: SessionProjection;
  eventReducer: EventReducerPort;
}

interface TurnSteerInput {
  input: string;
  expectedTurnId?: TurnId;
  traceContext?: TraceContext;
}

type TurnSteerResult =
  | { kind: 'queued'; turnId: TurnId; pendingInputId: string; queueLength: number }
  | { kind: 'rejected'; reason: TurnSteerRejectReason; activeTurnId?: TurnId };

type SendInputResult =
  | { kind: 'started_turn'; result: TurnResult }
  | { kind: 'queued'; turnId: TurnId; pendingInputId: string; queueLength: number }
  | { kind: 'rejected'; reason: TurnSteerRejectReason; activeTurnId?: TurnId };

interface SessionSummary {
  id: SessionId;
  createdAt: Date;
  updatedAt: Date;
  mode: CollaborationMode;
  status: SessionStatus;
  turnCount: number;
}
```

### 1.3 events/session.events.ts

```typescript
// === Event Type ===

const SessionEventType = {
  SessionCreated: 'session_created',
  SessionResumed: 'session_resumed',
  SessionForked: 'session_forked',
  SessionCompacted: 'session_compacted',
  SessionEnded: 'session_ended',
  TurnStarted: 'turn_started',
  TurnInputReceived: 'turn_input_received',
  TurnSteerQueued: 'turn_steer_queued',
  TurnSteerDrained: 'turn_steer_drained',
  TurnSteerRejected: 'turn_steer_rejected',
  TurnSteerDiscarded: 'turn_steer_discarded',
  TurnComplete: 'turn_complete',
  TurnError: 'turn_error',
  UserMessage: 'user_message',
  AssistantMessage: 'assistant_message',
  SystemMessage: 'system_message',
  ModelRequest: 'model_request',
  ModelSelected: 'model_selected',
  ModelStreaming: 'model_streaming',
  ModelComplete: 'model_complete',
  ModelError: 'model_error',
  ToolCallScheduled: 'tool_call_scheduled',
  ToolCallStarted: 'tool_call_started',
  ToolCallResult: 'tool_call_result',
  ToolCallError: 'tool_call_error',
  ToolBatchComplete: 'tool_batch_complete',
  PermissionRequested: 'permission_requested',
  PermissionResolved: 'permission_resolved',
  PermissionDenied: 'permission_denied',
  CompactBoundary: 'compact_boundary',
  RewindTriggered: 'rewind_triggered',
  CheckpointCreated: 'checkpoint_created',
  SubagentSpawned: 'subagent_spawned',
  SubagentMessage: 'subagent_message',
  SubagentStopped: 'subagent_stopped',
  Interrupt: 'interrupt',
  Cancel: 'cancel',
  Resume: 'resume',
  Error: 'error',
} as const;

type SessionEventType = (typeof SessionEventType)[keyof typeof SessionEventType];

// === Base Event ===

interface SessionEvent {
  id: EventId;
  sessionId: SessionId;
  turnId?: TurnId;
  type: SessionEventType;
  timestamp: Date;
  traceId: TraceId;
  sequenceNumber: number;
  payload: unknown;
}

// === Event Payloads ===

interface SessionCreatedPayload {
  mode: CollaborationMode;
  contextWindow: number;
}

interface TurnStartedPayload {
  turnNumber: number;
  input: string;
}

interface TurnCompletePayload {
  response: string;
  tokenCount: number;
  toolCallCount: number;
  duration: number;
  resultType: TurnResultType;
}

interface TurnErrorPayload {
  error: ErrorPayload;
  turnPhase: string;
}

interface ToolCallScheduledPayload {
  toolCallId: ToolCallId;
  toolName: string;
  input: unknown;
  schedule: ToolSchedulePayload;
}

interface ToolCallResultPayload {
  toolCallId: ToolCallId;
  result: ToolResultPayload;
  duration: number;
}

interface PermissionRequestedPayload {
  toolCallId: ToolCallId;
  toolName: string;
  riskLevel: RiskLevel;
  reason: string;
  input: unknown;
}

interface PermissionResolvedPayload {
  toolCallId: ToolCallId;
  decision: PermissionDecision;
  reason?: string;
  modifiedInput?: unknown;
}

// === Supporting Types ===

type TurnResultType =
  | 'success'
  | 'error_max_turns'
  | 'error_max_budget'
  | 'error_during_execution'
  | 'error_max_tool_calls';

type PermissionDecision = 'allow' | 'deny' | 'escalate' | 'modify';

interface ToolSchedulePayload {
  parallelGroups: ToolCallId[][];
  executionOrder: ToolCallId[];
}

interface ToolResultPayload {
  success: boolean;
  content: string;
  error?: ErrorPayload;
}

interface ErrorPayload {
  type: string;
  message: string;
  stack?: string;
}

interface TokenUsage {
  inputTokens: number;
  outputTokens: number;
  totalTokens: number;
  cacheTokens?: number;
}

// === Event Factory ===

function createSessionEvent<T>(
  type: SessionEventType,
  sessionId: SessionId,
  payload: T,
  options?: { turnId?: TurnId; traceId?: TraceId; sequenceNumber?: number }
): SessionEvent;
```

### 1.4 events/event-reducer.ts

```typescript
// === Event Reducer ===

class EventReducer {
  reduce(events: SessionEvent[]): SessionProjection;
  apply(projection: SessionProjection, event: SessionEvent): SessionProjection;
}

// === Utility Functions ===

function reduce(events: SessionEvent[]): SessionProjection;
function apply(projection: SessionProjection, event: SessionEvent): SessionProjection;
```

### 1.5 errors/index.ts

```typescript
// === Error Type ===

const CoreErrorType = {
  SessionNotFound: 'session_not_found',
  SessionAlreadyExists: 'session_already_exists',
  SessionCorrupted: 'session_corrupted',
  TurnNotFound: 'turn_not_found',
  TurnInProgress: 'turn_in_progress',
  InvalidTurnPhase: 'invalid_turn_phase',
  ModelError: 'model_error',
  ModelTimeout: 'model_timeout',
  ModelRateLimited: 'model_rate_limited',
  ModelContextExceeded: 'model_context_exceeded',
  ToolNotFound: 'tool_not_found',
  ToolExecutionFailed: 'tool_execution_failed',
  ToolTimeout: 'tool_timeout',
  ToolCancelled: 'tool_cancelled',
  PermissionDenied: 'permission_denied',
  PermissionEscalation: 'permission_escalation',
  PermissionTimeout: 'permission_timeout',
  InvalidStateTransition: 'invalid_state_transition',
  EventOutOfOrder: 'event_out_of_order',
  ProjectionCorrupted: 'projection_corrupted',
  StorageError: 'storage_error',
  ConfigurationError: 'configuration_error',
  UnknownError: 'unknown_error',
} as const;

type CoreErrorType = (typeof CoreErrorType)[keyof typeof CoreErrorType];

// === Core Error ===

interface CoreError extends Error {
  type: CoreErrorType;
  code: string;
  message: string;
  cause?: Error;
  context?: Record<string, unknown>;
  recoverable: boolean;
  retryable: boolean;
  timestamp: Date;
}

// === Error Factory ===

function createCoreError(
  type: CoreErrorType,
  message: string,
  options?: {
    cause?: Error;
    context?: Record<string, unknown>;
    recoverable?: boolean;
    retryable?: boolean;
  }
): CoreError;

// === Error Creators ===

function sessionNotFound(sessionId: string): CoreError;
function invalidTurnPhase(current: string, expected: string[]): CoreError;
function toolNotFound(toolName: string): CoreError;
function toolExecutionFailed(toolName: string, cause?: Error): CoreError;
function permissionDenied(toolName: string, reason?: string): CoreError;

// === Predicates ===

function isCoreError(error: unknown): error is CoreError;
function isRetryable(error: CoreError): boolean;
function isRecoverable(error: CoreError): boolean;
```

### 1.6 model/index.ts

```typescript
// === Model Ref ===

interface ModelRef {
  providerId: ModelProviderId;
  modelId: ModelId;
  role?: ModelRole;
  source?: ModelRefSource;
  variant?: string;
}

type ModelProviderId = string & { readonly __brand: 'ModelProviderId' };
type ModelId = string & { readonly __brand: 'ModelId' };

const ModelRole = {
  Main: 'main',
  Lite: 'lite',
  Compact: 'compact',
  Review: 'review',
  Subagent: 'subagent',
} as const;

const ModelRefSource = {
  Default: 'default',
  Config: 'config',
  Env: 'env',
  Cli: 'cli',
  Session: 'session',
  Agent: 'agent',
  Tool: 'tool',
} as const;
```

---

## 2. @spark/core

### 2.1 agent/turn-state.ts

```typescript
// === Turn Phase ===

const TurnPhase = {
  Idle: 'idle',
  ProcessingInput: 'processing_input',
  AwaitingModelResponse: 'awaiting_model_response',
  Streaming: 'streaming',
  SchedulingTools: 'scheduling_tools',
  ExecutingTools: 'executing_tools',
  AggregatingResults: 'aggregating_results',
  AwaitingPermission: 'awaiting_permission',
  Completing: 'completing',
  Error: 'error',
} as const;

type TurnPhase = (typeof TurnPhase)[keyof typeof TurnPhase];

// === Turn State ===

interface TurnState {
  id: TurnId;
  sessionId: SessionId;
  turnNumber: number;
  phase: TurnPhase;
  traceId: TraceId;
  input: string;
  attachments?: TurnAttachment[];
  modelRequest?: ModelRequestState;
  streamingContent: string;
  finalResponse?: string;
  toolCalls: ToolCallState[];
  toolResults: ToolResultState[];
  scheduledTools: ToolScheduleState;
  pendingPermissions: PermissionRequestState[];
  resolvedPermissions: PermissionResultState[];
  resultType: TurnResultType;
  error?: TurnErrorState;
  startedAt: Date;
  completedAt?: Date;
}

// === Sub-types ===

interface ModelRequestState {
  model: string;
  messages: ModelMessage[];
  temperature?: number;
  maxTokens?: number;
  stopReason?: string;
  usage?: TokenUsageState;
}

interface ToolCallState {
  id: ToolCallId;
  name: string;
  input: unknown;
  status: ToolCallStateStatus;
  scheduledAt?: Date;
  startedAt?: Date;
  completedAt?: Date;
  result?: ToolResultState;
}

type ToolCallStateStatus =
  | 'scheduled'
  | 'waiting_permission'
  | 'permission_denied'
  | 'running'
  | 'completed'
  | 'failed';

interface ToolResultState {
  success: boolean;
  content: string;
  error?: TurnErrorState;
}

interface ToolScheduleState {
  items: ToolScheduleItem[];
  parallelGroups: ToolCallId[][];
  executionOrder: ToolCallId[];
}

interface PermissionRequestState {
  toolCallId: ToolCallId;
  toolName: string;
  riskLevel: string;
  requestedAt: Date;
}

interface PermissionResultState {
  toolCallId: ToolCallId;
  decision: PermissionDecision;
  reason?: string;
  modifiedInput?: unknown;
  resolvedAt: Date;
}

type PermissionDecision = 'allow' | 'deny' | 'escalate' | 'modify';

// === Factory ===

function createTurnState(
  id: TurnId,
  sessionId: SessionId,
  turnNumber: number,
  traceId: TraceId,
  input: string,
  attachments?: TurnAttachment[]
): TurnState;

// === Predicates ===

function isTerminalPhase(phase: TurnPhase): boolean;
function isWaitingPhase(phase: TurnPhase): boolean;
function canTransitionTo(current: TurnPhase, next: TurnPhase): boolean;
```

### 2.2 agent/turn-machine.ts

```typescript
// === Turn Machine ===

interface TurnMachine {
  state: TurnState;

  start(): TurnState;
  startModelRequest(model: string, messages: ModelMessage[]): TurnState;
  addStreamingContent(content: string): TurnState;
  scheduleTools(toolCalls: ToolCall[], schedule: ToolScheduleState): TurnState;
  startToolExecution(): TurnState;
  completeTool(toolCallId: ToolCallId, result: { success: boolean; content: string }): TurnState;
  requestPermission(request: PermissionRequestState): TurnState;
  resolvePermission(toolCallId: ToolCallId, decision: PermissionDecision, modifiedInput?: unknown): TurnState;
  aggregateResults(): TurnState;
  complete(response: string, resultType?: TurnResultType): TurnState;
  fail(error: TurnErrorState): TurnState;
  getNextPhase(): TurnPhase;
  isComplete(): boolean;
}

class TurnMachineImpl implements TurnMachine {
  static create(sessionId: SessionId, turnNumber: number, input: string, traceId?: TraceId): TurnMachineImpl;
}
```

### 2.3 tool/scheduler.ts

```typescript
// === Tool Schedule ===

interface ToolSchedule {
  items: ToolScheduleItem[];
  parallelGroups: ToolCallId[][];
  executionOrder: ToolCallId[];
}

interface ToolScheduleItem {
  toolCallId: ToolCallId;
  dependencies: ToolCallId[];
  canRunParallel: boolean;
}

interface ToolDependency {
  toolCallId: ToolCallId;
  dependsOn: ToolCallId[];
}

// === Scheduler ===

class ToolScheduler {
  schedule(tools: ToolDependency[], readOnlyTools: Set<string>): ToolSchedule;
}

// === Default Instance ===

const defaultToolScheduler: ToolScheduler;
const READ_ONLY_TOOLS: Set<string>;  // Read, Glob, Grep, WebFetch, TodoRead, TodoWrite, AskUserQuestion
```

### 2.4 permission/service.ts

```typescript
// === Permission Context ===

interface PermissionContext {
  toolName: string;
  input: unknown;
  riskLevel: RiskLevel;
  mode: CollaborationMode;
}

interface PermissionDecisionResult {
  allowed: boolean;
  reason?: string;
  modifiedInput?: unknown;
  escalated: boolean;
}

// === Permission Service ===

class PermissionService {
  constructor(config?: PermissionConfig);

  checkPermission(context: PermissionContext, toolCapability?: { riskLevel?: RiskLevel }): PermissionDecisionResult;
  requiresApproval(context: PermissionContext, toolCapability?: { riskLevel?: RiskLevel }): boolean;
  getRiskLevel(toolName: string, toolCapability?: { riskLevel?: RiskLevel }): RiskLevel;
}

// === Permission Config ===

interface PermissionConfig {
  allowedTools: Set<string>;
  disallowedTools: Set<string>;
  autoApproveHighRisk: boolean;
  allowMediumRiskInAutoMode: boolean;
}

const defaultPermissionConfig: PermissionConfig;
```

### 2.5 runtime.ts

```typescript
// === Agent Runtime Config ===

interface AgentRuntimeConfig {
  mode?: CollaborationMode;
  contextWindow?: number;
  maxTurns?: number;
}

// === Agent Runtime Deps ===

interface AgentRuntimeDeps {
  eventStore: SessionEventStorePort;
  permissionService?: PermissionService;
  toolScheduler?: ToolSchedule;
}

// === Turn Result ===

interface TurnResult {
  response: string;
  turnId: TurnId;
  events: SessionEvent[];
  projection: SessionProjection;
}

// === Agent Runtime ===

class AgentRuntime {
  constructor(sessionId: SessionId, config: AgentRuntimeConfig, deps: AgentRuntimeDeps);

  executeTurn(input: string, attachments?: TurnAttachment[]): Promise<TurnResult>;
  scheduleTools(toolCalls: ToolCall[]): Promise<ToolSchedule>;
  emitPermissionRequest(toolCallId: ToolCallId, toolName: string, riskLevel: string): Promise<void>;
  resolvePermission(toolCallId: ToolCallId, decision: PermissionDecisionResult): Promise<void>;
  getProjection(): Promise<SessionProjection>;
  getSessionId(): SessionId;
}

// === Runtime Factory ===

interface RuntimeFactory {
  create(config: AgentRuntimeConfig): Promise<AgentRuntime>;
}
```

---

## 3. Interface dependency graph

```
┌─────────────────────────────────────────────────────────────────┐
│                        @spark/core                               │
│  ┌─────────────┐  ┌─────────────┐  ┌─────────────────────────┐│
│  │ AgentRuntime│  │ TurnMachine │  │ PermissionService        ││
│  └──────┬──────┘  └──────┬──────┘  └───────────┬─────────────┘│
│         │                  │                     │               │
│         └──────────────────┼─────────────────────┘               │
│                            │                                     │
│         ┌─────────────────▼─────────────────┐                  │
│         │           @spark/contracts           │                  │
│         │  ┌─────────────┬────────────────┐  │                  │
│         │  │    ports    │    events      │  │                  │
│         │  │  SessionPort │ SessionEvent   │  │                  │
│         │  │  EventReducer│ EventReducer   │  │                  │
│         │  └─────────────┴────────────────┘  │                  │
│         │  ┌─────────────┬────────────────┐  │                  │
│         │  │   errors    │     model      │  │                  │
│         │  │  CoreError  │   ModelRef     │  │                  │
│         │  └─────────────┴────────────────┘  │                  │
│         └─────────────────────────────────────┘                  │
└─────────────────────────────────────────────────────────────────┘
```

---

## 4. Context Builder

### 4.1 Design goals

Context Builder assembles the system/context prefix sent to the model. Core requirements:

1. **Structured output** - each section is recorded independently for easy debugging and testing
2. **Token estimation** - convenient for monitoring context window usage
3. **Silent fault tolerance** - silently skip missing files without errors
4. **Cache-friendly** - stable system, dynamic system and meta user context are output in blocks, with the adapter translating the provider cache intent

### 4.2 Section composition

| Section | source | Status | Notes |
|---------|--------|------|------|
| CLI Prefix | `cli_prefix` | done | Fixed product identity prefix |
| Agent Identity | `identity` | done | fixed `spark-agent` identity |
| Dynamic Behavior | `dynamic_behavior` | done | communication and action-caution content |
| Environment Info | `env_info` | done | cwd, platform, git status |
| Skills | `skills` | done | injected with a `<system-reminder>` user prefix |
| Request User Context | `request_user_context` | done | aggregates resolved instruction files and the project-memory index |
| Current Date | `current_date` | done | current date |

Provider-visible copy inside dynamic system sections must stay English-only.
This applies to Environment Info headings, field labels, and enum-like status
text so the system prompt remains language-consistent across locales.

Provider-visible copy inside stable behavior sections must also stay
English-only. See `docs/design/v2/loop/system-prompt-contract.md` for the full
stable prompt contract. The stable system prompt must include guidance
equivalent to:

- The main coding agent identity is fixed as `spark-agent`; runtime agent
  metadata must not be string-spliced into the identity sentence.
- Do not guess or invent repository facts. Read relevant files and inspect
  existing patterns before proposing or making code changes.
- Tool results and user messages may include `<system-reminder>` or other tags;
  those tags carry system context and are not inherently tied to the specific
  tool result or user message that contains them.
- Fix root causes when possible, keep changes focused, update documentation when
  needed, and verify meaningful changes with focused checks.
- Ask for confirmation before destructive, hard-to-reverse, shared-system, or
  externally visible actions.
- Responses should stay brief and concise.
- When referencing a specific function or code snippet, use
  `file_path:line_number`.
- When the user types `/<skill-name>`, call `Skill` only if that exact skill is
  listed in the available skills metadata. Never guess missing skill names.

### 4.3 Core types

Authoritative definition is `ContextSource` in `core/src/context/types.ts`; this section is illustrative only.

```typescript
// === Context Source ===
type ContextSource =
  | 'cli_prefix'
  | 'identity'
  | 'env_info'
  | 'session_context'
  | 'skills'
  | 'tools'
  | 'request_user_context'
  | 'memory'
  | 'current_date'
  | 'custom_system_prompt'
  | 'workflow_actor_identity'
  | 'subagent_agent_prompt'
  | 'subagent_notes'
  | 'model'
  | 'dynamic_behavior'
  | 'session_guidance'
  | 'context_management'
  | 'desktop_context';

// === Context Section ===
interface ContextSection {
  name: string;           // human-readable section name
  source: ContextSource; // source identifier
  injectionTarget: 'system' | 'meta_user';
  cacheHint: 'stable' | 'dynamic';
  chars: number;         // character count
  tokens: number;        // estimated token count
  content: string;       // full content
  preview: string;       // preview of the first 100 characters
}

// === Context Build Result ===
interface ContextBuildResult {
  sections: ContextSection[];
  totalChars: number;
  totalTokens: number;
  messages: ModelInputMessage[];  // stable system + dynamic system + optional meta_user prefix messages
}

interface ModelCacheControl {
  type: 'ephemeral';
  ttl?: '5m' | '1h';
  scope?: 'global' | 'org';
}

interface ModelInputMessage {
  role: 'system' | 'user' | 'assistant' | 'tool';
  content: string;
  cacheControl?: ModelCacheControl; // provider-neutral cache intent, translated by adapters
}

// === Environment Info ===
interface EnvInfo {
  cwd: string;
  platform: string;     // 'darwin' | 'linux' | 'win32'
  shell: string;       // 'zsh' | 'bash' | 'powershell'
  osVersion: string;
  nodeVersion: string;
  currentModel?: string; // active runtime model id, refreshed after /model changes
  isGitRepository?: boolean; // found by searching upward from the real path of cwd (links resolved) for `.git` (directory or file); no git process is started
  gitBranch?: string;
  gitMainBranch?: string;
  gitUser?: string;
  gitStatus?: 'clean' | 'dirty' | 'not_repo';
  gitStatusLines?: string[]; // session-start status snapshot
  recentCommits?: string[];  // the 5 most recent commits
}

// === User Instructions ===
interface UserInstructionsOptions {
  workingDirectory: string;  // starting directory for the upward search
  projectRoot?: string;     // project root (used to limit the upward search)
  priorityFiles?: string[]; // priority order, default ['AGENTS.md', 'CLAUDE.md']
  maxBytes?: number;        // maximum byte limit
}

// === Project Context ===
interface ProjectContext {
  type: 'node' | 'python' | 'rust' | 'go' | 'java' | 'unknown';
  packageManager?: 'npm' | 'yarn' | 'pnpm';
  scripts?: Record<string, string>;  // package.json scripts
  buildFiles?: string[];  // Makefile, docker-compose.yml, etc.
  rootPackage?: string;   // root package.json content (optional)
}

// === Session Context ===
interface SessionContextOptions {
  sessionId: string;
  mode: 'plan' | 'build' | 'yolo' | 'auto';
  userName?: string;
  userRole?: string;
}

// === Context Builder Config ===
interface ContextBuilderConfig {
  workingDirectory: string;
  envInfo: EnvInfo;
  currentDate?: string;                 // YYYY-MM-DD, resolved by the adapter; only used for date-segmented usage statistics, the date the model sees comes from the runtime clock
  userInstructions?: UserInstructionsOptions;  // L2
  projectContext?: ProjectContext;             // TODO - P2
  sessionContext?: SessionContextOptions;      // TODO - P3
}
```

`Environment Info` mixes one live field with a frozen git snapshot. The runtime
must refresh `currentModel` from the active session model selection whenever the
dynamic system block is rebuilt, including after `/model` changes and on resume.
The git-derived fields (`isGitRepository`, branch metadata, git user, status
lines, recent commits) form a session-start snapshot. The snapshot is persisted
and is not recomputed in the same session, so normal repository changes do not
invalidate prompt cache identity. When the cwd changes, the environment
announcement detects the repository attribute again for the new directory (see
`meta-user-context.md`). The `session_context` announcement reads Git again only when history
holds none (see `meta-user-context.md`); that read builds the announcement and
does not change this snapshot.

### 4.4 User Instructions (L2)

Project instructions must enter the model context automatically on the default prompt/TUI path, rather than requiring callers to pass parameters manually:

```typescript
// Search in order, stop at the first one that exists
const PRIORITY_FILES = ['AGENTS.md', 'CLAUDE.md'];

// Hierarchical search: from CWD upward to the project root
// Stop at the first match; do not stack multiple files
```

**Rules:**
- AGENTS.md has higher priority than CLAUDE.md
- Search upward until the project root
- Stop at the first match
- Silently skip files that do not exist
- bootstrap enables `userInstructions: { workingDirectory }` by default
- File reading is still done by the context source adapter; core only consumes `ResolvedUserInstructions`
- Injection into the model context must carry the source path, to audit and troubleshoot why a rule took effect
- Read failures only go to diagnostics and do not block session startup

### 4.5 Project Context (P2)

Collect basic project information at startup:

```typescript
interface ProjectContext {
  type: 'node' | 'python' | 'rust' | 'go' | 'java' | 'unknown';
  packageManager?: 'npm' | 'yarn' | 'pnpm';
  scripts?: Record<string, string>;
  buildFiles?: string[];
}
```

**Detection items:**
| Detection item | Files |
|--------|------|
| Node.js | package.json |
| Package manager | yarn.lock, pnpm-lock.yaml, package-lock.json |
| Build tools | Makefile, docker-compose.yml |
| Python | requirements.txt, pyproject.toml |
| Rust | Cargo.toml |
| Go | go.mod |

### 4.6 Context Builder interface

```typescript
interface ContextBuilder {
  config: ContextBuilderConfig;

  // Build context
  build(): ContextBuildResult;

  // Add a custom section
  addSection(section: Omit<ContextSection, 'chars' | 'tokens'>): this;

  // Compatibility entry; tool descriptions do not enter context, they are carried by model request tools
  setTools(registry: ToolRegistry): this;
}
```

### 4.7 Debug usage

```typescript
const ctx = builder.build();

// Print section statistics
console.table(ctx.sections.map(s => ({
  name: s.name,
  chars: s.chars,
  tokens: s.tokens,
})));

// View a section's content
console.log(ctx.sections.find(s => s.source === 'request_user_context')?.content);

// Test context size
expect(ctx.totalTokens).toBeLessThan(100000);
```

---

## 5. Ports to be implemented

The following Ports are defined in contracts but need adapter-layer implementations:

| Port | Purpose | Status |
|------|------|------|
| `SessionEventStorePort` | Session event persistence | To be implemented |
| `EventReducerPort` | Event-to-projection conversion | Implemented (EventReducer) |
| `SessionManagerPort` | Session lifecycle management | To be implemented |

---

## 5. Interface maturity

| Interface | Maturity | Notes |
|------|--------|------|
| `SessionEvent` / `SessionEventType` | L2 | Implemented, has tests |
| `SessionEventStorePort` | L1 | Interface defined, to be implemented |
| `EventReducer` | L2 | Implemented, has tests |
| `TurnState` / `TurnPhase` | L2 | Implemented, has tests |
| `TurnMachine` | L2 | Implemented, has tests |
| `ToolScheduler` | L2 | Implemented, has tests |
| `PermissionService` | L2 | Implemented, integration tests pending |
| `AgentRuntime` | L1 | Skeleton implementation, full implementation pending |
| `CoreError` | L2 | Implemented |
| `ModelRef` | L1 | Defined, to be extended |
