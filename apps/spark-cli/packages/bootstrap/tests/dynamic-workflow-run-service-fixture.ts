import { createTestAgentRuntime, createTestModelSelection } from "./helpers/test-agent-runtime.js";
import { createInMemorySessionEventStore } from "@spark/adapters/storage";
import type { DwfArtifactItem, DwfRunSessionListItem } from "@spark/adapters/storage";
import {
  CoreErrorType,
  ESCALATE_TOOL_NAME,
  SUBMIT_RESULT_TOOL_NAME,
  createSessionId,
  type CollaborationMode,
  type CreateSessionTaskLinkInput,
  type DynamicWorkflowRunProgressPayload,
  type SessionEventStorePort,
  type SessionId,
  type SessionStorePort,
  type ToolArtifactStorePort,
} from "@spark/contracts";
import {
  InMemoryJournalStore,
  refToString,
  type JournalStorePort,
  type NodeRecord,
  type RunRecord,
  type RunStatus,
  type RunStopReason,
} from "@spark/dynamic-workflow";
import {
  createDynamicWorkflowRunService,
  type DynamicWorkflowActorRuntimeInput,
} from "../src/app/dynamic-workflow-run-service.js";
import { type WorkflowConcurrencyPort } from "../src/app/workflow-concurrency-governor.js";
import { workflowActorModelPolicy } from "../src/app/workflow-actor-model.js";
import { workflowActorToolPolicy } from "../src/app/workflow-actor-tools.js";
import {
  fakeFileSystemPort,
  unsupportedExecutionPort,
  type PlannedResponse,
} from "./workflow-driver.helpers.js";
import type { ExecutionPort } from "@spark/contracts";

/** The minimal script of one typed ask; actor ref actor#1@1, ask site ask#1. */
export const TYPED_SCRIPT = [
  "interface Answer { text: string }",
  'const a = await agent("worker").ask<Answer>("do the thing");',
  "return a.text;",
].join("\n");

/**
 * This file model plans have one more kind than the helpers: `escalate` fires one real `escalate` tool call.
 * It runs the whole line "actor hits a wall -> asks -> gets the answer -> keeps working" through the **real tool layer**, instead of the
 * test holding the port and playing the model (which would miss the registration gate, the allowlist backfill and the tool-result refeed).
 */
export type ActorPlan =
  | PlannedResponse
  | { kind: "escalate"; question: string; context?: string }
  // One real `Write` tool call: runs the whole line "subagent writes a file -> executor fires ToolCallStarted -> driver reports -> engine closes the import cache"
  // through the real tool layer (apps/spark-cli/packages/dynamic-workflow/docs/execution-engine.md "Amend-resume").
  | { kind: "write"; path: string; content: string }
  // Hangs, but **honors cancellation**: the turn rejects with the abort signal, like a real provider.
  //
  // The difference from `hang` is not a detail but a watershed: `hang` simulates a provider that never even looks at the AbortSignal,
  // whose turn never lands, so that session "has it finished writing" is never answerable (the driver quiescence ledger therefore
  // refuses to continue its in-flight asks, see workflow-driver-quiescence.ts). This kind is the normal shape.
  | { kind: "hang-until-cancelled" }
  // The model request rejects with an adapter error (the model-side error-sheltering case).
  | { kind: "throw"; error: unknown };

/** The observation face of one generateText request: the messages the model sees this round and the tools offered. */
export interface ModelRequestLog {
  requests: { messages?: unknown; tools?: readonly { name: string }[] }[];
}

