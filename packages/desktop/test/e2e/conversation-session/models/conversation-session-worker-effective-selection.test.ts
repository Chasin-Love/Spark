import { mkdir, readFile, readdir, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { BUILTIN_MODEL_PROVIDER_IDS, encodeCustomModelValue, generateTraceId } from "@spark/shared";
import { createWorkerSelectionIntegration } from "#e2e/helpers/worker-selection-integration";
import {
  createBotsServiceHarness,
  createFeishuConfig,
} from "#e2e/bots/helpers/bots-service-harness";
import { clearAppData, getE2EAppDataPaths } from "#e2e/helpers/desktop-app";
import {
  restartIntoWorkspace,
  seedBigModelConnectionSelection,
  seedBigModelOAuthCredential,
  E2E_PLAN_NON_DEFAULT_MODEL,
} from "#e2e/helpers/model-provider-restart";
import {
  UPSTREAM_MODEL,
  UPSTREAM_PROVIDER_ID,
  UPSTREAM_THOUGHT_LEVEL,
} from "#e2e/helpers/upstream-provider";
import {
  prepareV4ConversationE2E,
  sendV4PromptAndWaitAccepted,
  switchV4Model,
  waitForV4AssistantMessageContaining,
} from "#e2e/helpers/v4-conversation";

const profileName = "e2e-worker-account-reviewer";
const parentMarker = "E2E_W99_EXPLICIT_PARENT";
const childMarker = "E2E_W99_EXPLICIT_CHILD";
const finalMarker = "E2E_W99_PARENT_DONE";

describe("Todo99 Worker 有效选择真实执行", () => {
  after(async () => {
    await browser.electron.restoreAllMocks();
    await clearAppData();
  });

  it("W99-E01: 显式子代理按 Worker 当前 Team 执行，原 profile 和父模型不变", async function () {
    this.timeout(180000);
    const paths = getE2EAppDataPaths();
    const profilePath = join(paths.storageRoot, "agents", `${profileName}.md`);
    const originalProfile = [
      "---",
      `name: ${profileName}`,
      "description: Review the requested marker with the configured account model.",
      `model: ${encodeCustomModelValue(BUILTIN_MODEL_PROVIDER_IDS.bigmodelIndividualCodingPlan, E2E_PLAN_NON_DEFAULT_MODEL)}`,
      "thoughtLevel: high",
      "tools: Read",
      "maxTurns: 1",
      "---",
      "Reply only with the requested marker.",
      "",
    ].join("\n");
    await prepareV4ConversationE2E();
    await restartIntoWorkspace({
      afterElectronProcessExit: async () => {
        await seedBigModelConnectionSelection({
          kind: "team-coding-plan",
          productId: "product-team-a",
          organizationId: "org-team-a",
          projectId: "proj-team-a",
        });
        await seedBigModelOAuthCredential();
        await mkdir(join(paths.storageRoot, "agents"), { recursive: true });
        await writeFile(profilePath, originalProfile, "utf8");
      },
    });
    await switchV4Model(UPSTREAM_PROVIDER_ID, UPSTREAM_MODEL, UPSTREAM_THOUGHT_LEVEL);
    await sendV4PromptAndWaitAccepted(
      `${parentMarker}: Use Agent with subagent_type ${profileName}, then report the result.`,
      parentMarker,
      "父会话没有接纳输入",
    );
    await waitForV4AssistantMessageContaining(finalMarker);

    // Read the model-io actually written by the real adapter, and do not let a helper's return value pass for the child's request.
    const records = await readModelIoRecords();
    const child = records.find(
      (record) =>
        record.querySource === "subagent" && JSON.stringify(record.request).includes(childMarker),
    );
    expect(child?.model).toEqual({
      providerId: BUILTIN_MODEL_PROVIDER_IDS.bigmodelTeamCodingPlan,
      modelId: E2E_PLAN_NON_DEFAULT_MODEL,
    });
    expect(child?.request.body).toMatchObject({
      model: E2E_PLAN_NON_DEFAULT_MODEL,
      output_config: { effort: "high" },
    });
    expect(child?.error).toBeUndefined();
    const parent = records.filter(
      (record) =>
        record.querySource === "main_turn" && JSON.stringify(record.request).includes(parentMarker),
    );
    expect(parent.length).toBeGreaterThanOrEqual(2);
    expect(parent.every((record) => record.model.providerId === UPSTREAM_PROVIDER_ID)).toBe(true);
    expect(await readFile(profilePath, "utf8")).toBe(originalProfile);
  });

  it("W99-E02/03/06: 绑定 Bot 的下一轮、附件和立即设置贯穿真实 Host/Worker", async function () {
    this.timeout(180000);
    const host = await createWorkerSelectionIntegration();
    try {
      const original = {
        providerId: BUILTIN_MODEL_PROVIDER_IDS.bigmodelIndividualCodingPlan,
        modelId: E2E_PLAN_NON_DEFAULT_MODEL,
        options: { reasoningLevel: "high" },
      };
      const effective = {
        ...original,
        providerId: BUILTIN_MODEL_PROVIDER_IDS.bigmodelTeamCodingPlan,
      };
      const created = await host.task.createTask({
        workspacePath: host.workspacePath,
        modelSelection: original,
        deferPersistenceUntilFirstPrompt: true,
      });
      const target = { workspacePath: host.workspacePath, sessionId: created.taskId };
      const harness = createBotsServiceHarness({
        config: createFeishuConfig(),
        state: {
          version: 3,
          bots: {
            "feishu-e2e": {
              botId: "feishu-e2e",
              workspacePath: host.workspacePath,
              mode: "task",
              activeTaskId: created.taskId,
              updatedAt: 1,
            },
          },
        },
        modelSelectionService: host.modelSelectionService,
      });
      // Replace only the test harness's task port; the reads, commands, sends and subscriptions below are all the production adapter.
      Object.assign(harness.sparkTaskService, host.task);
      const sendBot = (text: string) =>
        harness.service.handleInboundMessage({
          botId: "feishu-e2e",
          actor: {
            provider: "feishu",
            botId: "feishu-e2e",
            providerUserId: "ou_e2e_user",
            chatType: "private",
          },
          text,
        });
      const debugDir = join(host.home, ".spark/cli/debug");
      async function waitRequest(marker: string) {
        let result: ModelIoRecord | undefined;
        await browser.waitUntil(
          async () => {
            result = (await readModelIoRecords(debugDir)).find(
              (record) =>
                record.querySource === "main_turn" &&
                JSON.stringify(record.request).includes(marker),
            );
            return Boolean(result);
          },
          { timeout: 30000, timeoutMsg: `缺少真实请求 ${marker}` },
        );
        await browser
          .waitUntil(async () => (await host.agent.readSession(target)).session.status === "idle", {
            timeout: 15000,
            timeoutMsg: "上一轮没有结束",
          })
          .catch(async (error) => {
            await logWorkerFailure(host, target, marker);
            throw error;
          });
        return result!;
      }
      try {
        await host.task.sendPrompt({
          taskId: created.taskId,
          content: "E2E_W99_BOT_INITIAL",
          traceId: generateTraceId("w99"),
          modelSelection: original,
        });
        expect((await waitRequest("E2E_W99_BOT_INITIAL")).model.providerId).toBe(
          original.providerId,
        );
        await host.selectAccount(effective.providerId);
        expect(await host.task.getTaskModelSelection({ taskId: created.taskId })).toEqual(original);
        await sendBot("E2E_W99_BOT_NEXT");
        const next = await waitRequest("E2E_W99_BOT_NEXT");
        expect(next.model.providerId).toBe(effective.providerId);
        expect(next.request.body).toMatchObject({ output_config: { effort: "high" } });
        expect(harness.readState().bots["feishu-e2e"]?.draftOptions).toBeUndefined();

        await sendBot(`/model ${encodeCustomModelValue(effective.providerId, effective.modelId)}`);
        expect(
          (await host.task.getTaskModelSelection({ taskId: created.taskId }))?.options
            ?.reasoningLevel,
        ).toBe("max");
        // Setting the level alone is a committed Session command, and must be saved immediately, without waiting for the next message.
        await sendBot("/think low");
        expect(await host.task.getTaskModelSelection({ taskId: created.taskId })).toEqual({
          ...effective,
          options: { reasoningLevel: "low" },
        });
        // Truly exit the Worker and then restore; reading from same-process memory alone cannot prove immediate persistence.
        await host.agent.disposeWorkspace({ workspacePath: host.workspacePath });
        await host.task.resumeTask({ taskId: created.taskId, workspacePath: host.workspacePath });
        expect(await host.task.getTaskModelSelection({ taskId: created.taskId })).toEqual({
          ...effective,
          options: { reasoningLevel: "low" },
        });
        await expect(
          host.task.setModel({
            taskId: created.taskId,
            traceId: generateTraceId("w99"),
            modelSelection: { ...effective, options: { reasoningLevel: "invalid" } },
          }),
        ).rejects.toThrow();
        expect(
          (await host.task.getTaskModelSelection({ taskId: created.taskId }))?.options
            ?.reasoningLevel,
        ).toBe("low");

        // The Session is currently low; this time high is already pinned, and the attachment branch must not fall back to the old Session selection.
        await host.task.sendPrompt({
          taskId: created.taskId,
          content: "E2E_W99_ATTACHMENT",
          traceId: generateTraceId("w99"),
          modelSelection: effective,
          modelExecution: { selectionScope: "execution", memoryExtraction: "skip" },
          attachments: [
            {
              kind: "file",
              filename: "first.txt",
              mimeType: "text/plain",
              sizeBytes: 5,
              textContent: "FIRST",
            },
            {
              kind: "file",
              filename: "second.txt",
              mimeType: "text/plain",
              sizeBytes: 6,
              textContent: "SECOND",
            },
          ],
        });
        const attached = await waitRequest("E2E_W99_ATTACHMENT");
        expect(attached.model.providerId).toBe(effective.providerId);
        expect(attached.request.body).toMatchObject({ output_config: { effort: "high" } });
        const body = JSON.stringify(attached.request.body);
        expect(body.indexOf("FIRST")).toBeGreaterThanOrEqual(0);
        expect(body.indexOf("SECOND")).toBeGreaterThan(body.indexOf("FIRST"));
        expect(attached.error).toBeUndefined();
        expect(
          (await host.task.getTaskModelSelection({ taskId: created.taskId }))?.options
            ?.reasoningLevel,
        ).toBe("low");
      } finally {
        harness.service.disposeAll();
      }
    } finally {
      await host.dispose();
    }
  });

  it("W99-E04: Worker 保留完整旧状态时明确拒绝新选择，交付后新提交可执行", async function () {
    this.timeout(90000);
    const host = await createWorkerSelectionIntegration();
    try {
      const original = {
        providerId: BUILTIN_MODEL_PROVIDER_IDS.bigmodelIndividualCodingPlan,
        modelId: E2E_PLAN_NON_DEFAULT_MODEL,
        options: { reasoningLevel: "high" },
      };
      const effective = {
        ...original,
        providerId: BUILTIN_MODEL_PROVIDER_IDS.bigmodelTeamCodingPlan,
      };
      const created = await host.task.createTask({
        workspacePath: host.workspacePath,
        modelSelection: original,
        deferPersistenceUntilFirstPrompt: true,
      });
      const target = { workspacePath: host.workspacePath, sessionId: created.taskId };
      await host.task.sendPrompt({
        taskId: created.taskId,
        content: "E2E_W99_LAG_INITIAL",
        traceId: generateTraceId("w99"),
        modelSelection: original,
      });
      await browser
        .waitUntil(
          async () => {
            const snapshot = await host.agent.readSession(target);
            return snapshot.session.status === "idle" && snapshot.messages.length > 0;
          },
          { timeout: 30000, timeoutMsg: "旧状态初始执行未完成" },
        )
        .catch(async (error) => {
          await logWorkerFailure(host, target, "E2E_W99_LAG_INITIAL");
          throw error;
        });
      await host.setDeliveryPaused(true);
      await host.selectAccount(effective.providerId);
      expect(
        (await host.modelSelectionService.getView({ selection: original })).effectiveSelection,
      ).toEqual(effective);
      const beforeRejected = await host.agent.readSession(target);
      // Current model admission comes before turn creation. The old case waited for turn.failed, which would treat the correct rejection ACK
      // as a missing terminal state; here verify the admission root cause and no new turn, and keep the later full delivery and explicit new submission.
      await expect(
        host.task.sendPrompt({
          taskId: created.taskId,
          content: "E2E_W99_LAG_REJECT",
          traceId: generateTraceId("w99"),
          modelSelection: effective,
        }),
      ).rejects.toMatchObject({
        name: "SparkV4CommandRejectedError",
        ack: { status: "failed", reasonCode: "modelUnavailable" },
      });
      const afterRejected = await host.agent.readSession(target);
      expect(afterRejected.session.status).toBe("idle");
      expect(afterRejected.messages).toEqual(beforeRejected.messages);
      expect(
        (await readModelIoRecords(join(host.home, ".spark/cli/debug"))).some((record) =>
          JSON.stringify(record.request).includes("E2E_W99_LAG_REJECT"),
        ),
      ).toBe(false);
      expect(await host.task.getTaskModelSelection({ taskId: created.taskId })).toEqual(original);
      await host.setDeliveryPaused(false);
      // Reuse the existing read sync check to confirm delivery before making a new submission; no wait mechanism was added to ordinary sending.
      await host.agent.readSession(target);
      await host.task.sendPrompt({
        taskId: created.taskId,
        content: "E2E_W99_LAG_RECOVERED",
        traceId: generateTraceId("w99"),
        modelSelection: effective,
      });
      let records: ModelIoRecord[] = [];
      await browser.waitUntil(
        async () => {
          records = await readModelIoRecords(join(host.home, ".spark/cli/debug"));
          return records.some(
            (record) =>
              record.querySource === "main_turn" &&
              JSON.stringify(record.request).includes("E2E_W99_LAG_RECOVERED") &&
              record.model.providerId === effective.providerId &&
              !record.error,
          );
        },
        { timeout: 30000, timeoutMsg: "重新提交没有发出 Team 请求" },
      );
    } finally {
      await host.dispose();
    }
  });
});

type ModelIoRecord = {
  querySource?: string;
  model: { providerId: string; modelId: string };
  request: { body?: unknown };
  error?: unknown;
};

async function logWorkerFailure(
  host: Awaited<ReturnType<typeof createWorkerSelectionIntegration>>,
  target: { workspacePath: string; sessionId: string },
  marker: string,
) {
  const snapshot = await host.agent.readSession(target);
  const events = await host.agent.readSessionEvents(target);
  const records = await readModelIoRecords(join(host.home, ".spark/cli/debug"));
  console.log(
    "E2E_WORKER_FAILURE",
    JSON.stringify({
      marker,
      status: snapshot.session.status,
      messageCount: snapshot.messages.length,
      failures: events.filter((event) => event.type === "turn.failed"),
      requests: records
        .filter((record) => JSON.stringify(record.request).includes(marker))
        .map((record) => ({ model: record.model, error: record.error })),
    }),
  );
}

async function readModelIoRecords(
  debugDir = join(getE2EAppDataPaths().storageRoot, "cli", "debug"),
): Promise<ModelIoRecord[]> {
  const records: ModelIoRecord[] = [];
  for (const file of await readdir(debugDir).catch(() => [])) {
    if (!file.startsWith("model-io-") || !file.endsWith(".jsonl")) continue;
    for (const line of (await readFile(join(debugDir, file), "utf8")).split("\n")) {
      if (line.trim()) records.push(JSON.parse(line) as ModelIoRecord);
    }
  }
  return records;
}
