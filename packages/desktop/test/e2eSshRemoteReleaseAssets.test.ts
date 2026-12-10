import { readFile } from "node:fs/promises";
import { describe, expect, it, vi } from "vitest";

import {
  ensureSshRemoteReleaseAssets,
  resolveSshRemoteReleaseScope,
  type SshRemoteReleasePrepareRequest,
} from "./e2e/helpers/e2e-ssh-remote-release-assets.js";

const RELEASE_DIR = "/repo/packages/desktop/mock-cdn/releases/3.12.0";
const DESCRIPTOR_PATH = `${RELEASE_DIR}/source-server-release.json`;
// Consistent with the actual artifacts of stage:remote-assets (remoteAssetRelease.ts collectSourceServerRemoteReleaseArchives):
// the descriptor is written atomically last, and the four archives are named per target.
const RELEASE_FILES = [
  "source-server-release.json",
  "forge-server-linux-x64.tar.gz",
  "forge-server-linux-arm64.tar.gz",
  "forge-server-darwin-x64.tar.gz",
  "forge-server-darwin-arm64.tar.gz",
];

function normalize(path: string) {
  // join's separator varies by platform; the fake IO normalizes everything to posix form for cross-OS stability.
  return path.split("\\").join("/");
}

function descriptor(targets: string[]) {
  return JSON.stringify({
    schemaVersion: 1,
    version: "3.12.0",
    archives: targets.map((target) => ({
      target,
      version: "3.12.0",
      fileName: `forge-server-${target}.tar.gz`,
      sha256: "a".repeat(64),
      sizeBytes: 1024,
      urls: [`forge-server-${target}.tar.gz`],
    })),
  });
}

/** Fake implementation of the release directory: exists/readText read the same in-memory file table, and prepare can rewrite it. */
function createFakeRelease(files: Record<string, string>) {
  const table = new Map(
    Object.entries(files).map(([name, text]) => [`${RELEASE_DIR}/${name}`, text]),
  );
  return {
    table,
    exists: vi.fn(async (path: string) => table.has(normalize(path))),
    writeText: vi.fn(async (path: string, text: string) => {
      table.set(normalize(path), text);
    }),
    readText: vi.fn(async (path: string) => {
      const text = table.get(normalize(path));
      if (text === undefined) throw Object.assign(new Error("ENOENT"), { code: "ENOENT" });
      return text;
    }),
  };
}

const ALL_TARGETS = ["linux-x64", "linux-arm64", "darwin-x64", "darwin-arm64"];

/** Full all-platform release: the descriptor registers four targets, and all four archives are present. */
function completeAllRelease(): Record<string, string> {
  return {
    ...Object.fromEntries(RELEASE_FILES.map((name) => [name, "archive"])),
    "source-server-release.json": descriptor(ALL_TARGETS),
  };
}

