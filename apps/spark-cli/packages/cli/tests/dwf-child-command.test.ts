/**
 * Dispatch and execution of the hidden subcommand `__zcode-dwf-child`.
 *
 * Bug root cause (docs/dynamic-workflow/launch.md, Single-executable builds): the SEA single-file binary does not interpret Node
 * CLI flags; the harness-default `node --max-old-space-size=… <entry>` would hand the flags to strict
 * parseArgs under SEA, and the child errors out at once - every dwf run under SEA necessarily fails. The fix is the same pattern as the official plugin host:
 * self re-exec of this binary + dispatch **before** parseArgs.
 *
 * After the 2026-09-09 addendum, the argv tail is the entry file path (the payload no longer goes through the command line). Two things must be pinned:
 *   1. Dispatch happens before parseArgs - any form that reaches parseArgs reports the path as an unknown argument;
 *   2. The child really runs: the subcommand `import()`s the entry file, injects real vm/readline/stdio to call its `start`,
 *      writing NDJSON back to stdout. The entry file is rendered by the same `renderChildEntry` of the harness, same shape as production.
 */
import assert from "node:assert/strict";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { SPARK_DWF_CHILD_COMMAND } from "@spark/contracts";
import { isDwfChildInvocation } from "../src/dwf-child-command.js";
import { run } from "../src/run.js";

import { createChildContext } from "./dwf-child-command-fixture.js";

test("recognises the dwf child subcommand only as argv[0]", () => {
  assert.equal(isDwfChildInvocation([SPARK_DWF_CHILD_COMMAND, "/tmp/run.mjs"]), true);
  assert.equal(isDwfChildInvocation([SPARK_DWF_CHILD_COMMAND]), true);
  assert.equal(isDwfChildInvocation([]), false);
  assert.equal(isDwfChildInvocation(["--help"]), false);
  // Appearing elsewhere does not count: otherwise a plain prompt mentioning this word could change CLI behavior.
  assert.equal(isDwfChildInvocation(["-p", SPARK_DWF_CHILD_COMMAND]), false);
});

test("fails with usage when the entry path argument is missing", async () => {
  const { ctx, stdout, stderr } = createChildContext([SPARK_DWF_CHILD_COMMAND]);

  const exitCode = await run(ctx);

  assert.equal(exitCode, 1);
  // stdout is the parent NDJSON channel; wiring errors may only go to stderr.
  assert.equal(stdout(), "");
  assert.match(stderr(), new RegExp(`Usage: ${SPARK_DWF_CHILD_COMMAND}`));
});

test("fails on stderr when the entry file does not exist", async () => {
  const { ctx, stdout, stderr } = createChildContext([
    SPARK_DWF_CHILD_COMMAND,
    join(tmpdir(), "dwf-child-cmd-missing", "nope.mjs"),
  ]);

  const exitCode = await run(ctx);

  assert.equal(exitCode, 1);
  assert.equal(stdout(), "");
  assert.match(stderr(), /Workflow child failed: /);
});
