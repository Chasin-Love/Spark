import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, describe, expect, it } from "vitest";
import {
  CoreErrorType,
  SessionEventType,
  createRootTraceContext,
  createSessionId,
  createToolCallId,
  createTurnId,
  type CollaborationMode,
  type CreateWorkflowOutput,
  type DynamicWorkflowRunAmendRequest,
  type DynamicWorkflowRunAmendResult,
  type DynamicWorkflowRunPort,
  type DynamicWorkflowRunRetuneRequest,
  type DynamicWorkflowRunRetuneResult,
  type DynamicWorkflowRunSnapshot,
  type ModelCatalogEntry,
  type ModelCatalogPort,
  type PermissionBrokerPort,
  type PermissionBrokerRequest,
  type PermissionRequestedPayload,
  type SessionEvent,
  type ToolExecutionResult,
} from "@spark/contracts";
import { PermissionService, defaultPermissionConfig } from "../src/permission/service.js";
import { createToolExecutor } from "../src/tool/executor.js";
import { amendWorkflowToolEntry } from "../src/tool/handlers/amend-workflow.js";
import { createToolRegistry } from "../src/tool/registry.js";
import { AMEND_WORKFLOW_ERROR_CODE } from "../src/tool/handlers/amend-workflow-resolve.js";
import { workflowRunNotFoundFailure } from "../src/tool/handlers/workflow-run-introspection.js";

// docs/dynamic-workflow/launch.md "The `AmendWorkflow` tool" and "Amending this session's runs":
// resolveInput resolves run_id into a predecessor fact block -> the permission service lets this session's run through by it / asks as usual for others
// -> the handler calls port.amend (the service is responsible for stopping the in-flight predecessor, waiting for settlement, importing and starting).

function cleanScript(actor: string): string {
  return [
    "interface R { done: boolean }",
    `const r = await agent("${actor}").ask<R>("do");`,
    "return r.done;",
  ].join("\n");
}

/** The script in the analyzer corpus (the same corpus and the same way of reading as create-workflow-tool.test.ts).*/
function fixture(name: string): string {
  return readFileSync(
    new URL(`../../dynamic-workflow/tests/graphs/${name}`, import.meta.url),
    "utf8",
  );
}

const BROKEN_SCRIPT = 'const x: number = "s";';

// A real directory rather than a hard-coded /tmp path: an inline amendment writes a draft to `<cwd>/.spark/workflow-drafts/`
// (docs/dynamic-workflow/launch.md "Script files"), and the cases should not see each other's drafts.
const AMEND_CWD = mkdtempSync(join(tmpdir(), "dwf-amend-cwd-"));
afterAll(() => {
  rmSync(AMEND_CWD, { force: true, recursive: true });
});

/** This session's id is derived from the case name (the same derivation in run()), so "ownership" is controllable here.*/
function sessionOf(name: string): string {
  return createSessionId(name) as unknown as string;
}

interface StubPortOptions {
  /** The answer of getTask: absent means "the run does not exist".*/
  snapshot?: Partial<DynamicWorkflowRunSnapshot>;
  /** The answer of amend; by default it successfully mints `dwfrun-amended`.*/
  amend?: DynamicWorkflowRunAmendResult;
  /** The default concurrency D; absent means the port has no `defaultConcurrency` (the shape of an old host).*/
  defaultConcurrency?: number;
  /**
   * The predecessor's archived script, that is, the answer of `getScript` (docs/dynamic-workflow/launch.md "Keeping the
   * predecessor's script"). Absent means the port **does not have** `getScript` (the shape of an old host); `null` means the method exists but
   * the record has no script (an old run from before scripts were stored).
   */
  storedScript?: string | null;
  /**
   * The reply of `retuneConcurrency` (docs/dynamic-workflow/launch.md "Changing only the parallelism of a
   * live run"). Absent means the port **does not have** this method (the shape of an old host) - then a call that changes only the concurrency still goes through an amendment as before.
   */
  retune?:
    | DynamicWorkflowRunRetuneResult
    | ((request: DynamicWorkflowRunRetuneRequest) => DynamicWorkflowRunRetuneResult);
}

function stubRunPort(options: StubPortOptions = {}): {
  port: DynamicWorkflowRunPort;
  amends: DynamicWorkflowRunAmendRequest[];
  getTaskCalls: string[];
  getScriptCalls: string[];
  retunes: DynamicWorkflowRunRetuneRequest[];
} {
  const amends: DynamicWorkflowRunAmendRequest[] = [];
  const getTaskCalls: string[] = [];
  const getScriptCalls: string[] = [];
  const retunes: DynamicWorkflowRunRetuneRequest[] = [];
  const unreachable = (name: string) => () => {
    throw new Error(`stubRunPort.${name} 不应被 AmendWorkflow 触及`);
  };
  return {
    port: {
      async getTask(taskId: string) {
        getTaskCalls.push(taskId);
        if (options.snapshot === undefined) return undefined;
        // Only base-class fields are given; `runStatus` is decided by the case - absent means "still running" (resolveInput reads it as running on that basis).
        return {
          runId: taskId,
          taskId,
          startedAt: new Date(0),
          status: "running",
          ...options.snapshot,
        } as DynamicWorkflowRunSnapshot;
      },
      async amend(request) {
        amends.push(request);
        return options.amend ?? { ok: true, runId: "dwfrun-amended" };
      },
      ...(options.defaultConcurrency === undefined
        ? {}
        : { defaultConcurrency: () => options.defaultConcurrency as number }),
      ...(options.storedScript === undefined
        ? {}
        : {
            async getScript(runId: string) {
              getScriptCalls.push(runId);
              return options.storedScript ?? undefined;
            },
          }),
      ...(options.retune === undefined
        ? {}
        : {
            async retuneConcurrency(request: DynamicWorkflowRunRetuneRequest) {
              retunes.push(request);
              return typeof options.retune === "function"
                ? options.retune(request)
                : (options.retune as DynamicWorkflowRunRetuneResult);
            },
          }),
      submit: unreachable("submit"),
      waitForTask: unreachable("waitForTask"),
      cancel: unreachable("cancel"),
      listEvents: unreachable("listEvents"),
    } as unknown as DynamicWorkflowRunPort,
    amends,
    getTaskCalls,
    getScriptCalls,
    retunes,
  };
}

interface RunOptions {
  broker?: PermissionBrokerPort;
  input?: Record<string, unknown>;
  /** The host's model catalog; absent means "this machine cannot choose a subagent model".*/
  modelCatalogPort?: ModelCatalogPort;
  mode?: CollaborationMode;
  name: string;
  port?: DynamicWorkflowRunPort;
  runId?: string;
  script?: string;
}

interface RunOutcome {
  brokerRequests: PermissionBrokerRequest[];
  permissionRequested: PermissionRequestedPayload[];
  result: ToolExecutionResult;
}

async function run(options: RunOptions): Promise<RunOutcome> {
  const sessionId = createSessionId(options.name);
  const turnId = createTurnId(options.name);
  const traceContext = createRootTraceContext({ sessionId, turnId });
  const events: SessionEvent[] = [];
  const brokerRequests: PermissionBrokerRequest[] = [];
  const permissionBroker: PermissionBrokerPort = {
    async requestPermission(request, requestOptions) {
      brokerRequests.push(request);
      return (
        options.broker?.requestPermission(request, requestOptions) ?? { decision: "allow" as const }
      );
    },
  };
  const registry = createToolRegistry();
  registry.register(amendWorkflowToolEntry);
  const executor = createToolExecutor({
    emitEvent: async (event) => {
      events.push(event);
    },
    ...(options.port ? { dynamicWorkflowRunPort: options.port } : {}),
    ...(options.modelCatalogPort ? { modelCatalogPort: options.modelCatalogPort } : {}),
    mode: options.mode ?? "build",
    permissionBroker,
    permissionService: new PermissionService(defaultPermissionConfig),
    registry,
    sessionId,
    turnId,
    traceContext,
    workingDirectory: AMEND_CWD,
  });
  const result = await executor.execute(
    {
      id: createToolCallId(options.name),
      input: options.input ?? {
        run_id: options.runId ?? "dwfrun-prev",
        script: options.script ?? cleanScript(options.name),
      },
      name: "AmendWorkflow",
    },
    { traceContext },
  );
  return {
    brokerRequests,
    permissionRequested: events
      .filter((event) => event.type === SessionEventType.PermissionRequested)
      .map((event) => event.payload as PermissionRequestedPayload),
    result,
  };
}

