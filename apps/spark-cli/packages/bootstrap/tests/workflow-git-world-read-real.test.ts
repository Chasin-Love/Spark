/**
 * Real-git verification: a smoke test of this-repository parsing, plus an external-command regression in an isolated temp repository.
 *
 * Why a standalone case is worth it: a fake port can prove "given this text, parse out this structure", but cannot prove
 * "git truly outputs this text". Three assumptions in this implementation can **only** be falsified by real git, and each has already
 * corrected the code once while it was being written:
 *
 *   1. Under `-z`, a porcelain rename entry takes **two segments** (NUL-separated, not TAB).
 *   2. `-z` makes `status --porcelain=v2` output **repository-root-relative** paths - without `-z` they are cwd-relative,
 *      and no flag/config can change that back under `-z`. This one directly decided the design of "baseline uniformly
 *      root-relative online, with us stripping the prefix once".
 *   3. `ls-files --others` defaults to **cwd-relative**, so `--full-name` must be added to align with the two above.
 *
 * Assertions pin only **shape** and **consistency**, not content: worktree cleanliness, branch names, commit counts all vary by environment.
 * Shape suffices - with a wrong offset a path stops being a path (carrying a hash prefix or a wholesale misalignment), and with a wrong baseline the three commands
 * disagree among themselves (exactly the bug items 2 and 3 guard against).
 *
 * parser smoke skips outside a git repository (or without git); the external-command regression requires Git, no skip.
 */

import { execFile, execFileSync } from "node:child_process";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { promisify } from "node:util";
import { describe, expect, it } from "vitest";
import {
  GIT_LOG_PRETTY,
  GIT_SHOW_PREFIX_ARGV,
  GIT_STATUS_ARGV,
  GIT_UNTRACKED_ARGV,
  gitChangedFilesPlan,
  gitDiffArgv,
  parseGitLog,
  parseGitPathList,
  parseGitShowPrefix,
  parseGitStatusPorcelainV2,
} from "../src/app/workflow-git-world-read.js";

const execGit = promisify(execFile);

describe("real git diff — external commands", () => {
  it.each(["external", "textconv"])("does not execute a configured %s command", async (kind) => {
    const cwd = await mkdtemp(join(tmpdir(), "workflow-git-diff-"));
    const env: NodeJS.ProcessEnv = {
      ...process.env,
      GIT_CONFIG_NOSYSTEM: "1",
      GIT_CONFIG_GLOBAL: join(cwd, "empty.gitconfig"),
      GIT_CONFIG_COUNT: "0",
      GIT_ATTR_NOSYSTEM: "1",
    };
    for (const key of [
      "GIT_DIR",
      "GIT_WORK_TREE",
      "GIT_INDEX_FILE",
      "GIT_EXTERNAL_DIFF",
      "GIT_CONFIG_PARAMETERS",
    ]) {
      delete env[key];
    }
    const run = async (args: readonly string[]) =>
      (await execGit("git", [...args], { cwd, env })).stdout;
    const marker = join(cwd, ".git", "diff-probe.calls");
    try {
      await run(["init", "-q"]);
      await run(["config", "user.name", "Git Diff Test"]);
      await run(["config", "user.email", "git-diff@example.invalid"]);
      await run(["config", "commit.gpgsign", "false"]);
      await run(["config", "core.hooksPath", join(cwd, "empty-hooks")]);
      await writeFile(join(cwd, ".gitattributes"), "sample.txt diff=probe\n");
      await writeFile(join(cwd, "sample.txt"), "original before\n");
      await run(["add", ".gitattributes", "sample.txt"]);
      await run(["commit", "-qm", "baseline"]);
      await writeFile(join(cwd, "sample.txt"), "original after\n");
      await writeFile(
        join(cwd, ".git", "diff-probe.cjs"),
        [
          'const { appendFile } = require("node:fs/promises");',
          'appendFile(".git/diff-probe.calls", "called\\n").then(() => process.stdout.write("converted\\n"));',
        ].join("\n"),
      );
      await run([
        "config",
        kind === "external" ? "diff.external" : "diff.probe.textconv",
        "node .git/diff-probe.cjs",
      ]);

      // First prove the fixture commands are executable, avoiding a fake pass of "not called" from broken config.
      await run(["diff", "HEAD", "--", "sample.txt"]);
      expect(await readFile(marker, "utf8")).toContain("called");
      await rm(marker);

      const patch = await run(gitDiffArgv(undefined, "sample.txt"));
      expect(patch).toContain("-original before");
      expect(patch).toContain("+original after");
      expect(patch).not.toContain("converted");
      for (const base of [undefined, "HEAD"]) {
        const paths: string[] = [];
        for (const plan of gitChangedFilesPlan(base)) {
          paths.push(...parseGitPathList(await run(plan.argv), ""));
        }
        expect(paths).toEqual(["sample.txt"]);
      }
      await expect(readFile(marker, "utf8")).rejects.toMatchObject({ code: "ENOENT" });
    } finally {
      await rm(cwd, { recursive: true, force: true });
    }
  });
});

