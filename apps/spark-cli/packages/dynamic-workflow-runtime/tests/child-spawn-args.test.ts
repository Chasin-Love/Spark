/**
 * The sandbox child-process **spawn policy** contract (`RunWorkflowOptions.childSpawn`).
 *
 * Since the 2026-09-09 follow-up (docs/dynamic-workflow/launch.md), the payload no longer rides the command line: the harness first writes
 * the entry file to `<cwd>/.spark/workflow-runs/<runId>.mjs`, and argv keeps only the path.
 *   - Default policy: `node --max-old-space-size=... <entry>` (no `--input-type` / `--eval`);
 *   - SEA (bug root cause in the same spec, "SEA subcommand"): the SEA single-file binary **does not interpret Node CLI flags**,
 *     so the harness lets the caller (bootstrap, SEA only) switch to `childSpawn.argsPrefix`:
 *     `execPath [...argsPrefix, <entry>]`, zero flags.
 *
 * Both assertion directions are required:
 *   - The default branch’s argv shape (flags, entry path, `ELECTRON_RUN_AS_NODE`) must be pinned, otherwise the SEA fix would
 *     casually regress the existing desktop Electron-helper fix;
 *   - The argsPrefix branch must **really run a full run**: asserting only the argv shape proves we concatenated the right strings,
 *     not that the child-process-side shape "import the entry file, call start" also holds. Here a stand-in script for the SEA CLI
 *     (exactly what dwf-child-command.ts does) runs the real chain.
 */

import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { spawn as spawnType } from "node:child_process";
import { InMemoryJournalStore } from "@spark/dynamic-workflow";
import { runWorkflowScript } from "../src/index.js";
import { AutoDriver } from "./auto-driver.js";
import { askSpecsFor } from "./helpers.js";

// Wrap the real spawn: intercept only args/options, the child starts as usual - bridging and settlement all go through the real path.
const spawnCalls: Array<{ args: readonly string[]; options: Record<string, unknown> }> = [];
vi.mock("node:child_process", async (importOriginal) => {
  const actual = await importOriginal<typeof import("node:child_process")>();
  const wrapped: typeof spawnType = ((...args: Parameters<typeof spawnType>) => {
    spawnCalls.push({
      args: (args[1] ?? []) as readonly string[],
      options: (args[2] ?? {}) as Record<string, unknown>,
    });
    return actual.spawn(...args);
  }) as typeof spawnType;
  return { ...actual, spawn: wrapped };
});

const SCRIPT = ['const a = agent("a");', 'const r = await a.ask("hello");', "return r;"].join("\n");

const roots: string[] = [];

afterEach(async () => {
  spawnCalls.length = 0;
  await Promise.all(roots.splice(0).map((root) => rm(root, { force: true, recursive: true })));
});

async function tempRoot(prefix: string): Promise<string> {
  const root = await mkdtemp(join(tmpdir(), prefix));
  roots.push(root);
  return root;
}

/** Run a real run (one ask, AutoDriver answers "hi"), returning the settlement and the run cwd.*/
async function runOnce(extra: Partial<Parameters<typeof runWorkflowScript>[0]> = {}) {
  const cwd = await tempRoot("dwf-spawn-args-cwd-");
  const journal = new InMemoryJournalStore();
  const driver = new AutoDriver(journal, { asks: { "ask#1": () => ({ type: "text", finalText: "hi" }) } });
  const settlement = await runWorkflowScript({
    scriptText: SCRIPT,
    runId: "run",
    cwd,
    caps: { maxConcurrency: 16 },
    askSpecs: askSpecsFor(SCRIPT),
    validate: () => [],
    makeDriver: (sink) => {
      driver.attach(sink);
      return driver;
    },
    timeoutMs: 20000,
    ...extra,
  });
  return { settlement, cwd };
}

/** Extract the embedded payload from the entry-file text (without importing it: importing would run its top-level logic in the test process).*/
async function readEntryPayload(entryPath: string): Promise<Record<string, unknown>> {
  const text = await readFile(entryPath, "utf8");
  const match = /^export const payload = (.*);$/m.exec(text);
  expect(match).not.toBeNull();
  return JSON.parse(match![1]!) as Record<string, unknown>;
}

/**
 * Write a stand-in for the SEA CLI: it is `dwf-child-command.ts` in minimal form - import the entry file, inject real
 * deps, call `start`. The key is that it **accepts no Node flags**, only the path at the end of argv - exactly the SEA binary’s behavior.
 */
async function writeSeaCliStandIn(): Promise<string> {
  const root = await tempRoot("dwf-sea-standin-");
  const scriptPath = join(root, "sea-cli-stand-in.mjs");
  await writeFile(
    scriptPath,
    `import { createInterface } from "node:readline";
import { pathToFileURL } from "node:url";
import { createContext, runInContext } from "node:vm";

// Strict SEA main-program simulation: apart from the entry path at the end of argv, any extra token is an error.
if (process.argv.length !== 3) {
  process.stderr.write("sea-cli-stand-in: unexpected argv " + JSON.stringify(process.argv.slice(2)) + "\\n");
  process.exit(1);
}

const entry = await import(pathToFileURL(process.argv[2]).href);
await entry.start({
  vm: { createContext, runInContext },
  createInterface,
  stdin: process.stdin,
  stdout: process.stdout,
});
`,
    "utf8",
  );
  return scriptPath;
}

