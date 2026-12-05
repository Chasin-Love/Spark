import { describe, expect, it } from "vitest";
import {
  RESUME_WORKFLOW_RUN_TOOL_NAME,
  ResumeWorkflowRunOutputSchema,
  type DynamicWorkflowRunPort,
  type DynamicWorkflowRunResumeResult,
} from "@spark/contracts";
import { registerBuiltInTools } from "../src/tool/handlers/index.js";
import { resumeWorkflowRunToolEntry } from "../src/tool/handlers/resume-workflow-run.js";
import { createToolRegistry } from "../src/tool/registry.js";
import { expectV2CommonContract } from "./tool-contract-assertions.js";
import type { ToolExecutionContext, ToolHandlerFailure } from "../src/tool/types.js";

/**
 * A stub port that implements only `resume`; touching any other member means the wiring has gone off track. The success/failure shape is decided by the parameters,
 * and when the resumed runId differs from the requested run_id it is passed through as the port returns it (the port is the identity authority).
 */
function stubResumePort(
  resume: (runId: string) => Promise<DynamicWorkflowRunResumeResult>,
): DynamicWorkflowRunPort {
  const unreachable = (name: string) => () => {
    throw new Error(`stubResumePort.${name} 不应被 ResumeWorkflowRun handler 触及`);
  };
  return {
    submit: unreachable("submit"),
    getTask: unreachable("getTask"),
    waitForTask: unreachable("waitForTask"),
    cancel: unreachable("cancel"),
    listEvents: unreachable("listEvents"),
    listRuns: unreachable("listRuns"),
    getRunDetail: unreachable("getRunDetail"),
    resume,
  } as unknown as DynamicWorkflowRunPort;
}

function contextWith(port?: DynamicWorkflowRunPort): ToolExecutionContext {
  return {
    abortSignal: new AbortController().signal,
    sessionId: "sess_resume_run" as never,
    toolCallId: "toolu_resume_run",
    traceId: "trace_resume_run" as never,
    workingDirectory: "/workspace/project",
    workspaceRoot: "/workspace/project",
    ...(port === undefined ? {} : { dynamicWorkflowRunPort: port }),
  } as ToolExecutionContext;
}

async function call(
  runId: string,
  port?: DynamicWorkflowRunPort,
): Promise<Record<string, unknown>> {
  return (await resumeWorkflowRunToolEntry.handler({ run_id: runId }, contextWith(port))) as Record<
    string,
    unknown
  >;
}

function asFailure(output: unknown): ToolHandlerFailure {
  const failure = output as ToolHandlerFailure;
  expect(failure.result).toBe(false);
  return failure;
}

describe("ResumeWorkflowRun handler — capability", () => {
  // "Port absent" (journal unavailable -> the run service is not constructed at all) and "port present but method absent"
  // (the stub does not carry resume) are the same thing to the model: this session does not have this capability.
  it("returns the same business failure for an absent port and an absent method", async () => {
    const portWithoutMethod = {
      async submit() {
        throw new Error("unreachable");
      },
    } as unknown as DynamicWorkflowRunPort;

    const withoutPort = asFailure(await call("dwfrun-x"));
    const withoutMethod = asFailure(await call("dwfrun-x", portWithoutMethod));

    expect(withoutPort.message).toContain("workflow_resume_unavailable");
    expect(withoutMethod).toEqual(withoutPort);
  });
});

describe("ResumeWorkflowRun handler — success", () => {
  it("passes run_id to port.resume and returns the backgrounded shape", async () => {
    const resumed: string[] = [];
    const output = await call(
      "dwfrun-1",
      stubResumePort(async (runId) => {
        resumed.push(runId);
        return { ok: true, runId };
      }),
    );

    expect(resumed).toEqual(["dwfrun-1"]);
    // runId ≡ taskId ≡ workId: backgroundTaskId is the runId, and the three paths share one key.
    expect(output.backgroundTaskId).toBe("dwfrun-1");
    expect(output.status).toBe("backgrounded");
    expect(output.ok).toBe(true);
    expect(ResumeWorkflowRunOutputSchema.parse(output)).toEqual({
      ok: true,
      runId: "dwfrun-1",
      response: output.response,
      status: "backgrounded",
      backgroundTaskId: "dwfrun-1",
    });
  });

  // Async guidance (following CreateWorkflow's backgrounded wording): after getting the output the model must not immediately block waiting or poll with TaskOutput
  // - measured on desktop that it turns an async run into a synchronous wait. Pin keywords, not word for word.
  it("steers the model away from polling and towards the completion notification", async () => {
    const output = await call(
      "dwfrun-1",
      stubResumePort(async () => ({ ok: true, runId: "dwfrun-1" })),
    );
    const response = String(output.response);

    expect(response).toContain("dwfrun-1");
    expect(response).toMatch(/background/i);
    expect(response).toMatch(/notified/i);
    expect(response).toMatch(/do not wait/i);
    expect(response).toContain("TaskOutput");
  });
});

