import { EventEmitter } from "node:events";
import { mkdir, mkdtemp, readFile, rename, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { Logger } from "@spark/contracts";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import {
  WATCH_BIND_TIMEOUT_MS,
  createRefcountedRegistry,
  createWatchedEntry,
  type WatchedEntry,
  type WatchedLoad,
} from "../src/watch/watched-source.js";

/**
 * Before the fix, an error after readiness rebound immediately, and a rebinding watcher erroring again looped without bound; flush could not wait for drain to end,
 * and new session creation was held up (Windows network share paths repeatedly report `UNKNOWN: unknown error, watch`).
 * The mock is configured per case to make the watcher error before or after readiness.
 *
 * Before the fix, when the network drive responded slowly, bind had no cap waiting for the anchor stat or watcher ready/error:
 * the watcher neither becomes ready nor errors (never), or the stat hangs (hungStats), and entry creation never returns.
 * slowStats simulates a slow but not hung network drive: when multiple targets share one anchor, the cumulative wait of per-target stats exceeds the deadline.
 */
type Behavior = "ok" | "never" | "error-before-ready" | "error-after-ready" | "event-then-error";

const state = vi.hoisted(() => ({
  behavior: "ok" as Behavior,
  watchers: [] as Array<EventEmitter & { anchor: string; closed: boolean }>,
  /** Path -> hangs after a few passes (0 means hanging from the start); hung stats wait for the case to call releaseStats. */
  hungStats: new Map<string, number>(),
  /** Path -> milliseconds of delay per stat. */
  slowStats: new Map<string, number>(),
  /** Hung stat: fulfilled with the real stat result on release, simulating a late response from the network drive. */
  pendingStats: [] as Array<() => void>,
  statCalls: [] as string[],
}));
vi.mock("node:fs/promises", async (importOriginal) => {
  const actual = await importOriginal<typeof import("node:fs/promises")>();
  return {
    ...actual,
    stat: (path: string) => {
      state.statCalls.push(path);
      const calls = state.statCalls.filter((called) => called === path).length;
      const passes = state.hungStats.get(path);
      if (passes !== undefined && calls > passes)
        return new Promise((resolve, reject) => {
          state.pendingStats.push(() => actual.stat(path).then(resolve, reject));
        });
      const delay = state.slowStats.get(path);
      if (delay === undefined) return actual.stat(path);
      return new Promise((resolve) => setTimeout(resolve, delay)).then(() => actual.stat(path));
    },
  };
});
vi.mock("chokidar", () => ({
  watch: (anchor: string) => {
    const watcher = Object.assign(new EventEmitter(), {
      anchor,
      closed: false,
      close: vi.fn(async () => {
        watcher.closed = true;
      }),
    });
    state.watchers.push(watcher);
    const behavior = state.behavior;
    if (behavior === "never") return watcher;
    const fail = () => watcher.emit("error", watchFailure());
    if (behavior === "error-before-ready") {
      queueMicrotask(fail);
      return watcher;
    }
    queueMicrotask(() => {
      watcher.emit("ready");
      // Sends a valid event first each time, then errors: the watcher is not stable yet; events must not clear the failure record.
      if (behavior === "event-then-error")
        watcher.emit("raw", "change", CONFIG_NAME, { watchedPath: anchor });
    });
    if (behavior !== "ok") setImmediate(fail);
    return watcher;
  },
}));

const CONFIG_NAME = "config.json";
const STOP_MESSAGE = "MCP configuration watcher stopped after repeated failures";
const TIMEOUT_MESSAGE = "MCP configuration watcher bind timed out";
/** Injected short deadline to keep the case fast; the default value is verified against production config in another case. */
const SHORT_BIND_TIMEOUT_MS = 200;
/** Bounded wait used for test judgment: before the fix, entry creation or flush never ended. */
const SETTLE_LIMIT_MS = 2_000;

type Loaded = WatchedLoad & { value: string };

let root: string;
let config: string;
beforeEach(async () => {
  root = await mkdtemp(join(tmpdir(), "watched-source-failures-"));
  config = join(root, CONFIG_NAME);
  await writeFile(config, "v1");
  state.behavior = "ok";
  state.watchers = [];
  state.hungStats.clear();
  state.slowStats.clear();
  state.pendingStats = [];
  state.statCalls = [];
});
afterEach(async () => {
  state.behavior = "ok";
  state.hungStats.clear();
  releaseStats();
  await rm(root, { recursive: true, force: true });
});

function releaseStats(): void {
  for (const release of state.pendingStats.splice(0)) release();
}

function watchFailure(): Error {
  return Object.assign(new Error("UNKNOWN: unknown error, watch"), { code: "UNKNOWN" });
}

function loggerOf() {
  const warn = vi.fn();
  const logger: Logger = {
    debug: vi.fn(),
    info: vi.fn(),
    warn,
    error: vi.fn(),
    child: () => logger,
  };
  return { logger, warn };
}

function load(): Promise<Loaded> {
  return readFile(config, "utf8").then((value) => ({
    value,
    files: new Set([config]),
    commit: () => {},
  }));
}

function anchored(anchor: string) {
  return state.watchers.filter((watcher) => watcher.anchor === anchor);
}

async function settlesWithin<T>(promise: Promise<T>): Promise<boolean> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  const limit = new Promise<false>((resolve) => {
    timer = setTimeout(() => resolve(false), SETTLE_LIMIT_MS);
  });
  try {
    return await Promise.race([promise.then(() => true), limit]);
  } finally {
    clearTimeout(timer);
  }
}

