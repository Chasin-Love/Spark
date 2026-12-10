/**
 * git.* / files.glob / files.grep world reads (driver side). See docs/execution-engine.md
 * "World-read execution, per op family" and "Cap enforcement sits in the driver, with the
 * constants in the pure package"。
 *
 * This suite pins three things, each part of "read-only by construction":
 *
 *   1. **Per-op argv exact element by element**. argv is the safety boundary of this primitive - no shell string,
 *      path always after `--`, base defaulting to HEAD. So the assertion is not "contains diff" but whole-array equality:
 *      one extra element or one missing `--` is a real semantic change.
 *   2. **Argument validation in the driver** (Boundary A only promises positional verbatim delivery). The trailing optional accept/reject matrix,
 *      and the base / path charset rejections, all live here.
 *   3. **Cap-overflow rejects the node** (`WorldReadCapExceeded`), neither truncated nor folded into DriverError.
 *
 * Why a standalone file instead of merging into workflow-driver.test.ts: that suite imports
 * `@spark/core` (the real AgentRuntime) at runtime via helpers, while this file only touches the driver world-read surface (only type imports
 * of `@spark/core`), so it depends on nothing model-side. Same as workflow-driver-world-read-args.test.ts.
 */

import { describe, expect, it } from "vitest";
import type {
  ExecutionPort,
  ExecutionRequest,
  ExecutionResult,
  FileSystemPort,
  FileSystemSearchFilesRequest,
  FileSystemSearchTextEntry,
  FileSystemSearchTextRequest,
} from "@spark/contracts";
import {
  FACADE_DTS,
  InMemoryJournalStore,
  WORLD_READ_CAPS,
  type WorkflowReportSink,
} from "@spark/dynamic-workflow";
import { createWorkflowEscalationRegistry } from "../src/app/workflow-escalation-registry.js";
import { createAgentRuntimeWorkflowDriver } from "../src/app/workflow-driver.js";

const CWD = "/ws";

/** One recorded git call (both argv and cwd assertable). */
interface GitCall {
  argv: string[];
  cwd?: string;
  maxInlineBytes?: number;
}

/** One scripted git response; consumed in call order. */
interface GitReply {
  stdout?: string;
  /** Total stdout bytes; counted by stdout by default. Used to fake a "truncated big output". */
  bytes?: number;
  truncated?: boolean;
  exitCode?: number;
  status?: ExecutionResult["status"];
  stderr?: string;
}

/**
 * Building a `-z` output: segments are NUL-**terminated** (not separated), so the tail carries a NUL too - real git does exactly that,
 * and it leaves an empty segment after split, which the parser must tolerate.
 */
function nul(...segments: string[]): string {
  return segments.map((segment) => `${segment}\u0000`).join("");
}

/** The `rev-parse --show-prefix` reply at the repository root: an empty prefix (just one newline). */
const PREFIX_AT_ROOT: GitReply = { stdout: "\n" };

function fakeExecutionPort(replies: GitReply[]): {
  port: ExecutionPort;
  calls: GitCall[];
} {
  const calls: GitCall[] = [];
  let at = 0;
  const port: ExecutionPort = {
    async run(request: ExecutionRequest): Promise<ExecutionResult> {
      if (request.command.mode !== "argv") {
        // The core of read-only-by-construction: the driver never constructs a shell command. Reaching here is a regression.
        throw new Error(`world-read git 必须用 argv 模式，收到 ${request.command.mode}`);
      }
      expect(request.command.file).toBe("git");
      calls.push({
        argv: [...(request.command.args ?? [])],
        ...(request.cwd === undefined ? {} : { cwd: request.cwd }),
        ...(request.outputLimit?.maxInlineBytes === undefined
          ? {}
          : { maxInlineBytes: request.outputLimit.maxInlineBytes }),
      });
      const reply = replies[at] ?? {};
      at += 1;
      const stdout = reply.stdout ?? "";
      return {
        status: reply.status ?? "completed",
        exitCode: reply.exitCode ?? 0,
        stdout: {
          text: stdout,
          bytes: reply.bytes ?? Buffer.byteLength(stdout, "utf8"),
          truncated: reply.truncated ?? false,
        },
        stderr: { text: reply.stderr ?? "", bytes: 0, truncated: false },
        durationMs: 0,
        timedOut: false,
        cancelled: false,
        startedAt: new Date(0),
        completedAt: new Date(0),
      };
    },
  };
  return { calls, port };
}

