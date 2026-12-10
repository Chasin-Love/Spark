import { mkdtempSync } from "node:fs";
import type { FileHandle } from "node:fs/promises";
import { rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Readable, addAbortSignal } from "node:stream";
import { afterEach, describe, expect, it, vi } from "vitest";
import {
  readWorkspaceHookScriptStates,
  workspaceHooksConfigSchema,
  type WorkspaceHookSourceInput,
} from "@spark/shared/workspace-hook-discovery";

/**
 * CR-01 (!3691): the read budget of discovery used to be only a cancellation signal; stat/open/handle.stat did not respond to it,
 * so with a script on an unresponsive filesystem, session initialization and Settings loading waited forever.
 * Here hanging file operations are injected, asserting that after the budget expires it returns unverifiable and the late-opened handle is still closed.
 */

const hang = vi.hoisted(() => ({
  target: "" as "" | "stat" | "open" | "handleStat" | "stream",
  late: undefined as undefined | (() => void),
  lateHandleClosed: false,
  inFlightStats: 0,
  maxInFlightStats: 0,
}));

vi.mock("node:fs/promises", async (importOriginal) => {
  const actual = await importOriginal<typeof import("node:fs/promises")>();
  const never = () => new Promise<never>(() => undefined);
  return {
    ...actual,
    stat: (async (...args: Parameters<typeof actual.stat>) => {
      if (hang.target === "stat") return never();
      hang.inFlightStats += 1;
      hang.maxInFlightStats = Math.max(hang.maxInFlightStats, hang.inFlightStats);
      try {
        // Yields several event-loop rounds so concurrent reads have a chance to overlap.
        await new Promise((resolve) => setImmediate(resolve));
        return await actual.stat(...args);
      } finally {
        hang.inFlightStats -= 1;
      }
    }) as typeof actual.stat,
    open: (async (...args: Parameters<typeof actual.open>) => {
      if (hang.target === "open") {
        // Returns the handle only after the budget expires, simulating a late open.
        await new Promise<void>((resolve) => {
          hang.late = resolve;
        });
      }
      const handle = await actual.open(...args);
      if (hang.target === "open") {
        return Object.assign(Object.create(handle) as FileHandle, {
          close: async () => {
            hang.lateHandleClosed = true;
            await handle.close();
          },
        });
      }
      if (hang.target === "stream") {
        // The read stream hangs but responds to the cancellation signal (consistent with fs streams); handle close is recorded.
        return Object.assign(Object.create(handle) as FileHandle, {
          createReadStream: (options?: { signal?: AbortSignal }) => {
            const stream = new Readable({ read() {} });
            return options?.signal ? addAbortSignal(options.signal, stream) : stream;
          },
          close: async () => {
            hang.lateHandleClosed = true;
            await handle.close();
          },
        });
      }
      if (hang.target !== "handleStat") return handle;
      return Object.assign(Object.create(handle) as FileHandle, {
        stat: never,
        close: () => handle.close(),
      });
    }) as typeof actual.open,
  };
});

const roots: string[] = [];

afterEach(async () => {
  hang.target = "";
  hang.late = undefined;
  hang.lateHandleClosed = false;
  hang.inFlightStats = 0;
  hang.maxInFlightStats = 0;
  vi.useRealTimers();
  await Promise.all(roots.splice(0).map((root) => rm(root, { force: true, recursive: true })));
});

async function fixture(): Promise<{ workspace: string; sources: WorkspaceHookSourceInput[] }> {
  const { writeFile, mkdir } = await vi.importActual<typeof import("node:fs/promises")>(
    "node:fs/promises",
  );
  const workspace = mkdtempSync(join(tmpdir(), "forge-hook-script-deadline-"));
  roots.push(workspace);
  await mkdir(join(workspace, ".spark"), { recursive: true });
  await writeFile(join(workspace, "x.sh"), "echo hi\n", "utf8");
  const hooks = workspaceHooksConfigSchema.parse({
    enabled: true,
    events: { SessionStart: [{ hooks: [{ type: "process", command: "sh", args: ["x.sh"] }] }] },
  });
  return {
    workspace,
    sources: [
      {
        canonicalPath: join(workspace, ".spark", "config.json"),
        baseDir: workspace,
        discoveryOrder: 0,
        configFileKind: ".spark/config.json",
        explicitProjectConfig: false,
        editable: true,
        hooks,
      },
    ],
  };
}

