/**
 * A deterministic model-side error stops the whole run (apps/spark-cli/packages/dynamic-workflow/docs/execution-engine.md "Terminal states"): the driver reports up
 * through `stopRun(ProviderStop)`, the engine settles no node, the script never sees it (`agent()` does not reject into a model
 * failure), every in-flight sibling ask is aborted, the settlement is stopped(provider), and a failure lands in the journal (resumable).
 */

import { describe, expect, it } from "vitest";
import { WorkflowError } from "@spark/dynamic-workflow";
import { runScript } from "./helpers.js";

const PROVIDER_STOP = new WorkflowError("ProviderStop", "Sign-in to BigModel expired.", {
  providerStop: {
    kind: "auth",
    reason: "auth_failed",
    providerId: "account:bigmodel-coding-plan",
    modelId: "GLM-5.3",
    providerCode: "1006",
    subagent: "ask#1@1",
    rawMessage: "[1006] token expired",
  },
});

describe("provider stop 过界", () => {
  it("脚本的 try/catch 拦不到它：run 以 stopped(provider) 停下，兄弟 ask 被 abort", async () => {
    const script = [
      'const a = agent("a", "You do things.");',
      'const b = agent("b", "You do things.");',
      "try {",
      '  await Promise.all([a.ask("go"), b.ask("go")]);',
      "} catch (e) {",
      '  return "caught";',
      "}",
      'return "done";',
    ].join("\n");

    const { settlement, journal, driver } = await runScript(script, {
      asks: {
        "ask#1": () => ({ type: "stop-run", error: PROVIDER_STOP }),
        // The sibling ask never answers: only a run-level abort can collect it.
        "ask#2": () => [],
      },
    });

    expect(settlement).toEqual({ status: "stopped", reason: "provider", error: PROVIDER_STOP });
    const run = journal.getRun("run");
    expect(run?.status).toBe("stopped");
    expect(run?.stopReason).toBe("provider");
    expect(run?.failure).toEqual(PROVIDER_STOP.toJSON());
    // Both in-flight asks are cancelled on the driver side; the nodes stay at the running record from admission (resume can rerun from it).
    expect(driver.cancels.map((c) => c.siteId).sort()).toEqual(["ask#1", "ask#2"]);
    expect(journal.getNode("run", "ask#1", 1)?.status).toBe("running");
    expect(journal.getNode("run", "ask#2", 1)?.status).toBe("running");
    const settled = driver.eventsOfType("run-settled");
    expect(settled).toEqual([
      {
        type: "run-settled",
        status: "stopped",
        stopReason: "provider",
        error: PROVIDER_STOP.toJSON(),
      },
    ]);
  });
});