describe("AmendWorkflow — owner rule", () => {
  it("amends a settled run this session started without a window, naming both runs", async () => {
    const name = "amend-owned-settled";
    const { port, amends, getTaskCalls } = stubRunPort({
      snapshot: { parentSessionId: sessionOf(name), runStatus: "errored", status: "failed" },
    });
    const outcome = await run({ name, port });

    // The first getTask is resolveInput resolving the predecessor; the later ones are the background tracker polling the new run (the same as CreateWorkflow).
    expect(getTaskCalls[0]).toBe("dwfrun-prev");
    expect(outcome.permissionRequested).toHaveLength(0);
    expect(outcome.brokerRequests).toHaveLength(0);
    expect(outcome.result.success).toBe(true);
    expect(amends).toHaveLength(1);
    expect(amends[0]).toMatchObject({
      cwd: AMEND_CWD,
      predecessorRunId: "dwfrun-prev",
      parentSessionId: sessionOf(name),
    });
    expect("name" in amends[0]!).toBe(false);
    const output = outcome.result.output as CreateWorkflowOutput;
    expect(output.status).toBe("backgrounded");
    expect(output.backgroundTaskId).toBe("dwfrun-amended");
    expect(output.response).toContain("dwfrun-prev had already settled");
    expect(output.response).toContain("run dwfrun-amended");
    expect(output.response).toContain("Do not wait for it");
  });

  it("amends a RUNNING run this session started without a window and reports the supersede", async () => {
    const name = "amend-owned-running";
    const { port, amends } = stubRunPort({
      snapshot: { parentSessionId: sessionOf(name), status: "running" },
      amend: { ok: true, runId: "dwfrun-next", supersededRunId: "dwfrun-prev" },
    });
    const outcome = await run({ name, port, mode: "plan" });

    expect(outcome.permissionRequested).toHaveLength(0);
    expect(amends).toHaveLength(1);
    const output = outcome.result.output as CreateWorkflowOutput;
    expect(output.backgroundTaskId).toBe("dwfrun-next");
    expect(output.response).toContain("dwfrun-prev was still running");
    expect(output.response).toContain("stopped and superseded");
    expect(output.response).toContain("will not send a notification of its own");
  });

  // The track draws the sites of the **new script**: an amendment reuses the predecessor's anchors, yet both tables must be taken together from the new script's graph.
  it("passes the new script's phase table and its alongside table through", async () => {
    const name = "amend-alongside";
    const { port, amends } = stubRunPort({
      snapshot: { parentSessionId: sessionOf(name), status: "completed", runStatus: "completed" },
    });
    await run({
      name,
      port,
      input: { run_id: "dwfrun-prev", script: fixture("strand-fanout-two-phases-join.ts") },
    });
    expect(amends).toHaveLength(1);
    expect(amends[0]!.phaseNames).toEqual(["A", "B", "C"]);
    expect(amends[0]!.phaseAlongside).toEqual([[], [0], []]);
  });

  it("passes the optional display name through", async () => {
    const name = "amend-owned-named";
    const { port, amends } = stubRunPort({
      snapshot: { parentSessionId: sessionOf(name), status: "completed", runStatus: "completed" },
    });
    await run({
      name,
      port,
      input: { run_id: "dwfrun-prev", script: cleanScript(name), name: "second pass" },
    });
    expect(amends[0]?.name).toBe("second pass");
  });

  // An in-flight run of another process: even after approval the import cache would fail (the predecessor is not settled), so the window must not open (launch.md "Amending").
  it("refuses a run live in another process before any window", async () => {
    const name = "amend-other-process";
    const { port, amends } = stubRunPort({
      snapshot: {
        parentSessionId: "sess_someone-else",
        status: "running",
        liveInThisProcess: false,
      },
    });
    const outcome = await run({ name, port });
    expect(outcome.permissionRequested).toHaveLength(0);
    expect(outcome.result.success).toBe(false);
    expect(outcome.result.error?.message).toContain("workflow_run_held_elsewhere");
    expect(amends).toHaveLength(0);
  });

  it("asks for another session's run, with the create_workflow graph and the predecessor facts in the input", async () => {
    const name = "amend-foreign";
    const { port, amends } = stubRunPort({
      snapshot: { parentSessionId: "sess_someone-else", status: "running", name: "triage" },
    });
    const outcome = await run({ name, port });

    expect(outcome.permissionRequested).toHaveLength(1);
    const payload = outcome.permissionRequested[0]!;
    expect(payload.toolName).toBe("AmendWorkflow");
    expect(payload.optionsPolicy).toBe("session-always-allow");
    expect(payload.display?.kind).toBe("create_workflow");
    expect(
      (payload.display as { causalityGraph?: { steps: unknown[] } }).causalityGraph?.steps,
    ).toHaveLength(1);
    // The confirmation window reads the lineage row and the "still running" note from the **input** (zero new payload in the protocol).
    expect(payload.input).toMatchObject({
      run_id: "dwfrun-prev",
      predecessor: { name: "triage", status: "running", owned_by_this_session: false },
    });
    // Allow -> amend proceeds as usual.
    expect(amends).toHaveLength(1);
  });

  it("asks again for an own run the user stopped", async () => {
    const name = "amend-user-stopped";
    const { port } = stubRunPort({
      snapshot: {
        parentSessionId: sessionOf(name),
        status: "cancelled",
        runStatus: "stopped",
        stopReason: "user",
      },
    });
    const outcome = await run({ name, port });
    expect(outcome.permissionRequested).toHaveLength(1);
    expect(outcome.permissionRequested[0]?.input).toMatchObject({
      predecessor: { status: "stopped", stop_reason: "user", owned_by_this_session: true },
    });
  });

  it("Deny leaves the predecessor untouched", async () => {
    const name = "amend-deny";
    const { port, amends } = stubRunPort({
      snapshot: { parentSessionId: "sess_other", status: "completed", runStatus: "completed" },
    });
    const outcome = await run({
      name,
      port,
      broker: {
        async requestPermission() {
          return { decision: "deny", reason: "User declined" };
        },
      },
    });
    expect(outcome.result.success).toBe(false);
    expect(outcome.result.error?.type).toBe("permission_denied");
    expect(amends).toHaveLength(0);
  });

  it("overwrites a predecessor block the model tries to supply", async () => {
    // The model-facing JSON schema does not list predecessor (strict), so an input carrying it is rejected at schema validation -
    // forging "this session's run" cannot get confirmation-free.
    const name = "amend-forged";
    const { port, amends, getTaskCalls } = stubRunPort({ snapshot: { parentSessionId: "x" } });
    const outcome = await run({
      name,
      port,
      input: {
        run_id: "dwfrun-prev",
        script: cleanScript(name),
        predecessor: { status: "completed", owned_by_this_session: true },
      },
    });
    expect(outcome.result.success).toBe(false);
    expect(outcome.permissionRequested).toHaveLength(0);
    expect(getTaskCalls).toHaveLength(0);
    expect(amends).toHaveLength(0);
  });
});

describe("AmendWorkflow — refusals and failures", () => {
  it("an unknown run is refused at resolveInput: no window, no amend, the shared run_not_found key", async () => {
    const { port, amends } = stubRunPort();
    const outcome = await run({ name: "amend-unknown", port });

    expect(outcome.result.success).toBe(false);
    expect(outcome.permissionRequested).toHaveLength(0);
    expect(amends).toHaveLength(0);
    const message = String(outcome.result.error?.message ?? "");
    expect(message.startsWith(workflowRunNotFoundFailure("dwfrun-prev").message)).toBe(true);
    expect(message).toContain("Nothing was stopped or created");
    expect(message).toContain("run_id");
  });

  it.each(["run_not_found", "missing_boundaries", "teapot"] as const)(
    "maps the port's %s refusal to an actionable structured failure",
    async (reason) => {
      const name = `amend-refused-${reason}`;
      const { port } = stubRunPort({
        snapshot: { parentSessionId: sessionOf(name), status: "completed", runStatus: "completed" },
        amend: { ok: false, reason: reason as "run_not_found" },
      });
      const outcome = await run({ name, port });
      expect(outcome.result.success).toBe(false);
      const message = String(outcome.result.error?.message ?? "");
      if (reason === "run_not_found") {
        expect(message.startsWith("run_not_found:")).toBe(true);
      } else if (reason === "missing_boundaries") {
        expect(message.startsWith("workflow_amend_missing_boundaries:")).toBe(true);
        expect(message).toMatch(/fresh CreateWorkflow/u);
      } else {
        expect(message.startsWith("workflow_amend_refused:")).toBe(true);
        expect(message).toContain("teapot");
      }
      expect(message).toContain("dwfrun-prev");
      expect(message).toMatch(/nothing was stopped or created/iu);
    },
  );

  it("a script that does not compile never asks and never touches the predecessor", async () => {
    const name = "amend-broken";
    const { port, amends } = stubRunPort({ snapshot: { parentSessionId: "sess_other" } });
    const outcome = await run({ name, port, script: BROKEN_SCRIPT });

    expect(outcome.permissionRequested).toHaveLength(0);
    expect(amends).toHaveLength(0);
    const output = outcome.result.output as CreateWorkflowOutput;
    expect(output.ok).toBe(false);
    expect(output.diagnostics.length).toBeGreaterThan(0);
    expect(output.response).toContain("Run dwfrun-prev was not touched");
  });

  it("without a run port the script is only typechecked", async () => {
    const outcome = await run({ name: "amend-no-port" });
    // Port absent: resolveInput lets it through, permission asks as usual (there is no ownership fact), and the handler only reports that compilation passed.
    expect(outcome.permissionRequested).toHaveLength(1);
    const output = outcome.result.output as CreateWorkflowOutput;
    expect(output.ok).toBe(true);
    expect(output.backgroundTaskId).toBeUndefined();
    expect(output.response).toContain("NOT executed");
  });
});

