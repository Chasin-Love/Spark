import {
  createBotsServiceHarness,
  createFeishuCallback,
  createFeishuConfig,
  createRecordingFeishuFetch,
  readBotSyntheticFixture,
  type RecordedRequest,
} from "#e2e/bots/helpers/bots-service-harness";

describe("BOT-E2E-DF-01 Feishu delivery diagnostics", () => {
  it("retains business errors, recovers delivery, and ignores unenabled group input", async () => {
    // Synthetic Feishu business rejection; verifies the client error chain, and does not pass off as a reproduction on a real tenant.
    const fixture = await readBotSyntheticFixture("feishu-delivery-error.json");
    expect(fixture.caseId).toBe("BOT-E2E-DF-01");
    const originalFetch = globalThis.fetch;
    const requests: RecordedRequest[] = [];
    const recordingFetch = createRecordingFeishuFetch(requests);
    let failed = true;
    globalThis.fetch = async (input, init) => {
      const response = await recordingFetch(input, init);
      if (failed && String(input).includes("/im/v1/messages?")) {
        return new Response(
          JSON.stringify({
            code: 230101,
            msg: "Sending messages to users is temporarily unavailable.",
            error: { log_id: "E2E_DELIVERY_LOG" },
          }),
        );
      }
      return response;
    };
    const harness = createBotsServiceHarness({ config: createFeishuConfig() });
    try {
      await expect(
        harness.service.handleProviderCallbackResponse(
          "feishu",
          createFeishuCallback("feishu-e2e", "/status"),
        ),
      ).rejects.toThrow("code=230101");
      const status = (await harness.service.getStatus()).botRuntime[0];
      expect(status?.deliveryError).toContain("code=230101");
      expect(status?.deliveryError).toContain("log_id=E2E_DELIVERY_LOG");
      expect(status?.status).not.toBe("error");
      const writes = requests.filter((request) => request.url.includes("/im/v1/messages?"));
      expect(writes.length).toBeGreaterThan(0);
      expect(writes.every((request) => request.url.includes("receive_id_type=open_id"))).toBe(true);
      failed = false;
      const next = createFeishuCallback("feishu-e2e", "/status");
      next.event.message.message_id += "_recovery";
      await harness.service.handleProviderCallbackResponse("feishu", next);
      expect((await harness.service.getStatus()).botRuntime[0]?.deliveryError).toBeUndefined();
      const group = createFeishuCallback("feishu-e2e", "E2E_GROUP_UNSUPPORTED");
      group.event.message.chat_type = "group";
      group.event.message.message_id += "_group";
      const requestCountBeforeGroup = requests.length;
      const result = await harness.service.handleProviderCallbackResponse("feishu", group);
      // Group input that is not enabled and has no @ is silently ignored under the group admission contract, and the old "private chat only" prompt is no longer sent.
      expect(result.replies).toEqual([]);
      // Group admission reads group profiles and obtains service credentials; what is forbidden is IM writes such as sending messages/reactions, not authentication reads.
      expect(
        requests
          .slice(requestCountBeforeGroup)
          .filter((request) => request.method !== "GET" && request.url.includes("/im/")),
      ).toEqual([]);
      expect(harness.createTaskCalls).toHaveLength(0);
      expect(harness.sendPromptCalls).toHaveLength(0);
    } finally {
      harness.service.disposeAll();
      globalThis.fetch = originalFetch;
    }
  });
});
