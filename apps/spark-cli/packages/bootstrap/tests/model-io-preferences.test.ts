import { describe, expect, it, vi } from "vitest";
import { sparkWorkspaceUpdateModelIoPreferencesResultSchema } from "@spark/shared";
import { updateModelIoPreferences } from "../src/forge-protocol/model-io-preferences.js";
import type { ForgeProtocolAgentServerContext } from "../src/forge-protocol/server-types.js";
import { createFakeApp } from "./helpers/fake-forge-app.js";

const workspace = {
  workspacePath: "/workspace/app",
  workspaceKey: "/workspace/app",
};

describe("ModelIO runtime preferences", () => {
  it("applies full retention to resident apps and caches it for future apps", async () => {
    const setModelIoFullRetentionEnabled = vi.fn();
    const context = {
      appRuntimePreferences: {
        askUserQuestionAutoResolutionEnabled: true,
        modelIoFullRetentionEnabled: false,
        offPeakToolEnabled: false,
      },
      sessions: new Map([
        [
          "sess_model_io",
          {
            app: createFakeApp(undefined, { setModelIoFullRetentionEnabled }),
          },
        ],
      ]),
    } as unknown as ForgeProtocolAgentServerContext;

    const result = sparkWorkspaceUpdateModelIoPreferencesResultSchema.parse(
      await updateModelIoPreferences(context, {
        workspace,
        preferences: { fullRetentionEnabled: true },
      }),
    );

    expect(result).toEqual({
      workspace,
      fullRetentionEnabled: true,
      // When not passed, the protocol defaults apply (sparkModelIoPreferencesSchema): recording off, gitContext on.
      recordingEnabled: false,
      gitContextEnabled: true,
      updatedSessionCount: 1,
    });
    expect(context.appRuntimePreferences.modelIoFullRetentionEnabled).toBe(true);
    expect(setModelIoFullRetentionEnabled).toHaveBeenCalledWith(true);
  });
});