/** The scripted model adapter (the workflow-driver.helpers pattern, this file keys plans by actor). */
export function scriptedModelAdapter(
  responses: ActorPlan[],
  onCall?: () => void,
  log?: ModelRequestLog,
): unknown {
  let index = 0;
  return {
    async generateText(request?: {
      abortSignal?: AbortSignal;
      messages?: unknown;
      tools?: readonly { name: string }[];
    }) {
      onCall?.();
      log?.requests.push({ messages: request?.messages, tools: request?.tools });
      const planned: ActorPlan = responses[index++] ?? {
        kind: "text",
        text: "(no further scripted response)",
      };
      // Hang: simulates an in-flight turn (the cancel/resume cases use it to park the run at a predictable node).
      if (planned.kind === "hang") return new Promise(() => {});
      if (planned.kind === "hang-until-cancelled") {
        const signal = request?.abortSignal;
        // Degrades to hang when no signal arrives (should not happen: the driver builds an AbortController per ask).
        if (signal === undefined) return new Promise(() => {});
        return new Promise((_resolve, reject) => {
          const fail = (): void => reject(new Error("model request aborted"));
          if (signal.aborted) fail();
          else signal.addEventListener("abort", fail, { once: true });
        });
      }
      if (planned.kind === "throw") throw planned.error;
      const usage = { inputTokens: 12, outputTokens: 8, totalTokens: 20 };
      if (planned.kind === "submit") {
        return {
          finishReason: "tool-calls",
          model: "scripted",
          providerMetadata: undefined,
          text: "",
          toolCalls: [
            {
              id: `submit-call-${index}`,
              name: SUBMIT_RESULT_TOOL_NAME,
              input: { result: planned.result },
            },
          ],
          usage,
        };
      }
      if (planned.kind === "write") {
        return {
          finishReason: "tool-calls",
          model: "scripted",
          providerMetadata: undefined,
          text: "",
          toolCalls: [
            {
              id: `write-call-${index}`,
              name: "Write",
              input: { file_path: planned.path, content: planned.content },
            },
          ],
          usage,
        };
      }
      if (planned.kind === "escalate") {
        return {
          finishReason: "tool-calls",
          model: "scripted",
          providerMetadata: undefined,
          text: "",
          toolCalls: [
            {
              id: `escalate-call-${index}`,
              name: ESCALATE_TOOL_NAME,
              input: {
                question: planned.question,
                ...(planned.context === undefined ? {} : { context: planned.context }),
              },
            },
          ],
          usage,
        };
      }
      return {
        finishReason: "stop",
        model: "scripted",
        providerMetadata: undefined,
        text: planned.text,
        usage,
      };
    },
  };
}

export interface HarnessOptions {
  actorScripts?: Record<string, ActorPlan[]>;
  availableParallelism?: () => number;
  /** The narrow port of the process-level governor; not wired by default (actors are gate-free, launch registers no bound). */
  concurrency?: WorkflowConcurrencyPort;
  journal?: JournalStorePort;
  /** Make the actor runtime turn never end by itself, for the cancel cases. */
  hangActors?: boolean;
  actorCleanup?: () => Promise<void>;
  /**
   * The bounded wait ceiling of session quiescence (default {@link AMEND_TRANSCRIPT_QUIESCE_MS} = 5 seconds). Only "amending an
   * in-flight predecessor whose turn never lands" truly waits it out, so only that case group needs it shrunk.
   */
  quiesceMs?: number;
  onRunEvent?: (progress: DynamicWorkflowRunProgressPayload) => void;
  /** The parent session current permission mode (docs/dynamic-workflow/launch.md "Permissions inside a run"); not wired by default. */
  permissionMode?: () => CollaborationMode;
  /** The parent session of this service instance (the orphan-convergence scope). */
  parentSessionId?: string;
  /**
   * The resident-registration hook (apps/spark-cli/packages/dynamic-workflow/docs/execution-engine.md "Engine ownership" rule one).
   * **Not wired by default**: every other case in this file thereby doubles as the regression of "behavior unchanged when the host has no resident concept".
   */
  registerResidencyBlockingWork?: (work: Promise<unknown>) => void;
  /** Launch-anchor resolution (apps/spark-cli/packages/dynamic-workflow/docs/execution-engine.md "Token telemetry for subagents"): absent means the host has no active round. */
  resolveLaunchInputId?: (trace: { turnId?: string }) => string | undefined;
  /** Make resumeFromStore throw SessionNotFound (the fallback case of a cleaned-up session). */
  resumeSessionMissing?: boolean;
  /**
   * The real session store: wire it in and actor messages truly land in the store, and the service hands the transcript face to the driver
   * (the premise of ask-boundary accounting, apps/spark-cli/packages/dynamic-workflow/docs/execution-engine.md). Not wired by default.
   */
  sessionStore?: SessionStorePort;
  /** The landing of user-facing artifacts. Not wired by default - content members therefore refuse with ArtifactStoreUnavailable. */
  artifactStore?: ToolArtifactStorePort;
  taskLinkStore?: { createSessionTaskLink(input: CreateSessionTaskLinkInput): Promise<unknown> };
  /** The injection point for minting a draft when a completion lands on a draft-less run (the holes case group); not wired by default. */
  writeWorkflowDraft?: Parameters<typeof createDynamicWorkflowRunService>[0]["writeWorkflowDraft"];
  /** The execution port of world.run; touching it by default fails (most cases in this file should run no command). */
  executionPort?: ExecutionPort;
}

