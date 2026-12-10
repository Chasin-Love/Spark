import type { Stats } from "node:fs";
import { stat } from "node:fs/promises";
import { watch } from "chokidar";
import { basename, dirname, isAbsolute, relative, resolve, sep } from "node:path";
import type {
  RefcountedRegistry,
  WatchedEntry,
  WatchedEntryOptions,
  WatchedLoad,
} from "./contract.js";

export type { RefcountedRegistry, WatchedEntry, WatchedEntryOptions, WatchedLoad };

/** One save often produces multiple raw / all events; a trailing debounce merges them into one disk read.*/
export const WATCHED_SOURCE_DEBOUNCE_MS = 300;

/**
 * The total deadline for one bind to establish watches (chosen by the owner as 1 second).
 * Before the fix, when a network drive responded slowly, bind had no upper limit on stat of the anchor or on waiting for the watcher ready/error;
 * when stat hung or the watcher was neither ready nor erroring, entry creation and flush waited forever, and new session creation was held up.
 * This is a circuit breaker decided by the owner: it decides only whether to keep watching, not the config content (the content is still decided by the full disk read).
 */
export const WATCH_BIND_TIMEOUT_MS = 1000;

/** The marker in abandoned for an anchor whose stat timed out and whose identity could not be obtained; bind skips it directly on meeting it and does not stat again.*/
const BIND_TIMED_OUT = "bind-timed-out";

/**
 * Waits for the result of start until the deadline; if the deadline has already passed it does not start.
 * A timeout only means no longer waiting: a stat already sent cannot be cancelled and a late result is discarded; the watcher is closed by the caller's abort.
 */
async function beforeDeadline<T>(
  deadline: number,
  start: () => Promise<T>,
): Promise<T | typeof BIND_TIMED_OUT> {
  const remaining = deadline - Date.now();
  if (remaining <= 0) return BIND_TIMED_OUT;
  let timer: ReturnType<typeof setTimeout> | undefined;
  const expired = new Promise<typeof BIND_TIMED_OUT>((resolve) => {
    timer = setTimeout(() => resolve(BIND_TIMED_OUT), remaining);
    // The timer does not hold up process exit or the end of a test.
    timer.unref?.();
  });
  try {
    return await Promise.race([start(), expired]);
  } finally {
    clearTimeout(timer);
  }
}

/**
 * The registry of process-level shared entries: slot, reference count, flush on reuse, release and forced close.
 * key and create come from the same options, and the caller is responsible for removing session-private closures, so that an entry does not hold a session scope.
 */
export function createRefcountedRegistry<
  O,
  E extends { flush(): Promise<void>; close(): void },
  V,
>(spec: {
  label: string;
  key(options: O): string;
  create(options: O): Promise<E>;
  view(entry: E, options: O, release: () => void): V;
}): RefcountedRegistry<O, V> {
  interface Slot {
    refs: number;
    ready: Promise<E>;
    entry?: E;
  }
  const slots = new Map<string, Slot>();
  let closed = false;
  const closedError = () => new Error(`${spec.label} registry is closed`);

  function closeSlot(slot: Slot): void {
    // An already ready entry is closed synchronously, leaving no watcher handles or timers after release.
    if (slot.entry) slot.entry.close();
    else
      void slot.ready.then(
        (entry) => entry.close(),
        () => undefined,
      );
  }

  return {
    async acquire(options) {
      if (closed) throw closedError();
      const key = spec.key(options);
      const existing = slots.get(key);
      let slot = existing;
      if (!slot) {
        const created: Slot = { refs: 0, ready: spec.create(options) };
        created.ready.then(
          (entry) => {
            created.entry = entry;
          },
          // A first-load failure deletes only this entry; waiters receive the same error, and the next acquire reloads.
          () => {
            if (slots.get(key) === created) slots.delete(key);
          },
        );
        slots.set(key, created);
        slot = created;
      }
      const shared = slot;
      // The reference count is registered before any await: a concurrent release will not close the shared entry early.
      shared.refs += 1;
      let released = false;
      const release = () => {
        if (released) return;
        released = true;
        shared.refs -= 1;
        if (shared.refs > 0 || slots.get(key) !== shared) return;
        slots.delete(key);
        closeSlot(shared);
      };
      try {
        const entry = await shared.ready;
        // A reused entry may have a debounce timer hanging: skip the wait and read the disk immediately, so the first snapshot of a new session is the latest disk content.
        if (existing) await entry.flush();
        if (closed) throw closedError();
        // Reading the snapshot, building the view and subscribing are done in the same synchronous block, and no publish in between is missed.
        return spec.view(entry, options, release);
      } catch (error) {
        release();
        throw error;
      }
    },
    close() {
      closed = true;
      for (const slot of slots.values()) closeSlot(slot);
      slots.clear();
    },
  };
}

