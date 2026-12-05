import { createTestAgentRuntime } from "./helpers/test-agent-runtime.js";
/**
 * bootstrap integration-test assembly (deterministic layer, CI-safe): real script -> real schema synthesis + validate + lowering
 * -> sandbox subprocess -> engine core -> **real AgentRuntime driver** (implemented by this task), actor runtime injected with
 * a **scripted model adapter** (the generateText pattern of core/tests). The whole phase-1.5 pipeline runs through, with only "the real model"
 * swapped for a predictable script, verifying submit bridging, the three-value->two-value verdict mapping, turn-stop, same-turn repair, and nudge.
 */

import { createInMemorySessionEventStore } from "@spark/adapters/storage";
import {
  SUBMIT_RESULT_TOOL_NAME,
  type ExecutionPort,
  type FileSystemPort,
  type SessionStorePort,
} from "@spark/contracts";
import { AgentRuntime } from "@spark/core";
import {
  InMemoryJournalStore,
  buildAskSpecs,
  collectSites,
  createWorkflowProgram,
  deriveActorSubmitProfilesFor,
  refToString,
  synthesizeAskSchemas,
  validate,
  type ActorSubmitProfile,
  type AskSpec,
  type Caps,
  type JsonSchema,
  type RunEvent,
  type RunSettlement,
  type ValidateFn,
} from "@spark/dynamic-workflow";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { runWorkflowScript } from "@spark/dynamic-workflow-runtime";
import { workflowActorToolPolicy } from "../src/app/workflow-actor-tools.js";
import {
  createWorkflowEscalationRegistry,
  type WorkflowEscalationRegistry,
} from "../src/app/workflow-escalation-registry.js";
import {
  createAgentRuntimeWorkflowDriver,
  type ActorRuntimeFactory,
} from "../src/app/workflow-driver.js";
import type { AgentRuntimeWorkflowDriverDeps } from "../src/app/workflow-driver-types.js";
import type { WorkflowConcurrencyPort } from "../src/app/workflow-concurrency-governor.js";

/**
 * An independent run cwd: the harness writes and keeps the entry file at `<cwd>/.spark/workflow-runs/<runId>.mjs`;
 * using process.cwd() would leave archives in the package directory and let parallel test files overwrite same-named entry files.
 */
const TEST_CWD: string = mkdtempSync(join(tmpdir(), "dwf-bootstrap-test-cwd-"));

/** Adapts the real validator to the engine ValidateFn contract. */
const validateFn: ValidateFn = (schema, value) => validate(schema as JsonSchema, value);

/**
 * Synthesizes ask specs from script text: walks the spec constructor {@link buildAskSpecs} in the package (iterating by the site table,
 * untyped sites explicitly recorded `{typed:false}` - the engine hard-fails a missing site as a wiring error).
 *
 * Also demonstrates "compile once": one ts.Program feeds both the site table and schema synthesis.
 */
function askSpecsFor(scriptText: string): Map<string, AskSpec> {
  const workflow = createWorkflowProgram(scriptText);
  const table = collectSites(workflow);
  const { schemas } = synthesizeAskSchemas(workflow, table);
  return buildAskSpecs(table, schemas);
}

/**
 * Derives each actor-site submit profile from script text (per the run submit-path compileOnce: site table + schema synthesis + site graph
 * on the same Program). docs/execution-engine.md "Typed asks and `submit_result`".
 */
export function actorSubmitProfilesFor(scriptText: string): Map<string, ActorSubmitProfile> {
  const workflow = createWorkflowProgram(scriptText);
  const table = collectSites(workflow);
  const { schemas } = synthesizeAskSchemas(workflow, table);
  return deriveActorSubmitProfilesFor(workflow, table, buildAskSpecs(table, schemas));
}