// The three states of the concurrency bound (docs/dynamic-workflow/concurrency.md "Two bounds on a run"): omitted = inherit the predecessor's,
// `null` = lift, a number = set. The three states live only until resolveInput - the handler and the confirmation window afterwards face only "a number or none",
// and the handler itself re-parses the normalized input with .strict(), so an out-of-bounds shape is bound to blow up in these cases.
describe("AmendWorkflow — max_concurrency", () => {
  /** The number handed to the port after normalization; undefined when the key is absent.*/
  async function amendWith(
    name: string,
    options: { defaultConcurrency?: number; inherited?: number; requested?: number | null },
  ): Promise<{ amends: DynamicWorkflowRunAmendRequest[]; outcome: RunOutcome }> {
    const { port, amends } = stubRunPort({
      snapshot: {
        parentSessionId: sessionOf(name),
        status: "completed",
        runStatus: "completed",
        ...(options.inherited === undefined ? {} : { maxConcurrency: options.inherited }),
      },
      ...(options.defaultConcurrency === undefined
        ? {}
        : { defaultConcurrency: options.defaultConcurrency }),
    });
    const outcome = await run({
      name,
      port,
      input: {
        run_id: "dwfrun-prev",
        script: cleanScript(name),
        ...(options.requested === undefined ? {} : { max_concurrency: options.requested }),
      },
    });
    return { amends, outcome };
  }

  it("a number above the default goes through unclamped and is named in the result", async () => {
    const { amends, outcome } = await amendWith("amend-maxconc-raised", {
      defaultConcurrency: 8,
      requested: 32,
    });
    expect(amends[0]?.maxConcurrency).toBe(32);
    expect((outcome.result.output as CreateWorkflowOutput).response).toContain(
      "At most 32 subagents run at once.",
    );
  });

  it("a number equal to the default is named as the default", async () => {
    const { amends, outcome } = await amendWith("amend-maxconc-at-default", {
      defaultConcurrency: 8,
      requested: 8,
    });
    expect(amends[0]?.maxConcurrency).toBe(8);
    expect((outcome.result.output as CreateWorkflowOutput).response).toContain(
      "At most 8 subagents run at once (the default).",
    );
  });

  it("a number under the default goes through unchanged", async () => {
    const { amends, outcome } = await amendWith("amend-maxconc-set", {
      defaultConcurrency: 8,
      requested: 2,
    });
    expect(amends[0]?.maxConcurrency).toBe(2);
    const response = (outcome.result.output as CreateWorkflowOutput).response;
    expect(response).toContain("At most 2 subagents run at once.");
    expect(response).not.toContain("(the default)");
  });

  it("null removes the predecessor's limit: the key is gone, not zeroed", async () => {
    const { amends, outcome } = await amendWith("amend-maxconc-null", {
      defaultConcurrency: 8,
      inherited: 2,
      requested: null,
    });
    expect(amends).toHaveLength(1);
    expect("maxConcurrency" in amends[0]!).toBe(false);
    expect((outcome.result.output as CreateWorkflowOutput).response).not.toContain("At most");
  });

  it("omitting the field inherits the predecessor's limit", async () => {
    const { amends, outcome } = await amendWith("amend-maxconc-inherit", {
      defaultConcurrency: 8,
      inherited: 2,
    });
    expect(amends[0]?.maxConcurrency).toBe(2);
    expect((outcome.result.output as CreateWorkflowOutput).response).toContain(
      "At most 2 subagents run at once.",
    );
  });

  it("omitting the field inherits a raised predecessor's limit as is", async () => {
    // The snapshot carries maxConcurrency only when it differs from the default: a predecessor that was raised passes its number down as-is and is no longer clamped.
    const { amends } = await amendWith("amend-maxconc-inherit-raised", {
      defaultConcurrency: 8,
      inherited: 40,
    });
    expect(amends[0]?.maxConcurrency).toBe(40);
  });

  it("omitting it stays absent when the predecessor ran at the default", async () => {
    // The snapshot carries maxConcurrency only when it differs from the default, so "the predecessor never set it" is simply the field being absent here.
    const { amends } = await amendWith("amend-maxconc-none", { defaultConcurrency: 8 });
    expect(amends).toHaveLength(1);
    expect("maxConcurrency" in amends[0]!).toBe(false);
  });

  it("shows the inherited limit in the confirmation window of another session's run", async () => {
    // The confirmation window reads the normalized input: an inherited bound must be there, otherwise the user approves a different run.
    const { port } = stubRunPort({
      snapshot: { parentSessionId: "sess_someone-else", status: "running", maxConcurrency: 2 },
      defaultConcurrency: 8,
    });
    const outcome = await run({
      name: "amend-maxconc-window",
      port,
      input: { run_id: "dwfrun-prev", script: cleanScript("amend-maxconc-window") },
    });
    expect(outcome.permissionRequested).toHaveLength(1);
    expect(outcome.permissionRequested[0]!.input).toMatchObject({ max_concurrency: 2 });
  });

  it("strips null and passes a number through when the session has no run port", async () => {
    // Port absent: there is neither a predecessor nor a default concurrency, the three states collapse into "a number or none", and the normalized input must still
    // pass the handler's .strict() re-parse.
    const removed = await run({
      name: "amend-maxconc-no-port-null",
      input: {
        run_id: "dwfrun-prev",
        script: cleanScript("amend-maxconc-no-port-null"),
        max_concurrency: null,
      },
    });
    expect(removed.result.success).toBe(true);
    expect(removed.permissionRequested[0]!.input).not.toHaveProperty("max_concurrency");

    const kept = await run({
      name: "amend-maxconc-no-port-number",
      input: {
        run_id: "dwfrun-prev",
        script: cleanScript("amend-maxconc-no-port-number"),
        max_concurrency: 4,
      },
    });
    expect(kept.permissionRequested[0]!.input).toMatchObject({ max_concurrency: 4 });
  });
});

