import { watch, type FSWatcher } from "chokidar";
import { stat, watch as watchDirectory } from "node:fs/promises";
import { dirname, resolve } from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import { createServiceLogger } from "#src/logger/serviceLogger.js";

const logger = createServiceLogger("subagentRuntimeConfig");
const EVENT_DEBOUNCE_MS = 300;
const WRITE_STABILITY_MS = 1000;
const WRITE_POLL_MS = 500;
export type SubagentFileChanges = Map<string, "read" | "remove">;
export interface SubagentConfigLoadContext {
  signal: AbortSignal;
  waitForStableFile(path: string): Promise<boolean>;
}

async function waitForStableFile(path: string, signal: AbortSignal): Promise<boolean> {
  let previous: Awaited<ReturnType<typeof stat>> | undefined;
  let stableSince = performance.now();
  while (true) {
    signal.throwIfAborted();
    const current = await stat(path).catch((error: NodeJS.ErrnoException) => {
      if (error.code !== "ENOENT") throw error;
      return undefined;
    });
    if (!current) return false;
    if (
      !previous ||
      current.size !== previous.size ||
      current.mtimeMs !== previous.mtimeMs ||
      current.ctimeMs !== previous.ctimeMs ||
      current.ino !== previous.ino ||
      current.dev !== previous.dev
    )
      stableSince = performance.now();
    else if (performance.now() - stableSince >= WRITE_STABILITY_MS) return true;
    previous = current;
    await delay(WRITE_POLL_MS, undefined, { signal });
  }
}

