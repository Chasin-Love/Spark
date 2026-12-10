import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createSqliteSessionStore } from "@spark/adapters/storage";
import {
  SESSION_ENTRY_SESSION_FEATURES,
  getCurrentModelInvocationContext,
  type ModelRequestSessionFeature,
} from "@spark/contracts";
import { createRegistryBackedTestApp as createSparkApp } from "./helpers/registry-backed-test-app.js";

// The assembly-layer half of docs/design/v2/model/session-features-header.md: the builtin `/workflow` expansion point
// (the builtin prompt resolver of create-app.ts) stamps workflow_cmd, ahead of executeTurn, so the first model request of the round the command was typed
// carries it; with the gray gate closed and the command unexpanded, it is not stamped.

export async function withApp(
  runtimeConfig: Record<string, unknown>,
  run: (input: {
    app: Awaited<ReturnType<typeof createSparkApp>>;
    seen: Array<readonly ModelRequestSessionFeature[] | undefined>;
    sessionStore: Awaited<ReturnType<typeof createSqliteSessionStore>>;
  }) => Promise<void>,
): Promise<void> {
  const root = await mkdtemp(join(tmpdir(), "zcode-session-features-"));
  const sessionStore = await createSqliteSessionStore({ dbPath: ":memory:" });
  const seen: Array<readonly ModelRequestSessionFeature[] | undefined> = [];
  try {
    const app = await createSparkApp({
      env: {},
      modelExecutor: {
        async generateText() {
          seen.push(getCurrentModelInvocationContext()?.modelRequestSessionFeatures);
          return {
            finishReason: "stop",
            text: "ok",
            usage: { inputTokens: 1, outputTokens: 1, totalTokens: 2 },
          } as never;
        },
      },
      runtimeConfig: {
        workingDirectory: root,
        titleGeneration: { enabled: false },
        ...runtimeConfig,
      },
      sessionStore,
      skipUserConfig: true,
    });
    try {
      await run({ app, seen, sessionStore });
    } finally {
      await app.close();
    }
  } finally {
    sessionStore.close();
    await rm(root, { force: true, recursive: true });
  }
}

export async function featureEntries(
  sessionStore: Awaited<ReturnType<typeof createSqliteSessionStore>>,
  sessionId: string,
) {
  const entries = await sessionStore.sessionEntries?.({
    sessionID: sessionId as never,
    type: SESSION_ENTRY_SESSION_FEATURES,
  });
  return (entries ?? []).map((entry) => entry.data);
}
