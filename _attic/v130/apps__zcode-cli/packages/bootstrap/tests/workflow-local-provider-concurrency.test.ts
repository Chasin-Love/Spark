import { describe, expect, it } from "vitest";
import {
  createWorkflowConcurrencyGovernor,
  isLoopbackBaseUrl,
  WORKFLOW_LOCAL_PROVIDER_CONCURRENCY,
} from "../src/app/workflow-concurrency-governor.js";

describe("local provider concurrency", () => {
  it("detects loopback base URLs", () => {
    expect(isLoopbackBaseUrl("http://localhost:11434/v1")).toBe(true);
    expect(isLoopbackBaseUrl("http://127.0.0.1:1234")).toBe(true);
    expect(isLoopbackBaseUrl("http://[::1]:8080")).toBe(true);
    expect(isLoopbackBaseUrl("https://api.example.com/v1")).toBe(false);
    expect(isLoopbackBaseUrl("not a url")).toBe(false);
    expect(isLoopbackBaseUrl(undefined)).toBe(false);
  });

  it("starts and caps a local provider bucket small, leaves remote buckets at the default", () => {
    const governor = createWorkflowConcurrencyGovernor({
      defaultConcurrency: 8,
      isLocalProvider: (id) => id === "ollama",
    });
    governor.setRunBound("r1", 8); // the default itself is not a request
    for (let i = 0; i < 20; i++) governor.tryAdmit("r1", "ollama/qwen");
    for (let i = 0; i < 20; i++) governor.tryAdmit("r1", "cloud/big");
    expect(governor.snapshot("ollama/qwen")).toMatchObject({
      cap: WORKFLOW_LOCAL_PROVIDER_CONCURRENCY,
      inFlight: WORKFLOW_LOCAL_PROVIDER_CONCURRENCY,
    });
    expect(governor.snapshot("cloud/big")).toMatchObject({ cap: 8, inFlight: 8 });
  });

  it("still honors an explicit higher run bound on a local provider", () => {
    const governor = createWorkflowConcurrencyGovernor({
      defaultConcurrency: 8,
      isLocalProvider: () => true,
    });
    governor.tryAdmit("r1", "ollama/qwen");
    governor.setRunBound("r1", 12);
    expect(governor.snapshot("ollama/qwen")!.growthLimit).toBe(12);
  });
});
