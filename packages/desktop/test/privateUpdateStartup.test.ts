import { createHash } from "node:crypto";
import { mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { runPrivateUpdateStartup, type PrivateUpdateStartupDeps } from "../src/main/privateUpdateStartup";

// v142: the on-start wiring - one check a day, off switch, "Download now / Install later",
// nothing downloaded without his click, warn-never-block, token never in a log line.
const REPO = "Chasin-Love/Spark";
const enc = new TextEncoder();
const sha256 = (b: Uint8Array) => createHash("sha256").update(b).digest("hex");
const INSTALLER_URL = `https://api.github.com/repos/${REPO}/releases/assets/1`;
const CHECKSUM_URL = `https://api.github.com/repos/${REPO}/releases/assets/2`;

const release = (tag: string) => ({
  tag_name: tag,
  html_url: `https://github.com/${REPO}/releases/tag/${tag}`,
  assets: [
    { name: `Spark-Setup-B7c-${tag}.exe`, size: 5, url: INSTALLER_URL },
    { name: `Spark-Setup-B7c-${tag}.sha256.txt`, size: 90, url: CHECKSUM_URL },
  ],
});

const NOW = 1_000_000_000_000;
const DAY = 24 * 60 * 60 * 1000;

let dir: string;
beforeEach(async () => {
  dir = await mkdtemp(join(tmpdir(), "spark-v142-start-"));
});
afterEach(async () => {
  await rm(dir, { recursive: true, force: true });
});

function makeDeps(overrides: Partial<PrivateUpdateStartupDeps> = {}) {
  const payload = enc.encode("fake installer bytes");
  const fetchLog: string[] = [];
  const fetchImpl = (async (url: string) => {
    fetchLog.push(url);
    if (url.endsWith("/releases/latest")) {
      return { ok: true, status: 200, json: async () => release("v142"), bytes: async () => new Uint8Array() };
    }
    if (url === CHECKSUM_URL) {
      return { ok: true, status: 200, json: async () => ({}), bytes: async () => enc.encode(`${sha256(payload)}  x.exe`) };
    }
    if (url === INSTALLER_URL) {
      return { ok: true, status: 200, json: async () => ({}), bytes: async () => payload };
    }
    return { ok: false, status: 404, json: async () => ({}), bytes: async () => new Uint8Array() };
  }) as PrivateUpdateStartupDeps["fetchImpl"];
  const calls = {
    fetchLog,
    setLastCheckMs: [] as number[],
    ask: [] as Array<{ currentId: string; latestId: string }>,
    opened: [] as string[],
    errors: [] as string[],
    logs: [] as string[],
  };
  const deps: PrivateUpdateStartupDeps = {
    fetchImpl,
    repo: REPO,
    token: "tok",
    currentId: "v141",
    getSettings: async () => ({ privateUpdateCheckEnabled: true }),
    setLastCheckMs: async (ms) => {
      calls.setLastCheckMs.push(ms);
    },
    ask: async (info) => {
      calls.ask.push(info);
      return "later";
    },
    downloadDir: dir,
    openPath: (p) => {
      calls.opened.push(p);
    },
    showError: (m) => {
      calls.errors.push(m);
    },
    nowMs: NOW,
    logger: { info: (...a) => calls.logs.push(a.join(" ")), warn: (...a) => calls.logs.push(a.join(" ")) },
    ...overrides,
  };
  return { deps, calls };
}

describe("runPrivateUpdateStartup", () => {
  it("does nothing when the switch is off, the last check is fresh, or there is no token", async () => {
    for (const settings of [
      { privateUpdateCheckEnabled: false },
      { privateUpdateCheckEnabled: true, privateUpdateLastCheckMs: NOW - DAY + 1 },
    ]) {
      const { deps, calls } = makeDeps({ getSettings: async () => settings });
      expect(await runPrivateUpdateStartup(deps)).toBe("skipped");
      expect(calls.fetchLog).toHaveLength(0);
      expect(calls.setLastCheckMs).toHaveLength(0);
    }
    const { deps, calls } = makeDeps({ token: "" });
    expect(await runPrivateUpdateStartup(deps)).toBe("skipped");
    expect(calls.fetchLog).toHaveLength(0);
  });

  it("records the daily check before the request, even when the check fails", async () => {
    const boom = async () => {
      throw new Error("offline");
    };
    const { deps, calls } = makeDeps({ fetchImpl: boom as never });
    expect(await runPrivateUpdateStartup(deps)).toBe("check-error");
    expect(calls.setLastCheckMs).toEqual([NOW]);
  });

  it("says nothing when already up to date", async () => {
    const { deps, calls } = makeDeps({
      currentId: "v142",
      getSettings: async () => ({ privateUpdateCheckEnabled: true, privateUpdateLastCheckMs: NOW - DAY }),
    });
    expect(await runPrivateUpdateStartup(deps)).toBe("up-to-date");
    expect(calls.ask).toHaveLength(0);
  });

  it("Install later downloads nothing", async () => {
    const { deps, calls } = makeDeps();
    expect(await runPrivateUpdateStartup(deps)).toBe("later");
    expect(calls.ask).toEqual([{ currentId: "v141", latestId: "v142" }]);
    expect(calls.opened).toHaveLength(0);
    expect(calls.fetchLog.some((u) => u.includes("/assets/"))).toBe(false);
  });

  it("Download now fetches the installer, verifies it, and opens its folder", async () => {
    const { deps, calls } = makeDeps({ ask: async () => "download" });
    expect(await runPrivateUpdateStartup(deps)).toBe("downloaded");
    const target = join(dir, "Spark-Setup-B7c-v142.exe");
    expect(calls.opened).toEqual([target]);
    expect(new TextDecoder().decode(await readFile(target))).toBe("fake installer bytes");
  });

  it("a failed download tells him and opens nothing", async () => {
    const { deps, calls } = makeDeps({
      ask: async () => "download",
      fetchImpl: (async (url: string) => {
        if (url.endsWith("/releases/latest")) {
          return { ok: true, status: 200, json: async () => release("v142"), bytes: async () => new Uint8Array() };
        }
        return { ok: false, status: 404, json: async () => ({}), bytes: async () => new Uint8Array() };
      }) as PrivateUpdateStartupDeps["fetchImpl"],
    });
    expect(await runPrivateUpdateStartup(deps)).toBe("download-error");
    expect(calls.errors).toHaveLength(1);
    expect(calls.opened).toHaveLength(0);
  });

  it("warns and never breaks app start when settings cannot be read", async () => {
    const { deps, calls } = makeDeps({
      getSettings: async () => {
        throw new Error("settings file locked");
      },
    });
    expect(await runPrivateUpdateStartup(deps)).toBe("skipped");
    expect(calls.logs.some((l) => l.includes("settings file locked"))).toBe(true);
  });

  it("never logs the token on any path", async () => {
    const { deps, calls } = makeDeps({ token: "SECRET-TOKEN", ask: async () => "download" });
    expect(await runPrivateUpdateStartup(deps)).toBe("downloaded");
    expect(calls.logs.join("\n")).not.toContain("SECRET-TOKEN");
    expect(calls.errors.join("\n")).not.toContain("SECRET-TOKEN");
    const boom = async () => {
      throw new Error("offline SECRET-TOKEN");
    };
    const failing = makeDeps({ token: "SECRET-TOKEN", fetchImpl: boom as never });
    expect(await runPrivateUpdateStartup(failing.deps)).toBe("check-error");
    expect(failing.calls.logs.join("\n")).not.toContain("SECRET-TOKEN");
  });
});
