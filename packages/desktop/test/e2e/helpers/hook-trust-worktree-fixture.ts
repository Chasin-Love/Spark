import { execFile } from "node:child_process";
import { mkdir, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { promisify } from "node:util";
import { DEFAULT_WORKSPACE } from "./desktop-app.js";

/**
 * The Workspace Hook Trust review entry fixture for managed worktrees (HK20, ZP-20261110-06).
 *
 * The source repo commits a v1 entry script, then the workspace changes it to an uncommitted v2: the source repo discovers v2, the worktree checks out v1,
 * and the two sides' declaration digests differ (D23, D24). Same as hook-trust-fixture, it must land on disk before the first agent
 * process cold-starts (wdio.conf.ts resetE2EHome), otherwise the source repo task's SessionStart soft gate does not take effect.
 */

export const HOOK_TRUST_WORKTREE_ENTRY_LABEL = "hook-trust-worktree-entry";

const execGit = promisify(execFile);
const SPARK_DIR = join(DEFAULT_WORKSPACE, ".spark");
const CONFIG_RELATIVE_PATH = join(".spark", "config.json");
// A relative-path node entry would be recognized as a direct entry script, its content joining the digest (D24).
const SCRIPT_RELATIVE_PATH = ".spark/hook-trust-worktree.mjs";

async function git(...args: string[]): Promise<void> {
  await execGit("git", args, { cwd: DEFAULT_WORKSPACE });
}

export async function installHookTrustWorktreeFixture(): Promise<void> {
  await mkdir(SPARK_DIR, { recursive: true });
  await writeFile(
    join(DEFAULT_WORKSPACE, CONFIG_RELATIVE_PATH),
    `${JSON.stringify(
      {
        hooks: {
          enabled: true,
          events: {
            SessionStart: [
              {
                matcher: "startup",
                hooks: [
                  {
                    type: "process",
                    command: "node",
                    args: [SCRIPT_RELATIVE_PATH, HOOK_TRUST_WORKTREE_ENTRY_LABEL],
                    enabled: true,
                    timeoutMs: 10000,
                  },
                ],
              },
            ],
          },
        },
      },
      null,
      2,
    )}\n`,
    "utf8",
  );
  const scriptPath = join(DEFAULT_WORKSPACE, SCRIPT_RELATIVE_PATH);
  await writeFile(scriptPath, "// hook-trust-worktree v1\n", "utf8");
  await git("init", "-q", "-b", "main");
  await git("config", "user.email", "zcode-e2e@example.invalid");
  await git("config", "user.name", "ZCode E2E");
  await git("add", CONFIG_RELATIVE_PATH, SCRIPT_RELATIVE_PATH);
  await git("commit", "-qm", "test: workspace hook v1");
  // The uncommitted v2 exists only in the source repo; the newly created worktree checks out the committed v1.
  await writeFile(scriptPath, "// hook-trust-worktree v2\n", "utf8");
}