it.each(["error-after-ready", "event-then-error"] as const)(
  "stops rebinding after two failures (%s) so entry creation and flush return",
  async (behavior) => {
    state.behavior = behavior;
    const { logger, warn } = loggerOf();
    const pending = (async () => {
      const entry = await createWatchedEntry({
        load,
        bounds: [root],
        label: "MCP configuration",
        logger,
      });
      await entry.flush();
      return entry;
    })();
    try {
      expect(await settlesWithin(pending)).toBe(true);
      const entry = await pending;
      const watchers = state.watchers.length;
      // Rebinds once on error after the first readiness, stops on the second: exactly 2; the degrade of stopping after one failure is also intercepted.
      expect(watchers).toBe(2);
      // After stopping the watch, flush still rereads in full: new sessions read the latest config, and no new watcher is created.
      await writeFile(config, "v2");
      await entry.flush();
      expect(entry.current().value).toBe("v2");
      expect(state.watchers).toHaveLength(watchers);
      expect(warn).toHaveBeenCalledWith(STOP_MESSAGE, expect.objectContaining({ path: root }));
    } finally {
      // The pre-fix loop only converged when a later watcher succeeded; after releasing, close the entry so the loop is not left for later cases.
      state.behavior = "ok";
      (await pending).close();
    }
  },
);

it("stops after two failures before ready and later flushes create no watcher", async () => {
  state.behavior = "error-before-ready";
  const { logger, warn } = loggerOf();
  const entry = await createWatchedEntry({
    load,
    bounds: [root],
    label: "MCP configuration",
    logger,
  });
  try {
    expect(anchored(root)).toHaveLength(2);
    expect(warn).toHaveBeenCalledWith(STOP_MESSAGE, expect.objectContaining({ path: root }));
    // Before the fix, an error before readiness was not scheduled, but every disk read rebuilt a watcher doomed to fail.
    await entry.flush();
    await entry.flush();
    expect(anchored(root)).toHaveLength(2);
  } finally {
    entry.close();
  }
});

it("recovers from a single failure once the stable watcher saw a file event", async () => {
  const { logger, warn } = loggerOf();
  const entry = await createWatchedEntry({
    load,
    bounds: [root],
    label: "MCP configuration",
    logger,
  });
  try {
    const first = state.watchers.at(-1)!;
    first.emit("error", watchFailure());
    await entry.flush();
    const second = state.watchers.at(-1)!;
    expect(second).not.toBe(first);
    expect(second.closed).toBe(false);

    // Receiving a valid event after one disk-read commit shows the watch has recovered; the failure record is cleared.
    second.emit("raw", "change", CONFIG_NAME, { watchedPath: root });
    second.emit("error", watchFailure());
    await entry.flush();
    const third = state.watchers.at(-1)!;
    expect(third).not.toBe(second);
    expect(third.closed).toBe(false);
    expect(warn).not.toHaveBeenCalledWith(STOP_MESSAGE, expect.anything());

    // Erroring again with no event counts as the second failure of the same identity.
    third.emit("error", watchFailure());
    await entry.flush();
    expect(state.watchers.at(-1)).toBe(third);
    expect(warn).toHaveBeenCalledWith(STOP_MESSAGE, expect.objectContaining({ path: root }));
  } finally {
    entry.close();
  }
});