// The three states of the subagent model (docs/dynamic-workflow/launch.md): omitted = inherit the predecessor's, `null` = back to the session model,
// a string = set. One-to-one isomorphic with the concurrency bound, and the only difference is that **the inherited one must also be re-resolved** - the predecessor may
// have been started several days ago, and the model it chose may since have been deleted or disabled.
describe("AmendWorkflow — subagent_model", () => {
  function entry(
    providerId: string,
    modelId: string,
    extra: Partial<ModelCatalogEntry> = {},
  ): ModelCatalogEntry {
    return { providerId, modelId, reasoningLevels: [], current: false, ...extra };
  }

  const CATALOG: ModelCatalogPort = {
    listModels: () => [entry("bigmodel", "GLM-4.6", { current: true }), entry("openai", "gpt-5")],
  };

  /** Only one model is left in the catalog: the one the predecessor chose is gone.*/
  const SHRUNK_CATALOG: ModelCatalogPort = {
    listModels: () => [entry("openai", "gpt-5", { current: true })],
  };

  async function amendWith(
    name: string,
    options: {
      catalog?: ModelCatalogPort;
      inherited?: string;
      requested?: string | null;
    },
  ): Promise<{ amends: DynamicWorkflowRunAmendRequest[]; outcome: RunOutcome }> {
    const { port, amends } = stubRunPort({
      snapshot: {
        parentSessionId: sessionOf(name),
        status: "completed",
        runStatus: "completed",
        ...(options.inherited === undefined ? {} : { subagentModel: options.inherited }),
      },
    });
    const outcome = await run({
      name,
      port,
      ...(options.catalog === undefined ? {} : { modelCatalogPort: options.catalog }),
      input: {
        run_id: "dwfrun-prev",
        script: cleanScript(name),
        ...(options.requested === undefined ? {} : { subagent_model: options.requested }),
      },
    });
    return { amends, outcome };
  }

  it("a model id is resolved to its canonical form and named in the result", async () => {
    const { amends, outcome } = await amendWith("amend-model-set", {
      catalog: CATALOG,
      // Full name: `gpt-5` is not under the session's provider (bigmodel), and a bare name would be blocked back by the provider boundary.
      requested: "openai/gpt-5",
    });
    // Switch to a provider the predecessor never used: this session's run must also open the window (the next group of cases), and the stub broker defaults to Allow.
    expect(outcome.permissionRequested).toHaveLength(1);
    expect(amends[0]?.subagentModel).toEqual({ providerId: "openai", modelId: "gpt-5" });
    expect((outcome.result.output as CreateWorkflowOutput).response).toContain(
      "Subagents run on openai/gpt-5 (the main agent stays on the session model).",
    );
  });

  it("null puts the subagents back on the session model: the key is gone, not blanked", async () => {
    const { amends, outcome } = await amendWith("amend-model-null", {
      catalog: CATALOG,
      inherited: "bigmodel/GLM-4.6",
      requested: null,
    });
    expect(amends).toHaveLength(1);
    expect("subagentModel" in amends[0]!).toBe(false);
    expect((outcome.result.output as CreateWorkflowOutput).response).not.toContain(
      "Subagents run on",
    );
  });

  it("omitting the field inherits the predecessor's model", async () => {
    const { amends, outcome } = await amendWith("amend-model-inherit", {
      catalog: CATALOG,
      inherited: "bigmodel/GLM-4.6",
    });
    expect(amends[0]?.subagentModel).toEqual({ providerId: "bigmodel", modelId: "GLM-4.6" });
    expect((outcome.result.output as CreateWorkflowOutput).response).toContain(
      "Subagents run on bigmodel/GLM-4.6",
    );
  });

  it("omitting it stays absent when the predecessor ran on the session model", async () => {
    const { amends } = await amendWith("amend-model-none", { catalog: CATALOG });
    expect(amends).toHaveLength(1);
    expect("subagentModel" in amends[0]!).toBe(false);
  });

  /**
   * The inherited one must also be re-resolved: if it is not re-resolved, the failure would happen only when the subagent first speaks, and then it would look like a
   * runtime fault rather than a choice that can be changed on the spot.
   */
  it("fails now, not at the first ask, when the inherited model has vanished from the catalog", async () => {
    const { amends, outcome } = await amendWith("amend-model-vanished", {
      catalog: SHRUNK_CATALOG,
      inherited: "bigmodel/GLM-4.6",
    });
    expect(outcome.result.success).toBe(false);
    expect(amends).toHaveLength(0);
    expect(outcome.permissionRequested).toHaveLength(0);
    const message = String(outcome.result.error?.message ?? "");
    // The wording must make clear that it is **inherited**: this call did not mention a model name at all.
    expect(message).toContain("inherited the predecessor run's subagent model");
    expect(message).toContain("bigmodel/GLM-4.6");
    expect(message).toContain("subagent_model: null");
    expect(message).toContain("Nothing was stopped or created.");
  });

  it("an unresolvable id stops the call before anything is stopped or created", async () => {
    const { amends, outcome } = await amendWith("amend-model-miss", {
      catalog: CATALOG,
      requested: "gemini-3",
    });
    expect(outcome.result.success).toBe(false);
    expect(amends).toHaveLength(0);
    expect(outcome.permissionRequested).toHaveLength(0);
    expect(String(outcome.result.error?.message ?? "")).toContain("No configured model matches");
  });

  it("shows the inherited model in the confirmation window of another session's run", async () => {
    // The confirmation window reads the normalized input: an inherited model must be there, otherwise the user approves a different run.
    const { port } = stubRunPort({
      snapshot: {
        parentSessionId: "sess_someone-else",
        status: "running",
        subagentModel: "bigmodel/GLM-4.6",
      },
    });
    const outcome = await run({
      name: "amend-model-window",
      port,
      modelCatalogPort: CATALOG,
      input: { run_id: "dwfrun-prev", script: cleanScript("amend-model-window") },
    });
    expect(outcome.permissionRequested).toHaveLength(1);
    expect(outcome.permissionRequested[0]!.input).toMatchObject({
      subagent_model: "bigmodel/GLM-4.6",
    });
  });

  it("refuses a model id on a host with no catalog, and still strips null", async () => {
    const refused = await amendWith("amend-model-no-catalog", { requested: "gpt-5" });
    expect(refused.outcome.result.success).toBe(false);
    expect(String(refused.outcome.result.error?.message ?? "")).toContain(
      "This host cannot choose a subagent model",
    );

    const removed = await amendWith("amend-model-no-catalog-null", { requested: null });
    expect(removed.outcome.result.success).toBe(true);
    expect("subagentModel" in removed.amends[0]!).toBe(false);
  });

  it("strips the field and passes a resolved id through when the session has no run port", async () => {
    // Port absent: there is no predecessor to inherit from, `null` and omitted both collapse to absent, while a given string must still be resolved once -
    // the normalized input must still pass the handler's .strict() re-parse.
    const resolved = await run({
      name: "amend-model-no-port",
      modelCatalogPort: CATALOG,
      input: {
        run_id: "dwfrun-prev",
        script: cleanScript("amend-model-no-port"),
        // Full name: `gpt-5` is not under the session's provider (bigmodel), and a bare name would be blocked back by the provider boundary.
        subagent_model: "openai/gpt-5",
      },
    });
    expect(resolved.result.success).toBe(true);
    expect(resolved.permissionRequested[0]!.input).toMatchObject({
      subagent_model: "openai/gpt-5",
    });

    const removed = await run({
      name: "amend-model-no-port-null",
      modelCatalogPort: CATALOG,
      input: {
        run_id: "dwfrun-prev",
        script: cleanScript("amend-model-no-port-null"),
        subagent_model: null,
      },
    });
    expect(removed.result.success).toBe(true);
    expect(removed.permissionRequested[0]!.input).not.toHaveProperty("subagent_model");
  });
});

// This session's run is confirmation-free, but switching provider is not within confirmation-free (docs/dynamic-workflow/launch.md "Amending
// this session's runs"): resolveInput computes `predecessor.introduces_providers` from the session model, the model the predecessor used and the model about to be used,
// and the permission service asks as usual when it sees that present. A full model name only proves the spelling is explicit,
// not that the user named it - the cross-provider step must leave the user's Allow / Deny.
describe("AmendWorkflow — a new provider on this session's run", () => {
  function entry(providerId: string, modelId: string, current = false): ModelCatalogEntry {
    return { providerId, modelId, reasoningLevels: [], current };
  }

  const CATALOG: ModelCatalogPort = {
    listModels: () => [
      entry("bigmodel", "GLM-4.6", true),
      entry("bigmodel", "GLM-4.5"),
      entry("openai", "gpt-5"),
      entry("acme", "atlas"),
    ],
  };

  function personaScript(actor: string, model: string): string {
    return [
      "interface R { done: boolean }",
      `const r = await agent("${actor}", { model: "${model}" }).ask<R>("do");`,
      "return r.done;",
    ].join("\n");
  }

  async function amendOwn(
    name: string,
    options: {
      requested?: string | null;
      script?: string;
      inherited?: string;
      inheritedBindings?: Record<string, string>;
      broker?: PermissionBrokerPort;
      forged?: Record<string, unknown>;
    },
  ) {
    const { port, amends } = stubRunPort({
      snapshot: {
        parentSessionId: sessionOf(name),
        status: "completed",
        runStatus: "completed",
        ...(options.inherited === undefined ? {} : { subagentModel: options.inherited }),
        ...(options.inheritedBindings === undefined
          ? {}
          : { modelBindings: options.inheritedBindings }),
      },
    });
    const outcome = await run({
      name,
      port,
      modelCatalogPort: CATALOG,
      ...(options.broker === undefined ? {} : { broker: options.broker }),
      input: {
        run_id: "dwfrun-prev",
        script: options.script ?? cleanScript(name),
        ...(options.requested === undefined ? {} : { subagent_model: options.requested }),
        ...(options.forged === undefined ? {} : { predecessor: options.forged }),
      },
    });
    return { amends, outcome };
  }

  it("asks when the amendment moves the subagents to a provider the run never used", async () => {
    const { amends, outcome } = await amendOwn("amend-provider-new", {
      requested: "openai/gpt-5",
    });
    expect(outcome.permissionRequested).toHaveLength(1);
    expect(outcome.permissionRequested[0]!.input).toMatchObject({
      predecessor: { owned_by_this_session: true, introduces_providers: ["openai"] },
    });
    // The stub broker defaults to Allow: after approval the amendment proceeds as usual.
    expect(amends).toHaveLength(1);
  });

  it("Deny leaves the predecessor untouched", async () => {
    const { amends, outcome } = await amendOwn("amend-provider-deny", {
      requested: "openai/gpt-5",
      broker: { requestPermission: async () => ({ decision: "deny" as const }) },
    });
    expect(outcome.permissionRequested).toHaveLength(1);
    expect(outcome.result.success).toBe(false);
    expect(amends).toHaveLength(0);
  });

  it("asks when a model the new script names brings in a new provider", async () => {
    const { amends, outcome } = await amendOwn("amend-provider-binding", {
      script: personaScript("amend-provider-binding", "openai/gpt-5"),
    });
    expect(outcome.permissionRequested).toHaveLength(1);
    expect(outcome.permissionRequested[0]!.input).toMatchObject({
      model_bindings: { "openai/gpt-5": "openai/gpt-5" },
      predecessor: { introduces_providers: ["openai"] },
    });
    expect(amends).toHaveLength(1);
  });

  it("stays window-free for another model under the session's provider", async () => {
    const { amends, outcome } = await amendOwn("amend-provider-same", {
      requested: "bigmodel/GLM-4.5",
    });
    expect(outcome.permissionRequested).toHaveLength(0);
    expect(amends[0]?.subagentModel).toEqual({ providerId: "bigmodel", modelId: "GLM-4.5" });
  });

  it("stays window-free when the provider is one the run already used", async () => {
    // The predecessor's subagent already runs on openai (the user approved it in that CreateWorkflow confirmation window): inheriting it,
    // or changing to another name under it, is not a new choice.
    const inheritedModel = await amendOwn("amend-provider-inherited", {
      inherited: "openai/gpt-5",
    });
    expect(inheritedModel.outcome.permissionRequested).toHaveLength(0);
    expect(inheritedModel.amends[0]?.subagentModel).toEqual({
      providerId: "openai",
      modelId: "gpt-5",
    });

    const inheritedBinding = await amendOwn("amend-provider-inherited-binding", {
      script: personaScript("amend-provider-inherited-binding", "gpt-5"),
      inheritedBindings: { "gpt-5": "openai/gpt-5" },
    });
    expect(inheritedBinding.outcome.permissionRequested).toHaveLength(0);
    expect(inheritedBinding.amends).toHaveLength(1);
  });

  it("names only the providers that are new, once each", async () => {
    const { outcome } = await amendOwn("amend-provider-two", {
      requested: "acme/atlas",
      script: personaScript("amend-provider-two", "openai/gpt-5"),
      inherited: "bigmodel/GLM-4.5",
    });
    expect(outcome.permissionRequested).toHaveLength(1);
    const predecessor = (outcome.permissionRequested[0]!.input as Record<string, unknown>)
      .predecessor as Record<string, unknown>;
    expect(predecessor.introduces_providers).toEqual(["acme", "openai"]);
  });

  it("the model cannot suppress the fact by supplying its own predecessor block", async () => {
    // The model-facing JSON schema does not list predecessor (strict): an input carrying it is rejected at schema validation,
    // and omitting the key or passing an empty list is the same - nothing was stopped, built or had a window opened.
    for (const forged of [
      { status: "completed", owned_by_this_session: true },
      { status: "completed", owned_by_this_session: true, introduces_providers: [] },
    ]) {
      const { amends, outcome } = await amendOwn("amend-provider-forged", {
        requested: "openai/gpt-5",
        forged,
      });
      expect(outcome.result.success).toBe(false);
      expect(outcome.permissionRequested).toHaveLength(0);
      expect(amends).toHaveLength(0);
    }
  });

  it("carries no such key when nothing new is introduced", async () => {
    const { outcome } = await amendOwn("amend-provider-none", {});
    expect(outcome.permissionRequested).toHaveLength(0);
    expect(outcome.result.success).toBe(true);
  });
});