/** Runs one git; returns undefined when unavailable (no git / not a repository) to skip the case. */
function git(args: readonly string[]): string | undefined {
  try {
    return execFileSync("git", [...args], {
      cwd: process.cwd(),
      encoding: "utf8",
      stdio: ["ignore", "pipe", "ignore"],
      maxBuffer: 32 * 1024 * 1024,
    });
  } catch {
    return undefined;
  }
}

const ISO_8601 = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:Z|[+-]\d{2}:\d{2})$/;

/** Handed-over paths must be **workspace-relative**: no out-of-bounds, no repository-root-prefix residue. */
function expectWorkspaceRelative(path: string): void {
  expect(path.length).toBeGreaterThan(0);
  // An out-of-bounds path is exactly what this convergence guards against - the script would take it to files.read.
  expect(path.startsWith("../")).toBe(false);
  expect(path.startsWith("/")).toBe(false);
  expect(path.split("/").includes("..")).toBe(false);
  // A path must not start with fixed-width-field residue: the XY letters, a mode, or a 40-char hash stretch.
  expect(path).not.toMatch(/^[.MADRCU]{2}\s/);
  expect(path).not.toMatch(/^\d{6}\s/);
  expect(path).not.toMatch(/^[0-9a-f]{40}\s/);
}

describe("real git output — parser smoke", () => {
  it("parses this repository's actual porcelain-v2 -z status", () => {
    const prefixRaw = git(GIT_SHOW_PREFIX_ARGV);
    const raw = git(GIT_STATUS_ARGV);
    if (prefixRaw === undefined || raw === undefined) return;
    const prefix = parseGitShowPrefix(prefixRaw);
    const status = parseGitStatusPorcelainV2(raw, prefix);

    // The branch name is either absent (detached) or non-empty without spaces. With a wrong offset read, this gets
    // a broken fragment carrying an oid.
    if (status.branch !== undefined) {
      expect(status.branch.length).toBeGreaterThan(0);
      expect(status.branch).not.toContain(" ");
    }
    for (const bucket of [status.staged, status.unstaged, status.untracked]) {
      expect(Array.isArray(bucket)).toBe(true);
      for (const path of bucket) expectWorkspaceRelative(path);
      // Each bucket deduplicated and sorted internally (the journal stores this value, which must depend only on content).
      expect(bucket).toEqual([...new Set(bucket)].sort((a, b) => (a < b ? -1 : a > b ? 1 : 0)));
    }
    // clean must agree with the three buckets - it is computed from them, and this assertion guards against someone switching to another source.
    const empty =
      status.staged.length === 0 && status.unstaged.length === 0 && status.untracked.length === 0;
    expect(status.clean).toBe(empty);
  });

  it("agrees on one path base across all three path-producing commands", () => {
    // This is the regression line of assumptions 2 and 3, and the most valuable one of this smoke: the three commands have different git default baselines
    // (status -z root-relative, diff root-relative, ls-files cwd-relative), so as long as one argv lacks
    // its alignment flag, the paths it hands over sit on a different baseline than the other two. Here asserted: their **union**
    // is workspace-relative wholesale - with mixed baselines, the batch on the wrong one violates it at once.
    const prefixRaw = git(GIT_SHOW_PREFIX_ARGV);
    if (prefixRaw === undefined) return;
    const prefix = parseGitShowPrefix(prefixRaw);

    const plans = gitChangedFilesPlan(undefined);
    // Without a base it is the two commands "tracked diff + untracked ls-files", and the second is exactly that fixed argv.
    expect(plans).toHaveLength(2);
    expect(plans[1]?.argv).toEqual(GIT_UNTRACKED_ARGV);

    for (const plan of plans) {
      const raw = git(plan.argv);
      if (raw === undefined) return;
      for (const path of parseGitPathList(raw, prefix)) expectWorkspaceRelative(path);
    }
  });

  it("parses this repository's actual log records", () => {
    const raw = git(["log", "-n3", GIT_LOG_PRETTY]);
    if (raw === undefined) return;
    const commits = parseGitLog(raw);
    expect(commits.length).toBeGreaterThan(0);
    for (const commit of commits) {
      // Full-length hash (`%H`), not abbreviated - a script may compare against it.
      expect(commit.hash).toMatch(/^[0-9a-f]{40}$/);
      expect(commit.subject.length).toBeGreaterThan(0);
      // A subject must never contain a newline or NUL: the former breaks line-splitting, the latter field-splitting.
      // `%s` is single-line by definition, which is also why the log command needs no `-z`.
      expect(commit.subject).not.toContain("\n");
      expect(commit.subject).not.toContain(" ");
      expect(commit.author.length).toBeGreaterThan(0);
      // `%aI` is strict ISO 8601. A date landing on the author slot (a one-slot offset) fails here.
      expect(commit.date).toMatch(ISO_8601);
    }
  });
});
