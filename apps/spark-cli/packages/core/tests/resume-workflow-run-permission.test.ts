import { describe, expect, it } from "vitest";
import {
  HookEventName,
  SessionEventType,
  createRootTraceContext,
  createSessionId,
  createToolCallId,
  createTurnId,
  type CollaborationMode,
  type DynamicWorkflowRunPort,
  type PermissionBrokerPort,
  type PermissionBrokerRequest,
  type PermissionRequestedPayload,
  type SessionEvent,
  type ToolExecutionResult,
} from "@spark/contracts";
import { PermissionService, defaultPermissionConfig } from "../src/permission/service.js";
import { createToolExecutor } from "../src/tool/executor.js";
import { resumeWorkflowRunToolEntry } from "../src/tool/handlers/resume-workflow-run.js";
import { createToolRegistry } from "../src/tool/registry.js";
import type { HookRunner } from "../src/hooks/index.js";

/**
 * A stub port that records resume requests. It implements only resume (the only method the handler touches), and the other methods
 * throw when called - this file tests the permission gate, and any touch of getTask/waitForTask means the wiring has gone off track.
 */
function stubResumePort(runId: string): DynamicWorkflowRunPort {
  const unreachable = (name: string) => () => {
    throw new Error(`stubResumePort.${name} 不应被 ResumeWorkflowRun 权限路径触及`);
  };
  return {
    async resume() {
      return { ok: true, runId };
    },
    submit: unreachable("submit"),
    waitForTask: unreachable("waitForTask"),
    cancel: unreachable("cancel"),
    listEvents: unreachable("listEvents"),
  } as unknown as DynamicWorkflowRunPort;
}

interface RunOptions {
  broker?: PermissionBrokerPort;
  hookRunner?: HookRunner;
  mode?: CollaborationMode;
  name: string;
  runId: string;
}

interface RunOutcome {
  brokerRequests: PermissionBrokerRequest[];
  events: SessionEvent[];
  permissionRequested: PermissionRequestedPayload[];
  result: ToolExecutionResult;
}

/**
 * A full-chain run() harness (following create-workflow-permission.test.ts): the confirmation-free behavior can be proved only in the executor's
 * real chain - a hand-assembled handler context cannot prove that "no mode sends a permission request".
 */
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
  registry.register(resumeWorkflowRunToolEntry);
  const executor = createToolExecutor({
    dynamicWorkflowRunPort: stubResumePort(options.runId),
    emitEvent: async (event) => {
      events.push(event);
    },
    ...(options.hookRunner ? { hookRunner: options.hookRunner } : {}),
    mode: options.mode ?? "build",
    permissionBroker,
    permissionService: new PermissionService(defaultPermissionConfig),
    registry,
    sessionId,
    turnId,
    traceContext,
  });

  const result = await executor.execute(
    {
      id: createToolCallId(options.name),
      input: { run_id: options.runId },
      name: "ResumeWorkflowRun",
    },
    { traceContext },
  );

  return {
    brokerRequests,
    events,
    permissionRequested: events
      .filter((event) => event.type === SessionEventType.PermissionRequested)
      .map((event) => event.payload as PermissionRequestedPayload),
    result,
  };
}

// Ruling (apps/spark-cli/packages/dynamic-workflow/docs/execution-engine.md "Cancel and resume", 2026-08-30):
// resume is pinned by scriptHash to the same script that was approved at submit time, at the same risk tier as the UI button - it runs
// directly without confirmation and pops no window in any permission mode; the blocking surface narrows to PreToolUse deny and project deny rules.
describe("ResumeWorkflowRun prompt-less execution", () => {
  for (const mode of ["build", "yolo"] as const) {
    it(`${mode} 模式免确认直行：不发权限请求、不触 broker`, async () => {
      const outcome = await run({ mode, name: `resume-run-${mode}`, runId: "dwfrun-gate" });

      // The core assertion of confirmation-free: there is neither a PermissionRequested event nor a trip to the broker - if asserted only on the event surface,
      // an implementation that "asked but sent no event" would slip through.
      expect(outcome.permissionRequested).toHaveLength(0);
      expect(outcome.brokerRequests).toHaveLength(0);
      expect(outcome.result.success).toBe(true);
      expect(outcome.result.output).toMatchObject({
        ok: true,
        runId: "dwfrun-gate",
        status: "backgrounded",
        backgroundTaskId: "dwfrun-gate",
      });
    });
  }

  it("plan 模式按 read-only 契约直接拒绝（不是确认窗）", async () => {
    const outcome = await run({ mode: "plan", name: "resume-run-plan", runId: "dwfrun-plan" });

    // plan mode lets through only readOnly tools (the mode.plan.nonReadOnly of checkPlanMode), and resume is an
    // execution-surface tool - after being confirmation-free it goes from "ask first" to "mode-level denial", and likewise produces no permission request.
    expect(outcome.permissionRequested).toHaveLength(0);
    expect(outcome.brokerRequests).toHaveLength(0);
    expect(outcome.result.success).toBe(false);
    expect(outcome.result.error?.type).toBe("permission_denied");
    expect(outcome.result.error?.message).toContain(
      "Plan mode only allows read-only, non-destructive tools",
    );
    expect(outcome.events.some((event) => event.type === SessionEventType.ToolCallResult)).toBe(
      false,
    );
  });

  it("PreToolUse hook 的 deny 仍能拦截（拦截面不随免确认消失）", async () => {
    const hookRunner: HookRunner = {
      async run(input) {
        return input.hookEventName === HookEventName.PreToolUse
          ? { additionalContexts: [], permissionBehavior: "deny" }
          : { additionalContexts: [] };
      },
    };

    const outcome = await run({
      hookRunner,
      mode: "yolo",
      name: "resume-run-pretooluse-deny",
      runId: "dwfrun-hook-deny",
    });

    // deny intercepts before execution (the PreToolUse branch of call-runner, unrelated to needsApproval):
    // it returns permission_denied, the handler is not executed (no ToolCallResult event), and there is no permission request throughout.
    expect(outcome.permissionRequested).toHaveLength(0);
    expect(outcome.result.success).toBe(false);
    expect(outcome.result.error?.type).toBe("permission_denied");
    expect(outcome.result.error?.message).toBe(
      "Hook PreToolUse:ResumeWorkflowRun denied this tool",
    );
    expect(outcome.events.some((event) => event.type === SessionEventType.ToolCallResult)).toBe(
      false,
    );
  });
});
