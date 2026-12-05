/**
 * Sandbox security: the isolation contract of the vm.createContext evaluation unit ("The sandbox" in docs/execution-engine.md).
 * These scripts by design **cannot** pass the facade typecheck (they touch process/import directly), so the compiler is bypassed and the hand-written
 * lowered function bodies are fed to the harness directly - the vm contract itself is the object under test, and this is the legitimate way.
 */

import { createInterface } from "node:readline";
import { PassThrough } from "node:stream";
import vm from "node:vm";
import { describe, expect, it } from "vitest";
import { InMemoryJournalStore, type RunSettlement } from "@spark/dynamic-workflow";
import { CELL_STREAMS_BOOTSTRAP } from "../src/child-cell-streams.js";
import { childMain } from "../src/child-source.js";
import { runWorkflowScript } from "../src/index.js";
import { AutoDriver } from "./auto-driver.js";
import { TEST_CWD } from "./helpers.js";

/** Feed a hand-written lowered body directly (the only free identifier is `__host`), returning the settlement.*/
async function runLowered(lowered: string): Promise<RunSettlement> {
  const journal = new InMemoryJournalStore();
  const driver = new AutoDriver(journal);
  return runWorkflowScript({
    cwd: TEST_CWD,
    lowered,
    caps: { maxConcurrency: 4 },
    askSpecs: new Map(),
    validate: () => [],
    makeDriver: (sink) => {
      driver.attach(sink);
      return driver;
    },
    timeoutMs: 15000,
  });
}

/** Convenience: run a sandbox body that returns an expression directly, and take back the artifact.*/
async function evalInSandbox(expr: string): Promise<unknown> {
  const settlement = await runLowered(`return ${expr};`);
  expect(settlement.status).toBe("completed");
  return (settlement as { status: "completed"; artifact: unknown }).artifact;
}

describe("sandbox security — Node globals are absent", () => {
  it("process / fetch / require / globalThis.process are undefined", async () => {
    expect(await evalInSandbox('typeof process')).toBe("undefined");
    expect(await evalInSandbox('typeof fetch')).toBe("undefined");
    expect(await evalInSandbox('typeof require')).toBe("undefined");
    expect(await evalInSandbox('typeof globalThis.process')).toBe("undefined");
    expect(await evalInSandbox('typeof Buffer')).toBe("undefined");
    expect(await evalInSandbox('typeof global')).toBe("undefined");
  });

  it("ES intrinsics are present (curated globals, not a stripped realm)", async () => {
    expect(await evalInSandbox('typeof JSON')).toBe("object");
    expect(await evalInSandbox('typeof Promise')).toBe("function");
    expect(await evalInSandbox('Array.isArray([1,2])')).toBe(true);
  });
});

describe("sandbox security — dynamic import throws", () => {
  it("import() rejects with ERR_VM_DYNAMIC_IMPORT_CALLBACK_MISSING", async () => {
    const result = await evalInSandbox(
      '(await (async () => { try { await import("node:fs"); return "NO-THROW"; } catch (e) { return String(e && (e.code || e.name)); } })())',
    );
    expect(result).toContain("ERR_VM_DYNAMIC_IMPORT_CALLBACK_MISSING");
  });
});

describe("sandbox security — runtime nondeterminism bans (belt)", () => {
  it("Date.now() throws", async () => {
    expect(await evalInSandbox('(() => { try { Date.now(); return "NO"; } catch (e) { return e.message; } })()')).toContain(
      "Date.now()",
    );
  });

  it("argless new Date() throws; new Date(ms) is allowed", async () => {
    expect(await evalInSandbox('(() => { try { new Date(); return "NO"; } catch (e) { return e.message; } })()')).toContain(
      "argless new Date()",
    );
    // Construction with arguments still works (only the uncertainty-bearing no-arg form is banned).
    expect(await evalInSandbox("new Date(0).getTime()")).toBe(0);
  });

  it("Math.random() throws", async () => {
    expect(
      await evalInSandbox('(() => { try { Math.random(); return "NO"; } catch (e) { return e.message; } })()'),
    ).toContain("Math.random()");
  });
});

describe("sandbox security — eval binds to the same curated globals", () => {
  it('eval("process") sees undefined; eval("Date.now()") throws', async () => {
    // Dynamically created code binds the same curated globals: proof the isolation does not rely on statically rewriting the script text.
    expect(await evalInSandbox('eval("typeof process")')).toBe("undefined");
    expect(await evalInSandbox('(() => { try { eval("Date.now()"); return "NO"; } catch (e) { return "THREW"; } })()')).toBe(
      "THREW",
    );
  });
});