export interface Harness {
  /** The event store shared by actor runtimes (in production, the **parent runtime** store). */
  actorEventStore: SessionEventStorePort;
  /** Each actor model-request pipeline (keyed by the actor ref string); the observation face of tool faces and tool results. */
  actorModelRequests: Record<string, ModelRequestLog>;
  actorRuntimeInputs: DynamicWorkflowActorRuntimeInput[];
  /**
   * The sessions that called subscribeEvents on an actor runtime. The run service itself is **never allowed once** (the old dead seam);
   * the driver subscribes exactly once per actor for throttle observation (docs/dynamic-workflow/concurrency.md "Protocol and UI"),
   * and that subscription reads only ModelNetworkStatus, no transcript live channel.
   */
  actorSubscribeCalls: SessionId[];
  journal: JournalStorePort;
  /** The logs the service recorded (orphan convergence requires per-entry warn). */
  logs: { level: string; message: string; context?: Record<string, unknown> }[];
  /** The **order of occurrence** of each actor construction/persistence/live-stream/chain-build/first model call. */
  order: string[];
  persistedTitles: string[];
  /** The actor sessions resumeFromStore was called on (the observation face of the rehydration cases). */
  resumeCalls: SessionId[];
  runEvents: DynamicWorkflowRunProgressPayload[];
  runEventRoutings: { parentSessionId?: string }[];
  service: ReturnType<typeof createDynamicWorkflowRunService>;
  sessionEvents: unknown[];
  taskLinks: CreateSessionTaskLinkInput[];
}

/** The default parent session of this service instance; the orphan-convergence cases contrast it with "other sessions". */
export const HARNESS_PARENT_SESSION = createSessionId("harness-parent");
/**
 * The harness "parent session current model": the same value as the createTestAgentRuntime default selection, so
 * "not overridden" and "overridden to the parent model" land on the same record here - as in production (create-app.ts hands
 * `getRuntime().getSessionModelSelection()` to the model policy as parentSelection).
 */
export const HARNESS_PARENT_MODEL = createTestModelSelection("test/default-runtime-model");

/**
 * A journal stand-in with the orphan-convergence narrow query. The real SQL semantics (pre-filtering non-terminal rows by parent session) are
 * pinned against the real store in `adapters/tests/dwf-journal-store.test.ts`; here all that is needed is an implementation the run service
 * capability probe recognizes, so the "what to converge, what failures to write" policy layer can be asserted alone.
 */
export class SweepableJournalStore extends InMemoryJournalStore {
  private readonly createdRunIds: string[] = [];
  /** The stand-in for row timestamps: the real store maintains time_created/time_updated in SQL, the in-memory one carries no time. */
  private readonly rowTimes = new Map<string, number>();
  private clock = 1_700_000_000_000;

  override createRun(record: RunRecord): void {
    super.createRun(record);
    this.createdRunIds.push(record.runId);
    // One millisecond more per row: making "most recently updated first" an assertable fact in the stand-in too.
    this.clock += 1;
    this.rowTimes.set(record.runId, this.clock);
  }

  /** The stand-in timestamp of a row (tests assert updatedAt pass-through by it). */
  rowTimeOf(runId: string): number {
    const time = this.rowTimes.get(runId);
    if (time === undefined) throw new Error(`no row time for ${runId}`);
    return time;
  }

  listNonTerminalRuns(parentSessionId: string): RunRecord[] {
    return this.createdRunIds
      .map((runId) => this.getRun(runId))
      .filter(
        (run): run is RunRecord =>
          run !== undefined &&
          run.parentSessionId === parentSessionId &&
          !["completed", "errored", "stopped"].includes(run.status),
      );
  }

