import { expect, it, vi } from "vitest";
// Large factory modules load in the preparation phase, keeping transform overhead out of the port-behavior case timeout budget.
import { createWorkspaceSparkApp } from "../src/forge-protocol/workspace-model-runtime.js";
import {
  ProtocolRequestError,
  type ForgeProtocolAgentServerContext,
} from "../src/forge-protocol/server-types.js";
import type { SparkAppOptions } from "../src/app/types.js";
import { SPARK_REPLY_LANGUAGE_REQUEST_TIMEOUT_MS, forgeProtocolMethods } from "@spark/shared";

const workspace = {
  workspacePath: "/work",
  workspaceIdentity: "local:/work",
  workspaceKey: "local:/work",
};
const input = { sessionId: "session", traceContext: { traceId: "test-trace" } };

async function readerWith(requestClient: ReturnType<typeof vi.fn>) {
  const createSparkApp = vi.fn(async (_options: Omit<SparkAppOptions, "providerRegistry">) => ({}));
  await createWorkspaceSparkApp(
    {
      deps: { createSparkApp },
      requestClient,
      notify: vi.fn(),
    } as unknown as ForgeProtocolAgentServerContext,
    workspace,
    {},
  );
  return createSparkApp.mock.calls[0]![0].readReplyLanguage!;
}

it("reads the Host reply language with a dedicated bounded request", async () => {
  const requestClient = vi.fn(async () => ({ language: "Português (Brasil)" }));
  const read = await readerWith(requestClient);
  const controller = new AbortController();
  await expect(read({ ...input, signal: controller.signal })).resolves.toBe("Português (Brasil)");
  expect(requestClient).toHaveBeenCalledWith(
    forgeProtocolMethods.sessionReadReplyLanguage,
    { sessionId: "session" },
    expect.anything(),
    expect.objectContaining({
      signal: controller.signal,
      timeoutMs: SPARK_REPLY_LANGUAGE_REQUEST_TIMEOUT_MS,
    }),
  );
});

it("passes an unset reply language through as null", async () => {
  const read = await readerWith(vi.fn(async () => ({ language: null })));
  await expect(read(input)).resolves.toBeNull();
});

it("leaves request failures to the runtime, which skips the announcement", async () => {
  const failure = new ProtocolRequestError(-32601, "Method not found");
  const read = await readerWith(
    vi.fn(async () => {
      throw failure;
    }),
  );
  await expect(read(input)).rejects.toBe(failure);
});