// Omitting `script` = inherit the predecessor's script (docs/dynamic-workflow/launch.md "Keeping the predecessor's
// script"): the same rule and the same lifecycle as the two settings - resolveInput reads the predecessor's archived script, backfills it into the input and
// stamps `predecessor.script_inherited`, and from then on the hook, the confirmation window, prepareApproval and the handler all face
// "one script", and the port also always receives one script.
describe("AmendWorkflow — omitted script", () => {
  const STORED = fixture("strand-fanout-two-phases-join.ts");

  it("keeps the predecessor's script byte for byte and changes only the settings", async () => {
    const name = "amend-keep-script";
    const { port, amends, getScriptCalls } = stubRunPort({
      snapshot: { parentSessionId: sessionOf(name), status: "completed", runStatus: "completed" },
      defaultConcurrency: 8,
      storedScript: STORED,
    });
    const outcome = await run({
      name,
      port,
      input: { run_id: "dwfrun-prev", max_concurrency: 2 },
    });

    expect(outcome.result.success).toBe(true);
    expect(outcome.permissionRequested).toHaveLength(0);
    expect(getScriptCalls).toEqual(["dwfrun-prev"]);
    expect(amends).toHaveLength(1);
    expect(amends[0]!.scriptText).toBe(STORED);
    expect(amends[0]!.maxConcurrency).toBe(2);
    // The phase table is taken from the backfilled script: the sidebar track still draws the script that is about to run.
    expect(amends[0]!.phaseNames).toEqual(["A", "B", "C"]);
    expect(amends[0]!.phaseAlongside).toEqual([[], [0], []]);
    const output = outcome.result.output as CreateWorkflowOutput;
    expect(output.status).toBe("backgrounded");
    expect(output.response).toContain(
      "The script of run dwfrun-prev started unchanged in the background as run dwfrun-amended.",
    );
    expect(output.response).not.toContain("revised script");
    expect(output.response).toContain("At most 2 subagents run at once.");
  });

  it("with nothing but run_id, re-runs the script under the predecessor's settings", async () => {
    const name = "amend-keep-everything";
    const catalog: ModelCatalogPort = {
      listModels: () => [
        { providerId: "openai", modelId: "gpt-5", reasoningLevels: [], current: true },
      ],
    };
    const { port, amends } = stubRunPort({
      snapshot: {
        parentSessionId: sessionOf(name),
        status: "failed",
        runStatus: "errored",
        maxConcurrency: 3,
        subagentModel: "openai/gpt-5",
      },
      defaultConcurrency: 8,
      storedScript: STORED,
    });
    const outcome = await run({
      name,
      port,
      modelCatalogPort: catalog,
      input: { run_id: "dwfrun-prev" },
    });

    expect(outcome.result.success).toBe(true);
    expect(amends).toHaveLength(1);
    expect(amends[0]).toMatchObject({
      scriptText: STORED,
      maxConcurrency: 3,
      subagentModel: { providerId: "openai", modelId: "gpt-5" },
    });
  });

  it("asks for another session's run with the predecessor's script, its graph and the inherited flag", async () => {
    const stored = cleanScript("amend-keep-foreign");
    const { port, amends } = stubRunPort({
      snapshot: { parentSessionId: "sess_someone-else", status: "running", name: "triage" },
      storedScript: stored,
    });
    const outcome = await run({
      name: "amend-keep-foreign",
      port,
      input: { run_id: "dwfrun-prev" },
    });

    expect(outcome.permissionRequested).toHaveLength(1);
    const payload = outcome.permissionRequested[0]!;
    // The confirmation window and the hook read the normalized input: the script is the one about to run, and the flag makes the window say "script unchanged".
    expect(payload.input).toMatchObject({
      run_id: "dwfrun-prev",
      script: stored,
      predecessor: {
        name: "triage",
        status: "running",
        owned_by_this_session: false,
        script_inherited: true,
      },
    });
    expect(payload.display?.kind).toBe("create_workflow");
    expect(
      (payload.display as { causalityGraph?: { steps: unknown[] } }).causalityGraph?.steps,
    ).toHaveLength(1);
    expect(amends).toHaveLength(1);
    expect(amends[0]!.scriptText).toBe(stored);
  });

  it("a passed script never reads the stored one and carries no inherited flag", async () => {
    const script = cleanScript("amend-pass-script");
    const { port, amends, getScriptCalls } = stubRunPort({
      snapshot: { parentSessionId: "sess_someone-else", status: "completed" },
      storedScript: "return 'stale';",
    });
    const outcome = await run({ name: "amend-pass-script", port, script });

    expect(getScriptCalls).toHaveLength(0);
    const predecessor = (outcome.permissionRequested[0]!.input as Record<string, unknown>)
      .predecessor as Record<string, unknown>;
    expect(predecessor).not.toHaveProperty("script_inherited");
    expect(amends[0]!.scriptText).toBe(script);
    expect((outcome.result.output as CreateWorkflowOutput).response).toContain(
      "The revised script started in the background as run dwfrun-amended.",
    );
  });

  it("an unknown run is refused as run_not_found before the script is read", async () => {
    const { port, amends, getScriptCalls } = stubRunPort({ storedScript: STORED });
    const outcome = await run({
      name: "amend-keep-unknown",
      port,
      input: { run_id: "dwfrun-prev" },
    });

    expect(outcome.result.success).toBe(false);
    expect(String(outcome.result.error?.message ?? "").startsWith("run_not_found:")).toBe(true);
    expect(getScriptCalls).toHaveLength(0);
    expect(amends).toHaveLength(0);
  });

  it.each([
    [
      "a predecessor whose record has no script",
      "no-record",
      { storedScript: null },
      "has no stored script",
    ],
    ["a host whose port cannot read scripts", "no-method", {}, "cannot read"],
  ] as const)(
    "%s is refused before any window, pointing at the whole script",
    async (_label, key, options, detail) => {
      const name = `amend-keep-unavailable-${key}`;
      const { port, amends } = stubRunPort({
        snapshot: { parentSessionId: sessionOf(name), status: "completed", runStatus: "completed" },
        ...options,
      });
      const outcome = await run({
        name,
        port,
        input: { run_id: "dwfrun-prev", max_concurrency: 2 },
      });

      expect(outcome.result.success).toBe(false);
      expect(outcome.permissionRequested).toHaveLength(0);
      expect(amends).toHaveLength(0);
      const message = String(outcome.result.error?.message ?? "");
      expect(message.startsWith("workflow_amend_script_unavailable:")).toBe(true);
      expect(message).toContain("dwfrun-prev");
      expect(message).toContain(detail);
      expect(message).toContain("pass the whole script");
      expect(message).toContain("Nothing was stopped or created.");
    },
  );

  it("a session without a run port is refused the same way: there is nothing to typecheck", async () => {
    const outcome = await run({ name: "amend-keep-no-port", input: { run_id: "dwfrun-prev" } });

    expect(outcome.result.success).toBe(false);
    expect(outcome.permissionRequested).toHaveLength(0);
    const message = String(outcome.result.error?.message ?? "");
    expect(message.startsWith("workflow_amend_script_unavailable:")).toBe(true);
    expect(message).toContain("pass the whole script");
  });

  /**
   * The inherited script does not compile (the facade changed after the predecessor): the model did not write these lines in this call, and without a clear statement it would read the diagnostic as
   * having passed the arguments wrong - the same reason as "the inherited model is no longer available".
   */
  it("an inherited script that no longer compiles says it was inherited, and touches nothing", async () => {
    const name = "amend-keep-broken";
    const { port, amends } = stubRunPort({
      snapshot: { parentSessionId: sessionOf(name), status: "running" },
      storedScript: BROKEN_SCRIPT,
    });
    const outcome = await run({ name, port, input: { run_id: "dwfrun-prev", max_concurrency: 2 } });

    expect(outcome.permissionRequested).toHaveLength(0);
    expect(amends).toHaveLength(0);
    const output = outcome.result.output as CreateWorkflowOutput;
    expect(output.ok).toBe(false);
    expect(output.diagnostics.length).toBeGreaterThan(0);
    const [lead] = output.response.split("\n");
    expect(lead).toContain("run dwfrun-prev's script");
    expect(lead).toContain("inherited because you omitted both `script` and `path`");
    expect(output.response).toMatch(/L\d+:C\d+ /u);
    // An inherited script, like any script not from a file, lands as a draft (docs/dynamic-workflow/launch.md "Script files"),
    // so the next step is to edit that file, rather than inline the whole script and copy it out again.
    expect(output.response).toContain("Edit that file in place and resubmit with `path:");
    expect(output.response).toContain("Run dwfrun-prev was not touched");
  });
});