  /**
   * The enumeration-face stand-in: reversed creation order approximates "most recently updated first"; the real SQL ordering is pinned on the adapters side.
   * Return the narrow projection + timestamps ({@link DwfRunSessionListItem}) - `result` deliberately omitted, same rule as the real store
   * not selecting result_json.
   */
  listRunsByParentSession(parentSessionId: string, limit: number): DwfRunSessionListItem[] {
    return this.createdRunIds
      .map((runId) => this.getRun(runId))
      .filter(
        (run): run is RunRecord => run !== undefined && run.parentSessionId === parentSessionId,
      )
      .reverse()
      .slice(0, Math.max(0, limit))
      .map((run) => {
        const { result: _result, ...rest } = run;
        return {
          ...rest,
          timeCreated: this.rowTimeOf(run.runId),
          timeUpdated: this.rowTimeOf(run.runId),
        };
      });
  }

  /**
   * The artifact read-face stand-in (the real store two SQLs are pinned on the adapters side; here only **semantics** agree).
   *
   * `listArtifactRows` = this run `kind = "artifact"` node rows, in insertion order (= version order).
   * **Failure rows included**: the caller filters by status itself - "a failed publish counts as no version" is a read-side ruling,
   * and if the storage layer did it for them, nobody could test it.
   */
  listArtifactRows(runId: string): NodeRecord[] {
    return this.listNodes(runId, { kinds: "all", withResult: true }).filter(
      (node) => node.kind === "artifact",
    );
  }

  /**
   * `listArtifactItems` = the **event** rows of this run with `type = "report"` and a matching `artifactId`,
   * one page ascending by sequence. `limit` is honored **exactly** and never self-clamped (same rule as the real store); `hasMore` is decided here.
   * The byte bound is not simulated in the stand-in - the real store byte rules are pinned by the adapters tests.
   */
  listArtifactItems(
    runId: string,
    artifactId: string,
    query: { afterSequence?: number; limit: number; maxBytes: number },
  ): { items: DwfArtifactItem[]; hasMore: boolean } {
    if (query.limit <= 0) return { items: [], hasMore: false };
    const after = query.afterSequence ?? -1;
    const items: DwfArtifactItem[] = [];
    for (const stored of this.listEvents(runId, { types: "all", reportItems: "all" })) {
      if (stored.sequence <= after) continue;
      const event = stored.event as {
        type?: string;
        instance?: unknown;
        item?: unknown;
        artifactId?: unknown;
      };
      if (event.type !== "report" || event.artifactId !== artifactId) continue;
      if (items.length >= query.limit) return { items, hasMore: true };
      const instance = event.instance as { siteId?: string; ordinal?: number } | undefined;
      items.push({
        item: event.item,
        ordinal: instance?.ordinal ?? 0,
        sequence: stored.sequence,
        siteId: instance?.siteId ?? "report#1",
      });
    }
    return { items, hasMore: false };
  }
}

/** Preset one dwf_run row (simulating a record left by a previous process). */
export function preloadRun(
  journal: JournalStorePort,
  input: {
    spentTokens?: number;
    caps?: { maxConcurrency: number };
    cwd?: string;
    failure?: { code: string; message: string };
    name?: string;
    parentSessionId?: string;
    result?: unknown;
    runId: string;
    scriptText?: string;
    status: RunStatus;
    stopReason?: RunStopReason;
  },
): void {
  journal.createRun({
    runId: input.runId,
    ...(input.stopReason === undefined ? {} : { stopReason: input.stopReason }),
    ...(input.parentSessionId === undefined ? {} : { parentSessionId: input.parentSessionId }),
    ...(input.cwd === undefined ? {} : { cwd: input.cwd }),
    ...(input.name === undefined ? {} : { name: input.name }),
    ...(input.scriptText === undefined ? {} : { scriptText: input.scriptText }),
    ...(input.failure === undefined ? {} : { failure: input.failure as never }),
    ...("result" in input ? { result: input.result } : {}),
    caps: input.caps ?? { maxConcurrency: 4 },
    spentTokens: input.spentTokens ?? 0,
    status: input.status,
  });
}

