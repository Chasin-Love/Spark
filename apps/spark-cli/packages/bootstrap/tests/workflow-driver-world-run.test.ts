/**
 * Driver-side execution of world.run (docs/dynamic-workflow/authoring.md). Same shape as
 * workflow-driver-world-read-args.test.ts: only the driver port itself is touched, no script, no engine
 * - facade type signatures and compile-time literal rules intercept upstream; what is guarded here is wiring errors beyond compile time,
 * and the mapping contract of "execution result -> value / rejection".
 */

import { describe, expect, it } from "vitest";
import type { ExecutionPort, ExecutionResult, FileSystemPort } from "@spark/contracts";
import { InMemoryJournalStore, type WorkflowReportSink } from "@spark/dynamic-workflow";
import { createWorkflowEscalationRegistry } from "../src/app/workflow-escalation-registry.js";
import { createAgentRuntimeWorkflowDriver } from "../src/app/workflow-driver.js";

/** A fail-on-touch fs port: world.run should not touch the filesystem. */
function unsupportedFileSystemPort(): FileSystemPort {
  return new Proxy({} as FileSystemPort, {
    get(_target, name) {
      return () => {
        throw new Error(`fileSystemPort.${String(name)} 不应被 world.run 触及`);
      };
    },
  });
}

function noopSink(): WorkflowReportSink {
  const unexpected = (name: string) => (): never => {
    throw new Error(`noopSink.${name} 不应被触及`);
  };
  return {
    askSubmitAttempted: unexpected("askSubmitAttempted"),
    askTurnEnded: unexpected("askTurnEnded"),
    askProgress: unexpected("askProgress"),
    askStats: unexpected("askStats"),
    askFailed: unexpected("askFailed"),
  };
}

interface RecordedRun {
  file: string;
  args: string[] | undefined;
  cwd: string | undefined;
  timeoutMs: number | undefined;
  maxInlineBytes: number | undefined;
  tailBytes: number | undefined;
}

/** An ExecutionPort stub recording requests and replaying configured results. */
function stubExecutionPort(result: Partial<ExecutionResult>): {
  port: ExecutionPort;
  calls: RecordedRun[];
} {
  const calls: RecordedRun[] = [];
  const stream = (text: string) => ({ text, bytes: Buffer.byteLength(text, "utf8"), truncated: false });
  const full: ExecutionResult = {
    status: "completed",
    exitCode: 0,
    stdout: stream(""),
    stderr: stream(""),
    durationMs: 1,
    timedOut: false,
    cancelled: false,
    startedAt: new Date(0),
    completedAt: new Date(1),
    ...result,
  } as ExecutionResult;
  return {
    calls,
    port: {
      run: async (request) => {
        const command = request.command;
        calls.push({
          file: command.mode === "argv" ? command.file : `(shell) ${command.command}`,
          args: command.mode === "argv" ? command.args : undefined,
          cwd: request.cwd,
          timeoutMs: request.timeoutMs,
          maxInlineBytes: request.outputLimit?.maxInlineBytes,
          tailBytes: request.outputLimit?.tailBytes,
        });
        return full;
      },
    } as ExecutionPort,
  };
}

const CAP = 16 * 1024 * 1024;

function makeDriver(executionPort: ExecutionPort) {
  return createAgentRuntimeWorkflowDriver({
    journal: new InMemoryJournalStore(),
    emit: () => undefined,
    fileSystemPort: unsupportedFileSystemPort(),
    executionPort,
    escalationRegistry: createWorkflowEscalationRegistry(),
    cwd: "/workspace/root",
    runtimeFactory: () => {
      throw new Error("runtimeFactory 不应被 world.run 触及");
    },
  })(noopSink());
}