// Changing only the concurrency while the run is still alive = adjusting concurrency in place, not an amendment (docs/dynamic-workflow/launch.md "Changing only
// the parallelism of a live run"): the same run id, no successor minted, no supersede, no script read, no compile,
// and no window popped. The route is decided in resolveInput, and the handler calls `port.retuneConcurrency`.
describe("AmendWorkflow — 只改并发即就地生效", () => {
  const STORED = fixture("strand-fanout-two-phases-join.ts");

  /** A predecessor that is still running, belongs to this session, and whose port has retuneConcurrency.*/
  function liveRetunablePort(
    name: string,
    options: {
      defaultConcurrency?: number;
      inherited?: number;
      owner?: string;
      retune?: StubPortOptions["retune"];
      runStatus?: DynamicWorkflowRunSnapshot["runStatus"];
      storedScript?: string | null;
    } = {},
  ): ReturnType<typeof stubRunPort> {
    return stubRunPort({
      snapshot: {
        parentSessionId: options.owner ?? sessionOf(name),
        status: "running",
        ...(options.runStatus === undefined ? {} : { runStatus: options.runStatus }),
        ...(options.inherited === undefined ? {} : { maxConcurrency: options.inherited }),
      },
      defaultConcurrency: options.defaultConcurrency ?? 8,
      retune: options.retune ?? { ok: true, maxConcurrency: 2, previous: 8, defaultConcurrency: 8 },
      ...(options.storedScript === undefined ? {} : { storedScript: options.storedScript }),
    });
  }

  it("retunes in place: one run named, no successor, no compile, no script read, no window", async () => {
    const name = "retune-ok";
    const { port, amends, retunes, getScriptCalls } = liveRetunablePort(name, {
      retune: { ok: true, maxConcurrency: 2, previous: 8, defaultConcurrency: 8 },
    });
    const outcome = await run({ name, port, input: { run_id: "dwfrun-prev", max_concurrency: 2 } });

    expect(outcome.result.success).toBe(true);
    expect(outcome.permissionRequested).toHaveLength(0);
    expect(outcome.brokerRequests).toHaveLength(0);
    // This path reads no script, compiles nothing, and starts no successor.
    expect(getScriptCalls).toHaveLength(0);
    expect(amends).toHaveLength(0);
    expect(retunes).toEqual([{ runId: "dwfrun-prev", maxConcurrency: 2 }]);

    const output = outcome.result.output as CreateWorkflowOutput;
    expect(output.ok).toBe(true);
    expect(output.diagnostics).toEqual([]);
    expect(output.status).toBeUndefined();
    expect(output.backgroundTaskId).toBeUndefined();
    expect(output.causalityGraph).toBeUndefined();
    // "Takes effect in place" is an explicit block, so consumers do not guess by shape; the tool card uses it not to draw "compiled".
    expect(output.retuned).toEqual({
      runId: "dwfrun-prev",
      maxConcurrency: 2,
      previous: 8,
      defaultConcurrency: 8,
    });
    // No display payload: this path compiled not one line of script, while the `ok` of `create_workflow` reads as "compiled" on the card.
    expect(outcome.result.display).toBeUndefined();
    expect(output.response).toContain("Applied to the running run dwfrun-prev");
    expect(output.response).toContain("at most 2 subagents run at once");
    expect(output.response).toContain("no new run was started");
    // It names only one run: the model uses it to tell which path this call took.
    expect(output.response).not.toContain("superseded");
  });

  it("null travels to the port as null and the applied default is named as the default", async () => {
    const name = "retune-null";
    const { port, retunes } = liveRetunablePort(name, {
      inherited: 2,
      retune: { ok: true, maxConcurrency: 8, previous: 2, defaultConcurrency: 8 },
    });
    const outcome = await run({
      name,
      port,
      input: { run_id: "dwfrun-prev", max_concurrency: null },
    });

    // The port receives the `null` of the three states itself: only the port knows the default concurrency number, and the tool does not guess a second time.
    expect(retunes).toEqual([{ runId: "dwfrun-prev", maxConcurrency: null }]);
    const response = (outcome.result.output as CreateWorkflowOutput).response;
    expect(response).toContain("Applied to the running run dwfrun-prev");
    expect(response).toContain("at most 8 subagents run at once (the default)");
  });

  it("a number above the default reaches the port as is and is applied as is", async () => {
    const name = "retune-raised";
    const { port, retunes } = liveRetunablePort(name, {
      defaultConcurrency: 16,
      inherited: 2,
      retune: { ok: true, maxConcurrency: 32, previous: 2, defaultConcurrency: 16 },
    });
    const outcome = await run({
      name,
      port,
      input: { run_id: "dwfrun-prev", max_concurrency: 32 },
    });

    // The default concurrency is not a cap: the tool does not clamp, the port does not clamp, and what the model reads is the 32 it asked for.
    expect(retunes[0]?.maxConcurrency).toBe(32);
    const response = (outcome.result.output as CreateWorkflowOutput).response;
    expect(response).toContain("at most 32 subagents run at once");
    expect(response).not.toContain("(the default)");
  });

  it("the same bound is refused `unchanged` before any hook, naming the bound in force", async () => {
    const name = "retune-unchanged";
    const { port, retunes, amends, getScriptCalls } = liveRetunablePort(name, { inherited: 2 });
    const outcome = await run({ name, port, input: { run_id: "dwfrun-prev", max_concurrency: 2 } });

    expect(outcome.result.success).toBe(false);
    expect(outcome.permissionRequested).toHaveLength(0);
    // Earlier than the hook and the confirmation window: the port was never touched once.
    expect(retunes).toHaveLength(0);
    expect(amends).toHaveLength(0);
    expect(getScriptCalls).toHaveLength(0);
    const message = String(outcome.result.error?.message ?? "");
    expect(message.startsWith("workflow_retune_unchanged:")).toBe(true);
    expect(message).toContain("dwfrun-prev");
    expect(message).toContain("2");
    expect(message).toMatch(/nothing was stopped/iu);
  });

  it("null against a run already at the default is `unchanged` too", async () => {
    const name = "retune-unchanged-default";
    const { port, retunes } = liveRetunablePort(name);
    const outcome = await run({
      name,
      port,
      input: { run_id: "dwfrun-prev", max_concurrency: null },
    });

    expect(outcome.result.success).toBe(false);
    expect(retunes).toHaveLength(0);
    const message = String(outcome.result.error?.message ?? "");
    expect(message.startsWith("workflow_retune_unchanged:")).toBe(true);
    expect(message).toContain(
      "already runs at the default parallelism (at most 8 subagents at once)",
    );
  });

  it("the port's own `unchanged` (the value moved under us) is the same refusal", async () => {
    const name = "retune-unchanged-race";
    const { port, amends } = liveRetunablePort(name, {
      inherited: 4,
      retune: { ok: false, reason: "unchanged", current: 2 },
    });
    const outcome = await run({ name, port, input: { run_id: "dwfrun-prev", max_concurrency: 2 } });

    expect(outcome.result.success).toBe(false);
    expect(amends).toHaveLength(0);
    const message = String(outcome.result.error?.message ?? "");
    expect(message.startsWith("workflow_retune_unchanged:")).toBe(true);
    expect(message).toContain("2");
  });

  it.each([
    ["a revised script", { script: cleanScript("retune-with-script") }],
    ["a script file", { path: "nope.ts" }],
    ["a subagent model", { subagent_model: null }],
    ["a name", { name: "second pass" }],
  ] as const)("%s sends the call down the amendment path", async (_label, extra) => {
    const name = `retune-not-only-${Object.keys(extra)[0]}`;
    const { port, retunes, amends } = liveRetunablePort(name, { storedScript: STORED });
    const outcome = await run({
      name,
      port,
      input: { run_id: "dwfrun-prev", max_concurrency: 2, ...extra },
    });

    expect(retunes).toHaveLength(0);
    if ("path" in extra) {
      // A file that cannot be read is the amendment's own failure - proving that this call really took the amendment path.
      expect(outcome.result.success).toBe(false);
      expect(String(outcome.result.error?.message ?? "")).toContain(
        "workflow_script_file_unreadable:",
      );
      return;
    }
    expect(amends).toHaveLength(1);
    expect((outcome.result.output as CreateWorkflowOutput).status).toBe("backgrounded");
  });

  it("a run that already settled takes the amendment, unchanged", async () => {
    const name = "retune-settled";
    const { port, retunes, amends, getScriptCalls } = liveRetunablePort(name, {
      runStatus: "errored",
      storedScript: STORED,
    });
    const outcome = await run({ name, port, input: { run_id: "dwfrun-prev", max_concurrency: 2 } });

    expect(retunes).toHaveLength(0);
    expect(getScriptCalls).toEqual(["dwfrun-prev"]);
    expect(amends).toHaveLength(1);
    expect(amends[0]?.maxConcurrency).toBe(2);
    expect((outcome.result.output as CreateWorkflowOutput).status).toBe("backgrounded");
  });

  it("a port with no retuneConcurrency keeps today's amendment, window and all", async () => {
    const { port, amends, getScriptCalls } = stubRunPort({
      snapshot: { parentSessionId: "sess_someone-else", status: "running", name: "triage" },
      defaultConcurrency: 8,
      storedScript: STORED,
    });
    const outcome = await run({
      name: "retune-old-host",
      port,
      input: { run_id: "dwfrun-prev", max_concurrency: 2 },
    });

    expect(getScriptCalls).toEqual(["dwfrun-prev"]);
    expect(outcome.permissionRequested).toHaveLength(1);
    expect(amends).toHaveLength(1);
    expect((outcome.result.output as CreateWorkflowOutput).status).toBe("backgrounded");
  });

  // "No window" holds for any ownership: the window exists to put the script in front of a person, and this path runs no script at all.
  /**
   * The rejection must go through **the same exit** as this tool's existing ones (run_not_found / missing_boundaries / script_unchanged):
   * `success: false` + an `error` carrying a code, with no output. This path carries no display payload, so the read side (the tool card)
   * can only tell "adjusted successfully" from "rejected" by "whether it is an error" - the inputs of the two outcomes look exactly the same.
   */
  /**
   * The reply text is the **only** fact that gets through v4 (this path has no display payload, and the protocol's toolOutput carries only text),
   * and the tool card draws it as the whole line. So both bounds are pinned word for word: changing the wording is changing the UI.
   */
  it.each([
    [
      "a bound below the default",
      { ok: true, maxConcurrency: 2, previous: 8, defaultConcurrency: 8 } as const,
      "Applied to the running run dwfrun-prev; at most 2 subagents run at once. Run dwfrun-prev keeps running under it: nothing was stopped and no new run was started.",
    ],
    [
      "a bound of one",
      { ok: true, maxConcurrency: 1, previous: 8, defaultConcurrency: 8 } as const,
      "Applied to the running run dwfrun-prev; at most 1 subagent runs at once. Run dwfrun-prev keeps running under it: nothing was stopped and no new run was started.",
    ],
    [
      "the default",
      { ok: true, maxConcurrency: 8, previous: 2, defaultConcurrency: 8 } as const,
      "Applied to the running run dwfrun-prev; at most 8 subagents run at once (the default). Run dwfrun-prev keeps running under it: nothing was stopped and no new run was started.",
    ],
    [
      "a bound above the default",
      { ok: true, maxConcurrency: 40, previous: 8, defaultConcurrency: 8 } as const,
      "Applied to the running run dwfrun-prev; at most 40 subagents run at once. Run dwfrun-prev keeps running under it: nothing was stopped and no new run was started.",
    ],
  ] as const)("reads back verbatim for %s", async (label, retune, expected) => {
    const name = `retune-text-${label.replace(/\s+/gu, "-")}`;
    const { port } = liveRetunablePort(name, { inherited: 4, retune });
    const outcome = await run({ name, port, input: { run_id: "dwfrun-prev", max_concurrency: 2 } });

    expect((outcome.result.output as CreateWorkflowOutput).response).toBe(expected);
  });

  it("a refusal comes back as a tool error with no output, like every other one", async () => {
    const name = "retune-refusal-shape";
    const { port } = liveRetunablePort(name, { inherited: 2 });
    const outcome = await run({ name, port, input: { run_id: "dwfrun-prev", max_concurrency: 2 } });

    expect(outcome.result.success).toBe(false);
    expect(outcome.result.output).toBeNull();
    expect(outcome.result.error?.type).toBe(CoreErrorType.ToolExecutionFailed);
    // The code is a stable discriminating key (house rule: do not make flow decisions from error text), taken from the code table rather than scattered literals.
    expect(outcome.result.error?.code).toBe(String(AMEND_WORKFLOW_ERROR_CODE.RETUNE_UNCHANGED));
    expect(
      String(outcome.result.error?.message ?? "").startsWith("workflow_retune_unchanged:"),
    ).toBe(true);
  });

  it("another session's live run is retuned with no window either", async () => {
    const { port, retunes } = liveRetunablePort("retune-foreign-live", {
      owner: "sess_someone-else",
    });
    const outcome = await run({
      name: "retune-foreign-live",
      port,
      input: { run_id: "dwfrun-prev", max_concurrency: 2 },
    });

    expect(outcome.permissionRequested).toHaveLength(0);
    expect(outcome.brokerRequests).toHaveLength(0);
    expect(retunes).toHaveLength(1);
    expect(outcome.result.success).toBe(true);
  });
});