describe("ensureSshRemoteReleaseAssets（默认全平台判断）", () => {
  it.each([undefined, "previous-commit", "current-commit"])(
    "only reuses complete CI archives built for the current revision (receipt=%s)",
    async (receipt) => {
      const files = completeAllRelease();
      if (receipt) files[".e2e-build-revision"] = receipt;
      const fixture = createFakeRelease(files);
      const prepareReleaseAssets = vi.fn();
      const prepared = await ensureSshRemoteReleaseAssets({
        ...fixture,
        releaseDir: RELEASE_DIR,
        buildRevision: "current-commit",
        prepareReleaseAssets,
      });
      expect(prepared).toBe(receipt !== "current-commit");
      expect(prepareReleaseAssets).toHaveBeenCalledTimes(receipt === "current-commit" ? 0 : 1);
      expect(fixture.table.get(`${RELEASE_DIR}/.e2e-build-revision`)).toBe("current-commit");
    },
  );

  it("invalidates the old receipt before prepare so a failed build cannot be reused", async () => {
    const files = completeAllRelease();
    delete files[RELEASE_FILES.at(-1)!];
    const fixture = createFakeRelease({ ...files, ".e2e-build-revision": "current-commit" });
    const options = { ...fixture, releaseDir: RELEASE_DIR, buildRevision: "current-commit" };
    await expect(
      ensureSshRemoteReleaseAssets({
        ...options,
        prepareReleaseAssets: async () => {
          fixture.table.set(`${RELEASE_DIR}/${RELEASE_FILES.at(-1)}`, "partial");
          throw new Error("build interrupted");
        },
      }),
    ).rejects.toThrow("build interrupted");
    expect(fixture.table.get(`${RELEASE_DIR}/.e2e-build-revision`)).toBe("");
    const prepareReleaseAssets = vi.fn();
    expect(await ensureSshRemoteReleaseAssets({ ...options, prepareReleaseAssets })).toBe(true);
    expect(prepareReleaseAssets).toHaveBeenCalledOnce();
    expect(fixture.table.get(`${RELEASE_DIR}/.e2e-build-revision`)).toBe("current-commit");
  });

  it("skips prepare when the descriptor lists all four targets and their archives exist", async () => {
    const prepareReleaseAssets = vi.fn();

    const prepared = await ensureSshRemoteReleaseAssets({
      ...createFakeRelease(completeAllRelease()),
      prepareReleaseAssets,
      releaseDir: RELEASE_DIR,
    });

    expect(prepared).toBe(false);
    expect(prepareReleaseAssets).not.toHaveBeenCalled();
  });

  it("does not treat legacy manifest-<platform>.json files as a complete release", async () => {
    // Bug root cause: the branch switched the remote release to the descriptor+archive layout and deleted
    // scripts/prepare-prebuilds.mjs, but the helper merged on staging still uses the four manifests as its completion sentinel,
    // so the new layout is always judged "incomplete"; a leftover old-layout directory must no longer count as a usable release either.
    const release = createFakeRelease(
      Object.fromEntries(
        ["linux-arm64", "linux-x64", "darwin-arm64", "darwin-x64"].map((platform) => [
          `manifest-${platform}.json`,
          "{}",
        ]),
      ),
    );
    const prepareReleaseAssets = vi.fn(() => {
      for (const [name, text] of Object.entries(completeAllRelease()))
        release.table.set(`${RELEASE_DIR}/${name}`, text);
    });

    const prepared = await ensureSshRemoteReleaseAssets({
      ...release,
      prepareReleaseAssets,
      releaseDir: RELEASE_DIR,
    });

    expect(prepared).toBe(true);
    expect(prepareReleaseAssets).toHaveBeenCalledOnce();
  });

  it("re-prepares when the release dir exists but the descriptor is missing", async () => {
    // Recheck regression (issueId Q-a2867155a0ed0492e7f5): when judging idempotence by directory existence, a half-finished directory left by
    // a prepare canceled mid-way would skip self-healing forever. beginSourceServerRemoteReleaseGeneration deletes the descriptor at the start
    // and rewrites it only after collect fully completes, so a missing descriptor means incomplete.
    const files = completeAllRelease();
    delete files["source-server-release.json"];
    const release = createFakeRelease(files);
    const prepareReleaseAssets = vi.fn(() => {
      release.table.set(DESCRIPTOR_PATH, descriptor(ALL_TARGETS));
    });

    const prepared = await ensureSshRemoteReleaseAssets({
      ...release,
      prepareReleaseAssets,
      releaseDir: RELEASE_DIR,
    });

    expect(prepared).toBe(true);
    expect(prepareReleaseAssets).toHaveBeenCalledOnce();
  });

  it("runs the full-platform entry without env overrides when nothing is declared", async () => {
    // When "Linux only" is not declared (server queue, CI), keep the original behavior: call the all-platform entry, without changing SPARK_ENV.
    const release = createFakeRelease({});
    const prepareReleaseAssets = vi.fn((_request: SshRemoteReleasePrepareRequest) => {
      for (const [name, text] of Object.entries(completeAllRelease()))
        release.table.set(`${RELEASE_DIR}/${name}`, text);
    });

    const prepared = await ensureSshRemoteReleaseAssets({
      ...release,
      prepareReleaseAssets,
      releaseDir: RELEASE_DIR,
    });

    expect(prepared).toBe(true);
    expect(prepareReleaseAssets).toHaveBeenCalledExactlyOnceWith({
      script: "prepare:remote-assets",
      env: {},
      args: [],
    });
  });

  it("stays fail-closed and names the missing archives when prepare does not complete", async () => {
    const prepareReleaseAssets = vi.fn();
    const release = createFakeRelease({
      "source-server-release.json": descriptor(ALL_TARGETS),
      "forge-server-linux-x64.tar.gz": "x64",
    });

    await expect(
      ensureSshRemoteReleaseAssets({
        ...release,
        prepareReleaseAssets,
        releaseDir: RELEASE_DIR,
      }),
    ).rejects.toThrow(
      /prepare:remote-assets.*\/releases\/3\.12\.0.*forge-server-linux-arm64\.tar\.gz, forge-server-darwin-x64\.tar\.gz, forge-server-darwin-arm64\.tar\.gz/u,
    );
    expect(prepareReleaseAssets).toHaveBeenCalledOnce();
  });
});

