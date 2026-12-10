/**
 * The runtime argument `args` reaches the sandbox through the **real entry**: runWorkflowScript -> ChildPayload -> vm context.
 *
 * Four joints on this chain can silently break (options -> payload, payload -> sandbox global, BOOTSTRAP’s
 * `__host.args`, lowering’s `args` -> `__host.args`), and the symptom of a break is the same: the script reads
 * `undefined` or throws ReferenceError outright. So what runs here is a real child process, not a stub.
 *
 * The other half (arguments landing in dwf_run.args_json, resume reading them back for replay) is guarded on one side by run-metadata’s assertions
 * and on the other by bootstrap’s resume test.
 */

import { describe, expect, it } from "vitest";
import { InMemoryJournalStore } from "@spark/dynamic-workflow";
import { runWorkflowScript } from "../src/index.js";
import { AutoDriver } from "./auto-driver.js";
import { askSpecsFor, TEST_CWD } from "./helpers.js";

const RUN = "run";

function baseOptions(scriptText: string, journal: InMemoryJournalStore) {
  const driver = new AutoDriver(journal, {});
  return {
    scriptText,
    cwd: TEST_CWD,
    runId: RUN,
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

describe("args in the sandbox", () => {
  it("delivers the validated bag to the script", async () => {
    const journal = new InMemoryJournalStore();
    const script = "return [String(args.target), Number(args.depth), args.deep];";

    const settlement = await runWorkflowScript({
    cwd: TEST_CWD,
      ...baseOptions(script, journal),
      args: { target: "packages/core", depth: 3, deep: { nested: true } },
    });

    expect(settlement).toEqual({
      status: "completed",
      artifact: ["packages/core", 3, { nested: true }],
    });
  });

  // Invariant 7: `args` is always defined. An inline run reading `args.x` must be a legal property read,
  // not a ReferenceError - exactly what the line encoding "{}" on payload absence guards.
  it("is an empty object, never undefined, for a run with no arguments", async () => {
    const journal = new InMemoryJournalStore();
    const script = "return [typeof args, Object.keys(args).length, args.missing === undefined];";

    const settlement = await runWorkflowScript(baseOptions(script, journal));

    expect(settlement).toEqual({ status: "completed", artifact: ["object", 0, true] });
  });

  it("journals the args alongside the rest of the run metadata", async () => {
    const journal = new InMemoryJournalStore();

    await runWorkflowScript({
    cwd: TEST_CWD,
      ...baseOptions("return String(args.who);", journal),
      args: { who: "ada" },
    });

    // resume reads this very copy: a run’s identity includes its arguments (invariant 6).
    expect(journal.getRun(RUN)?.args).toEqual({ who: "ada" });
  });

  it("leaves args off the run record entirely when the run had none", async () => {
    const journal = new InMemoryJournalStore();
    await runWorkflowScript(baseOptions("return 1;", journal));
    // An absent key, not `{}`: at the record level "no arguments" and "arguments are an empty bag" stay distinguishable.
    expect(journal.getRun(RUN)?.args).toBeUndefined();
  });

  // The freeze is **shallow** (child-source’s comment explains this boundary): top-level reassignment fails silently (in the non-strict
  // lowered body) or throws, while nested objects stay mutable. This pins the top-level half, and also pins "changes do not
  // penetrate back to the host" - the argument bag the host holds must not be rewritten by the script.
  it("freezes the top level of the bag", async () => {
    const journal = new InMemoryJournalStore();
    const script = [
      "const frozen = Object.isFrozen(args);",
      "let threw = false;",
      "try { (args as Record<string, unknown>).injected = 1; } catch { threw = true; }",
      "return [frozen, threw || args.injected === undefined];",
    ].join("\n");

    const settlement = await runWorkflowScript({
    cwd: TEST_CWD,
      ...baseOptions(script, journal),
      args: { original: 1 },
    });

    expect(settlement).toEqual({ status: "completed", artifact: [true, true] });
    // The host-side copy was not touched by the script.
    expect(journal.getRun(RUN)?.args).toEqual({ original: 1 });
  });
});
