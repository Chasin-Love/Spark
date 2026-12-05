import { readFileSync, readdirSync } from "node:fs";
import { mkdtemp, mkdir, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, relative, resolve } from "node:path";
import { describe, expect, it } from "vitest";
import {
  findE2EBashOutputPath,
  E2E_RUNTIME_RELATIVE_ROOT,
  E2E_RUNTIME_ROOT_REPLAY_TOKEN,
  createE2EReplayFixtureVariables,
  isE2EHomeDirName,
  isIsolatedE2EHomeDir,
  resolveE2EHomeDir,
  resolveE2EStorageRoot,
  resolveE2ERuntimePath,
  resolveE2ERuntimeRoot,
  resolveE2EShellPath,
  resolveE2EToolPath,
} from "./e2e/helpers/e2e-runtime-paths.js";

const DESKTOP_TEST_DIR = import.meta.dirname;
const E2E_DIR = join(DESKTOP_TEST_DIR, "e2e");
const SOURCE_EXTENSIONS = new Set([".js", ".json", ".mjs", ".ts", ".tsx"]);
// This guard constrains that "Desktop E2E's own runtime files must not land in the local system /tmp".
// R3A-BLD-09's object under test happens to be the remote host's /tmp (8MB noexec tmpfs); the case must assert
// the remote mount properties and that /tmp has no zcode-server residue after install; the /tmp here is not a local runtime path.
// New exemptions must be explicitly registered with a reason like this, avoiding the guard being loosened wholesale.
const REMOTE_TMP_ASSERTION_SOURCES = new Set([
  // Case promotion moves files; exact-path exemptions must be updated with the migration, still only allowing the scenarios listed below.
  "conversation-session/remote/installation/conversation-session-r3-install-environment.test.ts",
  // The numeric UID's HOME/workdir is inside the Docker container under test; it is not a runtime file on the Desktop host.
  "conversation-session/remote/connection/conversation-session-r3-docker-transport.test.ts",
  // Fix reason: the following cases were merged on 10-27 / 11-03 without registering exemptions, and the guard was already failing on staging.
  // /tmp inside the SSH/Docker container under test: private tmp mounts, probe fixtures, sampling/kill logs, auth counts and install packages.
  "conversation-session/remote/installation/conversation-session-r3-daemon-service-fallback.test.ts",
  "conversation-session/remote/installation/conversation-session-ssh-probe-validation.test.ts",
  "conversation-session/remote/installation/conversation-session-ssh-remote-daemon-starting-reuse.test.ts",
  "conversation-session/remote/installation/conversation-session-ssh-remote-install-killed.test.ts",
  "conversation-session/remote/installation/conversation-session-ssh-remote-legacy-install-handoff.test.ts",
  "helpers/remote-restart-stale-daemon.ts",
  // A local Unix socket needs a short absolute path (sun_path limit of about 104 chars); placing it in the isolated HOME would be too long;
  // the file is only a listen address, carries no E2E runtime state, and is deleted when the case ends.
  "conversation-session/remote/installation/conversation-session-r3-docker-daemon-unavailable.test.ts",
]);
// Match only system /tmp as the start of an absolute path: no path character directly before, and no further word characters after.
// Defect cause: it previously matched the includes("/tmp") substring, treating the remote Source's private staging directory
// "$HOME/.spark/tmp/prompt-attachments" as system /tmp too (the R3 attachments case was falsely reported).
const SYSTEM_TMP_PATH_PATTERN = /(?<![\w.\-~}$])\/tmp(?![\w-])/u;