// Bug root cause (!3777 review CR-02): a Linux-scope rebuild only replaces the two Linux targets, and the descriptor only registers them,
// while old darwin archives remain in the same directory. The all-platform check originally only looked at file existence, and switching back to all would reuse them,
// and remote darwin installation would fail at the connection stage because the target is not in the descriptor. Both scopes must be judged by the descriptor.
describe("ensureSshRemoteReleaseAssets（all → linux → all 切换）", () => {
  it.each([undefined, "commit-2"])(
    "rebuilds the full release after a Linux-only rebuild left stale darwin archives (revision=%s)",
    async (buildRevision) => {
      const release = createFakeRelease({
        ...completeAllRelease(),
        ".e2e-build-revision": "commit-1",
      });
      const publish = (targets: readonly string[]) => () => {
        // Consistent with the publisher: only this round's targets' archives are covered, and the descriptor only registers this round's targets.
        for (const target of targets)
          release.table.set(`${RELEASE_DIR}/forge-server-${target}.tar.gz`, "fresh");
        release.table.set(DESCRIPTOR_PATH, descriptor([...targets]));
      };

      // 1. Linux-scope rebuild: darwin archives stay in the directory, but the descriptor no longer registers them.
      await ensureSshRemoteReleaseAssets({
        ...release,
        releaseDir: RELEASE_DIR,
        buildRevision: "commit-2",
        scope: "linux",
        prepareReleaseAssets: publish(["linux-x64", "linux-arm64"]),
      });
      expect(release.table.has(`${RELEASE_DIR}/forge-server-darwin-x64.tar.gz`)).toBe(true);

      // 2. Switch back to all platforms: even if the receipt matches (or the local machine passes no commit), it must rebuild.
      const prepareAll = vi.fn(publish(ALL_TARGETS));
      const prepared = await ensureSshRemoteReleaseAssets({
        ...release,
        releaseDir: RELEASE_DIR,
        buildRevision,
        prepareReleaseAssets: prepareAll,
      });

      expect(prepared).toBe(true);
      expect(prepareAll).toHaveBeenCalledOnce();
      const finalDescriptor = JSON.parse(release.table.get(DESCRIPTOR_PATH)!) as {
        archives: Array<{ target: string }>;
      };
      expect(finalDescriptor.archives.map((archive) => archive.target).sort()).toEqual(
        [...ALL_TARGETS].sort(),
      );
    },
  );
});

// Bug root cause (!3777 review CR-01 round 2): with SPARK_E2E_SKIP_AGENT_BUILD=1, onPrepare does not build the agent and only checks the entry
// exists; if the packager still skips rebuilding the first target's agent, it packs the old bundle from the workspace into the archive, then writes the current
// commit receipt, and later runs at the same commit keep reusing that wrong-version package. Skipping is allowed only when this round's onPrepare really built the agent.
describe("ensureSshRemoteReleaseAssets（打包器是否复用本轮 agent）", () => {
  it.each([
    [true, ["--skip-agent-build"]],
    [false, []],
    [undefined, []],
  ])("agentBundleBuiltThisRun=%s → prepare args %j", async (agentBundleBuiltThisRun, args) => {
    const release = createFakeRelease({ ".e2e-build-revision": "commit-0" });
    const prepareReleaseAssets = vi.fn((_request: SshRemoteReleasePrepareRequest) => {
      for (const [name, text] of Object.entries(completeAllRelease()))
        release.table.set(`${RELEASE_DIR}/${name}`, text);
    });

    await ensureSshRemoteReleaseAssets({
      ...release,
      releaseDir: RELEASE_DIR,
      buildRevision: "commit-1",
      agentBundleBuiltThisRun,
      prepareReleaseAssets,
    });

    expect(prepareReleaseAssets).toHaveBeenCalledExactlyOnceWith({
      script: "prepare:remote-assets",
      env: {},
      args,
    });
    expect(release.table.get(`${RELEASE_DIR}/.e2e-build-revision`)).toBe("commit-1");
  });
});