/** The fs port: only searchText (grep) implemented; everything else fails on touch. */
function fakeFileSystemPort(
  entries: FileSystemSearchTextEntry[],
  options: { truncated?: boolean; globFiles?: string[]; globTruncated?: boolean } = {},
): {
  port: FileSystemPort;
  requests: FileSystemSearchTextRequest[];
  readPaths: string[];
  globRequests: FileSystemSearchFilesRequest[];
} {
  const requests: FileSystemSearchTextRequest[] = [];
  const readPaths: string[] = [];
  const globRequests: FileSystemSearchFilesRequest[] = [];
  const unsupported = (name: string) => () => {
    throw new Error(`fakeFileSystemPort.${name} 不应被本用例触及`);
  };
  const port = {
    async searchFiles(request: FileSystemSearchFilesRequest) {
      globRequests.push(request);
      const all = options.globFiles ?? [];
      // Replicating the real adapter truncation semantics: sliced within maxResults, truncated meaning more remains.
      const files = request.maxResults === undefined ? [...all] : all.slice(0, request.maxResults);
      return {
        path: request.path,
        pattern: request.pattern,
        durationMs: 0,
        files,
        numFiles: files.length,
        truncated: options.globTruncated ?? files.length < all.length,
      };
    },
    async searchText(request: FileSystemSearchTextRequest) {
      requests.push(request);
      const limited =
        request.headLimit === undefined ? entries : entries.slice(0, request.headLimit);
      return {
        path: request.path,
        pattern: request.pattern,
        mode: "content" as const,
        durationMs: 0,
        files: [...new Set(limited.map((e) => e.path))],
        entries: limited,
        numMatches: limited.length,
        truncated: options.truncated ?? entries.length > (request.headLimit ?? Infinity),
      };
    },
    async readTextFile(request: { path: string }) {
      readPaths.push(request.path);
      return {
        path: request.path,
        content: "body",
        encoding: "utf-8",
        bytesRead: 4,
        sizeBytes: 4,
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
  } as unknown as FileSystemPort;
  return { port, readPaths, requests, globRequests };
}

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

function makeDriver(input: {
  git?: GitReply[];
  grep?: FileSystemSearchTextEntry[];
  grepTruncated?: boolean;
  glob?: string[];
  globTruncated?: boolean;
}) {
  const exec = fakeExecutionPort(input.git ?? []);
  const fs = fakeFileSystemPort(input.grep ?? [], {
    ...(input.grepTruncated === undefined ? {} : { truncated: input.grepTruncated }),
    ...(input.glob === undefined ? {} : { globFiles: input.glob }),
    ...(input.globTruncated === undefined ? {} : { globTruncated: input.globTruncated }),
  });
  const driver = createAgentRuntimeWorkflowDriver({
    cwd: CWD,
    emit: () => undefined,
    escalationRegistry: createWorkflowEscalationRegistry(),
    executionPort: exec.port,
    fileSystemPort: fs.port,
    journal: new InMemoryJournalStore(),
    runId: "run",
    runtimeFactory: () => {
      throw new Error("世界读取不该创建 actor runtime");
    },
  })(noopSink());
  return {
    driver,
    gitCalls: exec.calls,
    grepRequests: fs.requests,
    readPaths: fs.readPaths,
    globRequests: fs.globRequests,
  };
}

// ————————————————————————————————————————————————————————————————
// argv: the read-only boundary is exactly these arrays
// ————————————————————————————————————————————————————————————————

describe("git world reads — exact argv", () => {
  it("changedFiles with no base unions tracked changes with untracked files", async () => {
    // The union of two commands. Untracked files are changes to a reader - missing them would make this primitive useless on a freshly opened
    // feature branch. There is also a rev-parse before: online paths are repository-root-relative, so the prefix must be stripped.
    const { driver, gitCalls } = makeDriver({
      git: [PREFIX_AT_ROOT, { stdout: nul("b.ts", "a.ts") }, { stdout: nul("c.ts", "a.ts") }],
    });
    await expect(driver.executeWorldRead("git-changed-files", [])).resolves.toEqual([
      "a.ts",
      "b.ts",
      "c.ts",
    ]);
    expect(gitCalls.map((c) => c.argv)).toEqual([
      ["rev-parse", "--show-prefix"],
      ["diff", "--no-ext-diff", "--no-textconv", "--name-only", "-z", "HEAD", "--", "."],
      ["ls-files", "--others", "--exclude-standard", "-z", "--full-name", "--", "."],
    ]);
    // Every call takes the workspace root as cwd.
    expect(gitCalls.every((c) => c.cwd === CWD)).toBe(true);
  });

  it("changedFiles with a base asks only about tracked history", async () => {
    // "What changed relative to some ref" is a question about tracked history - a file that never entered git compares against no ref,
    // so this path has **no** ls-files.
    const { driver, gitCalls } = makeDriver({
      git: [PREFIX_AT_ROOT, { stdout: nul("src/a.ts") }],
    });
    await expect(driver.executeWorldRead("git-changed-files", ["main"])).resolves.toEqual([
      "src/a.ts",
    ]);
    expect(gitCalls.map((c) => c.argv)).toEqual([
      ["rev-parse", "--show-prefix"],
      ["diff", "--no-ext-diff", "--no-textconv", "--name-only", "-z", "main", "--", "."],
    ]);
  });

  it("diff defaults base to HEAD and pathspec to the workspace, always after --", async () => {
    // With no path, pathspec defaults to `.`: otherwise changedFiles would say "only a.md changed" while diff hands over
    // a repository-level patch - two primitives answering "what counts as a change" differently.
    const noPath = makeDriver({ git: [{ stdout: "@@ -1 +1 @@\n" }] });
    await expect(noPath.driver.executeWorldRead("git-diff", [])).resolves.toContain("@@");
    expect(noPath.gitCalls[0]?.argv).toEqual([
      "diff",
      "--no-ext-diff",
      "--no-textconv",
      "--relative",
      "HEAD",
      "--",
      ".",
    ]);

    const withPath = makeDriver({ git: [{ stdout: "diff" }] });
    await withPath.driver.executeWorldRead("git-diff", ["main", "src/a.ts"]);
    // `--` is part of the contract: a path that happens to share a branch name must not be read by git as a ref (nor the reverse).
    // An explicit path **replaces** the default pathspec.
    expect(withPath.gitCalls[0]?.argv).toEqual([
      "diff",
      "--no-ext-diff",
      "--no-textconv",
      "--relative",
      "main",
      "--",
      "src/a.ts",
    ]);

    const pathOnly = makeDriver({ git: [{ stdout: "diff" }] });
    await pathOnly.driver.executeWorldRead("git-diff", [undefined, "src/a.ts"]);
    expect(pathOnly.gitCalls[0]?.argv).toEqual([
      "diff",
      "--no-ext-diff",
      "--no-textconv",
      "--relative",
      "HEAD",
      "--",
      "src/a.ts",
    ]);
  });

  it("does not need a prefix lookup for the patch diff (git --relative does that base)", async () => {
    // The patch text is not a parsed path list, so the prefix cannot be stripped afterwards; this one relies on git own --relative
    // to align the baseline - and so needs no extra rev-parse run.
    const { driver, gitCalls } = makeDriver({ git: [{ stdout: "diff" }] });
    await driver.executeWorldRead("git-diff", []);
    expect(gitCalls).toHaveLength(1);
    expect(gitCalls[0]?.argv[0]).toBe("diff");
  });

  it("normalizes a windows-style relative path into a git pathspec", async () => {
    // Models writing Windows-style relative paths is routine; git pathspec eats `/` on all three platforms.
    const { driver, gitCalls } = makeDriver({ git: [{ stdout: "diff" }] });
    await driver.executeWorldRead("git-diff", ["HEAD", "src\\app\\a.ts"]);
    expect(gitCalls[0]?.argv).toEqual([
      "diff",
      "--no-ext-diff",
      "--no-textconv",
      "--relative",
      "HEAD",
      "--",
      "src/app/a.ts",
    ]);
  });

  it("status and log use their fixed argv", async () => {
    const status = makeDriver({
      git: [PREFIX_AT_ROOT, { stdout: nul("# branch.head main") }],
    });
    await status.driver.executeWorldRead("git-status", []);
    expect(status.gitCalls.map((c) => c.argv)).toEqual([
      ["rev-parse", "--show-prefix"],
      ["status", "--porcelain=v2", "-z", "--branch", "--", "."],
    ]);

    const dflt = makeDriver({ git: [{ stdout: "" }] });
    await dflt.driver.executeWorldRead("git-log", []);
    // log deliberately carries **no** pathspec and no -z: a commit is a repository-level object, and adding a pathspec would change the semantics to
    // "commits that touched the workspace"; and %s is single-line by definition, so splitting records by line is reliable.
    expect(dflt.gitCalls[0]?.argv).toEqual([
      "log",
      `-n${WORLD_READ_CAPS.gitLogDefaultCount}`,
      "--pretty=format:%H%x00%s%x00%an%x00%aI",
    ]);
    expect(dflt.gitCalls).toHaveLength(1);

    const five = makeDriver({ git: [{ stdout: "" }] });
    await five.driver.executeWorldRead("git-log", [5]);
    expect(five.gitCalls[0]?.argv).toEqual([
      "log",
      "-n5",
      "--pretty=format:%H%x00%s%x00%an%x00%aI",
    ]);
  });
});

// ————————————————————————————————————————————————————————————————
// Workspace convergence: online is repository-root-relative, handed over is workspace-relative
// ————————————————————————————————————————————————————————————————

describe("git world reads — workspace-relative paths", () => {
  it("strips the workspace prefix when the workspace is a repo subdirectory", async () => {
    // Measured fact: `-z` makes porcelain status output **repository-root-relative** paths, and no flag/config can
    // turn it back to cwd-relative; `diff --name-only` also defaults to root-relative. So the baseline is uniformly root-relative online, with this side
    // stripping the prefix once - three commands each depending on a different git default is exactly the bug that emits two kinds of baseline paths.
    const { driver } = makeDriver({
      git: [
        { stdout: "sub/nested/\n" },
        { stdout: nul("sub/nested/deep.ts", "sub/nested/other.ts") },
        { stdout: nul("sub/nested/untracked.ts") },
      ],
    });
    await expect(driver.executeWorldRead("git-changed-files", [])).resolves.toEqual([
      "deep.ts",
      "other.ts",
      "untracked.ts",
    ]);
  });

  it("strips the prefix in status buckets too", async () => {
    const { driver } = makeDriver({
      git: [
        { stdout: "sub/\n" },
        {
          stdout: nul(
            "# branch.head main",
            "1 M. N... 100644 100644 100644 aaa bbb sub/staged.ts",
            "? sub/new.ts",
          ),
        },
      ],
    });
    await expect(driver.executeWorldRead("git-status", [])).resolves.toEqual({
      branch: "main",
      clean: false,
      staged: ["staged.ts"],
      unstaged: [],
      untracked: ["new.ts"],
    });
  });

  it("fails loudly if git reports a path outside the workspace prefix", async () => {
    // pathspec already guarantees the scope, so reaching here means some assumption collapsed. Handing a path with ../ to
    // the script at this point is exactly what this convergence guards against - and the script would take it to files.read.
    const { driver } = makeDriver({
      git: [{ stdout: "sub/\n" }, { stdout: nul("outside/elsewhere.ts") }],
    });
    await expect(driver.executeWorldRead("git-changed-files", ["main"])).rejects.toMatchObject({
      code: "DriverError",
    });
  });

  it("is identity at the repo root (the common case pays nothing)", async () => {
    const { driver } = makeDriver({
      git: [PREFIX_AT_ROOT, { stdout: nul("a.ts", "sub/b.ts") }],
    });
    await expect(driver.executeWorldRead("git-changed-files", ["main"])).resolves.toEqual([
      "a.ts",
      "sub/b.ts",
    ]);
  });
});

// ————————————————————————————————————————————————————————————————
// porcelain v2 parsing
// ————————————————————————————————————————————————————————————————

describe("git status — porcelain v2 -z parsing", () => {
  /** One status read: first a root-prefix reply, then a `-z` porcelain stretch. */
  function statusDriver(...segments: string[]) {
    return makeDriver({ git: [PREFIX_AT_ROOT, { stdout: nul(...segments) }] });
  }

  it("reports a clean tree with its branch", async () => {
    // The header segment is likewise NUL-terminated (not newline) - confirmed by measurement.
    const { driver } = statusDriver(
      "# branch.oid 1111111111111111111111111111111111111111",
      "# branch.head main",
      "# branch.upstream origin/main",
      "# branch.ab +0 -0",
    );
    await expect(driver.executeWorldRead("git-status", [])).resolves.toEqual({
      branch: "main",
      clean: true,
      staged: [],
      unstaged: [],
      untracked: [],
    });
  });

  it("splits staged / unstaged / untracked, and reports a file in both when it is", async () => {
    // The two letters of `XY` are the staging-area and workspace states, `.` meaning unchanged. So a file "changed, staged, then changed again"
    // appears in both staged and unstaged - not a duplicate but two different facts.
    const { driver } = statusDriver(
      "# branch.head feature/x",
      "1 M. N... 100644 100644 100644 aaa bbb staged-only.ts",
      "1 .M N... 100644 100644 100644 aaa bbb worktree only.ts",
      "1 MM N... 100644 100644 100644 aaa bbb both.ts",
      "? untracked one.ts",
      "? another.ts",
    );
    await expect(driver.executeWorldRead("git-status", [])).resolves.toEqual({
      branch: "feature/x",
      clean: false,
      // Paths may contain spaces: parsing follows "skip N fixed-width fields, take the remainder", never a wholesale split.
      staged: ["both.ts", "staged-only.ts"],
      unstaged: ["both.ts", "worktree only.ts"],
      untracked: ["another.ts", "untracked one.ts"],
    });
  });

  it("consumes a rename entry's second segment instead of misreading it as a record", async () => {
    // Under `-z` a rename/copy entry takes **two segments**: `2 … R100 <new path>\0<original path>` (TAB-separated without -z).
    // Under-consume that segment and the original path is taken as the next record - it starts with no type character, so it is silently dropped, and the real record
    // right after is read misaligned. Here a rename immediately followed by a real record catches that misalignment.
    const { driver } = statusDriver(
      "# branch.head main",
      "2 R. N... 100644 100644 100644 aaa bbb R100 new/name.ts",
      "old/name.ts",
      "1 .M N... 100644 100644 100644 aaa bbb after-rename.ts",
    );
    await expect(driver.executeWorldRead("git-status", [])).resolves.toEqual({
      branch: "main",
      clean: false,
      // Only the **new** path is handed over: what the facade reports is "which paths changed now". The original path appears in no bucket.
      staged: ["new/name.ts"],
      unstaged: ["after-rename.ts"],
      untracked: [],
    });
  });

  it("carries a non-ASCII filename through verbatim", async () => {
    // Without `-z`, core.quotePath would C-quote it into `"\346\226\207..."`. For this repository users
    // that is the norm, not an edge, so this is the first reason `-z` exists.
    const { driver } = statusDriver(
      "# branch.head main",
      "1 .M N... 100644 100644 100644 aaa bbb 文档 中文.md",
      "? 未跟踪.txt",
    );
    await expect(driver.executeWorldRead("git-status", [])).resolves.toMatchObject({
      unstaged: ["文档 中文.md"],
      untracked: ["未跟踪.txt"],
    });
  });

  it("carries a newline-containing filename through intact", async () => {
    // The second reason `-z` exists: line-splitting would break this filename into two nonexistent paths with no error at all -
    // "rare and silently wrong" is exactly the failure shape this code does not accept.
    const { driver } = statusDriver("# branch.head main", "? has\nnewline.txt");
    await expect(driver.executeWorldRead("git-status", [])).resolves.toMatchObject({
      untracked: ["has\nnewline.txt"],
    });
  });

  it("omits branch entirely on a detached HEAD", async () => {
    // git writes the literal "(detached)". Handing it over as a branch name, the script would take it to diff.
    const { driver } = statusDriver("# branch.oid abc", "# branch.head (detached)");
    const status = (await driver.executeWorldRead("git-status", [])) as Record<string, unknown>;
    expect(status.branch).toBeUndefined();
    expect("branch" in status).toBe(false);
    expect(status.clean).toBe(true);
  });

  it("counts an unmerged entry as unstaged work", async () => {
    // A conflicted file does have "a todo", but it is not "ready to commit", so it lands in unstaged, not staged.
    const { driver } = statusDriver(
      "# branch.head main",
      "u UU N... 100644 100644 100644 100644 aaa bbb ccc conflicted.ts",
    );
    await expect(driver.executeWorldRead("git-status", [])).resolves.toMatchObject({
      clean: false,
      staged: [],
      unstaged: ["conflicted.ts"],
    });
  });
});

describe("git path lists — -z parsing", () => {
  it("carries non-ASCII and newline-containing filenames through changedFiles", async () => {
    const { driver } = makeDriver({
      git: [
        PREFIX_AT_ROOT,
        { stdout: nul("文档 中文.md", "src/a.ts") },
        { stdout: nul("未跟踪.txt", "has\nnewline.txt") },
      ],
    });
    await expect(driver.executeWorldRead("git-changed-files", [])).resolves.toEqual([
      "has\nnewline.txt",
      "src/a.ts",
      "文档 中文.md",
      "未跟踪.txt",
    ]);
  });

  it("tolerates the trailing NUL terminator without emitting an empty path", async () => {
    const { driver } = makeDriver({
      git: [PREFIX_AT_ROOT, { stdout: nul("a.ts") }],
    });
    await expect(driver.executeWorldRead("git-changed-files", ["main"])).resolves.toEqual(["a.ts"]);
  });

  it("returns an empty list for an empty -z output", async () => {
    const { driver } = makeDriver({ git: [PREFIX_AT_ROOT, { stdout: "" }] });
    await expect(driver.executeWorldRead("git-changed-files", ["main"])).resolves.toEqual([]);
  });
});

describe("git log — NUL field parsing", () => {
  it("parses NUL-separated records into commits, newest first", async () => {
    const { driver } = makeDriver({
      git: [
        {
          stdout:
            "aaa\u0000feat: add thing\u0000Ada\u00002026-08-20T10:00:00+08:00\n" +
            "bbb\u0000fix: a | pipe, a: colon and  spaces\u0000Bob Builder\u00002026-08-19T09:00:00+08:00",
        },
      ],
    });
    await expect(driver.executeWorldRead("git-log", [2])).resolves.toEqual([
      { hash: "aaa", subject: "feat: add thing", author: "Ada", date: "2026-08-20T10:00:00+08:00" },
      {
        hash: "bbb",
        // NUL separation, rather than any other separator, exists so `|` / `:` / consecutive spaces in subjects are all safe.
        subject: "fix: a | pipe, a: colon and  spaces",
        author: "Bob Builder",
        date: "2026-08-19T09:00:00+08:00",
      },
    ]);
  });

  it("returns an empty list for an empty log", async () => {
    const { driver } = makeDriver({ git: [{ stdout: "" }] });
    await expect(driver.executeWorldRead("git-log", [])).resolves.toEqual([]);
  });

  it("fails loudly on a record whose field count is wrong", async () => {
    // The format string and the parser live in the same module; a disagreement between them can only mean a local change went wrong; a half-filled
    // commit would flow all the way into the journal and the model context.
    const { driver } = makeDriver({ git: [{ stdout: "aaa\u0000only-two" }] });
    await expect(driver.executeWorldRead("git-log", [])).rejects.toMatchObject({
      code: "DriverError",
    });
  });
});

// ————————————————————————————————————————————————————————————————
// Argument validation: base / path / count
// ————————————————————————————————————————————————————————————————

describe("git world reads — argument validation", () => {
  const rejects = async (op: "git-diff" | "git-changed-files" | "git-log", args: unknown[]) => {
    const { driver, gitCalls } = makeDriver({ git: [PREFIX_AT_ROOT, { stdout: "" }] });
    await expect(driver.executeWorldRead(op, args)).rejects.toMatchObject({
      code: "DriverError",
    });
    // A validation failure must **not** have already spawned a git: argv is built before anything runs, so a bad base /
    // bad path should not even reach rev-parse.
    expect(gitCalls).toEqual([]);
  };

  it("rejects a base that would be read as an option", async () => {
    // `-foo` would be read by git as an option, not a ref, and "which options exist" is not ours to decide.
    await rejects("git-diff", ["-foo"]);
    await rejects("git-changed-files", ["--cached"]);
  });

  it("rejects a range base (v1 accepts a single ref only)", async () => {
    await rejects("git-diff", ["main..HEAD"]);
    await rejects("git-diff", ["main...HEAD"]);
    await rejects("git-changed-files", ["a..b"]);
  });

  it("rejects whitespace and reflog/rev syntax in a base", async () => {
    await rejects("git-diff", ["main HEAD"]);
    await rejects("git-diff", ["main\tx"]);
    await rejects("git-diff", ["HEAD@{1}"]);
    await rejects("git-diff", ["HEAD:src/a.ts"]);
    await rejects("git-diff", [""]);
  });

  it("accepts the single-ref forms a script actually writes", async () => {
    for (const base of ["HEAD", "HEAD~3", "HEAD^", "main", "origin/main", "v1.2.3", "abc123"]) {
      const { driver, gitCalls } = makeDriver({ git: [{ stdout: "" }] });
      await driver.executeWorldRead("git-diff", [base]);
      expect(gitCalls[0]?.argv).toEqual([
        "diff",
        "--no-ext-diff",
        "--no-textconv",
        "--relative",
        base,
        "--",
        ".",
      ]);
    }
  });

  it("accepts a legitimate nested path", async () => {
    const { driver, gitCalls } = makeDriver({ git: [{ stdout: "" }] });
    await driver.executeWorldRead("git-diff", ["HEAD", "sub/nested/deep.ts"]);
    expect(gitCalls[0]?.argv).toEqual([
      "diff",
      "--no-ext-diff",
      "--no-textconv",
      "--relative",
      "HEAD",
      "--",
      "sub/nested/deep.ts",
    ]);
  });

  it("rejects an absolute or escaping path", async () => {
    await rejects("git-diff", ["HEAD", "/etc/passwd"]);
    // Platform-independent: posix isAbsolute does not recognize `C:\x`, and this validation must give the same answer on all three platforms.
    await rejects("git-diff", ["HEAD", "C:\\Windows\\x"]);
    await rejects("git-diff", ["HEAD", "\\\\server\\share"]);
    await rejects("git-diff", ["HEAD", "../outside/a.ts"]);
    await rejects("git-diff", ["HEAD", "src/../../a.ts"]);
    // `-foo` after `--` is already safe, but still rejected: the day `--` goes missing, it is an option.
    await rejects("git-diff", ["HEAD", "-foo"]);
    await rejects("git-diff", ["HEAD", ""]);
  });

  it("rejects a log count above the cap rather than silently clamping it", async () => {
    // Asking for 500 entries but getting 100 would become, inside the script own logic, an unanswerable "why is history so short".
    await rejects("git-log", [WORLD_READ_CAPS.gitLogMaxCount + 1]);
    await rejects("git-log", [1000]);
    await rejects("git-log", [0]);
    await rejects("git-log", [-1]);
    await rejects("git-log", [2.5]);
    await rejects("git-log", ["5"]);
    await rejects("git-log", [5, 6]);
  });

  it("accepts a log count exactly at the cap", async () => {
    const { driver, gitCalls } = makeDriver({ git: [{ stdout: "" }] });
    await driver.executeWorldRead("git-log", [WORLD_READ_CAPS.gitLogMaxCount]);
    expect(gitCalls[0]?.argv[1]).toBe(`-n${WORLD_READ_CAPS.gitLogMaxCount}`);
  });

  it("rejects extra arguments on a no-argument op", async () => {
    const { driver, gitCalls } = makeDriver({ git: [{ stdout: "" }] });
    await expect(driver.executeWorldRead("git-status", ["extra"])).rejects.toMatchObject({
      code: "DriverError",
    });
    await expect(driver.executeWorldRead("git-diff", ["a", "b", "c"])).rejects.toMatchObject({
      code: "DriverError",
    });
    expect(gitCalls).toEqual([]);
  });
});

// ————————————————————————————————————————————————————————————————
// Failures and caps
// ————————————————————————————————————————————————————————————————

describe("git world reads — failure and caps", () => {
  it("turns a non-repository / missing-binary failure into a catchable DriverError", async () => {
    // The spec fall-back-to-files.glob idiom is a plain try/catch, so this failure must be
    // **node-level** and carry the stderr clue.
    const failed: GitReply = {
      exitCode: 128,
      status: "failed",
      stderr: "fatal: not a git repository\n",
    };
    // Outside a repository the **first** command (rev-parse) already fails, so the two assertions each consume only one reply.
    const { driver } = makeDriver({ git: [failed, failed] });
    await expect(driver.executeWorldRead("git-status", [])).rejects.toMatchObject({
      code: "DriverError",
    });
    await expect(driver.executeWorldRead("git-status", [])).rejects.toThrow(/not a git repository/);
  });

  it("treats a spawn error as a DriverError too", async () => {
    const { driver } = makeDriver({
      git: [{ status: "spawn_error", stderr: "spawn git ENOENT" }],
    });
    await expect(driver.executeWorldRead("git-log", [])).rejects.toMatchObject({
      code: "DriverError",
    });
  });

  it("rejects an over-cap diff with WorldReadCapExceeded and actionable guidance", async () => {
    const cap = WORLD_READ_CAPS.gitDiffMaxBytes;
    const overflowing: GitReply = { stdout: "x".repeat(64), bytes: cap + 1, truncated: true };
    const { driver, gitCalls } = makeDriver({ git: [overflowing, overflowing] });
    await expect(driver.executeWorldRead("git-diff", [])).rejects.toMatchObject({
      code: "WorldReadCapExceeded",
    });
    await expect(driver.executeWorldRead("git-diff", [])).rejects.toThrow(/path/);
    // The cap + 1 inline cap is the overflow-probe technique: exactly cap bytes must be distinguishable from "truncated".
    expect(gitCalls[0]?.maxInlineBytes).toBe(cap + 1);
  });

  it("passes a diff exactly at the cap through", async () => {
    const cap = WORLD_READ_CAPS.gitDiffMaxBytes;
    const { driver } = makeDriver({ git: [{ stdout: "ok", bytes: cap, truncated: false }] });
    await expect(driver.executeWorldRead("git-diff", [])).resolves.toBe("ok");
  });
});

// ————————————————————————————————————————————————————————————————
// files.glob
// ————————————————————————————————————————————————————————————————

// This group of cases pins a real incident of 2026-08-26 (the seq-map bug scan run dwfrun-00cefbcb):
// worldGlob used to hand the filesystem-port results over verbatim - absolute paths, mtime descending, and silently inheriting the port
// 100-entry default cap meant for UI tools. Absolute paths made every `startsWith("apps/…")` route in the script
// miss, collapsing a 6-way fan-out to 1; mtime order gave one script two different fan-out orders across submissions; the silent 100-entry truncation
// violated the caps general rule of "reject, never truncate". Each of the three contracts has a nail here.
describe("files.glob world read", () => {
  it("maps the port's mtime-ordered absolute paths to lexicographic workspace-relative", async () => {
    const { driver, globRequests } = makeDriver({
      // The port returns mtime-descending, absolute/relative mixed (the real adapter gives absolute paths; shape normalization is driver business).
      glob: ["/ws/src/z.ts", "/ws/a.ts", "src/m.ts"],
    });
    await expect(driver.executeWorldRead("glob", ["**/*.ts"])).resolves.toEqual([
      "a.ts",
      "src/m.ts",
      "src/z.ts",
    ]);
    expect(globRequests[0]).toMatchObject({
      path: CWD,
      pattern: "**/*.ts",
      // The cap+1 idiom (same family as grep): with exactly cap entries, "just right" and "a million truncated" are indistinguishable.
      maxResults: WORLD_READ_CAPS.globMaxFiles + 1,
    });
  });

  it("rejects over-cap file counts with actionable guidance, never a truncated view", async () => {
    // A truncated world view gets recorded by the journal, replayed verbatim by resume, and fanned out by the script.
    const cap = WORLD_READ_CAPS.globMaxFiles;
    const tooMany = Array.from({ length: cap + 1 }, (_, i) => `/ws/f${i}.ts`);
    const { driver } = makeDriver({ glob: tooMany });
    await expect(driver.executeWorldRead("glob", ["**/*"])).rejects.toMatchObject({
      code: "WorldReadCapExceeded",
    });
    await expect(driver.executeWorldRead("glob", ["**/*"])).rejects.toThrow(/pattern/);
  });

  it("passes a file count exactly at the cap through", async () => {
    const cap = WORLD_READ_CAPS.globMaxFiles;
    const exact = Array.from({ length: cap }, (_, i) => `/ws/f${i}.ts`);
    const { driver } = makeDriver({ glob: exact });
    const files = (await driver.executeWorldRead("glob", ["**/*"])) as string[];
    expect(files).toHaveLength(cap);
  });

  it("rejects when the port reports truncation even under the count cap", async () => {
    // The same line as grep: if the port truncates for another reason, what we hold is not the complete result.
    const { driver } = makeDriver({ glob: ["/ws/a.ts"], globTruncated: true });
    await expect(driver.executeWorldRead("glob", ["*.ts"])).rejects.toMatchObject({
      code: "WorldReadCapExceeded",
    });
  });
});

// ————————————————————————————————————————————————————————————————
// files.grep
// ————————————————————————————————————————————————————————————————

describe("files.grep world read", () => {
  it("maps port entries to workspace-relative {path, line, text}", async () => {
    const { driver, grepRequests } = makeDriver({
      grep: [
        { path: "/ws/src/a.ts", lineNumber: 12, text: "// TODO: fix" },
        { path: "src/b.ts", lineNumber: 3, text: "// TODO: later" },
        // The port in other outputMode values produces entries without line numbers; that is not a content hit.
        { path: "/ws/src/c.ts", count: 4 },
      ],
    });
    await expect(driver.executeWorldRead("grep", ["TODO", "*.ts"])).resolves.toEqual([
      { path: "src/a.ts", line: 12, text: "// TODO: fix" },
      { path: "src/b.ts", line: 3, text: "// TODO: later" },
    ]);
    expect(grepRequests[0]).toMatchObject({
      path: CWD,
      pattern: "TODO",
      glob: "*.ts",
      outputMode: "content",
      showLineNumbers: true,
      headLimit: WORLD_READ_CAPS.grepMaxMatches + 1,
    });
  });

  it("omits glob entirely when the script did not pass one", async () => {
    const { driver, grepRequests } = makeDriver({ grep: [] });
    await expect(driver.executeWorldRead("grep", ["TODO"])).resolves.toEqual([]);
    expect("glob" in grepRequests[0]!).toBe(false);
    // An explicit undefined is script-writable (`grep(p, undefined)`), normalized into the same "absent".
    const explicit = makeDriver({ grep: [] });
    await explicit.driver.executeWorldRead("grep", ["TODO", undefined]);
    expect("glob" in explicit.grepRequests[0]!).toBe(false);
  });

  it("rejects over-cap match counts with actionable guidance, never a truncated view", async () => {
    // Truncation hands the script a quietly incomplete world view, and the script will fan out on it next - the fan-out is the expensive step.
    const cap = WORLD_READ_CAPS.grepMaxMatches;
    const tooMany = Array.from({ length: cap + 1 }, (_, i) => ({
      path: `/ws/f${i}.ts`,
      lineNumber: 1,
      text: "hit",
    }));
    const { driver } = makeDriver({ grep: tooMany });
    await expect(driver.executeWorldRead("grep", ["."])).rejects.toMatchObject({
      code: "WorldReadCapExceeded",
    });
    await expect(driver.executeWorldRead("grep", ["."])).rejects.toThrow(/glob/);
  });

  it("passes a match count exactly at the cap through", async () => {
    const cap = WORLD_READ_CAPS.grepMaxMatches;
    const exact = Array.from({ length: cap }, (_, i) => ({
      path: `f${i}.ts`,
      lineNumber: 1,
      text: "h",
    }));
    const { driver } = makeDriver({ grep: exact });
    const matches = (await driver.executeWorldRead("grep", ["."])) as unknown[];
    expect(matches).toHaveLength(cap);
  });

  it("rejects when the port reports truncation even under the count cap", async () => {
    // If the port truncates for another reason, what we hold is not the complete result - the same thing as "hit count over the cap".
    const { driver } = makeDriver({
      grep: [{ path: "a.ts", lineNumber: 1, text: "h" }],
      grepTruncated: true,
    });
    await expect(driver.executeWorldRead("grep", ["."])).rejects.toMatchObject({
      code: "WorldReadCapExceeded",
    });
  });

  it("rejects an over-cap serialized size even when the match count is fine", async () => {
    // The two caps **reject on first arrival**: a few hits can also be huge (a one-line minified bundle).
    const bigLine = "x".repeat(WORLD_READ_CAPS.grepMaxSerializedBytes);
    const { driver } = makeDriver({
      grep: [{ path: "bundle.js", lineNumber: 1, text: bigLine }],
    });
    await expect(driver.executeWorldRead("grep", ["x"])).rejects.toMatchObject({
      code: "WorldReadCapExceeded",
    });
  });

  it("rejects malformed grep arity", async () => {
    const { driver } = makeDriver({ grep: [] });
    await expect(driver.executeWorldRead("grep", [])).rejects.toMatchObject({
      code: "DriverError",
    });
    await expect(driver.executeWorldRead("grep", [42])).rejects.toMatchObject({
      code: "DriverError",
    });
    await expect(driver.executeWorldRead("grep", ["a", 42])).rejects.toMatchObject({
      code: "DriverError",
    });
    await expect(driver.executeWorldRead("grep", ["a", "b", "c"])).rejects.toMatchObject({
      code: "DriverError",
    });
  });
});

// ————————————————————————————————————————————————————————————————
// facade / driver shape consistency
// ————————————————————————————————————————————————————————————————

describe("facade / driver shape agreement", () => {
  it("returns exactly the fields the facade declares", () => {
    // The driver-side GrepMatch / GitStatus / GitCommit are TS mirrors of FACADE_DTS (the facade is a
    // string asset whose types cannot be imported directly). This assertion makes "mirror drift" fail here, not
    // when some script reads an undefined field.
    for (const declaration of [
      "declare interface GrepMatch",
      "declare interface GitStatus",
      "declare interface GitCommit",
      "declare const git",
      "glob(pattern: string): Promise<string[]>",
      "grep(pattern: string, glob?: string)",
      "changedFiles(base?: string)",
      "diff(base?: string, path?: string)",
      "status(): Promise<GitStatus>",
      "log(count?: number): Promise<GitCommit[]>",
    ]) {
      expect(FACADE_DTS).toContain(declaration);
    }
  });
});

// ————————————————————————————————————————————————————————————————
// Workspace convergence: a files.read path must land inside the workspace
// ————————————————————————————————————————————————————————————————

describe("files.read — workspace containment", () => {
  it("resolves a legitimate nested path against the workspace", async () => {
    const { driver, readPaths } = makeDriver({});
    await expect(driver.executeWorldRead("read", ["sub/nested/a.ts"])).resolves.toBe("body");
    expect(readPaths).toEqual([`${CWD}/sub/nested/a.ts`]);
  });

  it("rejects a path that escapes the workspace with ..", async () => {
    // This check became pressing when git.* landed: `changedFiles() -> files.read(p)` is the most obvious
    // two-line combination, and git native output carries a ../ prefix when the workspace is a repository subdirectory. The obvious combination of a primitive
    // should not be a trap.
    const { driver, readPaths } = makeDriver({});
    for (const escape of ["../outside.ts", "sub/../../outside.ts", "../../etc/passwd"]) {
      await expect(driver.executeWorldRead("read", [escape])).rejects.toMatchObject({
        code: "DriverError",
      });
    }
    // The port never got hit once: rejection happens after resolution, before the read.
    expect(readPaths).toEqual([]);
  });

  it("rejects an absolute path outside the workspace", async () => {
    const { driver, readPaths } = makeDriver({});
    await expect(driver.executeWorldRead("read", ["/etc/passwd"])).rejects.toMatchObject({
      code: "DriverError",
    });
    expect(readPaths).toEqual([]);
  });

  it("accepts a path that normalizes back inside the workspace", async () => {
    // `sub/../a.ts` normalizes to `a.ts`, still inside the workspace - the criterion is the position **after resolution**, not whether `..`
    // ever appeared in the literal.
    const { driver } = makeDriver({});
    await expect(driver.executeWorldRead("read", ["sub/../a.ts"])).resolves.toBe("body");
  });
});
