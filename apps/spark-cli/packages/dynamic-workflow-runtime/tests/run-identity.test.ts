/**
 * The run identity `run` reaches the sandbox through the **real entry**: runWorkflowScript -> ChildPayload -> vm context.
 *
 * Same chain as args (options -> payload, payload -> sandbox global, BOOTSTRAP’s `__host.run`,
 * lowering’s `run` -> `__host.run`); the symptom of a break is likewise `undefined` or ReferenceError, so run a real child process.
 * On resume, the predecessor id read back from the journal is guarded by bootstrap’s run service test.
 */

import { describe, expect, it } from "vitest";
import { InMemoryJournalStore } from "@spark/dynamic-workflow";
import { runWorkflowScript } from "../src/index.js";
import { AutoDriver } from "./auto-driver.js";
import { askSpecsFor, TEST_CWD } from "./helpers.js";

function baseOptions(scriptText: string, journal: InMemoryJournalStore, runId: string) {
  const driver = new AutoDriver(journal, {});
  return {
    scriptText,
    cwd: TEST_CWD,
    runId,
    caps: { maxConcurrency: 16 },
    askSpecs: askSpecsFor(scriptText),
    validate: () => [],
    makeDriver: (sink: Parameters<typeof driver.attach>[0]) => {
      driver.attach(sink);
      return driver;
    },
    timeoutMs: 20000,
  };
}

describe("run identity in the sandbox", () => {
  it("gives the script its run id and the run it amends", async () => {
    const journal = new InMemoryJournalStore();
    const script = "return [run.id, run.resumedFrom];";

    const settlement = await runWorkflowScript({
      ...baseOptions(script, journal, "dwfrun-b"),
      resumedFrom: "dwfrun-a",
    });

    expect(settlement).toEqual({ status: "completed", artifact: ["dwfrun-b", "dwfrun-a"] });
  });

  it("leaves resumedFrom absent for a run that amends nothing, and freezes the object", async () => {
    const journal = new InMemoryJournalStore();
    const script = [
      "const before = run.id;",
      "try { (run as { id: string }).id = 'changed'; } catch { /* strict-mode TypeError */ }",
      'return [before, run.id, "resumedFrom" in run, Object.isFrozen(run)];',
    ].join("\n");

    const settlement = await runWorkflowScript(baseOptions(script, journal, "dwfrun-only"));

    expect(settlement).toEqual({
      status: "completed",
      artifact: ["dwfrun-only", "dwfrun-only", false, true],
    });
  });
});