describe("workflow driver — world.run", () => {
  it("passes argv, cwd, default 300s timeout and cap+1 output limit to the port", async () => {
    const { port, calls } = stubExecutionPort({ exitCode: 0, stdout: { text: "ok", bytes: 2, truncated: false } as never });
    const driver = makeDriver(port);
    const value = await driver.executeWorldRead("run", ["lean", ["--make", "a.lean"]]);
    expect(value).toEqual({ exitCode: 0, stdout: "ok", stderr: "" });
    expect(calls).toEqual([
      {
        file: "lean",
        args: ["--make", "a.lean"],
        cwd: "/workspace/root",
        timeoutMs: 300_000,
        maxInlineBytes: CAP + 1,
        tailBytes: undefined,
      },
    ]);
  });

  it("honours opts.timeoutMs with no upper clamp (long-running tests are in-contract)", async () => {
    const { port, calls } = stubExecutionPort({});
    const driver = makeDriver(port);
    await driver.executeWorldRead("run", ["lake", ["build"], { timeoutMs: 3_600_000 }]);
    expect(calls[0]?.timeoutMs).toBe(3_600_000);
  });

  it("returns a nonzero exit as a value, not a rejection (the gating loop's normal case)", async () => {
    const { port } = stubExecutionPort({
      status: "failed",
      exitCode: 2,
      stderr: { text: "proof failed", bytes: 12, truncated: false } as never,
    });
    const driver = makeDriver(port);
    await expect(driver.executeWorldRead("run", ["lean", ["a.lean"]])).resolves.toEqual({
      exitCode: 2,
      stdout: "",
      stderr: "proof failed",
    });
  });

  it("rejects a timeout as a catchable DriverError naming the wall clock", async () => {
    const { port } = stubExecutionPort({
      status: "timed_out",
      timedOut: true,
      error: { type: "timeout", message: "Command timed out" },
    });
    const driver = makeDriver(port);
    await expect(driver.executeWorldRead("run", ["lake", ["build"]])).rejects.toMatchObject({
      code: "DriverError",
      message: expect.stringContaining("300000ms"),
    });
  });

  it("rejects spawn errors as DriverError (the observation never ran)", async () => {
    const { port } = stubExecutionPort({
      status: "spawn_error",
      error: { type: "spawn_error", message: "ENOENT: lean not found" },
    });
    const driver = makeDriver(port);
    await expect(driver.executeWorldRead("run", ["lean", []])).rejects.toMatchObject({
      code: "DriverError",
      message: expect.stringContaining("ENOENT"),
    });
  });

  it("runs whatever command the compiled script hands it: there is no runtime allowlist", async () => {
    // Authorization lives only at compile time (9003 literal + confirm window). The driver once held a second command-set recheck collected at launch,
    // and commands newly appearing in a completed function body were wrongly rejected (item 2 of the workflow-world-read.ts file header); here pinned:
    // "the driver holds no second list" - a command absent at launch still executes.
    const { port, calls } = stubExecutionPort({});
    const driver = makeDriver(port);
    await expect(driver.executeWorldRead("run", ["echo", ["hi"]])).resolves.toMatchObject({
      exitCode: 0,
    });
    expect(calls.map((call) => call.file)).toEqual(["echo"]);
  });

  it("accepts exactly cap bytes in full mode (the +1 probe tells 'exactly' from 'over')", async () => {
    // The text content is irrelevant to this assertion; only bytes / truncated are checked; no real 16 MiB string is built.
    const { port } = stubExecutionPort({
      stdout: { text: "x", bytes: CAP, truncated: false } as never,
    });
    const driver = makeDriver(port);
    await expect(driver.executeWorldRead("run", ["node", []])).resolves.toMatchObject({
      stdout: "x",
    });
  });

  it("rejects stdout over the 16 MiB cap with actionable guidance (cap+1 probe)", async () => {
    const { port } = stubExecutionPort({
      stdout: { text: "x", bytes: CAP + 1, truncated: false } as never,
    });
    const driver = makeDriver(port);
    await expect(driver.executeWorldRead("run", ["node", ["-e", "spam"]])).rejects.toMatchObject({
      code: "WorldReadCapExceeded",
      message: expect.stringMatching(/stdout[\s\S]*output: \{ tail: n \}/u),
    });
  });

  it("rejects stderr over the cap the same way", async () => {
    const { port } = stubExecutionPort({
      stderr: { text: "y", bytes: 1, truncated: true } as never,
    });
    const driver = makeDriver(port);
    await expect(driver.executeWorldRead("run", ["node", []])).rejects.toMatchObject({
      code: "WorldReadCapExceeded",
      message: expect.stringContaining("stderr"),
    });
  });

  it("validates argument shapes loudly, never coercing", async () => {
    const { port, calls } = stubExecutionPort({});
    const driver = makeDriver(port);
    const reject = (args: unknown[]) =>
      expect(driver.executeWorldRead("run", args)).rejects.toMatchObject({ code: "DriverError" });
    await reject([]);
    await reject([42]);
    await reject(["lean", "not-an-array"]);
    await reject(["lean", [1]]);
    await reject(["lean", [], "not-opts"]);
    await reject(["lean", [], { timeoutMs: 0 }]);
    await reject(["lean", [], { timeoutMs: 1.5 }]);
    await reject(["lean", [], {}, "extra"]);
    expect(calls).toEqual([]);
  });
});