/** One step of a scripted-model plan: submit a payload, emit one final-text segment (no submit), or hang (never return). */
export type PlannedResponse =
  | { kind: "submit"; result: unknown }
  | { kind: "text"; text: string }
  // Hang: simulating an in-flight turn (cancel/resume cases use it to park the run at a predictable node).
  | { kind: "hang" };

/** Records the actual model-request count of an actor runtime (for asserting whether repair truly retried within the turn). */
interface ModelCallLog {
  calls: number;
  /** The tool-name list actually carried by each generateText request (for asserting the actor tool-surface subtraction truly reached the model request). */
  toolNames: string[][];
  /** The text of the last user message in each generateText request (for asserting the ask footer truly reached the model surface). */
  prompts: string[];
  /**
   * The submit_result declaration in each generateText request (inputSchema + strict eligibility), or
   * undefined when the tool is absent (for asserting the submit profile truly landed on the tool surface).
   */
  submitTools: ({ inputSchema: unknown; strict: boolean | undefined } | undefined)[];
}

/** Takes the text of the last user message in a request; when content is chunked, joins its text chunks. */
function lastUserPrompt(request: unknown): string {
  const messages = (request as { messages?: unknown[] } | undefined)?.messages ?? [];
  for (let i = messages.length - 1; i >= 0; i--) {
    const message = messages[i] as { role?: unknown; content?: unknown };
    if (message?.role !== "user") continue;
    const content = message.content;
    if (typeof content === "string") return content;
    if (Array.isArray(content)) {
      return content
        .map((part) => (typeof part?.text === "string" ? part.text : ""))
        .join("");
    }
    return "";
  }
  return "";
}

/**
 * Builds a scripted model adapter: answers each generateText request in responses order.
 * submit -> emits a submit_result tool call (input.result = payload); text -> emits one final-text stop.
 * After the queue drains, falls back to a text segment to avoid an infinite loop.
 */