describe("ensureSshRemoteReleaseAssets（声明只需 Linux）", () => {
  it("accepts a descriptor that lists only the two Linux targets", async () => {
    const release = createFakeRelease({
      "source-server-release.json": descriptor(["linux-x64", "linux-arm64"]),
      "forge-server-linux-x64.tar.gz": "x64",
      "forge-server-linux-arm64.tar.gz": "arm64",
    });
    const prepareReleaseAssets = vi.fn();

    const prepared = await ensureSshRemoteReleaseAssets({
      ...release,
      prepareReleaseAssets,
      releaseDir: RELEASE_DIR,
      scope: "linux",
    });

    expect(prepared).toBe(false);
    expect(prepareReleaseAssets).not.toHaveBeenCalled();
  });

  it("rebuilds through the Linux entry with SPARK_ENV=test, never the full-platform entry", async () => {
    // Linux packages exist on disk but the descriptor only lists linux-x64: file existence alone is no basis for reuse.
    const release = createFakeRelease({
      "source-server-release.json": descriptor(["linux-x64"]),
      "forge-server-linux-x64.tar.gz": "x64",
      "forge-server-linux-arm64.tar.gz": "stale",
    });
    const prepareReleaseAssets = vi.fn((_request: SshRemoteReleasePrepareRequest) => {
      release.table.set(DESCRIPTOR_PATH, descriptor(["linux-x64", "linux-arm64"]));
    });

    const prepared = await ensureSshRemoteReleaseAssets({
      ...release,
      prepareReleaseAssets,
      releaseDir: RELEASE_DIR,
      scope: "linux",
    });

    expect(prepared).toBe(true);
    expect(prepareReleaseAssets).toHaveBeenCalledExactlyOnceWith({
      script: "prepare:remote-assets:linux",
      env: { SPARK_ENV: "test" },
      args: [],
    });
  });

  it("does not require darwin archives and fails closed when a Linux archive is still missing", async () => {
    const release = createFakeRelease({
      "source-server-release.json": descriptor(["linux-x64", "linux-arm64"]),
      "forge-server-linux-x64.tar.gz": "x64",
    });
    const prepareReleaseAssets = vi.fn();

    await expect(
      ensureSshRemoteReleaseAssets({
        ...release,
        prepareReleaseAssets,
        releaseDir: RELEASE_DIR,
        scope: "linux",
      }),
    ).rejects.toThrow(/prepare:remote-assets:linux.*forge-server-linux-arm64\.tar\.gz/u);
    expect(prepareReleaseAssets).toHaveBeenCalledOnce();
    expect(prepareReleaseAssets.mock.calls[0]?.[0]?.script).toBe("prepare:remote-assets:linux");
  });

  it("treats an unreadable descriptor as incomplete", async () => {
    const release = createFakeRelease({
      "source-server-release.json": "{not json",
      "forge-server-linux-x64.tar.gz": "x64",
      "forge-server-linux-arm64.tar.gz": "arm64",
    });
    const prepareReleaseAssets = vi.fn(() => {
      release.table.set(DESCRIPTOR_PATH, descriptor(["linux-x64", "linux-arm64"]));
    });

    expect(
      await ensureSshRemoteReleaseAssets({
        ...release,
        prepareReleaseAssets,
        releaseDir: RELEASE_DIR,
        scope: "linux",
      }),
    ).toBe(true);
  });
});

describe("resolveSshRemoteReleaseScope", () => {
  it("defaults to all and only switches to linux on the explicit declaration", () => {
    expect(resolveSshRemoteReleaseScope({})).toBe("all");
    expect(resolveSshRemoteReleaseScope({ SPARK_E2E_REMOTE_RELEASE_SCOPE: " " })).toBe("all");
    expect(resolveSshRemoteReleaseScope({ SPARK_E2E_REMOTE_RELEASE_SCOPE: "linux" })).toBe("linux");
    expect(() =>
      resolveSshRemoteReleaseScope({ SPARK_E2E_REMOTE_RELEASE_SCOPE: "darwin" }),
    ).toThrow(/SPARK_E2E_REMOTE_RELEASE_SCOPE/u);
  });
});