it("watches a recreated directory again after its old identity stopped", async () => {
  state.behavior = "error-before-ready";
  const skills = join(root, "skills");
  await mkdir(skills);
  const entry = await createWatchedEntry({
    load: async () => ({ files: new Set<string>(), directories: new Set([skills]), commit() {} }),
    bounds: [root],
    childName: () => true,
    label: "Skill catalog",
  });
  try {
    expect(anchored(skills)).toHaveLength(2);
    // Create the new directory first, then replace, guaranteeing a different inode; deleting and immediately recreating may reuse the same inode.
    const replacement = join(root, "skills.next");
    await mkdir(replacement);
    await rm(skills, { recursive: true });
    await rename(replacement, skills);
    state.behavior = "ok";
    await entry.flush();
    expect(anchored(skills)).toHaveLength(3);
    expect(anchored(skills).at(-1)!.closed).toBe(false);
  } finally {
    entry.close();
  }
});

it("retries watching after every view is released and the entry is created again", async () => {
  state.behavior = "error-before-ready";
  const { logger } = loggerOf();
  const registry = createRefcountedRegistry<
    { root: string },
    WatchedEntry<Loaded>,
    { entry: WatchedEntry<Loaded>; release: () => void }
  >({
    label: "MCP configuration",
    key: (options) => options.root,
    create: () => createWatchedEntry({ load, bounds: [root], label: "MCP configuration", logger }),
    view: (entry, _options, release) => ({ entry, release }),
  });
  try {
    const first = await registry.acquire({ root });
    expect(anchored(root)).toHaveLength(2);

    // When reusing the entry, flush still rereads in full: directories whose watch stopped are also read with the latest config by new sessions.
    await writeFile(config, "v2");
    const second = await registry.acquire({ root });
    expect(second.entry).toBe(first.entry);
    expect(second.entry.current().value).toBe("v2");
    expect(anchored(root)).toHaveLength(2);

    // The failure record follows the entry; the entry closes after the last view releases, and watch is retried on rebuild.
    first.release();
    second.release();
    state.behavior = "ok";
    const third = await registry.acquire({ root });
    expect(third.entry).not.toBe(first.entry);
    expect(anchored(root)).toHaveLength(3);
    expect(anchored(root).at(-1)!.closed).toBe(false);
    third.release();
  } finally {
    registry.close();
  }
});

/** Waits for entry creation with a timer; before the fix it never returned, the bounded wait judges failure, and no hung entry is left for later cases. */
async function timedCreate(options: Parameters<typeof createWatchedEntry<Loaded>>[0]) {
  const started = performance.now();
  const pending = createWatchedEntry(options).then((entry) => ({
    entry,
    elapsed: performance.now() - started,
  }));
  expect(await settlesWithin(pending)).toBe(true);
  return pending;
}

it("trips the breaker when a watcher never becomes ready within the default deadline", async () => {
  state.behavior = "never";
  const { logger, warn } = loggerOf();
  const { entry, elapsed } = await timedCreate({
    load,
    bounds: [root],
    label: "MCP configuration",
    logger,
  });
  try {
    // Not injected in production: one binding waits at most about 1 extra second.
    expect(elapsed).toBeGreaterThanOrEqual(WATCH_BIND_TIMEOUT_MS - 50);
    expect(elapsed).toBeLessThan(WATCH_BIND_TIMEOUT_MS * 2);
    expect(warn).toHaveBeenCalledWith(TIMEOUT_MESSAGE, expect.objectContaining({ path: root }));
    expect(warn).toHaveBeenCalledTimes(1);
    expect(anchored(root)).toHaveLength(1);
    expect(anchored(root)[0]!.closed).toBe(true);

    // After the circuit break, flush no longer builds a watcher but still rereads in full: new sessions read the latest config.
    await writeFile(config, "v2");
    await entry.flush();
    expect(entry.current().value).toBe("v2");
    expect(anchored(root)).toHaveLength(1);
    expect(warn).toHaveBeenCalledTimes(1);
  } finally {
    entry.close();
  }
});