export function makeHarness(options: HarnessOptions = {}): Harness {
  const journal = options.journal ?? new SweepableJournalStore();
  const actorRuntimeInputs: DynamicWorkflowActorRuntimeInput[] = [];
  const logs: { level: string; message: string; context?: Record<string, unknown> }[] = [];
  const persistedTitles: string[] = [];
  const runEvents: DynamicWorkflowRunProgressPayload[] = [];
  const runEventRoutings: { parentSessionId?: string }[] = [];
  const sessionEvents: unknown[] = [];
  const actorSubscribeCalls: SessionId[] = [];
  const resumeCalls: SessionId[] = [];
  const actorEventStore = createInMemorySessionEventStore();
  const taskLinks: CreateSessionTaskLinkInput[] = [];
  const order: string[] = [];
  const actorModelRequests: Record<string, ModelRequestLog> = {};

  const fileSystemPort = fakeFileSystemPort({});
  const logger = {
    debug: (message: string, context?: Record<string, unknown>) =>
      logs.push({ level: "debug", message, context }),
    error: (message: string, context?: Record<string, unknown>) =>
      logs.push({ level: "error", message, context }),
    info: (message: string, context?: Record<string, unknown>) =>
      logs.push({ level: "info", message, context }),
    warn: (message: string, context?: Record<string, unknown>) =>
      logs.push({ level: "warn", message, context }),
  };

  const service = createDynamicWorkflowRunService({
    ...(options.availableParallelism ? { availableParallelism: options.availableParallelism } : {}),
    ...(options.concurrency === undefined ? {} : { concurrency: options.concurrency }),
    ...(options.resolveLaunchInputId === undefined
      ? {}
      : { resolveLaunchInputId: options.resolveLaunchInputId }),
    ...(options.sessionStore === undefined ? {} : { actorTranscriptStore: options.sessionStore }),
    ...(options.artifactStore === undefined ? {} : { artifactStore: options.artifactStore }),
    // Only to shrink the bounded wait of "session quiescence" to milliseconds (the gate for amend continuing in-flight asks, see
    // workflow-driver-quiescence.ts). Every other driver clock behavior walks real time.
    ...(options.quiesceMs === undefined ? {} : { driverClock: { quiesceMs: options.quiesceMs } }),
    createActorRuntime: (input) => {
      actorRuntimeInputs.push(input);
      const key = refToString(input.actor);
      const responses: ActorPlan[] = options.hangActors
        ? []
        : (options.actorScripts?.[key] ?? [{ kind: "submit", result: { text: "done" } }]);
      order.push(`construct:${key}`);
      const modelRequests: ModelRequestLog = { requests: [] };
      actorModelRequests[key] = modelRequests;
      const runtime = createTestAgentRuntime(
        input.sessionId,
        {
          systemPrompt: input.persona.system ?? "You are a workflow actor.",
          mode: "yolo",
          taskType: "workflow_child",
          subagents: { enabled: false },
          ...workflowActorToolPolicy(input.persona),
          // The model face expands per the production factory (create-app.ts): the pin and this run subagentModel both enter the policy,
          // and the selection the runtime actually gets is the one journalActorResolvedModel persists. Without this layer,
          // "which source wins" could only be seen at the run-service level from factory inputs, never from the persisted result.
          ...workflowActorModelPolicy(
            {
              parentSelection: HARNESS_PARENT_MODEL,
              ...(input.runSubagentModel === undefined
                ? {}
                : { runSelection: input.runSubagentModel }),
              ...(input.actorModel === undefined ? {} : { actorSelection: input.actorModel }),
            },
            input.pinnedModel,
          ).configOverrides,
        },
        {
          // The two production-wiring essentials, per script-workflow-child-runtime.ts:
          // (1) the event store is shared with the parent runtime (a harness-level store stands in for the parent one here);
          // (2) the live sink is a **construction-time** dep, not an after-the-fact subscribeEvents.
          eventStore: actorEventStore,
          eventSink: {
            onSessionEvent: (event) => {
              if (sessionEvents.length === 0) order.push("sink");
              sessionEvents.push(event);
            },
          },
          modelAdapter: (options.hangActors
            ? {
                // Simulating the real adapter: end the request on cancel, or the new close contract would correctly wait for it forever.
                generateText: (request: { abortSignal?: AbortSignal }) =>
                  new Promise((_resolve, reject) => {
                    const signal = request.abortSignal;
                    if (signal?.aborted) reject(signal.reason);
                    else
                      signal?.addEventListener("abort", () => reject(signal.reason), {
                        once: true,
                      });
                  }),
              }
            : scriptedModelAdapter(
                responses,
                () => order.push(`turn:${refToString(input.actor)}`),
                modelRequests,
              )) as never,
          workflowSubmitPort: input.submitPort,
          // As in production (script-workflow-child-runtime.ts): both control ports enter the actor session together.
          // Port present = `escalate` enters the registry; this is the only switch of the actor-side escalation channel.
          workflowEscalatePort: input.escalatePort,
          fileSystemPort,
          ...(options.sessionStore === undefined ? {} : { sessionStore: options.sessionStore }),
        },
      );
      // The old dead seam: the run service once used subscribeEvents after persist as the transcript live channel. That
      // must never happen again (a subscription installed after seq 1 makes the v4 gateway wait for seq 1 forever). Today the only subscribers are
      // the driver two observation faces (once per actor: throttle observation reads ModelNetworkStatus, tool-activity observation reads
      // ToolCallStarted), and the cases below count by that.
      if (options.actorCleanup) {
        const closeBrowserSession = runtime.closeBrowserSession.bind(runtime);
        runtime.closeBrowserSession = async () => {
          await closeBrowserSession();
          await options.actorCleanup!();
        };
      }
      const originalSubscribe = runtime.subscribeEvents.bind(runtime);
      runtime.subscribeEvents = (sink) => {
        actorSubscribeCalls.push(input.sessionId);
        return originalSubscribe(sink);
      };
      // ensureSessionPersistedForExternalActivity is a no-op without sessionStore,
      // so it is wrapped here to record the call facts (order assertions rely on the relative order of taskLinks and it).
      const original = runtime.ensureSessionPersistedForExternalActivity.bind(runtime);
      runtime.ensureSessionPersistedForExternalActivity = async (title, opts) => {
        persistedTitles.push(title);
        order.push(`persist:${key}`);
        return original(title, opts);
      };
      // A wholesale resumeFromStore stand-in (original not called): the harness runtime has no sessionStore,
      // and the real implementation must throw a config error. Here only "rehydration called / not called" and the fallback path are pinned;
      // the real messageHistory hydration semantics belong to the core resume tests.
      runtime.resumeFromStore = async () => {
        order.push(`resume:${key}`);
        resumeCalls.push(input.sessionId);
        if (options.resumeSessionMissing) {
          const gone = new Error("session not found (harness)");
          (gone as unknown as { type: unknown }).type = CoreErrorType.SessionNotFound;
          throw gone;
        }
        return { resumed: true } as never;
      };
      return runtime;
    },
    executionPort: options.executionPort ?? unsupportedExecutionPort(),
    fileSystemPort,
    journal,
    logger: logger as never,
    onRunEvent: (progress, routing) => {
      runEvents.push(progress);
      runEventRoutings.push(routing);
      options.onRunEvent?.(progress);
    },
    parentSessionId: options.parentSessionId ?? HARNESS_PARENT_SESSION,
    ...(options.writeWorkflowDraft === undefined
      ? {}
      : { writeWorkflowDraft: options.writeWorkflowDraft }),
    ...(options.permissionMode === undefined ? {} : { permissionMode: options.permissionMode }),
    ...(options.registerResidencyBlockingWork === undefined
      ? {}
      : { registerResidencyBlockingWork: options.registerResidencyBlockingWork }),
    ...(options.taskLinkStore
      ? { taskLinkStore: options.taskLinkStore }
      : {
          taskLinkStore: {
            async createSessionTaskLink(input) {
              order.push(`link:${input.childSessionId}`);
              taskLinks.push(input);
              return input;
            },
          },
        }),
  });

  return {
    actorEventStore,
    actorModelRequests,
    actorRuntimeInputs,
    actorSubscribeCalls,
    journal,
    logs,
    order,
    persistedTitles,
    resumeCalls,
    runEventRoutings,
    runEvents,
    service,
    sessionEvents,
    taskLinks,
  };
}
