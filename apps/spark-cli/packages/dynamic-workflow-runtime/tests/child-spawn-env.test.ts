/**
 * Sandbox child-process spawn env contract: must explicitly carry `ELECTRON_RUN_AS_NODE=1` and inherit the parent process env.
 *
 * Bug root cause (2026-08-19 desktop live test): on desktop the agent process is run by the Electron Helper
 * (process.execPath points at the Helper), and at CLI startup ELECTRON_RUN_AS_NODE gets sanitized out of its own
 * process.env (shared/runtimeEnv.ts, to stop Bash/MCP child processes from inheriting it by mistake).
 * The harness used to spawn the child without env -> inherits the already-cleaned env -> the Electron Helper never enters
 * Node mode, starts as a full Electron/Chromium app and sticks at GPU initialization: the child stays alive but forever
 * silent, and the run sticks at run-started (no node/actor in the journal, no failure settlement). The fix matches
 * official-plugin-runtime.ts: the spawn env explicitly carries ELECTRON_RUN_AS_NODE=1
 * (the variable is inert under plain Node, no side effects).
 *
 * Both assertions are required: asserting only the flag would miss the wrong fix "env is only the flag, PATH and other inherited entries dropped";
 * asserting only inheritance would miss the flag itself.
 */

import { afterEach, describe, expect, it, vi } from "vitest";
import type { spawn as spawnType } from "node:child_process";
import { runWorkflowScript } from "../src/index.js";
import { AutoDriver } from "./auto-driver.js";
import { askSpecsFor, TEST_CWD } from "./helpers.js";
import { InMemoryJournalStore } from "@spark/dynamic-workflow";

// Wrap the real spawn: intercept only options, the child starts as usual - bridging and settlement all go through the real path.
const spawnCalls: Array<{ options: Record<string, unknown> }> = [];
vi.mock("node:child_process", async (importOriginal) => {
  const actual = await importOriginal<typeof import("node:child_process")>();
  const wrapped: typeof spawnType = ((...args: Parameters<typeof spawnType>) => {
    spawnCalls.push({ options: (args[2] ?? {}) as Record<string, unknown> });
    return actual.spawn(...args);
  }) as typeof spawnType;
  return { ...actual, spawn: wrapped };
});

const SCRIPT = ['const a = agent("a");', 'const r = await a.ask("hello");', "return r;"].join("\n");
const CANARY_KEY = "DWF_SPAWN_ENV_CANARY";

afterEach(() => {
  delete process.env[CANARY_KEY];
  spawnCalls.length = 0;
});

describe("sandbox child spawn env", () => {
  it("spawns the child with ELECTRON_RUN_AS_NODE=1 and the inherited parent env", async () => {
    process.env[CANARY_KEY] = "inherited";

    const journal = new InMemoryJournalStore();
    const driver = new AutoDriver(journal, { asks: { "ask#1": () => ({ type: "text", finalText: "hi" }) } });
    const settlement = await runWorkflowScript({
    cwd: TEST_CWD,
      scriptText: SCRIPT,
      runId: "run",
      caps: { maxConcurrency: 16 },
      askSpecs: askSpecsFor(SCRIPT),
      validate: () => [],
      makeDriver: (sink) => {
        driver.attach(sink);
        return driver;
      },
      timeoutMs: 20000,
    });

    // The real chain still runs to completion - a wrong env (say, clobbering PATH) surfaces here as a failure settlement.
    expect(settlement).toEqual({ status: "completed", artifact: "hi" });

    expect(spawnCalls).toHaveLength(1);
    const env = spawnCalls[0]?.options.env as Record<string, string | undefined> | undefined;
    expect(env).toBeDefined();
    expect(env?.ELECTRON_RUN_AS_NODE).toBe("1");
    expect(env?.[CANARY_KEY]).toBe("inherited");
  });
});
