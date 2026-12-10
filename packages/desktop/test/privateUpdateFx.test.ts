import { createHash } from "node:crypto";
import { mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { createPrivateUpdateFx, type FxFromWindow, type FxToWindow, type FxWindowLike } from "../src/main/privateUpdateFx";
import { downloadPrivateInstaller } from "../src/main/privateUpdateDownload";
import { runPrivateUpdateStartup, type PrivateUpdateStartupDeps } from "../src/main/privateUpdateStartup";

// Spark: the in-app update animation (cut7). The window is a fake; these tests cover the real
// events that drive it: his clicks, real bytes, the sha256 check, Restart, and the fallbacks.
const enc = new TextEncoder();
const REPO = "Chasin-Love/Spark";
const INSTALLER_URL = `https://api.github.com/repos/${REPO}/releases/assets/1`;
const CHECKSUM_URL = `https://api.github.com/repos/${REPO}/releases/assets/2`;
const sha256 = (b: Uint8Array) => createHash("sha256").update(b).digest("hex");

function fakeWindow() {
  const sent: FxToWindow[] = [];
  let handler: (m: FxFromWindow) => void = () => {};
  let closedHandler: () => void = () => {};
  const state = { shown: false, closed: false };
  const win: FxWindowLike = {
    send: (m) => {
      sent.push(m);
    },
    onMessage: (h) => {
      handler = h;
    },
    onClosed: (h) => {
      closedHandler = h;
    },
    show: () => {
      state.shown = true;
    },
    close: () => {
      state.closed = true;
      closedHandler();
    },
  };
  return { win, sent, state, fire: (type: FxFromWindow["type"]) => handler({ type }) };
}
const logger = { info: () => {}, warn: () => {} };
const tick = () => new Promise((r) => setTimeout(r, 0));

describe("createPrivateUpdateFx", () => {
  it("shows the window only after it is ready, sends the capture, and returns his choice", async () => {
    const f = fakeWindow();
    const ui = createPrivateUpdateFx({ openWindow: async () => f.win, capture: async () => "data:image/png;base64,AAA", logger });
    const p = ui.show({ currentId: "v145", latestId: "v146", totalBytes: 100 });
    await tick();
    expect(f.state.shown).toBe(false);
    f.fire("ready");
    await tick();
    expect(f.state.shown).toBe(true);
    expect(f.sent[0]).toEqual({ type: "init", capture: "data:image/png;base64,AAA", current: "v145", latest: "v146", total: 100 });
    f.fire("install");
    expect(await p).toBe("install");
  });

  it("Later (or closing the window) is a 'later' choice", async () => {
    for (const how of ["later", "close"] as const) {
      const f = fakeWindow();
      const ui = createPrivateUpdateFx({ openWindow: async () => f.win, capture: async () => undefined, logger });
      const p = ui.show({ currentId: "v145", latestId: "v146", totalBytes: 1 });
      await tick();
      f.fire("ready");
      await tick();
      f.fire(how);
      expect(await p).toBe("later");
    }
  });

  it("rejects when the window never becomes ready, so the caller can fall back to the dialog", async () => {
    const f = fakeWindow();
    const ui = createPrivateUpdateFx({ openWindow: async () => f.win, capture: async () => undefined, logger, readyTimeoutMs: 20 });
    await expect(ui.show({ currentId: "a", latestId: "b", totalBytes: 1 })).rejects.toThrow();
    expect(f.state.closed).toBe(true);
  });

  it("rejects when the window cannot open at all", async () => {
    const ui = createPrivateUpdateFx({
      openWindow: async () => {
        throw new Error("no window");
      },
      capture: async () => undefined,
      logger,
    });
    await expect(ui.show({ currentId: "a", latestId: "b", totalBytes: 1 })).rejects.toThrow("no window");
  });

  it("throttles progress, always passes the final chunk, and forwards verified and error", async () => {
    const f = fakeWindow();
    let t = 0;
    const ui = createPrivateUpdateFx({ openWindow: async () => f.win, capture: async () => undefined, logger, now: () => t, progressIntervalMs: 100 });
    const p = ui.show({ currentId: "a", latestId: "b", totalBytes: 10 });
    await tick();
    f.fire("ready");
    await tick();
    f.fire("install");
    await p;
    f.sent.length = 0;
    ui.progress(1, 10);
    t = 10;
    ui.progress(2, 10);
    t = 200;
    ui.progress(5, 10);
    ui.progress(10, 10);
    ui.verified();
    ui.error("boom");
    expect(f.sent).toEqual([
      { type: "progress", done: 1, total: 10 },
      { type: "progress", done: 5, total: 10 },
      { type: "progress", done: 10, total: 10 },
      { type: "verified" },
      { type: "error", message: "boom" },
    ]);
  });

  it("awaitRestart: true after the implosion ends, true on the fallback timer, false on Close", async () => {
    const run = async (events: FxFromWindow["type"][], opts: { implodeTimeoutMs?: number } = {}) => {
      const f = fakeWindow();
      const ui = createPrivateUpdateFx({ openWindow: async () => f.win, capture: async () => undefined, logger, ...opts });
      const p = ui.show({ currentId: "a", latestId: "b", totalBytes: 1 });
      await tick();
      f.fire("ready");
      await tick();
      f.fire("install");
      await p;
      const r = ui.awaitRestart();
      for (const e of events) f.fire(e);
      return r;
    };
    expect(await run(["complete", "restart", "imploded"])).toBe(true);
    expect(await run(["complete", "restart"], { implodeTimeoutMs: 20 })).toBe(true);
    expect(await run(["complete", "close"])).toBe(false);
  });

  it("ignores unknown messages", async () => {
    const f = fakeWindow();
    const ui = createPrivateUpdateFx({ openWindow: async () => f.win, capture: async () => undefined, logger });
    const p = ui.show({ currentId: "a", latestId: "b", totalBytes: 1 });
    await tick();
    f.fire("ready");
    await tick();
    f.fire("nonsense" as never);
    f.fire("install");
    expect(await p).toBe("install");
  });
});

describe("downloadPrivateInstaller progress", () => {
  let dir: string;
  beforeEach(async () => {
    dir = await mkdtemp(join(tmpdir(), "spark-fx-dl-"));
  });
  afterEach(async () => {
    await rm(dir, { recursive: true, force: true });
  });
  const chunked = (payload: Uint8Array, sum: string) =>
    (async (url: string) => {
      if (url === CHECKSUM_URL) return { ok: true, status: 200, bytes: async () => enc.encode(sum) };
      return {
        ok: true,
        status: 200,
        bytes: async () => payload,
        chunks: async function* () {
          for (let i = 0; i < payload.length; i += 4) yield payload.slice(i, i + 4);
        },
      };
    }) as never;

  it("reports real byte counts per chunk and still verifies sha256 before keeping the file", async () => {
    const payload = enc.encode("0123456789abcdef");
    const seen: Array<[number, number]> = [];
    const target = join(dir, "Spark-Setup.exe");
    const r = await downloadPrivateInstaller({
      fetchImpl: chunked(payload, sha256(payload)),
      token: "tok",
      installer: { name: "Spark-Setup.exe", size: payload.length, url: INSTALLER_URL },
      checksum: { name: "x.sha256.txt", size: 70, url: CHECKSUM_URL },
      targetPath: target,
      onProgress: (a, b) => seen.push([a, b]),
    });
    expect(r.kind).toBe("downloaded");
    expect(seen).toEqual([[4, 16], [8, 16], [12, 16], [16, 16]]);
    expect(Buffer.from(await readFile(target)).toString()).toBe("0123456789abcdef");
  });

  it("a checksum mismatch after streaming leaves no file", async () => {
    const payload = enc.encode("0123456789abcdef");
    const target = join(dir, "Spark-Setup.exe");
    const r = await downloadPrivateInstaller({
      fetchImpl: chunked(payload, "0".repeat(64)),
      token: "tok",
      installer: { name: "Spark-Setup.exe", size: payload.length, url: INSTALLER_URL },
      checksum: { name: "x.sha256.txt", size: 70, url: CHECKSUM_URL },
      targetPath: target,
      onProgress: () => {},
    });
    expect(r).toEqual({ kind: "error", reason: "checksum mismatch, download discarded" });
    await expect(readFile(target)).rejects.toThrow();
    await expect(readFile(`${target}.part`)).rejects.toThrow();
  });
});

describe("runPrivateUpdateStartup with the animation", () => {
  const NOW = 1_000_000_000_000;
  let dir: string;
  beforeEach(async () => {
    dir = await mkdtemp(join(tmpdir(), "spark-fx-start-"));
  });
  afterEach(async () => {
    await rm(dir, { recursive: true, force: true });
  });
  const payload = enc.encode("fake installer bytes");
  function deps(ui: PrivateUpdateStartupDeps["ui"], extra: Partial<PrivateUpdateStartupDeps> = {}) {
    const log = { ask: 0, opened: [] as string[], errors: [] as string[], fetched: [] as string[] };
    const fetchImpl = (async (url: string) => {
      log.fetched.push(url);
      if (url.endsWith("/releases/latest"))
        return {
          ok: true,
          status: 200,
          json: async () => ({
            tag_name: "v146",
            html_url: "x",
            assets: [
              { name: "Spark-Setup-B7c-v146.exe", size: payload.length, url: INSTALLER_URL },
              { name: "Spark-Setup-B7c-v146.sha256.txt", size: 90, url: CHECKSUM_URL },
            ],
          }),
          bytes: async () => new Uint8Array(),
        };
      if (url === CHECKSUM_URL) return { ok: true, status: 200, json: async () => ({}), bytes: async () => enc.encode(sha256(payload)) };
      return {
        ok: true,
        status: 200,
        json: async () => ({}),
        bytes: async () => payload,
        chunks: async function* () {
          yield payload.slice(0, 5);
          yield payload.slice(5);
        },
      };
    }) as PrivateUpdateStartupDeps["fetchImpl"];
    const d: PrivateUpdateStartupDeps = {
      ui,
      fetchImpl,
      repo: REPO,
      token: "tok",
      currentId: "v145",
      getSettings: async () => ({ privateUpdateCheckEnabled: true }),
      setLastCheckMs: async () => {},
      ask: async () => {
        log.ask++;
        return "later";
      },
      downloadDir: dir,
      openPath: (p) => log.opened.push(p),
      showError: (m) => log.errors.push(m),
      nowMs: NOW,
      logger,
      ...extra,
    };
    return { d, log };
  }
  const mkUi = (choice: "install" | "later", restart: boolean) => {
    const calls: string[] = [];
    const ui: NonNullable<PrivateUpdateStartupDeps["ui"]> = {
      show: async () => {
        calls.push("show");
        return choice;
      },
      progress: (a, b) => calls.push(`progress ${a}/${b}`),
      verified: () => calls.push("verified"),
      error: (m) => calls.push(`error ${m}`),
      awaitRestart: async () => {
        calls.push("awaitRestart");
        return restart;
      },
      close: () => calls.push("close"),
    };
    return { ui, calls };
  };

  it("Install: downloads with real progress, verifies, then opens the folder only after Restart", async () => {
    const { ui, calls } = mkUi("install", true);
    const { d, log } = deps(ui);
    expect(await runPrivateUpdateStartup(d)).toBe("downloaded");
    expect(calls).toEqual(["show", `progress 5/${payload.length}`, `progress ${payload.length}/${payload.length}`, "verified", "awaitRestart"]);
    expect(log.opened).toEqual([join(dir, "Spark-Setup-B7c-v146.exe")]);
    expect(log.ask).toBe(0);
  });

  it("Install then Close (no Restart): file is kept, folder is not opened", async () => {
    const { ui } = mkUi("install", false);
    const { d, log } = deps(ui);
    expect(await runPrivateUpdateStartup(d)).toBe("downloaded");
    expect(log.opened).toEqual([]);
    expect((await readFile(join(dir, "Spark-Setup-B7c-v146.exe"))).length).toBe(payload.length);
  });

  it("Later: nothing is downloaded and the window closes", async () => {
    const { ui, calls } = mkUi("later", false);
    const { d, log } = deps(ui);
    expect(await runPrivateUpdateStartup(d)).toBe("later");
    expect(calls).toEqual(["show", "close"]);
    expect(log.fetched.some((u) => u === INSTALLER_URL)).toBe(false);
  });

  it("a failed hash shows the error in the animation, keeps no file, and never opens the folder", async () => {
    const { ui, calls } = mkUi("install", true);
    const { d, log } = deps(ui, {
      fetchImpl: (async (url: string) => {
        if (url.endsWith("/releases/latest"))
          return {
            ok: true,
            status: 200,
            json: async () => ({ tag_name: "v146", html_url: "x", assets: [{ name: "Spark-Setup-B7c-v146.exe", size: 3, url: INSTALLER_URL }, { name: "a.sha256.txt", size: 1, url: CHECKSUM_URL }] }),
            bytes: async () => new Uint8Array(),
          };
        if (url === CHECKSUM_URL) return { ok: true, status: 200, json: async () => ({}), bytes: async () => enc.encode("1".repeat(64)) };
        return { ok: true, status: 200, json: async () => ({}), bytes: async () => enc.encode("abc"), chunks: async function* () { yield enc.encode("abc"); } };
      }) as never,
    });
    expect(await runPrivateUpdateStartup(d)).toBe("download-error");
    expect(calls.some((c) => c.startsWith("error "))).toBe(true);
    expect(calls).not.toContain("verified");
    expect(log.opened).toEqual([]);
    expect(log.errors).toEqual([]);
    await expect(readFile(join(dir, "Spark-Setup-B7c-v146.exe"))).rejects.toThrow();
  });

  it("if the animation cannot open, the plain dialog runs as before", async () => {
    const ui: NonNullable<PrivateUpdateStartupDeps["ui"]> = {
      show: async () => {
        throw new Error("window failed");
      },
      progress: () => {},
      verified: () => {},
      error: () => {},
      awaitRestart: async () => false,
      close: () => {},
    };
    const { d, log } = deps(ui, { ask: async () => "download" });
    expect(await runPrivateUpdateStartup(d)).toBe("downloaded");
    expect(log.opened).toEqual([join(dir, "Spark-Setup-B7c-v146.exe")]);
  });
});