it("trips the breaker when stat of an anchor hangs and never stats it again", async () => {
  state.hungStats.set(root, 0);
  const { logger, warn } = loggerOf();
  const { entry, elapsed } = await timedCreate({
    load,
    bounds: [root],
    label: "MCP configuration",
    logger,
    bindTimeoutMs: SHORT_BIND_TIMEOUT_MS,
  });
  try {
    expect(elapsed).toBeLessThan(SHORT_BIND_TIMEOUT_MS * 2);
    expect(warn).toHaveBeenCalledWith(TIMEOUT_MESSAGE, expect.objectContaining({ path: root }));
    expect(state.statCalls.filter((path) => path === root)).toHaveLength(1);
    expect(state.watchers).toHaveLength(0);

    // Late stat results are discarded; later bindings skip the anchor marked timed-out, no more stat, no watcher.
    releaseStats();
    await writeFile(config, "v2");
    await entry.flush();
    expect(entry.current().value).toBe("v2");
    expect(state.statCalls.filter((path) => path === root)).toHaveLength(1);
    expect(state.watchers).toHaveLength(0);
    expect(warn).toHaveBeenCalledTimes(1);
  } finally {
    entry.close();
  }
});

it("bounds the total wait by one deadline when several anchors hang", async () => {
  state.behavior = "never";
  const names = ["a", "b", "c", "d", "e"];
  const skills = names.map((name) => join(root, name));
  for (const directory of skills) await mkdir(directory);
  const { logger, warn } = loggerOf();
  const { entry, elapsed } = await timedCreate({
    load: async () => ({
      value: "",
      files: new Set<string>(),
      directories: new Set(skills),
      commit() {},
    }),
    bounds: [root],
    childName: () => true,
    label: "MCP configuration",
    logger,
    bindTimeoutMs: SHORT_BIND_TIMEOUT_MS,
  });
  try {
    // All anchors share one deadline: total wait does not accumulate with the anchor count (5 anchors waiting one by one would be 5x).
    expect(elapsed).toBeLessThan(SHORT_BIND_TIMEOUT_MS * 2);
    for (const directory of skills)
      expect(warn).toHaveBeenCalledWith(
        TIMEOUT_MESSAGE,
        expect.objectContaining({ path: directory }),
      );
    expect(warn).toHaveBeenCalledTimes(skills.length);
    expect(state.watchers.every((watcher) => watcher.closed)).toBe(true);

    const created = state.watchers.length;
    await entry.flush();
    expect(state.watchers).toHaveLength(created);
  } finally {
    entry.close();
  }
});

it("keeps live updates for directories that bind before the deadline", async () => {
  const { logger, warn } = loggerOf();
  const { entry } = await timedCreate({
    load,
    bounds: [root],
    label: "MCP configuration",
    logger,
    bindTimeoutMs: SHORT_BIND_TIMEOUT_MS,
  });
  try {
    const watcher = anchored(root).at(-1)!;
    expect(watcher.closed).toBe(false);
    const refreshed = new Promise<void>((resolve) => entry.listen(resolve));
    await writeFile(config, "v2");
    watcher.emit("raw", "change", CONFIG_NAME, { watchedPath: root });
    expect(await settlesWithin(refreshed)).toBe(true);
    expect(entry.current().value).toBe("v2");
    expect(anchored(root)).toHaveLength(1);
    expect(warn).not.toHaveBeenCalled();
  } finally {
    entry.close();
  }
});

