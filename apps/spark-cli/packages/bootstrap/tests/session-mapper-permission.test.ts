// The Legacy v3 boundary: the newly added ask preview fields must not leak into the strict schema.
import { describe, expect, it } from "vitest";
import {
  EventReducer,
  SessionEventType,
  createSessionEvent,
  type EventId,
  type SessionEvent,
  type SessionId,
  type ToolCallId,
  type TraceId,
} from "@spark/contracts";
import { sparkSessionEventSchema, sparkSessionProjectionSchema } from "@spark/shared";
import {
  mapSessionEvent,
  mapSessionProjection,
  shouldExposeSessionEventToProtocol,
} from "../src/forge-protocol/session-mapper.js";

function permissionRequestedEvent(payload: Record<string, unknown>): SessionEvent {
  return {
    id: "legacy-permission-event" as EventId,
    sessionId: "legacy-session" as SessionId,
    type: SessionEventType.PermissionRequested,
    timestamp: new Date(1_700_000_000_000),
    traceId: "legacy-trace" as TraceId,
    sequenceNumber: 1,
    payload,
  };
}

describe("legacy permission.requested 映射", () => {
  const basePayload = {
    requestId: "req-1",
    toolCallId: "tc-1" as ToolCallId,
    toolName: "CreateWorkflow",
    riskLevel: "low",
    reason: "createWorkflow.runConfirmation",
    input: { script: "return 1;" },
  };

  /**
   * The viability of reusable-workflow normalized arguments on legacy v3 (the spec "version-skew boundary").
   *
   * What this pins is the whole "argument channel" decision: the saved run script travels `input`, and on the legacy side
   * `input` is `z.unknown()` (forge-protocol/index.ts) - so an old client receiving the complete script
   * is **not a compatibility treatment, it holds by construction**. By contrast, putting the script into display would be erased wholesale
   * by the legacy mapper stripping logic, and the saved run would be approved on a window showing no code at all.
   */
  it("saved run 的归一化入参整份过 strict schema，脚本不被剥离", () => {
    const normalizedInput = {
      name: "nightly",
      script:
        'interface R { done: boolean }\nconst r = await agent("w").ask<R>("do");\nreturn r.done;',
      saved: {
        name: "nightly",
        args: { depth: 3, target: "packages/core" },
        path: "/repo/.spark/workflows/nightly.dwf.ts",
        scope: "project",
      },
    };

    const mapped = mapSessionEvent(
      permissionRequestedEvent({
        ...basePayload,
        input: normalizedInput,
        display: { kind: "create_workflow", ok: true, errorCount: 0, diagnostics: [] },
        optionsPolicy: "no-always-allow",
      }),
    );

    expect(sparkSessionEventSchema.safeParse(mapped).success).toBe(true);
    // display is stripped as usual (legacy gets no image), but not one argument field is missing - so the old desktop
    // readWorkflowScript(raw.script) / readWorkflowName(raw.name) hits.
    expect(mapped.payload).not.toHaveProperty("display");
    expect((mapped.payload as { input: unknown }).input).toEqual(normalizedInput);
  });

  /**
   * The same argument for SaveWorkflow on legacy v3: v1 deliberately adds no `save_workflow` display kind,
   * so an old client gets the generic permission prompt + the **complete** argument JSON (landing, overwrite verdict, script and all).
   */
  it("SaveWorkflow 的归一化入参同样整份过 strict schema", () => {
    const normalizedInput = {
      name: "pr-review",
      description: "Review a pull request",
      script: "return 1;",
      path: "/repo/.spark/workflows/pr-review.dwf.ts",
      overwrite: true,
      scope: "project",
    };

    const mapped = mapSessionEvent(
      permissionRequestedEvent({
        ...basePayload,
        toolName: "SaveWorkflow",
        reason: "saveWorkflow.confirmation",
        input: normalizedInput,
        optionsPolicy: "no-always-allow",
      }),
    );

    expect(sparkSessionEventSchema.safeParse(mapped).success).toBe(true);
    expect((mapped.payload as { input: unknown }).input).toEqual(normalizedInput);
  });

  it("仍按策略把选项收窄成允许一次 + 拒绝", () => {
    const mapped = mapSessionEvent(
      permissionRequestedEvent({ ...basePayload, optionsPolicy: "no-always-allow" }),
    );

    const options = (mapped.payload as { options: { optionId: string }[] }).options;
    expect(options.map((option) => option.optionId)).toEqual(["allow_once", "deny"]);
  });

  // Round 7: session confirmation-free ships only on v4. Old desktops echo the response verbatim and cannot read session semantics,
  // so shipping it would only produce a misnamed "allow once" - legacy degrades the policy to no-always-allow.
  it("session-always-allow 在 legacy 上降为允许一次 + 拒绝，且过 strict schema", () => {
    const mapped = mapSessionEvent(
      permissionRequestedEvent({ ...basePayload, optionsPolicy: "session-always-allow" }),
    );

    expect(sparkSessionEventSchema.safeParse(mapped).success).toBe(true);
    expect(mapped.payload).not.toHaveProperty("optionsPolicy");
    const options = (mapped.payload as { options: { optionId: string; kind: string }[] }).options;
    expect(options.map((option) => option.optionId)).toEqual(["allow_once", "deny"]);
    expect(options.some((option) => option.kind === "allow_session")).toBe(false);
  });

  it("未声明策略的工具保持默认三个选项", () => {
    const mapped = mapSessionEvent(
      permissionRequestedEvent({ ...basePayload, toolName: "Bash", input: { command: "ls" } }),
    );

    const options = (mapped.payload as { options: { optionId: string }[] }).options;
    expect(options.map((option) => option.optionId)).toEqual([
      "allow_once",
      "allow_project",
      "deny",
    ]);
  });

  // This is the tripwire against "the next person adds a field to the spread": after a permission_requested with display walks
  // reducer pick -> PendingPermission -> mapPendingPermission, the product must pass both
  // sparkPermissionRequestedEventPayloadSchema and sparkPendingPermissionSchema, two
  // strict schemas. If either misses a strip, this goes red.
  it("带 display 的请求经两个 legacy mapper 后同时通过两个 strict schema", () => {
    const sessionId = "legacy-session" as SessionId;
    const display = {
      kind: "create_workflow",
      ok: true,
      errorCount: 0,
      diagnostics: [],
      causalityGraph: {
        steps: [
          {
            id: "ask#1",
            kind: "ask",
            label: "a",
            line: 2,
            column: 11,
            lane: "actor#1",
          },
        ],
        lanes: [{ id: "actor#1", name: "a" }],
        // The second layer is subagent-oriented: one participant card per phase + handoff edges (docs/dynamic-workflow/presentation.md).
        participants: [
          { id: "unphased:actor#1", phase: "unphased", lane: "actor#1", steps: ["ask#1"] },
        ],
        handoffs: [],
        sink: ["ask#1"],
      },
    };
    const askPayload = { ...basePayload, display, optionsPolicy: "no-always-allow" };

    // The event channel.
    const mappedEvent = mapSessionEvent(permissionRequestedEvent(askPayload));
    expect(sparkSessionEventSchema.safeParse(mappedEvent).success).toBe(true);

    // The snapshot channel: first let the reducer truly take display into PendingPermission, then walk the legacy mapping.
    const projection = new EventReducer().reduce([
      createSessionEvent(SessionEventType.SessionCreated, sessionId, {
        mode: "build",
        contextWindow: 200_000,
      }),
      createSessionEvent(SessionEventType.PermissionRequested, sessionId, askPayload),
    ]);
    expect(projection.pendingPermissions[0]?.display).toEqual(display);

    const mappedProjection = mapSessionProjection(projection);
    const parsedProjection = sparkSessionProjectionSchema.safeParse(mappedProjection);
    expect(parsedProjection.success).toBe(true);
    const pending = mappedProjection.pendingPermissions[0]!;
    expect(pending).not.toHaveProperty("display");
    expect(pending).not.toHaveProperty("optionsPolicy");
    // The policy effect still lands: what crosses the protocol is the two-item list with allow_always trimmed.
    expect(pending.options.map((option) => option.optionId)).toEqual(["allow_once", "deny"]);
  });

  /**
   * The **snapshot channel** of normalized arguments: the two saved / SaveWorkflow assertions above walk the event channel
   * (mapSessionEvent), while a cold-starting old client reads pendingPermissions from the projection.
   * Each channel has its own strict schema; either narrowing input into a structured shape makes the script vanish on that face.
   */
  it("两个工具的归一化入参在快照通道上同样整份存活", () => {
    const sessionId = "legacy-session" as SessionId;
    const savedRunInput = {
      name: "release-check",
      script: 'return await agent("检查员").ask<string>("检查一遍");',
      saved: {
        name: "release-check",
        args: { target: "packages/core", depth: 3, skipTests: false },
        path: "/repo/.spark/workflows/release-check.dwf.ts",
        scope: "project",
      },
    };
    const saveInput = {
      name: "release-check",
      description: "对本仓库做一次发布前检查",
      script: "return 1;",
      path: "/repo/.spark/workflows/release-check.dwf.ts",
      overwrite: true,
      scope: "project",
    };

    const projection = new EventReducer().reduce([
      createSessionEvent(SessionEventType.SessionCreated, sessionId, {
        mode: "build",
        contextWindow: 200_000,
      }),
      createSessionEvent(SessionEventType.PermissionRequested, sessionId, {
        ...basePayload,
        input: savedRunInput,
        display: { kind: "create_workflow", ok: true, errorCount: 0, diagnostics: [] },
        optionsPolicy: "no-always-allow",
      }),
      createSessionEvent(SessionEventType.PermissionRequested, sessionId, {
        ...basePayload,
        requestId: "req-2",
        toolCallId: "tc-2" as ToolCallId,
        toolName: "SaveWorkflow",
        reason: "saveWorkflow.confirmation",
        input: saveInput,
        optionsPolicy: "no-always-allow",
      }),
    ]);

    const mapped = mapSessionProjection(projection);
    expect(sparkSessionProjectionSchema.safeParse(mapped).success).toBe(true);
    expect(mapped.pendingPermissions.map((pending) => pending.input)).toEqual([
      savedRunInput,
      saveInput,
    ]);
    for (const pending of mapped.pendingPermissions) {
      expect(pending).not.toHaveProperty("display");
      expect(pending.options.map((option) => option.optionId)).toEqual(["allow_once", "deny"]);
    }
  });
});