describe("sandbox child spawn strategy", () => {
  it("spawns only the heap flag and the entry path when childSpawn is absent", async () => {
    const { settlement, cwd } = await runOnce();

    expect(settlement).toEqual({ status: "completed", artifact: "hi" });
    expect(spawnCalls).toHaveLength(1);
    const args = spawnCalls[0]!.args;

    // Only flags and the path ride the command line - neither the payload nor the child-process source is here (Windows 32,767-character limit).
    expect(args).toEqual(["--max-old-space-size=256", join(cwd, ".spark", "workflow-runs", "run.mjs")]);
    await expect(readEntryPayload(args[1]!)).resolves.toMatchObject({ lowered: expect.any(String) });
    expect(spawnCalls[0]!.options.env).toMatchObject({ ELECTRON_RUN_AS_NODE: "1" });
    expect(spawnCalls[0]!.options.cwd).toBe(cwd);
  });

  it("keeps host-only run metadata out of the child payload (launch stays host-side)", async () => {
    // Only `args` crosses the boundary - the sandbox script reads it. The rest of the run metadata (lineage pointers, tool-call ids, parent session,
    // display name, and the whole launch block: launch anchor and sub-agent model) are all host facts. Writing them into the entry file
    // would only give a run-level fact a second copy that is never read, and that copy would linger in the project’s
    // .spark directory with the entry file. `subagentModel` in launch most of all: the model surface lives entirely on the host side (the child only bridges
    // asks back); the child knowing which model it runs on is useless, and no code path would ever read it.
    //
    // All five are really handed down, otherwise "not in the payload" is an empty claim.
    const { settlement, cwd } = await runOnce({
      launch: { inputId: "input-origin", subagentModel: "zhipu/glm-5.3-flash$high" },
      resumedFrom: "run-predecessor",
      toolCallId: "call-origin",
      parentSessionId: "sess_parent",
      name: "nightly triage",
      args: { topic: "release" },
    });

    expect(settlement).toEqual({ status: "completed", artifact: "hi" });
    const payload = await readEntryPayload(join(cwd, ".spark", "workflow-runs", "run.mjs"));
    // The one that does cross is still there: this assertion keeps "none crossed" from sliding by on an empty payload.
    expect(payload.args).toEqual({ topic: "release" });
    for (const field of ["launch", "resumedFrom", "toolCallId", "parentSessionId", "name"]) {
      expect(field in payload).toBe(false);
    }
  });

  it("maps maxOldSpaceSizeMb onto the node flag on the default path", async () => {
    await runOnce({ maxOldSpaceSizeMb: 512 });

    expect(spawnCalls[0]!.args[0]).toBe("--max-old-space-size=512");
  });

  it("spawns argsPrefix + entry path with zero node flags, and the run still settles", async () => {
    const standIn = await writeSeaCliStandIn();

    const { settlement, cwd } = await runOnce({ childSpawn: { argsPrefix: [standIn] } });

    // Running the real chain to completion is this branch’s claim: the argv is right, and the child-side "import the entry, call start" shape holds too.
    expect(settlement).toEqual({ status: "completed", artifact: "hi" });
    expect(spawnCalls).toHaveLength(1);
    const args = spawnCalls[0]!.args;
    expect(args).toEqual([standIn, join(cwd, ".spark", "workflow-runs", "run.mjs")]);
    // Not a single flag may leak out - the SEA main program would reject them as unknown arguments and exit.
    expect(args.some((arg) => arg.startsWith("--"))).toBe(false);
    // The heap limit can only ride with the payload (there is no flag to pass on the argsPrefix path), applied best-effort by the entry file.
    await expect(readEntryPayload(args[1]!)).resolves.toMatchObject({ maxOldSpaceSizeMb: 256 });
    // The existing Electron-helper fix holds for both branches.
    expect(spawnCalls[0]!.options.env).toMatchObject({ ELECTRON_RUN_AS_NODE: "1" });
  });

  it("forwards every argsPrefix token in order, entry path last", async () => {
    const standIn = await writeSeaCliStandIn();

    // The stand-in script only accepts argv.length === 3, so one extra token makes it fail its own check - which exactly proves
    // "prefix passes through verbatim, entry path last" does not hold by coincidence.
    const { settlement } = await runOnce({
      childSpawn: { argsPrefix: [standIn, "__zcode-dwf-child"] },
      timeoutMs: 20000,
    });

    // Child exits non-zero with no complete: a host-side fault, stopped(interrupted).
    expect(settlement).toMatchObject({ status: "stopped", reason: "interrupted" });
    expect(spawnCalls[0]!.args).toEqual([
      standIn,
      "__zcode-dwf-child",
      expect.stringMatching(/run\.mjs$/),
    ]);
  });
});
