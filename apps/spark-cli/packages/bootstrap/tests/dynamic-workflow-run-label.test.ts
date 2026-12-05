/**
 * The fallback chain of run display labels (docs/dynamic-workflow/launch.md "`ListWorkflowRuns`").
 *
 * The object under test is a pure function, and it **deliberately lives in its own module**: the list face and the detail face must use the same chain
 * (one run showing different names in two places is the hardest-to-catch, most trust-damaging kind of inconsistency), and a pure function
 * must sit in its own module for this test to import it directly - the run service itself drags a whole AgentRuntime dependency chain.
 */

import { describe, expect, it } from "vitest";
import {
  DYNAMIC_WORKFLOW_RUN_LABEL_MAX_CHARS,
  resolveDynamicWorkflowRunLabel,
} from "../src/app/dynamic-workflow-run-label.js";

const RUN_ID = "dwfrun-0f2a";

describe("resolveDynamicWorkflowRunLabel", () => {
  it("name 命中即用它，labelSource 为 name", () => {
    expect(
      resolveDynamicWorkflowRunLabel({
        runId: RUN_ID,
        name: "nightly triage",
        scriptText: "return 1;",
      }),
    ).toEqual({ label: "nightly triage", labelSource: "name" });
  });

  it("name 缺席时取脚本的首个非空行，labelSource 为 script", () => {
    expect(
      resolveDynamicWorkflowRunLabel({
        runId: RUN_ID,
        scriptText: '\n\n   // triage the failing tests   \nconst a = agent("worker");',
      }),
    ).toEqual({ label: "// triage the failing tests", labelSource: "script" });
  });

  it("首行按 80 字符截断", () => {
    const line = "x".repeat(200);
    const { label } = resolveDynamicWorkflowRunLabel({ runId: RUN_ID, scriptText: line });
    expect(label).toHaveLength(DYNAMIC_WORKFLOW_RUN_LABEL_MAX_CHARS);
    expect(label).toBe("x".repeat(DYNAMIC_WORKFLOW_RUN_LABEL_MAX_CHARS));
  });

  // Script text is external input written by the model; string literals may contain emoji. When truncation lands mid-surrogate-pair, rather lose one
  // code unit - a lone surrogate is neither legal text nor safe for downstream JSON codecs on some runtimes
  // (same treatment as create-workflow boundGraphText and the port payload bounding).
  it("截断不留下孤立代理项", () => {
    const line = `${"a".repeat(DYNAMIC_WORKFLOW_RUN_LABEL_MAX_CHARS - 1)}😀tail`;
    const { label } = resolveDynamicWorkflowRunLabel({ runId: RUN_ID, scriptText: line });
    expect(label).toBe("a".repeat(DYNAMIC_WORKFLOW_RUN_LABEL_MAX_CHARS - 1));
  });

  it("空白 name 视为没起名，退回脚本首行", () => {
    expect(
      resolveDynamicWorkflowRunLabel({ runId: RUN_ID, name: "   ", scriptText: "return 7;" }),
    ).toEqual({ label: "return 7;", labelSource: "script" });
  });

  // Theoretically impossible (submit always carries scriptText), but the read face must never give an empty label because of it: a bare runId is at least
  // locatable, while an empty string is an unclickable blank row in the list.
  it("name 与脚本都缺席时退回 runId，labelSource 仍是 script", () => {
    expect(resolveDynamicWorkflowRunLabel({ runId: RUN_ID })).toEqual({
      label: RUN_ID,
      labelSource: "script",
    });
    expect(resolveDynamicWorkflowRunLabel({ runId: RUN_ID, scriptText: "  \n\t\n " })).toEqual({
      label: RUN_ID,
      labelSource: "script",
    });
  });
});