// The Legacy v3 boundary: dwf run progress events are stripped at the protocol boundary (same seam,
// same reason as StreamingToolLedgerUpdated). See docs/dynamic-workflow/presentation.md "The run state the pane draws".
describe("legacy v3 剥离 dwf run 进度事件", () => {
  function runProgressEvent(): SessionEvent {
    return {
      id: "dwf-progress-event" as EventId,
      sessionId: "legacy-session" as SessionId,
      type: SessionEventType.DynamicWorkflowRunProgress,
      timestamp: new Date(1_700_000_000_000),
      traceId: "legacy-trace" as TraceId,
      sequenceNumber: 3,
      payload: {
        runId: "dwfrun-1",
        toolCallId: "tc-1" as ToolCallId,
        sequence: 5,
        eventType: "node-settled",
        payload: { instance: { siteId: "ask#1", ordinal: 1 }, outcome: "ok" },
      },
    };
  }

  it("不透出到 v3 协议流", () => {
    // Stripping is **not** about preventing event loss: the mapSessionEventType default lands on session.updated,
    // whose envelope payload is the lenient jsonObjectSchema, so the old desktop could receive it anyway.
    // The strip reason is bandwidth and semantic cleanliness - the v4 face already has the authoritative projection (workflowRuns), and the v3 mapper does not consume it.
    expect(shouldExposeSessionEventToProtocol(runProgressEvent())).toBe(false);
  });

  it("与 StreamingToolLedgerUpdated 同一个判定，且不影响其它事件", () => {
    expect(
      shouldExposeSessionEventToProtocol({
        ...runProgressEvent(),
        type: SessionEventType.StreamingToolLedgerUpdated,
      }),
    ).toBe(false);
    expect(
      shouldExposeSessionEventToProtocol({
        ...runProgressEvent(),
        type: SessionEventType.BackgroundTaskStarted,
      }),
    ).toBe(true);
  });

  it("万一被透出，映射结果仍过 strict schema（v3 侧没有状态键要剥）", () => {
    // This is the tripwire against "the next person removes the strip": even without the strip, the mapped product must not make the old desktop drop the whole event.
    const mapped = mapSessionEvent(runProgressEvent());
    expect(sparkSessionEventSchema.safeParse(mapped).success).toBe(true);
    // The v3 sparkSessionProjectionSchema is .strict() and has no subagents-like state face at all,
    // so there is no counterpart of "stripping workflowRuns in the legacy mapping".
    expect(
      sparkSessionProjectionSchema.safeParse(
        mapSessionProjection(
          new EventReducer().reduce([
            createSessionEvent(SessionEventType.SessionCreated, "legacy-session" as SessionId, {
              mode: "build",
              contextWindow: 200_000,
            }),
            runProgressEvent(),
          ]),
        ),
      ).success,
    ).toBe(true);
  });
});