describe("workflow driver — world.run output modes", () => {
  const huge = (tail?: string) =>
    ({ text: "", bytes: 10 * CAP, truncated: true, ...(tail === undefined ? {} : { tail }) }) as never;

  it("explicit output 'full' sends the same request as the default", async () => {
    const { port, calls } = stubExecutionPort({});
    const driver = makeDriver(port);
    await driver.executeWorldRead("run", ["lean", [], { output: "full" }]);
    expect(calls[0]).toMatchObject({ maxInlineBytes: CAP + 1, tailBytes: undefined });
  });

  it("discard asks for no inline bytes and returns empty streams whatever the process printed", async () => {
    const { port, calls } = stubExecutionPort({ stdout: huge(), stderr: huge() });
    const driver = makeDriver(port);
    await expect(
      driver.executeWorldRead("run", ["pnpm", ["test"], { output: "discard" }]),
    ).resolves.toEqual({ exitCode: 0, stdout: "", stderr: "" });
    expect(calls[0]).toMatchObject({ maxInlineBytes: 0, tailBytes: undefined });
  });

  it("discard still returns a nonzero exit as a value", async () => {
    const { port } = stubExecutionPort({ status: "failed", exitCode: 1, stdout: huge(), stderr: huge() });
    const driver = makeDriver(port);
    await expect(
      driver.executeWorldRead("run", ["pnpm", ["test"], { output: "discard" }]),
    ).resolves.toEqual({ exitCode: 1, stdout: "", stderr: "" });
  });

  it("tail asks the port for the last n bytes and returns them per stream", async () => {
    const { port, calls } = stubExecutionPort({
      status: "failed",
      exitCode: 2,
      stdout: huge("last out"),
      stderr: huge("last err"),
    });
    const driver = makeDriver(port);
    await expect(
      driver.executeWorldRead("run", ["pnpm", ["test"], { output: { tail: 4096 } }]),
    ).resolves.toEqual({ exitCode: 2, stdout: "last out", stderr: "last err" });
    expect(calls[0]).toMatchObject({ maxInlineBytes: 0, tailBytes: 4096 });
  });

  it("tail accepts n at both bounds (1 and the cap)", async () => {
    const { port, calls } = stubExecutionPort({ stdout: huge("x"), stderr: huge("") });
    const driver = makeDriver(port);
    await driver.executeWorldRead("run", ["node", [], { output: { tail: 1 } }]);
    await driver.executeWorldRead("run", ["node", [], { output: { tail: CAP } }]);
    expect(calls.map((call) => call.tailBytes)).toEqual([1, CAP]);
  });

  it("tail fails loudly when the port returns no tail (wiring error, not an empty stream)", async () => {
    const { port } = stubExecutionPort({ stdout: huge(), stderr: huge() });
    const driver = makeDriver(port);
    await expect(
      driver.executeWorldRead("run", ["node", [], { output: { tail: 8 } }]),
    ).rejects.toMatchObject({ code: "DriverError", message: expect.stringContaining("tail") });
  });

  it("rejects bad output shapes with an actionable DriverError before running anything", async () => {
    const { port, calls } = stubExecutionPort({});
    const driver = makeDriver(port);
    const reject = (output: unknown) =>
      expect(driver.executeWorldRead("run", ["lean", [], { output }])).rejects.toMatchObject({
        code: "DriverError",
        message: expect.stringContaining("opts.output"),
      });
    await reject("quiet");
    await reject(null);
    await reject([]);
    await reject({});
    await reject({ tail: 0 });
    await reject({ tail: -1 });
    await reject({ tail: 1.5 });
    await reject({ tail: "64" });
    await reject({ tail: CAP + 1 });
    await reject({ tail: 64, head: 64 });
    expect(calls).toEqual([]);
  });
});
