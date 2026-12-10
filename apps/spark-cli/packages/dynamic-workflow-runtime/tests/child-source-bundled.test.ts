/**
 * `renderChildEntry` still renders a runnable self-contained entry file **after esbuild bundling / minify**.
 *
 * Why this test must exist: the child-process logic in the entry file is concatenated from `childMain.toString()`, and in the real release shape
 * this function first goes through esbuild bundling (the CLI is a single-file bundle), and the desktop-agent build also minifies. The moment
 * childMain references any module-scope binding (constant, helper, import), bundling renames or
 * hoists that identifier, and the inlined text becomes an illegal program referencing undefined identifiers - broken **only in the release artifact**,
 * while source-form tests stay all green. So the source form is not tested here, only the bundled form, and beyond `--check` syntax: really spawn once
 * and run to complete, because a syntactically legal broken program (say, missing the bootstrap) passes a syntax check just fine.
 *
 * esbuild resolves from the workspace root (a dependency of `apps/spark-cli/package.json`; the CLI’s
 * `scripts/build.mjs` uses the same copy).
 */

import { spawnSync } from "node:child_process";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import { afterEach, describe, expect, it } from "vitest";
import { build } from "esbuild";
import type { renderChildEntry as renderChildEntryType } from "../src/child-source.js";

const ENTRY = new URL("../src/child-source.ts", import.meta.url);

const roots: string[] = [];

afterEach(async () => {
  await Promise.all(roots.splice(0).map((root) => rm(root, { force: true, recursive: true })));
});

async function tempRoot(prefix: string): Promise<string> {
  const root = await mkdtemp(join(tmpdir(), prefix));
  roots.push(root);
  return root;
}

/** Bundle child-source.ts and take renderChildEntry from the bundle (not the source-form copy).*/
async function bundledRenderChildEntry(minify: boolean): Promise<typeof renderChildEntryType> {
  const root = await tempRoot("dwf-child-bundle-");
  const outfile = join(root, "child-source.mjs");
  await build({
    bundle: true,
    entryPoints: [new URL(ENTRY).pathname],
    format: "esm",
    // Same parameters as the CLI release build: desktop-agent is minify + keepNames, plain/SEA builds are not minified.
    keepNames: minify,
    minify,
    outfile,
    platform: "node",
    target: "node22",
  });
  const module = (await import(pathToFileURL(outfile).href)) as {
    renderChildEntry: typeof renderChildEntryType;
  };
  return module.renderChildEntry;
}

/** Write the entry file with the harness default policy, really run the child once, and return the NDJSON lines it wrote back.*/
async function runChild(
  render: typeof renderChildEntryType,
  payload: { lowered: string; args?: Record<string, unknown> },
): Promise<unknown[]> {
  const root = await tempRoot("dwf-child-entry-");
  const entryPath = join(root, "run.mjs");
  // The run identity is a required payload field (the sandbox builds the frozen `run` global from it).
  await writeFile(
    entryPath,
    render({ ...payload, run: { id: "run" }, maxOldSpaceSizeMb: 256 }, { runId: "run" }),
    "utf8",
  );
  const result = spawnSync(process.execPath, ["--max-old-space-size=256", entryPath], {
    encoding: "utf8",
    input: "",
    timeout: 30_000,
  });
  // The child’s stderr is this test’s only attribution material - a ReferenceError and the like shows up here.
  expect(result.stderr).toBe("");
  expect(result.status).toBe(0);
  return result.stdout
    .split("\n")
    .filter((line) => line.trim().length > 0)
    .map((line) => JSON.parse(line) as unknown);
}

describe.each([
  { label: "bundled", minify: false },
  { label: "bundled + minified", minify: true },
])("renderChildEntry ($label)", ({ minify }) => {
  it("runs the sandbox to completion", async () => {
    const render = await bundledRenderChildEntry(minify);

    const lines = await runChild(render, {
      lowered: '__host.log("from the sandbox");\nreturn { ok: 42 };',
    });

    expect(lines).toEqual([
      { kind: "event", type: "log", message: "from the sandbox" },
      { kind: "complete", ok: true, value: { ok: 42 } },
    ]);
  });

  it("lets no outer-realm function reach the script", async () => {
    // The cross-realm boundary (the "realm boundary" of tests/security.test.ts) also holds in the release shape:
    // if bundling / minify lost the null-prototype sandbox or the transport closures, this would get the host process.
    const render = await bundledRenderChildEntry(minify);

    const lines = await runChild(render, {
      lowered: [
        'const foreign = (v) => (typeof v === "function" || (typeof v === "object" && v !== null)) && v.constructor !== undefined && v.constructor.constructor !== Function;',
        "const hits = [];",
        "for (const k of Object.getOwnPropertyNames(globalThis)) { let v; try { v = globalThis[k]; } catch (e) { continue; } if (foreign(v)) hits.push(k); }",
        'let viaGlobal = "blocked";',
        'try { viaGlobal = typeof globalThis.constructor.constructor("return process")(); } catch (e) {}',
        "return { hits, viaGlobal, send: typeof globalThis.__send, finish: typeof globalThis.__finish };",
      ].join("\n"),
    });

    expect(lines).toEqual([
      {
        kind: "complete",
        ok: true,
        value: { hits: [], viaGlobal: "blocked", send: "undefined", finish: "undefined" },
      },
    ]);
  });

  it("keeps the sandbox bans and the curated realm intact", async () => {
    const render = await bundledRenderChildEntry(minify);

    // If bundling dropped the bootstrap, the script would get a bare context with no bans - then this would return ok:true.
    const lines = await runChild(render, {
      lowered: [
        "let bans = [];",
        'try { Date.now(); } catch (e) { bans.push("Date.now"); }',
        'try { Math.random(); } catch (e) { bans.push("Math.random"); }',
        'return { bans, hasProcess: typeof process !== "undefined", hostKeys: Object.keys(__host).sort() };',
      ].join("\n"),
    });

    expect(lines).toEqual([
      {
        kind: "complete",
        ok: true,
        value: {
          bans: ["Date.now", "Math.random"],
          hasProcess: false,
          // Every Boundary A member. The two artifact families are separable right here: publishArtifact is an effect
          // (request/response), declareArtifact is a declaration (event channel).
          hostKeys: [
            "args",
            "ask",
            "channel",
            "createActor",
            "declareArtifact",
            "enterPhase",
            "future",
            "hole",
            "log",
            "publishArtifact",
            "report",
            // The run identity (the facade’s `run`): a value like args, not a callable.
            "run",
            "worldRead",
          ],
        },
      },
    ]);
  });
});
