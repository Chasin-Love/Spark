/**
 * world-read argument validation (driver side). See docs/execution-engine.md "World reads"
 * and "Boundary B: the driver port".
 *
 * Boundary A `worldRead(siteId, op, args)` carries a **positional argument array**: lowering packs it verbatim, blind to op,
 * blind to arity, so the gate of "how many arguments of what type each op needs" lives only on the driver side
 * (the spec "Driver owns arity and validation"). Here the port is called directly, not through a script: the facade type signature
 * blocks malformed calls at compile time, and what this defense guards against is exactly wiring errors beyond compile time - the wire protocol, lowering,
 * or forgetting to wire a newly added op in the driver.
 *
 * Why a standalone file instead of merging into workflow-driver.test.ts: that suite imports
 * `@spark/core` (the real AgentRuntime) at runtime via helpers. This file only touches the driver port itself (only type imports
 * of `@spark/core`), so it depends on nothing model-side.
 */

import { describe, expect, it } from "vitest";
import type { ExecutionPort, FileSystemPort } from "@spark/contracts";
import { InMemoryJournalStore, type WorkflowReportSink } from "@spark/dynamic-workflow";
import { createWorkflowEscalationRegistry } from "../src/app/workflow-escalation-registry.js";
import { createAgentRuntimeWorkflowDriver } from "../src/app/workflow-driver.js";

/** Minimal in-memory fs port: only the two methods world-read uses implemented; everything else fails on touch. */
function stubFileSystemPort(glob: string[], read: string): FileSystemPort {
  const unsupported = (name: string) => () => {
    throw new Error(`stubFileSystemPort.${name} 不应被 world-read 触及`);
  };
  return {
    async searchFiles(request: { path: string; pattern: string }) {
      return {
        path: request.path,
        pattern: request.pattern,
        durationMs: 0,
        files: glob,
        numFiles: glob.length,
        truncated: false,
      };
    },
    async readTextFile(request: { path: string }) {
      return {
        path: request.path,
        content: read,
        encoding: "utf-8",
        bytesRead: read.length,
        sizeBytes: read.length,
        truncated: false,
      };
    },
    createDirectory: unsupported("createDirectory"),
    stat: unsupported("stat"),
    readBinaryFile: unsupported("readBinaryFile"),
    readTextFileRange: unsupported("readTextFileRange"),
    writeTextFile: unsupported("writeTextFile"),
    removeFile: unsupported("removeFile"),
    listDirectory: unsupported("listDirectory"),
    searchText: unsupported("searchText"),
  } as unknown as FileSystemPort;
}

/**
 * The ExecutionPort placeholder in cases that never use subprocesses: fails on touch.
 *
 * executionPort in deps is **required** (see the field comment in workflow-driver.ts: optional would give a silently
 * degraded run path), so it cannot be omitted; and a throwing placeholder beats an empty implementation - it makes "this case actually ran
 * a git once" an explicit failure instead of an ignored empty result.
 */
function unsupportedExecutionPort(): ExecutionPort {
  return {
    run: () => {
      throw new Error("本用例不应触及 ExecutionPort（git.* world-read）");
    },
  };
}

/** The upward-reporting sink: argument validation never goes through the engine; any callback touched means a miswire. */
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

function makeDriver() {
  return createAgentRuntimeWorkflowDriver({
    journal: new InMemoryJournalStore(),
    emit: () => undefined,
    executionPort: unsupportedExecutionPort(),
    fileSystemPort: stubFileSystemPort(["a.ts"], "body"),
    escalationRegistry: createWorkflowEscalationRegistry(),
    cwd: process.cwd(),
    runId: "run",
    runtimeFactory: () => {
      throw new Error("实参校验不该创建 actor runtime");
    },
  })(noopSink());
}

describe("driver world-read argument validation", () => {
  it("passes well-formed positional args through to the fs port", async () => {
    await expect(makeDriver().executeWorldRead("glob", ["src/**"])).resolves.toEqual(["a.ts"]);
    await expect(makeDriver().executeWorldRead("read", ["a.ts"])).resolves.toBe("body");
  });

  it("rejects a missing argument with a structured DriverError (never a coerced path)", async () => {
    // `String(args[0])` would turn undefined into the path "undefined" and read it, reporting an ENOENT
    // that points nowhere near the real fault - so this must be a structured rejection naming the op and the argument.
    await expect(makeDriver().executeWorldRead("read", [])).rejects.toMatchObject({
      code: "DriverError",
    });
    await expect(makeDriver().executeWorldRead("read", [])).rejects.toThrow(/read/);
    await expect(makeDriver().executeWorldRead("read", [])).rejects.toThrow(/path/);
  });

  it("rejects a wrong-typed argument", async () => {
    await expect(makeDriver().executeWorldRead("glob", [42])).rejects.toMatchObject({
      code: "DriverError",
    });
    await expect(makeDriver().executeWorldRead("glob", [undefined])).rejects.toMatchObject({
      code: "DriverError",
    });
    await expect(makeDriver().executeWorldRead("glob", [["src/**"]])).rejects.toMatchObject({
      code: "DriverError",
    });
  });

  it("rejects extra arguments (only a wiring fault can produce them)", async () => {
    // The facade `glob(pattern: string)` rejects extra arguments at compile time, so extra args at runtime
    // mean lowering / the wire protocol went wrong; silently ignoring them would hide a locatable bug as a semantically vague read.
    await expect(makeDriver().executeWorldRead("glob", ["src/**", "extra"])).rejects.toMatchObject({
      code: "DriverError",
    });
  });

  it("rejects rather than throwing synchronously (so the node settles as failed)", async () => {
    // A synchronous throw would escape engine.worldRead - the engine `.then(...)` only after admission lands in the journal,
    // leaving a forever-running node. executeWorldRead must therefore be async.
    const driver = makeDriver();
    let promise: Promise<unknown> | undefined;
    let threwSynchronously = false;
    try {
      promise = driver.executeWorldRead("glob", []);
    } catch {
      threwSynchronously = true;
    }
    expect(threwSynchronously).toBe(false);
    await expect(promise).rejects.toMatchObject({ code: "DriverError" });
  });
});