describe("ResumeWorkflowRun handler — structured failures", () => {
  const REASONS = [
    "not_found",
    "not_resumable",
    "already_running",
    "script_missing",
    "script_mismatch",
    "compile_failed",
  ] as const;

  it.each(REASONS)("maps port reason %s to a prefixed, actionable failure", async (reason) => {
    const failure = asFailure(
      await call(
        "dwfrun-1",
        stubResumePort(async () => ({ ok: false, reason })),
      ),
    );

    // The discriminating key is the message prefix (the numeric errorCode does not enter the model, and the executor projects it into a code:"N" string).
    // not_found reuses the introspection tool's run_not_found key (the same key, the same code).
    const expectedPrefix = reason === "not_found" ? "run_not_found" : `workflow_run_${reason}`;
    expect(failure.message.startsWith(`${expectedPrefix}:`)).toBe(true);
    // Actionability: a failure must say the next step (not_found points to ListWorkflowRuns, and the others each state their cause).
    expect(failure.message.length).toBeGreaterThan(expectedPrefix.length + 1);
  });

  it("compile_failed 指向 AmendWorkflow 并附上端口的诊断", async () => {
    const failure = asFailure(
      await call(
        "dwfrun-1",
        stubResumePort(async () => ({
          ok: false,
          reason: "compile_failed",
          message: "L3:C1 Property 'askWithOldFacade' does not exist",
        })),
      ),
    );
    expect(failure.message.startsWith("workflow_run_compile_failed:")).toBe(true);
    expect(failure.message).toContain("AmendWorkflow");
    expect(failure.message).toContain("askWithOldFacade");
  });

  it("keeps not_found key and code identical to the introspection tool's failure", async () => {
    const failure = asFailure(
      await call(
        "dwfrun-nope",
        stubResumePort(async () => ({ ok: false, reason: "not_found" })),
      ),
    );
    expect(failure.message).toContain("dwfrun-nope");
    expect(failure.message).toContain("ListWorkflowRuns");
  });
});

describe("ResumeWorkflowRun model content", () => {
  it("renders the response text for a valid output", () => {
    const content = String(
      resumeWorkflowRunToolEntry.formatModelContent?.({
        ok: true,
        runId: "dwfrun-1",
        response: "resumed in the background",
        status: "backgrounded",
        backgroundTaskId: "dwfrun-1",
      }),
    );
    expect(content).toContain("resumed in the background");
  });

  it("reports an invalid result instead of throwing", () => {
    expect(String(resumeWorkflowRunToolEntry.formatModelContent?.({ runId: 42 }))).toContain(
      "invalid result",
    );
  });
});

describe("ResumeWorkflowRun declaration", () => {
  it("declares an executing, prompt-less capability consistently on both faces", () => {
    expect(resumeWorkflowRunToolEntry.metadata).toMatchObject({
      name: RESUME_WORKFLOW_RUN_TOOL_NAME,
      // Resume = restart the execution child process and the actor session, the same tier as CreateWorkflow, so the read-only declaration does not hold.
      readOnly: false,
      destructive: false,
      concurrentSafe: true,
      // Confirmation-free (2026-08-30 user ruling): resume is pinned to the same approved script, and pops no window.
      needsApproval: false,
      sideEffectScope: "none",
      riskLevel: "low",
      timeoutMs: 15_000,
    });
    expect(resumeWorkflowRunToolEntry.permission).toMatchObject({
      permission: "resumeWorkflowRun",
      needsApproval: false,
      sideEffectScope: "none",
      riskLevel: "low",
      denyPriority: "beforeAsk",
      patternSources: ["toolName", "input"],
      alwaysAllowPatternSources: ["toolName"],
    });
    // A negative nail for the confirmation-free ruling: if alwaysAsk is added back in passing, this must go red.
    expect(resumeWorkflowRunToolEntry.permission).not.toHaveProperty("alwaysAsk");
    expect(resumeWorkflowRunToolEntry.permission).not.toHaveProperty("askOptions");
  });

  it("budgets and times the result like the sibling run tools", () => {
    expect(resumeWorkflowRunToolEntry.resultBudget).toMatchObject({
      maxInlineBytes: 24_000,
      maxModelBytes: 24_000,
      strategy: "truncate",
    });
    // timeout agrees with metadata.timeoutMs (pinned once more here in addition to the v2 common contract assertion).
    expect(resumeWorkflowRunToolEntry.timeout).toMatchObject({
      kind: "timed",
      defaultMs: 15_000,
      maxMs: 15_000,
      allowCallOverride: false,
    });
  });

  // The v2 full loop of tool-contracts.test.ts aborts at the first inconsistency; the new tool pins it again here.
  it("declares the v2 common contract", () => {
    expectV2CommonContract(resumeWorkflowRunToolEntry);
  });

  it("describes the resumable set and the do-not-poll steering", () => {
    const description = resumeWorkflowRunToolEntry.metadata.description ?? "";
    expect(description).toMatch(/cancel/i);
    expect(description).toContain("interrupted");
    expect(description).toMatch(/errored/);
    expect(description).toMatch(/do not wait|do not poll/i);
    expect(description).toContain("TaskOutput");
    expect(description).toContain("GetWorkflowRun");
  });

  // After a user cancel the main agent must not resume on its own (apps/spark-cli/packages/dynamic-workflow/docs/execution-engine.md "Cancel and resume" 2026-09-09):
  // the description must say that "cancelled means someone stopped it deliberately, and resume only when the user asks". Pin keywords, not word for word.
  it("tells the model a cancelled run is resumed only when the user asks", () => {
    const description = resumeWorkflowRunToolEntry.metadata.description ?? "";
    expect(description).toMatch(/stopped it on purpose/i);
    expect(description).toMatch(/only when the user asks/i);
    expect(description).toContain("TaskStop");
  });
});

describe("ResumeWorkflowRun registration", () => {
  it("is always on, with no gate option", () => {
    const registry = createToolRegistry();
    registerBuiltInTools(registry);

    expect(registry.has(RESUME_WORKFLOW_RUN_TOOL_NAME)).toBe(true);
    expect(registry.toContracts().map((tool) => tool.name)).toContain(
      RESUME_WORKFLOW_RUN_TOOL_NAME,
    );
  });
});