describe("wdio.conf.ts SSH remote assets wiring", () => {
  it("auto-prepares missing remote release assets via the root workspace scripts", async () => {
    const source = await readFile(new URL("../wdio.conf.ts", import.meta.url), "utf8");
    const stageDesktopE2EAppOutput = source.slice(
      source.indexOf("async function prepareSshRemoteReleaseForRun("),
      source.indexOf("function isRendererE2EStoreBridgeCompiled"),
    );

    // Bug root cause: after a version bump, the dedicated e2e runner's workspace mock-cdn is bound to lack the new release,
    // and a direct fatal would turn every version upgrade into a CI-only failure; it must auto-prepare first, then fail closed.
    expect(stageDesktopE2EAppOutput).toContain("await ensureSshRemoteReleaseAssets(");
    expect(stageDesktopE2EAppOutput).not.toContain("SSH remote assets missing");
    // The "Linux only" declaration comes from the local Docker runner's environment variable; undeclared, the helper returns the all-platform entry.
    expect(stageDesktopE2EAppOutput).toContain("resolveSshRemoteReleaseScope(process.env)");
    expect(stageDesktopE2EAppOutput).toContain("buildRevision: process.env.CI_COMMIT_SHA");
    // Bug root cause: packages/desktop's prepare:remote-assets script was deleted along with the legacy asset pipeline,
    // so `pnpm --filter @spark/desktop prepare:remote-assets` fails with ERR_PNPM_RECURSIVE_RUN_NO_SCRIPT
    // and makes onPrepare fatal; the only valid entry is the root package.json script (the helper gives the script name).
    // Whether to skip the packager's agent build is decided by the helper based on "whether this round's onPrepare really built"; the call site only passes the parameter through.
    expect(stageDesktopE2EAppOutput).toMatch(
      /runPnpmWorkspaceCommand\(\[request\.script, \.\.\.request\.args\]/u,
    );
    expect(stageDesktopE2EAppOutput).not.toContain('"--skip-agent-build"');
    expect(stageDesktopE2EAppOutput).toContain("agentBundleBuiltThisRun");
    expect(stageDesktopE2EAppOutput).not.toMatch(/@forge\/desktop",\s*"prepare:remote-assets/u);
    // The prepare call site must carry timeoutMs: when a download/build hangs on CI, let onPrepare fail and exit,
    // rather than holding the dedicated runner until the job's global timeout. (Within this snippet, prepare is the only pnpm call.)
    expect(stageDesktopE2EAppOutput).toContain("timeoutMs: ");
    expect(stageDesktopE2EAppOutput).toContain("env: request.env");
  });

  it("prepares the remote release only for scheduled specs that need it, after the single agent build", async () => {
    const source = await readFile(new URL("../wdio.conf.ts", import.meta.url), "utf8");
    const prepareRemote = source.slice(
      source.indexOf("async function prepareSshRemoteReleaseForRun("),
      source.indexOf("function isRendererE2EStoreBridgeCompiled"),
    );
    const appStage = source.slice(
      source.indexOf("async function stageDesktopE2EAppOutput()"),
      source.indexOf("async function prepareSshRemoteReleaseForRun("),
    );
    const onPrepare = source.slice(
      source.indexOf("  async onPrepare() {"),
      source.indexOf("  onWorkerStart(cid"),
    );

    // The criterion is this round's scheduled specs' import relationships, not whether the runner has SSH environment variables configured.
    expect(prepareRemote).toContain("listSpecsRequiringRemoteRelease(");
    expect(prepareRemote).toContain("resolveE2EScheduledSpecFiles(");
    // The directory the worker fallback reads can only be handed down by onPrepare after staging, via runnerEnv.
    expect(prepareRemote).toContain("[REMOTE_RELEASE_DIR_ENV]: E2E_REMOTE_RELEASE_OUTPUT_DIR");
    expect(prepareRemote).toContain("withE2EDesktopBuildLock(");
    expect(appStage).not.toContain("ensureSshRemoteReleaseAssets(");

    // Sub-step timing: the agent builds before the remote release, and only once.
    for (const phase of [
      '"prepare:desktop-build"',
      '"prepare:agent-build"',
      '"prepare:remote-release"',
      '"prepare:plugin-cache"',
    ])
      expect(source).toContain(phase);
    expect(onPrepare.indexOf("prepareSparkAgentServer()")).toBeGreaterThan(-1);
    expect(onPrepare.indexOf("prepareSparkAgentServer()")).toBeLessThan(
      onPrepare.indexOf("prepareSshRemoteReleaseForRun("),
    );
  });
});
