/**
 * The dwf snippet service (the execution face of EvalWorkflowSnippet). See docs/dynamic-workflow/authoring.md.
 *
 * These cases walk the **real sandbox** (runWorkflowScript spawns a node subprocess, the runtime package e2e precedent),
 * but world reads land on an in-memory fs stub - what is under test is the service-layer orchestration: scratch facade compilation,
 * the diagnostics path, settlement mapping, logs capture, timeouts, artifact ceilings. The integration with the real file system is covered by
 * workflow-driver-world-read-args.test.ts and the runtime e2e.
 */

import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, describe, expect, it } from "vitest";
import type { ExecutionPort, FileSystemPort, TraceContext } from "@spark/contracts";
import { NodeExecutionAdapter } from "@spark/adapters/exec";
import { WORLD_RUN_LITERAL_CODE } from "@spark/dynamic-workflow";
import { createDynamicWorkflowSnippetService } from "../src/app/dynamic-workflow-snippet-service.js";
/**
 * A dedicated run cwd: the harness writes the entry file to `<cwd>/.spark/workflow-runs/<runId>.mjs` and keeps it;
 * using process.cwd() would leave archives in the package directory and let parallel test files overwrite each other entry files.
 */
const TEST_CWD: string = mkdtempSync(join(tmpdir(), "dwf-bootstrap-test-cwd-"));