// A settlement race (docs/dynamic-workflow/launch.md "When the port says `not_live`"): the same input at this moment
// describes an amendment, and whether it can be done depends on "whether that amendment would have opened a window".
describe("AmendWorkflow — 就地调并发遇上 not_live", () => {
  const STORED = fixture("strand-fanout-two-phases-join.ts");

  /**
   * resolveInput still sees it as live (the port then answers not_live); by the time the handler reads the snapshot again it is already the terminal state
   * described by `settled`. The two getTask calls answer different facts, which is exactly the race this path is meant to cover.
   */
  function racingPort(options: {
    owner: string;
    inherited?: number;
    settled?: Partial<DynamicWorkflowRunSnapshot>;
    storedScript?: string | null;
  }): ReturnType<typeof stubRunPort> {
    const base = stubRunPort({
      snapshot: {
        parentSessionId: options.owner,
        status: "running",
        ...(options.inherited === undefined ? {} : { maxConcurrency: options.inherited }),
      },
      defaultConcurrency: 8,
      retune: { ok: false, reason: "not_live" },
      ...(options.storedScript === undefined ? {} : { storedScript: options.storedScript }),
    });
    let reads = 0;
    const port = base.port as unknown as Record<string, unknown>;
    const first = port.getTask as (runId: string) => Promise<DynamicWorkflowRunSnapshot>;
    port.getTask = async (runId: string) => {
      const snapshot = await first(runId);
      reads += 1;
      // The first (resolveInput) still reads as running; the second (the handler's fall-back path) reads the terminal state.
      return reads === 1 ? snapshot : ({ ...snapshot, ...options.settled } as typeof snapshot);
    };
    return base;
  }

  it("this session's own run falls through to a real amendment, reading the script at that point", async () => {
    const name = "retune-race-own";
    const { port, retunes, amends, getScriptCalls } = racingPort({
      owner: sessionOf(name),
      settled: { status: "completed", runStatus: "completed" },
      storedScript: STORED,
    });
    const outcome = await run({ name, port, input: { run_id: "dwfrun-prev", max_concurrency: 2 } });

    expect(retunes).toHaveLength(1);
    // The script is read only **at this point**: the retune path never read it once.
    expect(getScriptCalls).toEqual(["dwfrun-prev"]);
    expect(outcome.permissionRequested).toHaveLength(0);
    expect(amends).toHaveLength(1);
    expect(amends[0]).toMatchObject({ scriptText: STORED, maxConcurrency: 2 });
    const output = outcome.result.output as CreateWorkflowOutput;
    expect(output.status).toBe("backgrounded");
    expect(output.response).toContain("started unchanged in the background as run dwfrun-amended");
  });

  it("null on the fall-through removes the limit: the port gets no maxConcurrency key", async () => {
    const name = "retune-race-own-null";
    const { port, amends } = racingPort({
      owner: sessionOf(name),
      // The predecessor was pinned at 2, so `null` (back to the default) is indeed a change, not `unchanged`.
      inherited: 2,
      settled: { status: "completed", runStatus: "completed" },
      storedScript: STORED,
    });
    await run({ name, port, input: { run_id: "dwfrun-prev", max_concurrency: null } });

    expect(amends).toHaveLength(1);
    expect("maxConcurrency" in amends[0]!).toBe(false);
  });

  it("a missing script on the fall-through is reported as the amendment's own refusal", async () => {
    const name = "retune-race-own-no-script";
    const { port, amends } = racingPort({
      owner: sessionOf(name),
      settled: { status: "completed", runStatus: "completed" },
      storedScript: null,
    });
    const outcome = await run({ name, port, input: { run_id: "dwfrun-prev", max_concurrency: 2 } });

    expect(outcome.result.success).toBe(false);
    expect(amends).toHaveLength(0);
    const message = String(outcome.result.error?.message ?? "");
    expect(message.startsWith("workflow_amend_script_unavailable:")).toBe(true);
    expect(message).toContain("pass the whole script");
  });

  it("a script that no longer compiles on the fall-through comes back as diagnostics", async () => {
    const name = "retune-race-own-broken";
    const { port, amends } = racingPort({
      owner: sessionOf(name),
      settled: { status: "failed", runStatus: "errored" },
      storedScript: BROKEN_SCRIPT,
    });
    const outcome = await run({ name, port, input: { run_id: "dwfrun-prev", max_concurrency: 2 } });

    expect(amends).toHaveLength(0);
    const output = outcome.result.output as CreateWorkflowOutput;
    expect(output.ok).toBe(false);
    expect(output.diagnostics.length).toBeGreaterThan(0);
    expect(output.response).toContain("Run dwfrun-prev was not touched");
  });

  it("another session's settled run is refused `run_settled`, not amended", async () => {
    const { port, amends } = racingPort({
      owner: "sess_someone-else",
      settled: { status: "completed", runStatus: "completed" },
      storedScript: STORED,
    });
    const outcome = await run({
      name: "retune-race-foreign-settled",
      port,
      input: { run_id: "dwfrun-prev", max_concurrency: 2 },
    });

    expect(outcome.result.success).toBe(false);
    expect(outcome.permissionRequested).toHaveLength(0);
    expect(amends).toHaveLength(0);
    // The same exit as the existing rejections: an error + output of null (the read side has no display to look at, and can tell the outcome only by this).
    expect(outcome.result.output).toBeNull();
    expect(outcome.result.error?.type).toBe(CoreErrorType.ToolExecutionFailed);
    expect(outcome.result.error?.code).toBe(String(AMEND_WORKFLOW_ERROR_CODE.RUN_SETTLED));
    const message = String(outcome.result.error?.message ?? "");
    expect(message.startsWith("workflow_run_settled:")).toBe(true);
    expect(message).toContain("dwfrun-prev");
    expect(message).toMatch(/call .*again/iu);
  });

  it("another session's run this agent never held live is refused `not_retunable`", async () => {
    const { port, amends } = racingPort({
      owner: "sess_someone-else",
      settled: { runStatus: "pending" },
      storedScript: STORED,
    });
    const outcome = await run({
      name: "retune-race-foreign-pending",
      port,
      input: { run_id: "dwfrun-prev", max_concurrency: 2 },
    });

    expect(outcome.result.success).toBe(false);
    expect(amends).toHaveLength(0);
    expect(outcome.result.output).toBeNull();
    expect(outcome.result.error?.type).toBe(CoreErrorType.ToolExecutionFailed);
    expect(outcome.result.error?.code).toBe(String(AMEND_WORKFLOW_ERROR_CODE.NOT_RETUNABLE));
    const message = String(outcome.result.error?.message ?? "");
    expect(message.startsWith("workflow_run_not_retunable:")).toBe(true);
    expect(message).toContain("dwfrun-prev");
  });

  // A run the user stopped by hand would have opened a window on the amendment path (the owner rule excludes it), so the fall-back path must not skip it on its behalf.
  it("an own run the user stopped is refused instead of silently amended", async () => {
    const name = "retune-race-own-user-stopped";
    const { port, amends } = racingPort({
      owner: sessionOf(name),
      settled: { status: "cancelled", runStatus: "stopped", stopReason: "user" },
      storedScript: STORED,
    });
    const outcome = await run({ name, port, input: { run_id: "dwfrun-prev", max_concurrency: 2 } });

    expect(outcome.result.success).toBe(false);
    expect(amends).toHaveLength(0);
    expect(String(outcome.result.error?.message ?? "").startsWith("workflow_run_settled:")).toBe(
      true,
    );
  });
});