/** One config scope absorbs file changes serially, and the RPC consumes only the snapshot the upper layer has completed. */
export function createSubagentConfigScope<T>(options: {
  root: string;
  file?: string;
  load(
    previous: T | undefined,
    changes: SubagentFileChanges | undefined,
    context: SubagentConfigLoadContext,
  ): Promise<T>;
  onSettled(): void;
}) {
  const root = resolve(options.root);
  const file = options.file && resolve(options.file);
  let disposed = false,
    revision = 0,
    failed = false,
    reset = true;
  let value: T | undefined;
  const pending: SubagentFileChanges = new Map();
  let timer: ReturnType<typeof setTimeout> | undefined;
  let draining: Promise<void> | undefined;
  let initialized = false,
    stabilize = false;
  let watcher: FSWatcher | undefined, anchor: string | undefined;
  let parentWatch: AbortController | undefined;
  let anchorStats: Awaited<ReturnType<typeof stat>> | undefined;
  let releaseReady: (() => void) | undefined;
  let binding: Promise<void> | undefined;
  let checkRequested = false,
    replaceRequested = false;
  let loadController: AbortController | undefined;

  function schedule() {
    if (timer) clearTimeout(timer);
    if (!disposed && initialized && (reset || pending.size))
      timer = setTimeout(() => {
        timer = undefined;
        void drain();
      }, EVENT_DEBOUNCE_MS);
  }
  async function drain() {
    if (disposed || draining) return draining;
    const changedPaths = new Set<string>();
    draining = (async () => {
      while (!disposed) {
        // A child file unlink may come before unlinkDir; confirm the directory before publishing an empty scope, to avoid the native library
        // no longer recognizing that the old directory was deleted after an immediate rebuild. Check once per deletion batch, with no extra Markdown reads.
        if ([...pending.values()].includes("remove")) await checkWatch();
        await binding;
        if (disposed || (!reset && !pending.size)) break;
        const generation = revision;
        const full = reset || failed;
        const changes = new Map(pending);
        for (const path of changes.keys()) changedPaths.add(path);
        if (full) changedPaths.add(root);
        pending.clear();
        reset = false;
        const controller = new AbortController();
        loadController = controller;
        const needsStability = full && stabilize;
        try {
          const next = await options.load(value, full ? undefined : changes, {
            signal: controller.signal,
            // The initial scan of a new watcher does not go through awaitWriteFinish; only the directory-recovery rescan explicitly waits for stability.
            waitForStableFile: (path) =>
              needsStability ? waitForStableFile(path, controller.signal) : Promise.resolve(true),
          });
          if (disposed) return;
          if (controller.signal.aborted) continue;
          value = next;
          failed = false;
          if (full) stabilize = false;
        } catch (error) {
          if (disposed) return;
          if (controller.signal.aborted) continue;
          if (generation !== revision) {
            for (const [path, action] of changes) if (!pending.has(path)) pending.set(path, action);
            if (full) reset = true;
          } else {
            failed = true;
            logger.warn(undefined, "Failed to read the Subagent config, using the built-in definitions and waiting for file changes", {
              path: root,
              error: String(error),
            });
          }
        } finally {
          // When reading some candidate fails, also cancel the stability wait of the other files in that rescan.
          controller.abort();
          if (loadController === controller) loadController = undefined;
        }
      }
    })().finally(() => {
      draining = undefined;
      if (!disposed) {
        options.onSettled();
        if (changedPaths.size)
          logger.info(undefined, "The Subagent config file update finished", {
            path: root,
            changedPaths: [...changedPaths],
            fallback: failed,
          });
      }
    });
    return draining;
  }
  function changed(event: string, path: string) {
    const absolute = resolve(path);
    if (absolute === root && (event === "unlinkDir" || event === "add" || event === "unlink")) {
      void checkWatch(true);
      return;
    }
    if (
      dirname(absolute) !== root ||
      !(file ? absolute === file : /\.(md|markdown)$/iu.test(absolute))
    )
      return;
    if (event === "unlink") pending.set(absolute, "remove");
    else if (event === "add" || event === "change") pending.set(absolute, "read");
    else return;
    revision++;
    schedule();
  }
  async function findAnchor() {
    let path = root;
    while (true) {
      try {
        const stats = await stat(path);
        if (path === root || stats.isDirectory()) return { path, stats };
      } catch (error) {
        if (!["ENOENT", "ENOTDIR"].includes((error as NodeJS.ErrnoException).code ?? ""))
          throw error;
      }
      const parent = dirname(path);
      if (parent === path) throw new Error(`Subagent watch root unavailable: ${root}`);
      path = parent;
    }
  }
  function checkWatch(replace = false): Promise<void> {
    checkRequested = true;
    replaceRequested ||= replace;
    if (replace) {
      revision++;
      reset = true;
      loadController?.abort();
      releaseReady?.();
    }
    if (binding) return binding;
    binding = (async () => {
      while (!disposed && checkRequested) {
        checkRequested = false;
        const force = replaceRequested;
        replaceRequested = false;
        const { path: nextAnchor, stats } = await findAnchor();
        if (disposed) return;
        if (
          watcher &&
          anchor === nextAnchor &&
          !force &&
          anchorStats?.dev === stats.dev &&
          anchorStats.ino === stats.ino
        )
          continue;
        const previous = watcher;
        watcher = undefined;
        parentWatch?.abort();
        if (previous) await previous.close();
        if (disposed) return;
        if (anchor !== undefined && (anchor === root || nextAnchor === root)) {
          revision++;
          reset = true;
          stabilize = nextAnchor === root;
          loadController?.abort();
        }
        anchor = nextAnchor;
        anchorStats = stats;
        const direct = anchor === root;
        const parent = dirname(anchor);
        // Ancestor enumeration returns the real on-disk case, and string filtering would wrongly drop AGENTS. Watch the config path directly,
        // and the shallow parent watch when missing is responsible only for discovering the directory, without comparing the target branch name or scanning its content.
        const current = watch(anchor, {
          persistent: true,
          ignoreInitial: true,
          depth: 0,
          usePolling: false,
          followSymlinks: true,
          atomic: true,
          awaitWriteFinish: { stabilityThreshold: WRITE_STABILITY_MS, pollInterval: WRITE_POLL_MS },
          ignored: (path, info) => {
            const absolute = resolve(path);
            if (absolute === nextAnchor) return false;
            if (dirname(absolute) !== nextAnchor) return true;
            if (!direct) return info ? !info.isDirectory() && !info.isSymbolicLink() : false;
            return file
              ? absolute !== file
              : Boolean(info?.isDirectory()) || !/\.(md|markdown)$/iu.test(absolute);
          },
        });
        watcher = current;
        current.on("raw", () => {
          if (!direct && !disposed && watcher === current) void checkWatch();
        });
        // Windows does not report the move of an empty directory itself; the parent directory subscribes only to native structure events, without enumerating its content.
        // Separate from Chokidar's file index, to avoid AGENTS being mistaken for a delete event of the logical agents.
        if (parent !== anchor) {
          const controller = new AbortController();
          parentWatch = controller;
          void (async () => {
            for await (const _event of watchDirectory(parent, { signal: controller.signal })) {
              if (disposed || watcher !== current) return;
              await checkWatch();
            }
          })().catch((error) => {
            if (!controller.signal.aborted && !disposed)
              logger.warn(undefined, "The Subagent parent folder watcher failed, an explicit reload can rebuild the watcher", {
                path: parent,
                error: String(error),
              });
          });
        }
        current.on("all", (event, path) => {
          if (disposed || watcher !== current) return;
          if (direct) changed(event, path);
          else if (event === "addDir" || event === "unlinkDir") void checkWatch();
        });
        await new Promise<void>((ready) => {
          releaseReady = ready;
          current.once("ready", ready);
          current.on("error", (error) => {
            if (disposed || watcher !== current) return;
            logger.warn(undefined, "The Subagent file watcher failed, an explicit reload can rebuild the watcher", {
              path: root,
              error: String(error),
            });
            ready();
          });
        });
        releaseReady = undefined;
        // Fills the gap between the directory check and watcher readiness, without relying on polling or delay guesses.
        checkRequested = true;
      }
    })()
      .catch((error) => {
        if (!disposed)
          logger.warn(undefined, "Failed to initialize the Subagent file watcher, an explicit reload can rebuild the watcher", {
            path: root,
            error: String(error),
          });
      })
      .finally(() => {
        binding = undefined;
        // An unrelated parent-directory event only checks the location, and must not repeatedly postpone an already queued config update.
        if (!timer) schedule();
        if (!disposed) options.onSettled();
      });
    return binding;
  }
  const ready = checkWatch().then(async () => {
    if (disposed) return;
    await drain();
    initialized = true;
  });
  return {
    ready,
    async settle() {
      await ready;
      await binding;
      if (timer) {
        clearTimeout(timer);
        timer = undefined;
      }
      await drain();
    },
    get value() {
      return value;
    },
    get failed() {
      return failed;
    },
    get busy() {
      return (
        !disposed &&
        (!initialized || Boolean(binding) || Boolean(draining) || reset || pending.size > 0)
      );
    },
    dispose() {
      disposed = true;
      loadController?.abort();
      parentWatch?.abort();
      releaseReady?.();
      if (timer) clearTimeout(timer);
      pending.clear();
      const current = watcher;
      watcher = undefined;
      void current?.close().catch((error) =>
        logger.warn(undefined, "Failed to close the Subagent file watcher", {
          path: root,
          error: String(error),
        }),
      );
    },
  };
}