describe("Desktop E2E runtime paths", () => {
  it("keeps runtime files below the isolated Agent execution workspace", () => {
    const e2eHomeDir = resolve("root", "isolated-e2e-home");

    expect(resolveE2ERuntimeRoot(e2eHomeDir)).toBe(join(e2eHomeDir, "SparkProject", ".zcode-e2e"));
    expect(resolveE2ERuntimePath("bg25", "release-child-bash")).toBe(
      join(resolveE2ERuntimeRoot(), "bg25", "release-child-bash"),
    );
  });

  it("uses portable absolute tool paths and workspace-relative shell paths", () => {
    expect(resolveE2EToolPath("bg25", "continued-work.txt")).toBe(
      resolveE2ERuntimePath("bg25", "continued-work.txt").replaceAll("\\", "/"),
    );
    expect(resolveE2EShellPath("bg25", "release-child-bash")).toBe(
      ".zcode-e2e/bg25/release-child-bash",
    );
    expect(E2E_RUNTIME_RELATIVE_ROOT).toBe(".zcode-e2e");
    expect(E2E_RUNTIME_ROOT_REPLAY_TOKEN).toBe("{{e2eRuntimeRoot}}");
    expect(createE2EReplayFixtureVariables(resolve("root", "fixture-home"))).toEqual({
      e2eRuntimeRoot: resolveE2ERuntimeRoot(resolve("root", "fixture-home")).replaceAll("\\", "/"),
    });
  });

  it("uses the existing E2E HOME precedence", () => {
    expect(
      resolveE2EHomeDir({
        cwd: resolve("root", "desktop"),
        env: { SPARK_DATA_BASE_DIR: resolve("root", "data-base") },
      }),
    ).toBe(resolve("root", "data-base"));
    expect(
      resolveE2EHomeDir({
        cwd: resolve("root", "desktop"),
        env: {
          SPARK_DATA_BASE_DIR: resolve("root", "data-base"),
          SPARK_E2E_HOME_DIR: resolve("root", "explicit-home"),
        },
      }),
    ).toBe(resolve("root", "explicit-home"));
  });

  it("keeps the E2E CLI storage under the legacy .spark directory", () => {
    const homeDir = resolve("root", "isolated-e2e-home");

    expect(resolveE2EStorageRoot(homeDir)).toBe(join(homeDir, ".spark"));
  });

  it("accepts only runner-isolated E2E HOME directories for fixture-writing guards", () => {
    expect(isIsolatedE2EHomeDir(resolve("repo", "desktop", ".e2e-home"))).toBe(true);
    expect(isIsolatedE2EHomeDir(resolve("repo", "desktop", ".e2e-home-run1"))).toBe(true);
    expect(isIsolatedE2EHomeDir(resolve("repo", "desktop", ".e2e-home-run1-shard-2"))).toBe(true);
    // When the explicit root directory name carries .e2e-home, shard subdirectories are allowed as well.
    expect(isIsolatedE2EHomeDir(resolve("srv", ".e2e-home", "run1", "shard-1-of-2"))).toBe(true);
    // An explicit root directory name without .e2e-home cannot be told apart from a real directory; the guard conservatively rejects.
    expect(isIsolatedE2EHomeDir(resolve("srv", "e2e-root", "run1", "shard-1-of-2"))).toBe(false);
    expect(isIsolatedE2EHomeDir(resolve("Users", "dev"))).toBe(false);
    expect(isIsolatedE2EHomeDir(undefined)).toBe(false);
    expect(isIsolatedE2EHomeDir("  ")).toBe(false);
    // Directories with the same prefix that are not the runner layout (misconfigured backup directories etc.) must not count as an isolated HOME.
    expect(isIsolatedE2EHomeDir(resolve("repo", "desktop", ".e2e-homebackup"))).toBe(false);
  });

  it("matches only the exact .e2e-home name or a dash-suffixed run directory", () => {
    expect(isE2EHomeDirName(".e2e-home")).toBe(true);
    expect(isE2EHomeDirName(".e2e-home-run1")).toBe(true);
    expect(isE2EHomeDirName(".e2e-homebackup")).toBe(false);
    expect(isE2EHomeDirName(".e2e-home2")).toBe(false);
    expect(isE2EHomeDirName("e2e-home")).toBe(false);
  });

  it("does not allow raw system /tmp paths in Desktop E2E runtime sources", () => {
    const offenders = collectSourceFiles(E2E_DIR)
      .filter((path) => SYSTEM_TMP_PATH_PATTERN.test(readFileSync(path, "utf-8")))
      .map((path) => relative(E2E_DIR, path).replaceAll("\\", "/"))
      .filter((path) => !REMOTE_TMP_ASSERTION_SOURCES.has(path));

    expect(offenders).toEqual([]);
  });
});

function collectSourceFiles(root: string): string[] {
  return readdirSync(root, { withFileTypes: true }).flatMap((entry) => {
    const path = join(root, entry.name);
    if (entry.isDirectory()) {
      return collectSourceFiles(path);
    }
    const extension = entry.name.slice(entry.name.lastIndexOf("."));
    return SOURCE_EXTENSIONS.has(extension) ? [path] : [];
  });
}

it("Bash 输出查找按 session/tool 隔离，区分清理完成与多个实际文件", async () => {
  const root = await mkdtemp(join(tmpdir(), "e2e-output-path-"));
  const storageRoot = join(root, "storage");
  const sessionId = "session_current";
  const toolCallId = "tool_current";
  const create = async (dir: string, session = sessionId) => {
    const path = join(root, dir, session, `${toolCallId}-stdout.log`);
    await mkdir(join(root, dir, session), { recursive: true });
    await writeFile(path, "output");
    return path;
  };
  try {
    await create("zcode-bash-other", "session_other");
    const options = { tempRoot: root, storageRoot };
    expect(await findE2EBashOutputPath(sessionId, toolCallId, options)).toBeNull();
    const path = await create("zcode-bash-current");
    expect(await findE2EBashOutputPath(sessionId, toolCallId, options)).toBe(path);
    await create("zcode-bash-duplicate");
    await expect(findE2EBashOutputPath(sessionId, toolCallId, options)).rejects.toThrow("没有唯一");
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});