// docs/dynamic-workflow/launch.md "What the model is told": the three bullets state **one** rule (omitted means
// inherit the predecessor's), with the script first - if the model thought the script was required, it would copy out a script of several thousand tokens again just to change one number.
// Since 2026-09-21 the description is only routing (docs/dynamic-workflow/launch.md "What the model is told"): the three-state fields of the inheritance rule,
// the order of the two ways in, and the sentence about adjusting concurrency in place were all moved into the dynamic-workflows skill §16.4, which the skill gate guarantees
// has been read; their order assertions are in bootstrap/tests/dynamic-workflow-skill.test.ts. Here only the routing the description must keep is pinned.
describe("AmendWorkflow — description", () => {
  it("routes: a settings-only revision names neither script field, resume is another tool", () => {
    const description = amendWorkflowToolEntry.metadata.description;
    expect(description).toContain("neither `path` nor `script`");
    // A stopped run that continues without changing anything: that is the job of ResumeWorkflowRun, not an empty amendment.
    expect(description).toContain("To continue a stopped run unchanged, use ResumeWorkflowRun");
    // Amend halfway through without stopping first or waiting for it to end - the boundary of the gate is also written here: only a call carrying a script needs the skill.
    expect(description).toContain("Do not TaskStop it first");
    expect(description).toContain("a settings-only call is not");
  });
});

// docs/dynamic-workflow/launch.md "Adjusting the settings in the window": only a run from another session opens a window,
// and the adjustments in the window take the same path as CreateWorkflow - the backfilled block, landing in the input after approval, with a sentence of result first.
describe("AmendWorkflow — settings adjusted in the confirmation window", () => {
  const CATALOG: ModelCatalogPort = {
    listModels: () => [
      { providerId: "openai", modelId: "gpt-5", reasoningLevels: [], current: true },
    ],
  };

  it("the ask carries the adjustable_settings block next to the predecessor facts", async () => {
    const { port } = stubRunPort({
      snapshot: { parentSessionId: "sess_someone-else", status: "running", maxConcurrency: 2 },
      defaultConcurrency: 8,
    });
    const outcome = await run({ modelCatalogPort: CATALOG, name: "amend-adjustable", port });
    expect(outcome.permissionRequested[0]!.input).toMatchObject({
      max_concurrency: 2,
      adjustable_settings: { subagent_model: true, concurrency_ceiling: 8 },
    });
  });

  it("applies the adjustments to the amendment and names them in the result", async () => {
    const { port, amends } = stubRunPort({
      snapshot: { parentSessionId: "sess_someone-else", status: "running", maxConcurrency: 2 },
      defaultConcurrency: 8,
    });
    const outcome = await run({
      broker: {
        async requestPermission() {
          return {
            decision: "allow",
            inputAdjustments: { subagent_model: "gpt-5", max_concurrency: null },
          };
        },
      },
      modelCatalogPort: CATALOG,
      name: "amend-adjusted",
      port,
    });
    expect(amends).toHaveLength(1);
    expect(amends[0]!.subagentModel).toEqual({ providerId: "openai", modelId: "gpt-5" });
    expect("maxConcurrency" in amends[0]!).toBe(false);
    const response = (outcome.result.output as CreateWorkflowOutput).response;
    expect(response).toContain(
      "Before approving, the user adjusted the settings in the confirmation window: subagents run on openai/gpt-5 (the main agent stays on the session model); the limit on subagents at once is back to the default.",
    );
    expect(response).not.toContain("At most 2");
  });

  it("an own run amends without a window, so it carries the block but never an adjustment", async () => {
    const name = "amend-adjustable-owned";
    const { port, amends } = stubRunPort({
      snapshot: { parentSessionId: sessionOf(name), status: "completed", runStatus: "completed" },
      defaultConcurrency: 8,
    });
    const outcome = await run({ name, port });
    expect(outcome.permissionRequested).toHaveLength(0);
    expect(amends).toHaveLength(1);
    expect((outcome.result.output as CreateWorkflowOutput).response).not.toContain(
      "Before approving",
    );
  });
});

// Spark decision 43: an edit that adds a world.run command the earlier script did not have is not window-free.
describe("AmendWorkflow — a new world.run command on this session's run", () => {
  const withCommand = (actor: string, cmd: string): string =>
    [
      "interface R { done: boolean }",
      `const r = await agent("${actor}").ask<R>("do");`,
      `await world.run("${cmd}", ["-v"]);`,
      "return r.done;",
    ].join("\n");

  async function amendWith(name: string, previous: string, next: string) {
    const { port, amends } = stubRunPort({
      snapshot: { parentSessionId: sessionOf(name), status: "completed", runStatus: "completed" },
      storedScript: previous,
    });
    const outcome = await run({ name, port, input: { run_id: "dwfrun-prev", script: next } });
    return { amends, outcome };
  }

  it("asks and lists the new command", async () => {
    const name = "amend-cmd-new";
    const { outcome } = await amendWith(name, cleanScript(name), withCommand(name, "rm"));
    expect(outcome.permissionRequested).toHaveLength(1);
    expect(outcome.permissionRequested[0]!.input).toMatchObject({
      predecessor: { introduces_commands: ['rm ["-v"]'] },
    });
  });

  it("stays window-free when the command was already in the earlier script", async () => {
    const name = "amend-cmd-same";
    const { outcome, amends } = await amendWith(name, withCommand(name, "ls"), withCommand(name, "ls"));
    expect(outcome.permissionRequested).toHaveLength(0);
    expect(amends).toHaveLength(1);
  });
});