function scriptedModelAdapter(responses: PlannedResponse[], log: ModelCallLog): unknown {
  let index = 0;
  return {
    async generateText(request?: {
      tools?: readonly { name: string; inputSchema?: unknown; strict?: boolean }[];
    }) {
      log.calls++;
      log.toolNames.push((request?.tools ?? []).map((tool) => tool.name));
      log.prompts.push(lastUserPrompt(request));
      const submit = (request?.tools ?? []).find((tool) => tool.name === SUBMIT_RESULT_TOOL_NAME);
      log.submitTools.push(
        submit === undefined
          ? undefined
          : { inputSchema: submit.inputSchema, strict: submit.strict },
      );
      const planned = responses[index++] ?? { kind: "text", text: "(no further scripted response)" };
      if (planned.kind === "hang") return new Promise(() => {});
      const usage = { inputTokens: 12, outputTokens: 8, totalTokens: 20 };
      if (planned.kind === "submit") {
        return {
          finishReason: "tool-calls",
          model: "scripted",
          providerMetadata: undefined,
          text: "",
          toolCalls: [
            { id: `submit-call-${index}`, name: SUBMIT_RESULT_TOOL_NAME, input: { result: planned.result } },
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

/** Minimal in-memory fs port: only the world-read searchFiles / readTextFile implemented; the rest throw (should never be touched). */
export function fakeFileSystemPort(files: {
  glob?: string[];
  read?: string;
}): FileSystemPort {
  const unsupported = (name: string) => () => {
    throw new Error(`fakeFileSystemPort.${name} 不应被 world-read 触及`);
  };
  return {
    async searchFiles(request: { path: string; pattern: string }) {
      const list = files.glob ?? [];
      return { path: request.path, pattern: request.pattern, durationMs: 0, files: list, numFiles: list.length, truncated: false };
    },
    async readTextFile(request: { path: string }) {
      return {
        path: request.path,
        content: files.read ?? "",
        encoding: "utf-8",
        bytesRead: (files.read ?? "").length,
        sizeBytes: (files.read ?? "").length,
        truncated: false,
      };
    },
    createDirectory: unsupported("createDirectory"),
    stat: unsupported("stat"),
    readBinaryFile: unsupported("readBinaryFile"),
    readTextFileRange: unsupported("readTextFileRange"),
    writeTextFile: unsupported("writeTextFile"),
    removeFile: unsupported("removeFile"),
    listDirectory: unsupported("listDirectory"),
    searchText: unsupported("searchText"),
  } as unknown as FileSystemPort;
}

interface RunDriverScriptOptions {
  /** Model-plan sequences keyed by actor ref string (like "actor#1@1"); one persistent runtime per actor. */
  actorScripts: Record<string, PlannedResponse[]>;
  caps?: Caps;
  timeoutMs?: number;
  journal?: InMemoryJournalStore;
  files?: { glob?: string[]; read?: string };
  runId?: string;
  /**
   * Overrides the internal scripted runtime factory (the live layer uses it to inject runtimes of the real model adapter).
   * When provided, actorScripts is ignored and modelCalls no longer records (the caller proves it).
   */
  runtimeFactory?: ActorRuntimeFactory;
  /**
   * The real session store. With it connected, the actor runtime truly persists messages and the driver gets the transcript access surface -
   * the premise of the amend-resume boundary-bookkeeping and transcript-truncation case families (not connected by default: the other cases do not need it,
   * and should not pay a sqlite cost for it). The default factory accordingly persists the session row first, as production does (FK requirement).
   */
  sessionStore?: SessionStorePort;
  /**
   * The escalation-question parking table. Pass one in to play the run-service answering side in a case (`registry.resolve(...)`);
   * a fresh one is created by default, so existing cases stay byte-identical (no actor would call escalate).
   */
  escalationRegistry?: WorkflowEscalationRegistry;
  /**
   * The default factory calls back once per actor runtime built (keyed by actor ref string). Cases use it to grab the runtime
   * weak reference / close-chain spy without copying the whole scripted factory; not called back when runtimeFactory is overridden.
   */
  onRuntimeCreated?: (runtime: AgentRuntime, actorKey: string) => void;
  /**
   * Per-actor-site submit profiles (docs/execution-engine.md "Submit profiles"). `"derive"` follows
   * production derivation from the script; a given table is used verbatim (the guard case uses it to feed a **wrong** static profile); absent =
   * the pre-2026-09-13 behavior (generic for every actor), so existing cases stay byte-identical.
   */
  actorSubmitProfiles?: "derive" | ReadonlyMap<string, ActorSubmitProfile>;
  /**
   * The narrow port of the process-level concurrency governor (the failure matrix uses the real governor to make the gate effective; not connected by default, same behavior as existing cases).
   */
  concurrency?: WorkflowConcurrencyPort;
  /** The driver clock and timers (the failure matrix shrinks the re-drive curve and stall window to milliseconds); real time by default. */
  clock?: AgentRuntimeWorkflowDriverDeps["clock"];
}

interface RunDriverScriptResult {
  settlement: RunSettlement;
  journal: InMemoryJournalStore;
  events: RunEvent[];
  /** Model-request counts per actor runtime, keyed by actor ref string. */
  modelCalls: Record<string, ModelCallLog>;
  /** The parking table used by this run (the fresh one created here when the caller passed none). */
  escalationRegistry: WorkflowEscalationRegistry;
}

const DEFAULT_CAPS: Caps = { maxConcurrency: 16 };

/**
 * Runs a script through the real pipeline: real driver + real AgentRuntime (scripted model) + in-memory journal.
 * Returns settlement, journal, Boundary C events, and per-actor model-call counts.
 */
/**
 * The ExecutionPort placeholder in cases that never use subprocesses: fails on touch.
 *
 * executionPort in deps is **required** (see the field comment in workflow-driver.ts: optional would give a silently
 * degraded run path), so it cannot be omitted; and a throwing placeholder beats an empty implementation - it makes "this case actually ran
 * a git once" an explicit failure instead of an ignored empty result.
 */
export function unsupportedExecutionPort(): ExecutionPort {
  return {
    run: () => {
      throw new Error("本用例不应触及 ExecutionPort（git.* world-read）");
    },
  };
}

export async function runDriverScript(
  scriptText: string,
  opts: RunDriverScriptOptions,
): Promise<RunDriverScriptResult> {
  const journal = opts.journal ?? new InMemoryJournalStore();
  const events: RunEvent[] = [];
  const modelCalls: Record<string, ModelCallLog> = {};
  const fileSystemPort = fakeFileSystemPort(opts.files ?? {});
  const escalationRegistry = opts.escalationRegistry ?? createWorkflowEscalationRegistry();

  const makeDriver = createAgentRuntimeWorkflowDriver({
    journal,
    emit: (event) => events.push(event),
    executionPort: unsupportedExecutionPort(),
    escalationRegistry,
    fileSystemPort,
    cwd: process.cwd(),
    // driver and harness must see the same runId: actor session ids are scoped by it,
    // and passing it only to the harness would pin every session id in the test onto the fallback "run".
    runId: opts.runId ?? "run",
    ...(opts.sessionStore === undefined ? {} : { actorTranscriptStore: opts.sessionStore }),
    ...(opts.actorSubmitProfiles === undefined
      ? {}
      : {
          actorSubmitProfiles:
            opts.actorSubmitProfiles === "derive"
              ? actorSubmitProfilesFor(scriptText)
              : opts.actorSubmitProfiles,
        }),
    ...(opts.concurrency === undefined ? {} : { concurrency: opts.concurrency }),
    ...(opts.clock === undefined ? {} : { clock: opts.clock }),
    runtimeFactory:
      opts.runtimeFactory ??
      (async ({ sessionId, actor, persona, submitPort, submitProfile }) => {
      const key = refToString(actor);
      const log: ModelCallLog = { calls: 0, toolNames: [], prompts: [], submitTools: [] };
      modelCalls[key] = log;
      const responses = opts.actorScripts[key] ?? [];
      const runtime = createTestAgentRuntime(
        sessionId,
        {
          systemPrompt: persona.system ?? "You are a workflow actor.",
          mode: "yolo",
          taskType: "workflow_child",
          subagents: { enabled: false },
          // The actor tool surface: the full set minus the interactive tools that would hang or overstep.
          ...workflowActorToolPolicy(),
        },
        {
          eventStore: createInMemorySessionEventStore(),
          modelAdapter: scriptedModelAdapter(responses, log) as never,
          // Per the production factory (create-app.ts): untyped gets no port injected (no tools); mono gets the port + typed declarations injected.
          ...(submitProfile.kind === "untyped" ? {} : { workflowSubmitPort: submitPort }),
          ...(submitProfile.kind === "mono" ? { workflowSubmitSchema: { ...submitProfile.schema } } : {}),
          fileSystemPort,
          ...(opts.sessionStore === undefined ? {} : { sessionStore: opts.sessionStore }),
        },
      );
      // Per production (persistActorSession of dynamic-workflow-run-launch.ts): the session row must persist first,
      // because `message.session_id` has an FK on `session(id)`, otherwise the first message cannot be written.
      if (opts.sessionStore !== undefined) {
        await runtime.ensureSessionPersistedForExternalActivity(`workflow actor ${key}`);
      }
      opts.onRuntimeCreated?.(runtime, key);
      return runtime;
    }),
  });

  const settlement = await runWorkflowScript({
    scriptText,
    cwd: TEST_CWD,
    runId: opts.runId ?? "run",
    caps: opts.caps ?? DEFAULT_CAPS,
    askSpecs: askSpecsFor(scriptText),
    validate: validateFn,
    makeDriver,
    timeoutMs: opts.timeoutMs ?? 30000,
  });

  return { settlement, journal, events, modelCalls, escalationRegistry };
}