it("keeps healthy watchers that the deadline skipped when another anchor's stat hangs", async () => {
  const slow = join(root, "a");
  const healthy = join(root, "b");
  for (const directory of [slow, healthy]) await mkdir(directory);
  const { logger, warn } = loggerOf();
  const { entry } = await timedCreate({
    load: async () => ({
      value: "",
      files: new Set<string>(),
      directories: new Set([slow, healthy]),
      commit() {},
    }),
    bounds: [root],
    childName: () => true,
    label: "MCP configuration",
    logger,
    bindTimeoutMs: SHORT_BIND_TIMEOUT_MS,
  });
  try {
    expect(anchored(slow)).toHaveLength(1);
    expect(anchored(healthy)).toHaveLength(1);
    // After both directories are stably watched, the stat of a starts hanging; a ranks before b, so b has no time to stat this round.
    state.hungStats.set(slow, state.statCalls.filter((path) => path === slow).length);
    await entry.flush();
    // Before the fix, once the deadline passed, b was also circuit-broken and its healthy watcher was closed, never watched again.
    expect(anchored(slow)[0]!.closed).toBe(true);
    expect(anchored(healthy)).toHaveLength(1);
    expect(anchored(healthy)[0]!.closed).toBe(false);
    expect(warn).toHaveBeenCalledTimes(1);
    expect(warn).toHaveBeenCalledWith(TIMEOUT_MESSAGE, expect.objectContaining({ path: slow }));

    // Next round: the stuck a is no longer statted, b stats as usual and keeps watching.
    await entry.flush();
    expect(anchored(healthy)).toHaveLength(1);
    expect(anchored(healthy)[0]!.closed).toBe(false);
    expect(warn).toHaveBeenCalledTimes(1);
  } finally {
    entry.close();
  }
});

/** Registers multiple config files under the same directory: they all anchor on root (project-level config files usually anchor on the workspace). */
function loadSharingAnchor(): Promise<Loaded> {
  return load().then((loaded) => ({
    ...loaded,
    files: new Set([config, join(root, "b.json"), join(root, "c.json"), join(root, "d.json")]),
  }));
}

function rootStats(): number {
  return state.statCalls.filter((path) => path === root).length;
}

it("stats a shared anchor once per bind so a slow but healthy directory keeps watching", async () => {
  // A single stat is below the deadline, but the cumulative wait of stating 4 targets one by one exceeds the deadline.
  state.slowStats.set(root, SHORT_BIND_TIMEOUT_MS * 0.3);
  const { logger, warn } = loggerOf();
  const { entry } = await timedCreate({
    load: loadSharingAnchor,
    bounds: [root],
    label: "MCP configuration",
    logger,
    bindTimeoutMs: SHORT_BIND_TIMEOUT_MS,
  });
  try {
    // Before the fix, the same anchor was statted per target; the 4th timed out and a healthy directory got circuit-broken.
    expect(warn).not.toHaveBeenCalled();
    expect(anchored(root)).toHaveLength(1);
    expect(anchored(root)[0]!.closed).toBe(false);
    const before = rootStats();
    await entry.flush();
    expect(rootStats()).toBe(before + 1);
    expect(anchored(root)).toHaveLength(1);
    expect(anchored(root)[0]!.closed).toBe(false);
  } finally {
    entry.close();
  }
});

it("trips a shared anchor once when its stat hangs after succeeding and never stats it again", async () => {
  // The first stat succeeds, then hangs.
  state.hungStats.set(root, 1);
  const { logger, warn } = loggerOf();
  const { entry, elapsed } = await timedCreate({
    load: loadSharingAnchor,
    bounds: [root],
    label: "MCP configuration",
    logger,
    bindTimeoutMs: SHORT_BIND_TIMEOUT_MS,
  });
  try {
    // Before the fix, within the same round the identity was obtained first and a timeout followed; the timeout mark was overwritten by the identity: 2 warns for the same anchor,
    // and the next binding statted again and waited out the deadline again; entry creation waited 2 deadlines.
    expect(elapsed).toBeLessThan(SHORT_BIND_TIMEOUT_MS * 2);
    expect(warn).toHaveBeenCalledWith(TIMEOUT_MESSAGE, expect.objectContaining({ path: root }));
    expect(warn).toHaveBeenCalledTimes(1);
    expect(state.watchers.every((watcher) => watcher.closed)).toBe(true);

    // After the circuit break, flush no longer stats this anchor and no longer waits the deadline; it still rereads in full.
    const stats = rootStats();
    const watchers = state.watchers.length;
    releaseStats();
    await writeFile(config, "v2");
    const started = performance.now();
    await entry.flush();
    expect(performance.now() - started).toBeLessThan(SHORT_BIND_TIMEOUT_MS);
    expect(entry.current().value).toBe("v2");
    expect(rootStats()).toBe(stats);
    expect(state.watchers).toHaveLength(watchers);
    expect(warn).toHaveBeenCalledTimes(1);
  } finally {
    entry.close();
  }
});
