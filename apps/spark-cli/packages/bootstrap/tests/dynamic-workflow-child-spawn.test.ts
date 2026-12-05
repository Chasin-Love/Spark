/**
 * The spawn-strategy choice for sandboxed subprocesses under SEA (docs/dynamic-workflow/launch.md "Single-executable builds").
 *
 * Bug root cause: the harness spawns `node --max-old-space-size=… <entry>` by default. A SEA single-file binary does not interpret
 * Node CLI flags; this token lands in the CLI strict parseArgs, and the subprocess errors out at once - under SEA every
 * dwf run necessarily failed. So under SEA a hidden subcommand is passed as argsPrefix instead.
 *
 * Why this test deserves to exist: both directions cause silent production failures - under SEA, missing argsPrefix kills every run;
 * off SEA, a mistaken argsPrefix makes plain node load the subcommand name as a script path and not find the file, likewise killing every run.
 * The default probe branch (a no-arg call) must be undefined in the test process: that is exactly "plain node must not carry argsPrefix".
 */

import { describe, expect, it } from "vitest";
import { SPARK_DWF_CHILD_COMMAND } from "@spark/contracts";
import { dynamicWorkflowChildSpawn } from "../src/app/dynamic-workflow-run-launch.js";

describe("dynamicWorkflowChildSpawn", () => {
  it("SEA 下给出隐藏子命令作为 argsPrefix", () => {
    expect(dynamicWorkflowChildSpawn(true)).toEqual({ argsPrefix: [SPARK_DWF_CHILD_COMMAND] });
  });

  it("非 SEA 下完全不表态（harness 走缺省的 node <entry> 形状）", () => {
    expect(dynamicWorkflowChildSpawn(false)).toBeUndefined();
  });

  it("默认探针在普通 node 进程里判定为非 SEA", () => {
    expect(dynamicWorkflowChildSpawn()).toBeUndefined();
  });
});
