import { describe, expect, it, vi } from "vitest";
import { zcodeProtocolMethods, type ZCodeProtocolMessage } from "@spark/shared";
import { ZCodeProtocolAgentServer } from "../src/zcode-protocol/server.js";
import { createFakeApp } from "./helpers/fake-zcode-app.js";
import type { SparkApp } from "../src/app/types.js";

async function request(server: ZCodeProtocolAgentServer, method: string, params: unknown) {
  const response = await server.handleMessage({ id: 1, method, params } as ZCodeProtocolMessage);
  if (!response || !("result" in response)) throw new Error(JSON.stringify(response));
  return response.result;
}

describe("Session 原选择与输入协议", () => {
  it("完整配置命令保留档位，Session read 不用候选名单过滤原选择", async () => {
    let app!: ReturnType<typeof createFakeApp>;
    const server = new ZCodeProtocolAgentServer({
      createSparkApp: (options) => (app = createFakeApp(options)),
    });
    await request(server, zcodeProtocolMethods.sessionCreate, {
      workspace: { workspacePath: "/fixture", workspaceKey: "/fixture" },
    });
    const setModel = vi.spyOn(app, "setModel");
    const selection = {
      providerId: "glm",
      modelId: "glm-4-air",
      options: { reasoningLevel: "deep" },
    };
    const result = await request(server, zcodeProtocolMethods.sessionSetModel, {
      sessionId: app.sessionId,
      model: selection,
    });
    expect(setModel).toHaveBeenCalledWith(selection);
    expect(result).toMatchObject({ settings: { model: { current: selection } } });
    vi.spyOn(app.runtime, "getSessionModelSelection").mockReturnValue({
      ...selection,
      options: { reasoningLevel: "removed-level" },
    });
    expect(
      await request(server, zcodeProtocolMethods.sessionRead, { sessionId: app.sessionId }),
    ).toMatchObject({
      settings: {
        model: { current: { ...selection, options: { reasoningLevel: "removed-level" } } },
      },
    });
    await request(server, zcodeProtocolMethods.sessionClose, { sessionId: app.sessionId });
  });

  it("旧协议 session/send 的 Selection 不在 Registry 时在接纳前拒绝，不进入 Core 建模", async () => {
    // The bug root cause: phone remote-control / Bot input with attachments still walked the old protocol session/send, which had no V4 preflight;
    // after the trial package expired and the Provider was taken down, the input was accepted and only then failed in Core with Registry-internal copy.
    // Now it shares model-admission with V4: -32031 + SPARK_RUNTIME_MODEL_UNAVAILABLE + modelUnavailable.
    let app!: ReturnType<typeof createFakeApp>;
    const sendInput = vi.fn();
    const server = new ZCodeProtocolAgentServer({
      createSparkApp: (options) => (app = createFakeApp(options, { sendInput })),
    });
    await request(server, zcodeProtocolMethods.sessionCreate, {
      workspace: { workspacePath: "/fixture", workspaceKey: "/fixture" },
    });
    const explicit = await server.handleMessage({
      id: 2,
      method: zcodeProtocolMethods.sessionSend,
      params: {
        sessionId: app.sessionId,
        inputId: "stale-explicit",
        content: "hi",
        modelSelection: { providerId: "account:bigmodel-start-plan", modelId: "glm-5" },
      },
    } as ZCodeProtocolMessage);
    expect(explicit).toMatchObject({
      error: {
        code: -32031,
        data: { code: "SPARK_RUNTIME_MODEL_UNAVAILABLE", reasonCode: "modelUnavailable" },
      },
    });
    // Without a Selection, the session resident selection governs; a resident model already taken down is likewise refused.
    vi.spyOn(app, "listModels").mockReturnValue([]);
    const resident = await server.handleMessage({
      id: 3,
      method: zcodeProtocolMethods.sessionSend,
      params: { sessionId: app.sessionId, inputId: "stale-resident", content: "hi" },
    } as ZCodeProtocolMessage);
    expect(resident).toMatchObject({
      error: { code: -32031, data: { reasonCode: "modelUnavailable" } },
    });
    expect(sendInput).not.toHaveBeenCalled();
    await request(server, zcodeProtocolMethods.sessionClose, { sessionId: app.sessionId });
  });

  it("旧协议 session/goal 的 set / replace / resume 在会话模型失效时先拒绝，不写目标、不续跑", async () => {
    // The bug root cause: model admission used to sit in the resume phase, failing with modelUnavailable only after the goal was written / made active,
    // so the caller treated it as failed while the goal state had already changed and stopped broadcasting. Now admission precedes any goal write.
    let app!: ReturnType<typeof createFakeApp>;
    let target: Awaited<ReturnType<SparkApp["readTarget"]>> = null;
    const continueActiveTarget = vi.fn(async () => null);
    const setTarget = vi.fn(async (input: { objective: string; status?: string }) => {
      target = {
        objective: input.objective,
        sessionID: app.sessionId,
        status: (input.status ?? "active") as never,
        summaryTitle: null,
        targetID: "goal_1" as never,
        time: { created: 1, updated: 2 },
        tokenBudget: undefined,
        tokensUsed: 0,
      } as never;
      return target!;
    });
    const updateTargetStatus = vi.fn(async (status: string) => {
      if (!target) return null;
      target = { ...target, status } as never;
      return target;
    });
    const server = new ZCodeProtocolAgentServer({
      createSparkApp: (options) =>
        (app = createFakeApp(options, {
          continueActiveTarget,
          readTarget: async () => target,
          setTarget: setTarget as never,
          updateTargetStatus: updateTargetStatus as never,
        })),
    });
    await request(server, zcodeProtocolMethods.sessionCreate, {
      workspace: { workspacePath: "/fixture", workspaceKey: "/fixture" },
    });
    const listModels = vi.spyOn(app, "listModels").mockReturnValue([]);
    const rejected = { error: { code: -32031, data: { reasonCode: "modelUnavailable" } } };

    // set: the goal must not be written.
    expect(
      await server.handleMessage({
        id: 2,
        method: zcodeProtocolMethods.sessionGoal,
        params: { sessionId: app.sessionId, action: "set", objective: "ship it" },
      } as ZCodeProtocolMessage),
    ).toMatchObject(rejected);
    expect(setTarget).not.toHaveBeenCalled();
    expect(target).toBeNull();

    // resume: a paused goal must not be made active.
    target = {
      objective: "paused goal",
      sessionID: app.sessionId,
      status: "paused",
      summaryTitle: null,
      targetID: "goal_0",
      time: { created: 1, updated: 1 },
      tokenBudget: undefined,
      tokensUsed: 0,
    } as never;
    expect(
      await server.handleMessage({
        id: 3,
        method: zcodeProtocolMethods.sessionGoal,
        params: { sessionId: app.sessionId, action: "resume" },
      } as ZCodeProtocolMessage),
    ).toMatchObject(rejected);
    expect(updateTargetStatus).not.toHaveBeenCalled();
    expect(target).toMatchObject({ status: "paused" });

    // replace: likewise must not overwrite an existing goal.
    expect(
      await server.handleMessage({
        id: 4,
        method: zcodeProtocolMethods.sessionGoal,
        params: { sessionId: app.sessionId, action: "replace", objective: "new goal" },
      } as ZCodeProtocolMessage),
    ).toMatchObject(rejected);
    expect(setTarget).not.toHaveBeenCalled();
    expect(target).toMatchObject({ objective: "paused goal", status: "paused" });
    expect(continueActiveTarget).not.toHaveBeenCalled();

    // After the model becomes available again the same command succeeds: resume makes it active and continues.
    listModels.mockRestore();
    const resumed = await request(server, zcodeProtocolMethods.sessionGoal, {
      sessionId: app.sessionId,
      action: "resume",
      inputId: "goal_resume_ok",
    });
    expect(resumed).toMatchObject({ startedTurn: true });
    expect(updateTargetStatus).toHaveBeenCalledWith("active");
    await vi.waitFor(() =>
      expect(continueActiveTarget).toHaveBeenCalledWith(
        expect.objectContaining({ inputId: "goal_resume_ok" }),
      ),
    );
    await request(server, zcodeProtocolMethods.sessionClose, { sessionId: app.sessionId });
  });

  it("附件 Selection 进入同一个 input intent，执行凭据只进入非持久执行依赖", async () => {
    let app!: ReturnType<typeof createFakeApp>;
    let finish!: (value: never) => void;
    const completion = new Promise<never>((resolve) => {
      finish = resolve;
    });
    const sendInput = vi.fn(async () => ({
      kind: "started_turn" as const,
      turnId: "turn" as never,
      completion,
    }));
    const server = new ZCodeProtocolAgentServer({
      createSparkApp: (options) => (app = createFakeApp(options, { sendInput })),
    });
    await request(server, zcodeProtocolMethods.sessionCreate, {
      workspace: { workspacePath: "/fixture", workspaceKey: "/fixture" },
    });
    const selection = {
      providerId: "account:offpeak",
      modelId: "fixture-model",
      options: { reasoningLevel: "high" },
    };
    // The old protocol session/send now shares model admission with V4; the execution model must be in the Worker Registry to be accepted.
    vi.spyOn(app, "listModels").mockReturnValue([
      ...app.listModels(),
      { ref: { providerId: selection.providerId, modelId: selection.modelId } } as never,
    ]);
    await request(server, zcodeProtocolMethods.sessionSend, {
      sessionId: app.sessionId,
      inputId: "attachment-input",
      content: "hi",
      attachments: [
        { kind: "image", filename: "a.png", mimeType: "image/png", dataBase64: "aGk=" },
      ],
      modelSelection: selection,
      modelExecution: {
        selectionScope: "execution",
        memoryExtraction: "skip",
        requestAuth: { headers: { "x-ticket": "fixture" } },
      },
    });
    await vi.waitFor(() => expect(sendInput).toHaveBeenCalled());
    const [input, options] = sendInput.mock.calls[0]! as unknown as Parameters<
      typeof app.sendInput
    >;
    expect(input).toMatchObject({
      text: "hi",
      attachments: [expect.objectContaining({ type: "image" })],
    });
    expect(options).toMatchObject({
      inputId: "attachment-input",
      intent: { modelSelection: selection },
      modelExecution: { selectionScope: "execution", memoryExtraction: "skip" },
    });
    expect(JSON.stringify(options?.intent)).not.toContain("x-ticket");
    expect(
      await options?.modelExecution?.requestDependencies?.requestAuth?.source.resolve({} as never),
    ).toEqual({ headers: { "x-ticket": "fixture" } });
    expect(app.runtime.getSessionModelSelection()?.providerId).toBe("glm");
    try {
      const next = await server.handleMessage({
        id: 2,
        method: zcodeProtocolMethods.sessionSend,
        params: { sessionId: app.sessionId, content: "next" },
      });
      expect(next).toMatchObject({ error: { code: -32010 } });
      expect(sendInput).toHaveBeenCalledTimes(1);
    } finally {
      finish({} as never);
    }
    await request(server, zcodeProtocolMethods.sessionClose, { sessionId: app.sessionId });
  });
});