/** The first load and later file events call only the same loader; the watcher does not parse or merge content.*/
export async function createWatchedEntry<L extends WatchedLoad>(
  options: WatchedEntryOptions<L>,
): Promise<WatchedEntry<L>> {
  const initial = await options.load();
  initial.commit();
  let current = initial;
  let files = initial.files;
  let directories = initial.directories ?? new Set<string>();
  const bounds = options.bounds.map((bound) => resolve(bound));
  const bindTimeoutMs = options.bindTimeoutMs ?? WATCH_BIND_TIMEOUT_MS;
  let closed = false;
  let dirty = false;
  let draining: Promise<void> | undefined;
  let quietTimer: ReturnType<typeof setTimeout> | undefined;
  const listeners = new Set<() => void>();
  /** stable: a drain commit has completed while this watcher has existed, and only file events received after that show that watching has recovered.*/
  const watchers = new Map<
    string,
    { controller: AbortController; identity: string; stable: boolean }
  >();
  /**
   * Anchor -> identity: failures records having failed once, and abandoned records that watching has stopped.
   * Before the fix, rebinding immediately after an error once ready, and when the new watcher erred again, had no upper limit (some Windows network share paths
   * repeatedly reported \`UNKNOWN: unknown error, watch\`), the drain did not end, and flush and new session creation were held up.
   * The same anchor with the same identity failing twice stops watching; it is tried again after the identity changes or the entry is rebuilt. The state goes with the entry.
   * A bind timeout circuit break is also recorded into abandoned: the identity of a stat timeout is recorded as BIND_TIMED_OUT.
   */
  const failures = new Map<string, string>();
  const abandoned = new Map<string, string>();

  function contains(parent: string, file: string): boolean {
    const child = relative(resolve(parent), file);
    return child === "" || (child !== ".." && !child.startsWith(`..${sep}`) && !isAbsolute(child));
  }

  function isDirectChild(directory: string, path: string): boolean {
    const child = relative(directory, path);
    return contains(directory, path) && child !== "" && !child.includes(sep);
  }

  /**
   * The file is a registered file or its ancestor; a directory entry additionally accepts its direct subdirectories.
   * Before the fix only registered files and their ancestors were recognized, and the event of a directory newly created under the skill root directory was dropped.
   * When there is a file type (chokidar filtering), a direct child file that is not registered is irrelevant: chokidar opens a system handle separately for each file that passes the filter,
   * and without filtering files such as \`.DS_Store\` would each take one too. Native events have no file type,
   * and are filtered only by name: the event of an ordinary file such as \`README.md\` triggers one re-read with an unchanged result.
   */
  function relevant(path: string, stats?: Stats): boolean {
    if ([...files].some((file) => contains(path, file))) return true;
    for (const directory of directories) {
      if (contains(path, directory)) return true;
      if (!isDirectChild(directory, path)) continue;
      if (stats?.isFile()) return false;
      return options.childName?.(basename(path)) ?? true;
    }
    return false;
  }

  /**
   * The existing directory where the target is (a directory entry starts from itself); when it does not exist it looks upward only within the outermost boundary that contains it.
   * Before the fix it looked all the way up to an existing directory and then also watched its parent directory, which would watch the user directory and its ancestors.
   * With inline plugins, the parent directory of the plugin root enters files because of the transaction record file, so an atomic rename is still detected; cached plugins only watch the install record.
   */
  async function anchorOf(
    target: string,
    self: boolean,
    statAnchor: (anchor: string) => Promise<Stats | undefined | typeof BIND_TIMED_OUT>,
  ) {
    const bound = bounds
      .filter((candidate) => contains(candidate, target))
      .sort((left, right) => left.length - right.length)[0];
    for (let anchor = self ? target : dirname(target); ; anchor = dirname(anchor)) {
      // Anchors circuit-broken by a stat timeout are not statted again: while the network drive still hangs, every disk read would wait out another full deadline.
      if (abandoned.get(anchor) === BIND_TIMED_OUT) return undefined;
      const info = await statAnchor(anchor);
      if (info === BIND_TIMED_OUT) return undefined;
      if (info?.isDirectory()) return { anchor, info };
      if (!bound || anchor === bound || !contains(bound, anchor) || dirname(anchor) === anchor)
        return undefined;
    }
  }

  /** Timeout circuit break: stop watching this anchor, do not schedule a rebind, do not count it as changed; state follows the entry, and watching is retried after the entry is rebuilt.*/
  function tripTimedOut(anchor: string, identity: string, started: number): void {
    // When the entry is already closed, bind may still be waiting: no state or log is recorded anymore.
    if (closed) return;
    abandoned.set(anchor, identity);
    options.logger?.warn(`${options.label} watcher bind timed out`, {
      path: anchor,
      elapsedMs: Date.now() - started,
    });
  }

  async function bind(): Promise<boolean> {
    // All anchors share one deadline: giving each anchor its own timeout would add up with the anchor count; one bind now waits at most about 1 extra second.
    const started = Date.now();
    const deadline = started + bindTimeoutMs;
    /**
     * Each anchor is statted only once per round; targets sharing it reuse the same result (project-level config files usually anchor on the workspace).
     * Before the fix, per-target stat meant a slow disk gave the same anchor its identity first and then timed out, and the timeout flag was overwritten by the identity-based circuit break below,
     * so every later bind statted again and waited out the deadline, recording 2 warns per round for the same anchor.
     */
    const statted = new Map<string, Promise<Stats | undefined | typeof BIND_TIMED_OUT>>();
    /**
     * Anchors whose deadline passed before this round could stat them but that are already watched: keep the existing watcher, do not circuit-break, stat as usual next round.
     * Before the fix, when one anchor's stat hung, the working watchers queued behind it were also circuit-broken and closed, and nothing was watched for the entry's remaining lifetime.
     */
    const kept = new Set<string>();
    const statAnchor = (anchor: string) => {
      let pending = statted.get(anchor);
      if (!pending && Date.now() >= deadline && watchers.has(anchor)) {
        kept.add(anchor);
        pending = Promise.resolve(BIND_TIMED_OUT);
        statted.set(anchor, pending);
      }
      if (!pending) {
        pending = beforeDeadline(deadline, () => stat(anchor).catch(() => undefined)).then(
          (info) => {
            if (info === BIND_TIMED_OUT) tripTimedOut(anchor, BIND_TIMED_OUT, started);
            return info;
          },
        );
        statted.set(anchor, pending);
      }
      return pending;
    };
    const wanted = new Map<string, string>();
    const targets = [
      ...[...files].map((file) => [file, false] as const),
      ...[...directories].map((directory) => [directory, true] as const),
    ];
    for (const [target, self] of targets) {
      const found = await anchorOf(target, self, statAnchor);
      if (found) wanted.set(found.anchor, `${found.info.dev}:${found.info.ino}`);
    }
    // Newly added declaration files under the same inode also require resubscribing; updating the ignored closure does not make the watcher scan files it ignored before.
    for (const [anchor, identity] of wanted) {
      const covered = [...files].filter((file) => contains(anchor, file)).sort();
      const watchedDirectories = [...directories]
        .filter((directory) => contains(anchor, directory))
        .sort();
      wanted.set(
        anchor,
        `${identity}:${JSON.stringify(covered)}${
          watchedDirectories.length > 0 ? `:${JSON.stringify(watchedDirectories)}` : ""
        }`,
      );
    }
    let changed = false;
    for (const [path, watcher] of watchers) {
      if (kept.has(path)) continue;
      if (wanted.get(path) !== watcher.identity) {
        watcher.controller.abort();
        watchers.delete(path);
      }
    }
    for (const [anchor, identity] of wanted) {
      if (closed) return changed;
      // Identities no longer watched get no new watcher; flush still rereads everything, so a new session reads the latest config.
      if (watchers.has(anchor) || abandoned.get(anchor) === identity) continue;
      // Deadline passed: anchors not yet processed this round get no watcher and are circuit-broken directly.
      if (Date.now() >= deadline) {
        tripTimedOut(anchor, identity, started);
        continue;
      }
      options.logger?.debug(`${options.label} watcher bound`, { anchor, identity });
      const controller = new AbortController();
      const record = { controller, identity, stable: false };
      watchers.set(anchor, record);
      // A native directory watcher being created does not mean file watching is ready. Reuse the ready boundary of the existing watch library,
      // then reread through drain, so atomic replacements right after initialization are not lost; no delays or polling for synchronization.
      const watcher = watch(anchor, {
        depth: 0,
        ignoreInitial: true,
        usePolling: false,
        followSymlinks: true,
        ignored: (path, stats) => !relevant(path, stats),
      });
      watcher.on("all", (_event, path) => invalidate(path));
      // change is throttled by the library; raw events only invalidate the source, and the final content is still read in full by the same drain.
      // Directory events and file events report different watchedPath values; restore the real target uniformly before filtering.
      watcher.on("raw", (_event, path, details) => {
        const watchedPath = (details as { watchedPath?: unknown } | undefined)?.watchedPath;
        const watched = typeof watchedPath === "string" ? watchedPath : anchor;
        // Native events may omit filename (for example on directory overflow); reread the watched scope then, never pass an empty value to path APIs.
        invalidate(
          typeof path !== "string"
            ? watched
            : files.has(watched)
              ? watched
              : resolve(watched, path),
        );
      });
      function invalidate(path: string): void {
        if (controller.signal.aborted || !relevant(path)) return;
        // Only accept events once stable: for a directory that emits one event and then errors every time, clearing here would rebuild the loop.
        if (record.stable) failures.delete(anchor);
        scheduleAfterQuiet();
      }
      let failed = false;
      let bound = false;
      const settled = new Promise<void>((ready) => {
        watcher.once("ready", () => {
          bound = true;
          ready();
        });
        watcher.on("error", (error) => {
          const active = !controller.signal.aborted;
          failed = true;
          if (watchers.get(anchor)?.controller === controller) watchers.delete(anchor);
          controller.abort();
          ready();
          // Errors from an already-aborted watcher are not counted: repeated reports from the same watcher count as one failure.
          if (!active) return;
          // Errors before and after ready both count; the same identity stops being watched after its second failure, with no rescheduling.
          if (failures.get(anchor) === identity) {
            abandoned.set(anchor, identity);
            options.logger?.warn(`${options.label} watcher stopped after repeated failures`, {
              path: anchor,
              error: String(error),
            });
            return;
          }
          failures.set(anchor, identity);
          options.logger?.warn(`${options.label} watcher failed`, {
            path: anchor,
            error: String(error),
          });
          // Errors after ready are rebound by the next drain; before the fix the watcher was only deleted, and later changes were never detected.
          // Errors before ready are not scheduled proactively; the next disk read's bind retries.
          if (bound) schedule();
        });
        controller.signal.addEventListener(
          "abort",
          () => {
            void watcher.close();
            ready();
          },
          { once: true },
        );
      });
      // Wait only for the remaining time: if neither ready nor an error arrived before the deadline, close the watcher and circuit-break.
      if ((await beforeDeadline(deadline, () => settled)) === BIND_TIMED_OUT) {
        if (watchers.get(anchor) === record) watchers.delete(anchor);
        controller.abort();
        tripTimedOut(anchor, identity, started);
        continue;
      }
      changed ||= !failed;
    }
    return changed;
  }

  /**
   * File events go through trailing debounce: before the fix every event marked the drain dirty, so one save read 2+ times,
   * and multiple sessions each read once more. Debounce only decides when to read, not state; binding changes and watcher rebinds still read immediately.
   */
  function scheduleAfterQuiet(): void {
    if (closed) return;
    if (quietTimer) clearTimeout(quietTimer);
    quietTimer = setTimeout(() => {
      quietTimer = undefined;
      schedule();
    }, WATCHED_SOURCE_DEBOUNCE_MS);
    quietTimer.unref?.();
  }

  function schedule(): void {
    if (closed) return;
    dirty = true;
    draining ??= (async () => {
      while (dirty && !closed) {
        dirty = false;
        try {
          const loaded = await options.load();
          files = loaded.files;
          directories = loaded.directories ?? new Set<string>();
          // Close can happen during a read; a late result must neither be published nor recreate watch resources.
          if (closed) continue;
          if (await bind()) dirty = true;
          if (closed || dirty) continue;
          loaded.commit();
          current = loaded;
          for (const watcher of watchers.values()) watcher.stable = true;
          // Each view reshapes and dedupes by content on its own; one failing view does not affect the others.
          // Iterate over a copy: a callback closing a view must not skip the remaining views.
          for (const listener of Array.from(listeners)) {
            try {
              listener();
            } catch (error) {
              options.logger?.warn(`${options.label} view refresh failed`, {
                error: String(error),
              });
            }
          }
        } catch (error) {
          options.logger?.warn(`${options.label} refresh failed`, { error: String(error) });
        }
      }
    })().finally(() => {
      draining = undefined;
      if (dirty && !closed) schedule();
    });
  }

  async function flush(): Promise<void> {
    if (closed) return;
    if (quietTimer) clearTimeout(quietTimer);
    quietTimer = undefined;
    schedule();
    // finally may have started the next drain; before the fix it waited only once and could return a stale snapshot before the new round was adopted.
    while (draining) await draining;
  }

  await bind();
  await flush();
  return {
    current: () => current,
    listen(listener) {
      listeners.add(listener);
      return () => {
        listeners.delete(listener);
      };
    },
    flush,
    close() {
      closed = true;
      if (quietTimer) clearTimeout(quietTimer);
      quietTimer = undefined;
      for (const watcher of watchers.values()) watcher.controller.abort();
      watchers.clear();
      listeners.clear();
    },
  };
}