describe("readWorkspaceHookScriptStates 截止时间（CR-01）", () => {
  it.each(["stat", "open", "handleStat"] as const)(
    "%s 挂起时预算到期返回 unverifiable，不无限等待",
    async (target) => {
      const { workspace, sources } = await fixture();
      vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
      hang.target = target;
      const pending = readWorkspaceHookScriptStates({ workspacePath: workspace, sources });
      await vi.advanceTimersByTimeAsync(5_000);
      const states = await pending;
      expect([...states.values()]).toEqual([{ kind: "unverifiable" }]);
    },
  );

  it("预算到期后才返回的句柄仍被关闭，迟到结果不改变已返回的状态", async () => {
    const { workspace, sources } = await fixture();
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
    hang.target = "open";
    const pending = readWorkspaceHookScriptStates({ workspacePath: workspace, sources });
    // Waits until the read truly enters open before advancing the deadline; otherwise, under parallel load, the deadline may fire before open,
    // the late open never starts, and handle close cannot be asserted (this once made this case fail when run with files in parallel).
    await vi.waitFor(() => expect(hang.late).toBeDefined());
    await vi.advanceTimersByTimeAsync(5_000);
    const states = await pending;
    expect([...states.values()]).toEqual([{ kind: "unverifiable" }]);

    hang.late?.();
    await vi.waitFor(() => expect(hang.lateHandleClosed).toBe(true));
    expect([...states.values()]).toEqual([{ kind: "unverifiable" }]);
  });

  it("读取流挂起时预算到期返回 unverifiable，句柄被关闭", async () => {
    const { workspace, sources } = await fixture();
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
    hang.target = "stream";
    const pending = readWorkspaceHookScriptStates({ workspacePath: workspace, sources });
    await vi.advanceTimersByTimeAsync(5_000);
    expect([...(await pending).values()]).toEqual([{ kind: "unverifiable" }]);
    await vi.waitFor(() => expect(hang.lateHandleClosed).toBe(true));
  });
});

/**
 * Sixth-round verification item: with many different scripts, limit the number of simultaneously open files, avoiding EMFILE affecting other in-process I/O.
 * When handle.stat hangs, the handle cannot be force-closed (fstat is not cancelable); each hanging file occupies at most one handle,
 * and the number of hanging reads is bounded by the same concurrency cap; this is written into the spec, not asserted here.
 */
describe("readWorkspaceHookScriptStates 并发上限", () => {
  it("同时进行的读取不超过上限，全部结果正确", async () => {
    const { writeFile, mkdir } = await vi.importActual<typeof import("node:fs/promises")>(
      "node:fs/promises",
    );
    const workspace = mkdtempSync(join(tmpdir(), "forge-hook-script-many-"));
    roots.push(workspace);
    await mkdir(join(workspace, "s"), { recursive: true });
    const hookList = [];
    for (let index = 0; index < 40; index += 1) {
      await writeFile(join(workspace, "s", `h${index}.sh`), `echo ${index}\n`, "utf8");
      hookList.push({ type: "process", command: "sh", args: [`s/h${index}.sh`] });
    }
    const hooks = workspaceHooksConfigSchema.parse({
      enabled: true,
      events: { SessionStart: [{ hooks: hookList }] },
    });
    const states = await readWorkspaceHookScriptStates({
      workspacePath: workspace,
      sources: [
        {
          canonicalPath: join(workspace, ".spark", "config.json"),
          baseDir: workspace,
          discoveryOrder: 0,
          configFileKind: ".spark/config.json",
          explicitProjectConfig: false,
          editable: true,
          hooks,
        },
      ],
    });
    expect(states.size).toBe(40);
    expect([...states.values()].every((state) => state.kind === "file")).toBe(true);
    expect(hang.maxInFlightStats).toBeGreaterThan(1);
    expect(hang.maxInFlightStats).toBeLessThanOrEqual(8);
  });
});