// Cross-realm escape regression (the boundary rules of "The vm cell" in execution-engine.md). Each entry is an escape path
// that once really worked: the script gets hold of any outer-realm function, `.constructor` is the outer Function,
// and `Function("return process")()` yields the host process - arbitrary command execution as the current user, past every approval gate.
// Assertions are always written as "the script cannot see the outer realm’s Function", not "process is unreachable", so no other exit slips by.
describe("sandbox security — realm boundary: no outer-realm function reaches the script", () => {
  /** Judge "is this value from the outer realm" into a string inside the cell; `Function` is the context’s own.*/
  const FOREIGN = "(v) => (typeof v === 'function' || (typeof v === 'object' && v !== null)) && v.constructor !== undefined && v.constructor.constructor !== Function";

  it("the global object does not inherit from the outer realm", async () => {
    // Once: the sandbox object was the outer realm’s `{}`, and property lookups on the context global landed on the outer Object.prototype.
    expect(
      await evalInSandbox(
        '(() => { try { return typeof globalThis.constructor.constructor("return process")(); } catch (e) { return "blocked"; } })()',
      ),
    ).toBe("blocked");
  });

  it("the transport functions are not reachable from the script", async () => {
    // Once: the host arrow function `__send` hung on the global as-is, and `__send.constructor` was the outer Function.
    expect(await evalInSandbox("[typeof globalThis.__send, typeof globalThis.__finish]")).toEqual([
      "undefined",
      "undefined",
    ]);
  });

  it("no global and no __host member is an outer-realm value", async () => {
    const foreign = await evalInSandbox(
      `(() => {
        const foreign = ${FOREIGN};
        const hits = [];
        for (const k of Object.getOwnPropertyNames(globalThis)) {
          let v; try { v = globalThis[k]; } catch (e) { continue; }
          if (foreign(v)) hits.push(k);
        }
        for (const k of Object.keys(__host)) if (foreign(__host[k])) hits.push("__host." + k);
        return hits;
      })()`,
    );
    expect(foreign).toEqual([]);
  });

  it("a failing transport call throws a context-native error (non-string payload)", async () => {
    // Once: `${line}` evaluated a Symbol inside a host function, throwing the outer realm’s TypeError.
    // __emitLine is the cell-side function bootstrap wraps around the transport; the script can call it directly.
    const result = await evalInSandbox(
      `(() => { const foreign = ${FOREIGN}; try { __emitLine(Symbol("x")); return "no-throw"; } catch (e) { return foreign(e) ? "FOREIGN" : "native"; } })()`,
    );
    expect(result).not.toBe("FOREIGN");
  });

  it("the outer realm never calls a function the script swapped in", async () => {
    // Once: the outer side fetched-and-called `sandbox.__deliver(line)` each time, with `this` the outer sandbox object; the script could swap
    // __deliver and grab it. Now the outer side takes the three entry points before the script runs, and later rewrites of the globals do nothing.
    const result = await evalInSandbox(
      `await (async () => {
        const foreign = ${FOREIGN};
        const seen = [];
        globalThis.__deliver = function () { seen.push(foreign(this) ? "FOREIGN-this" : "called"); };
        globalThis.__checkStalled = function () { seen.push(foreign(this) ? "FOREIGN-this" : "called"); return false; };
        const paths = await __host.worldRead("world-read#1", "glob", ["*"]);
        return { paths, seen };
      })()`,
    );
    expect(result).toEqual({ paths: [], seen: [] });
  });

  it("the outer realm never calls then() on a cell promise", async () => {
    // Once: the outer side called `.then(hostFn, hostFn)` on the promise __execute returned; the script could rewrite
    // Promise.prototype.then first and receive those two host functions.
    const result = await evalInSandbox(
      `await (async () => {
        const foreign = ${FOREIGN};
        const origThen = Promise.prototype.then;
        let leaked = "none";
        Promise.prototype.then = function (a, b) {
          if (foreign(a) || foreign(b)) leaked = "host";
          return origThen.call(this, a, b);
        };
        // An outer .then call (if any) happens after __execute returns synchronously and before the microtask.
        await null;
        await __host.worldRead("world-read#1", "glob", ["*"]);
        Promise.prototype.then = origThen;
        return leaked;
      })()`,
    );
    expect(result).toBe("none");
  });
});

describe("sandbox security — realm boundary: stack overflow at the transport", () => {
  it("a stack overflow on entry to the transport throws a context-native error", async () => {
    // Once: a host function was called with the stack nearly full, and the stack-overflow RangeError was minted in the outer realm.
    // This one drives childMain directly instead of a real child process: the overflow could also land inside a real stdout pipe stream, corrupting it,
    // and the run would then end interrupted (the script only hurt itself, nothing leaks) with the result unreadable.
    // Here stdout is swapped for the simplest one, so the probe result comes back reliably.
    const lines: string[] = [];
    await childMain({
      vm,
      createInterface,
      stdin: new PassThrough(),
      stdout: {
        write: (chunk: string) => lines.push(chunk),
      },
      streamsBootstrap: CELL_STREAMS_BOOTSTRAP,
      payload: {
        run: { id: "run" },
        maxOldSpaceSizeMb: 256,
        lowered: `
          const foreign = (v) => (typeof v === "function" || (typeof v === "object" && v !== null)) && v.constructor !== undefined && v.constructor.constructor !== Function;
          // Serialize ahead of time: when the stack is nearly full JSON.stringify itself would overflow first and never reach the transport entry.
          const line = JSON.stringify({ kind: "event", type: "log", message: "probe" });
          let probes = 0;
          let hits = 0;
          let transportThrows = 0;
          function dive() {
            try { dive(); } catch (e) {
              if (foreign(e)) hits++;
              if (probes >= 64) return;
              probes++;
              try { __emitLine(line); } catch (e2) { transportThrows++; if (foreign(e2)) hits++; }
              // Rethrow so the previous frame also probes once: each frame back leaves a bit more stack headroom, so some overflow eventually lands on the transport entry.
              throw e;
            }
          }
          dive();
          return { probes, hits, transportThrows };`,
      },
    });
    const complete = JSON.parse(lines.at(-1) ?? "null") as { kind: string; ok: boolean; value: unknown };
    expect(complete).toMatchObject({ kind: "complete", ok: true });
    const value = complete.value as { probes: number; hits: number; transportThrows: number };
    expect(value.probes).toBe(64);
    // At least one overflow really landed on the transport, otherwise this test proves nothing.
    expect(value.transportThrows).toBeGreaterThan(0);
    expect(value.hits).toBe(0);
  });
});
