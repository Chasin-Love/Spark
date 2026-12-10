import { afterEach, describe, expect, it } from "vitest";
import { createSessionId } from "@spark/contracts";
import { createRegistryBackedTestApp } from "../helpers/registry-backed-test-app.js";

import { cleanup, fixture, answer } from "./runtime-fixture.js";

afterEach(async () => {
  for (const close of cleanup.splice(0).reverse()) await close();
});

describe("CLI session control runtime", () => {
  it("reads non-owned persisted history by ID but never restores or writes it", async () => {
    const f = await fixture(async () => answer);
    const external = await createRegistryBackedTestApp({
      sessionId: createSessionId(),
      sessionStore: f.store,
      skipUserConfig: true,
      env: { SPARK_STORAGE_DIR: f.cwd },
      modelExecutor: { generateText: async () => answer },
      configuredDefaultModelSelection: { providerId: "zai", modelId: "glm-4.6" },
      runtimeConfig: { workingDirectory: f.cwd },
    });
    cleanup.push(async () => {
      await external.close?.();
    });
    await external.submitPrompt("external app or CLI owner");
    const ref = { ...f.ctx.rootSession, sessionId: external.sessionId };
    // A caller without read scope sees only the roots this process manages.
    expect(
      (await f.manager.control.listSessions(f.ctx, {})).sessions.map(
        (item) => item.session.sessionId,
      ),
    ).not.toContain(external.sessionId);
    // The standalone CLI assembly declares the local session library readable: other-process history can be listed and bodies read by ID, but only read is claimed.
    const reader = { ...f.ctx, readAnyLocalSession: true };
    const listed = (await f.manager.control.listSessions(reader, {})).sessions.find(
      (item) => item.session.sessionId === external.sessionId,
    );
    expect(listed).toMatchObject({ status: "unknown", availableActions: ["readSession"] });
    const read = await f.manager.control.readSession(reader, {
      sessionId: external.sessionId,
      view: "messages",
    });
    expect(read).toMatchObject({ view: "messages", session: { sessionId: external.sessionId } });
    expect(read.view === "messages" && read.messages.map((message) => message.text)).toContain(
      "external app or CLI owner",
    );
    for (const ctx of [f.ctx, reader])
      await expect(
        f.manager.control.sendToSession(ctx, {
          sessionId: external.sessionId,
          prompt: "do not restore",
          requestId: "external",
        }),
      ).rejects.toMatchObject({ code: "unavailable" });
    await expect(
      f.manager.control.sendToSession(reader, {
        session: ref,
        prompt: "do not restore",
        requestId: "external-ref",
      }),
    ).rejects.toMatchObject({ code: "unavailable" });
    // Reading restores no runtime and creates no owner for the target.
    expect(f.createRootApp).toHaveBeenCalledTimes(1);
  });
});