/** A minimal in-memory fs port (mirroring the stub shape of workflow-driver-world-read-args.test.ts). */
function stubFileSystemPort(glob: string[], read: string, globHangs: boolean): FileSystemPort {
  const unsupported = (name: string) => () => {
    throw new Error(`stubFileSystemPort.${name} 不应被触及`);
  };
  return {
    async searchFiles(request: { path: string; pattern: string }) {
      // A world read that never answers: the only legal shape of a snippet "alive with nothing to do" is an in-flight host request
      // (same as HANG in runtime package tests/failures.test.ts); a bare never-resolving promise is judged stalled by the cell on the spot.
      if (globHangs) await new Promise<never>(() => {});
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

function unsupportedExecutionPort(): ExecutionPort {
  return {
    run: () => {
      throw new Error("本用例不应触及 ExecutionPort（git.* world-read）");
    },
  };
}

const trace: TraceContext = {
  traceId: "trace-snippet-test",
  spanId: "span-1",
  sessionId: "sess_test",
} as TraceContext;

function makeService(options?: { glob?: string[]; read?: string; globHangs?: boolean }) {
  return createDynamicWorkflowSnippetService({
    fileSystemPort: stubFileSystemPort(
      options?.glob ?? [],
      options?.read ?? "",
      options?.globHangs ?? false,
    ),
    executionPort: unsupportedExecutionPort(),
    availableParallelism: () => 4,
  });
}

function request(code: string, timeoutMs = 30_000) {
  return { code, cwd: TEST_CWD, timeoutMs, trace };
}

describe("dynamic workflow snippet service", () => {
  it("returns diagnostics for agent() without executing anything", async () => {
    const service = makeService();
    const result = await service.evalSnippet(request(`return await agent("a").ask("x");`));
    expect(result.kind).toBe("diagnostics");
    if (result.kind !== "diagnostics") return;
    expect(result.diagnostics[0]?.message).toContain("Cannot find name 'agent'");
  });

  it("runs a world-read + pure-logic snippet and returns the artifact", async () => {
    const service = makeService({ glob: ["b.ts", "a.ts", "a.test.ts"] });
    const result = await service.evalSnippet(
      request(
        `const paths = await files.glob("**/*.ts");\n` +
          `log(\`saw \${paths.length}\`);\n` +
          `return paths.filter((p) => p.endsWith(".test.ts"));`,
      ),
    );
    expect(result.kind).toBe("completed");
    if (result.kind !== "completed") return;
    // facade normalization: workspace-relative + lexicographic (the glob accident is pinned on the driver side; here the end-to-end shape is asserted).
    expect(result.artifact).toEqual(["a.test.ts"]);
    expect(result.logs).toEqual(["saw 3"]);
    expect(result.logsTruncated).toBe(false);
  });

  it("returns completed without artifact when the snippet has no return", async () => {
    const service = makeService();
    const result = await service.evalSnippet(request(`log("side quest only");`));
    expect(result.kind).toBe("completed");
    if (result.kind !== "completed") return;
    expect("artifact" in result).toBe(false);
    expect(result.logs).toEqual(["side quest only"]);
  });

  it("maps a script throw to a structured failure with the sandbox message", async () => {
    const service = makeService();
    const result = await service.evalSnippet(request(`throw new Error("boom from snippet");`));
    expect(result.kind).toBe("failed");
    if (result.kind !== "failed") return;
    expect(result.error.code).toBe("DriverError");
    expect(result.error.message).toContain("boom from snippet");
  });

  it("kills the sandbox on wall-clock timeout and fails structurally", async () => {
    // Hanging on a never-answering world read: the request is in flight, the cell will not judge it stalled, and only the wall clock can end it.
    const service = makeService({ globHangs: true });
    const result = await service.evalSnippet(request(`await files.glob("**");`, 1_000));
    expect(result.kind).toBe("failed");
    if (result.kind !== "failed") return;
    // A wall-clock timeout is a host-side failure: the engine settles stopped(interrupted) (apps/spark-cli/packages/dynamic-workflow/docs/execution-engine.md
    // decision 12); a snippet has no resume semantics, so the caller still gets a structured failure with code passing Interrupted through.
    expect(result.error.code).toBe("Interrupted");
    expect(result.error.message).toContain("1000ms");
  }, 20_000);

  it("fails a stalled snippet at once instead of waiting for the wall clock", async () => {
    // A never-resolving promise with no in-flight request is a stall (execution-engine.md "The vm cell" stall detection):
    // the cell ends the run as ScriptStalled, and the snippet gets a structured failure at once instead of hanging to the 30s timeout.
    const service = makeService();
    const result = await service.evalSnippet(request(`await new Promise(() => {});`, 30_000));
    expect(result.kind).toBe("failed");
    if (result.kind !== "failed") return;
    expect(result.error.code).toBe("DriverError");
    expect(result.error.message).toContain("Stalled");
  }, 10_000);

  it("rejects an oversized return value with ArtifactTooLarge", async () => {
    const service = makeService();
    const result = await service.evalSnippet(
      // A 300KB string artifact: beyond the 256KB serialization ceiling.
      request(`return "x".repeat(300 * 1024);`),
    );
    expect(result.kind).toBe("failed");
    if (result.kind !== "failed") return;
    expect(result.error.code).toBe("ArtifactTooLarge");
    expect(result.error.message).toContain("262144");
  });

  it("caps captured logs and marks truncation", async () => {
    const service = makeService();
    const result = await service.evalSnippet(
      request(`for (let i = 0; i < 120; i++) log("line " + i);`),
    );
    expect(result.kind).toBe("completed");
    if (result.kind !== "completed") return;
    expect(result.logs.length).toBe(100);
    expect(result.logsTruncated).toBe(true);
  });

  it("surfaces world-read cap rejections as catchable inside the snippet", async () => {
    // 2001 files exceed the files.glob 2000 ceiling: the service does not truncate; the script catches the structured refusal.
    const service = makeService({ glob: Array.from({ length: 2001 }, (_, i) => `f${i}.ts`) });
    const result = await service.evalSnippet(
      request(
        `try {\n  await files.glob("**");\n  return "no-cap";\n} catch (error) {\n` +
          `  return (error as { code?: string }).code ?? "caught";\n}`,
      ),
    );
    expect(result.kind).toBe("completed");
    if (result.kind !== "completed") return;
    expect(result.artifact).toBe("WorldReadCapExceeded");
  });
});

describe("dynamic workflow snippet service — world.run", () => {
  const outputRoot = mkdtempSync(join(tmpdir(), "dwf-snippet-world-run-"));
  afterAll(() => rmSync(outputRoot, { force: true, recursive: true }));

  function makeWorldRunService() {
    return createDynamicWorkflowSnippetService({
      fileSystemPort: stubFileSystemPort([], ""),
      // The real execution port: the e2e point of world.run is exactly "the same driver facing a real command".
      executionPort: new NodeExecutionAdapter({
        outputRootDir: outputRoot,
        processEnv: process.env as Record<string, string>,
      }) as unknown as ExecutionPort,
      availableParallelism: () => 4,
    });
  }

  it("runs a real command and hands the nonzero exit code back to script logic", async () => {
    const service = makeWorldRunService();
    const result = await service.evalSnippet(
      request(
        `const r = await world.run("node", ["-e", "console.log('hi'); process.exit(3)"]);\n` +
          `return { code: r.exitCode, out: r.stdout.trim() };`,
        30_000,
      ),
    );
    expect(result.kind).toBe("completed");
    if (result.kind !== "completed") return;
    // A non-zero exit is a value: the gating logic branches inside the script, not through exception control flow.
    expect(result.artifact).toEqual({ code: 3, out: "hi" });
  }, 30_000);

  it("rejects a non-literal cmd with the positioned world.run diagnostic", async () => {
    const service = makeWorldRunService();
    const result = await service.evalSnippet(
      request(`const cmd = "node";\nawait world.run(cmd, []);`),
    );
    expect(result.kind).toBe("diagnostics");
    if (result.kind !== "diagnostics") return;
    expect(result.diagnostics[0]?.code).toBe(WORLD_RUN_LITERAL_CODE);
    expect(result.diagnostics[0]?.line).toBe(2);
  });
});
