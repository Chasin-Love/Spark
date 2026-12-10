/**
 * The external contract of live-config-watch: the watch and read primitives shared when an open session re-reads config.
 * Domains (the MCP config source, the live Skill directory) provide only loaders; when to re-read and which anchors to watch are decided here.
 */
import type { Logger } from "@spark/contracts";

/** The result of one full read by a loader; commit is called only when it is adopted (becomes the current snapshot).*/
export interface WatchedLoad {
  /** The files read or depended on this time; missing files must be registered too, so that they can be discovered when created.*/
  files: Set<string>;
  /** A directory watched only for additions and removals of direct subdirectories (the skill root directory); files inside subdirectories are not watched.*/
  directories?: Set<string>;
  commit(): void;
}

export interface WatchedEntry<L extends WatchedLoad> {
  current(): L;
  listen(listener: () => void): () => void;
  /** Skip the debounce and read the disk immediately, and wait until this round and its subsequent drain are all adopted.*/
  flush(): Promise<void>;
  close(): void;
}

export interface WatchedEntryOptions<L extends WatchedLoad> {
  load(): Promise<L>;
  /** A missing path looks for an anchor upward only within the outermost boundary that contains it.*/
  bounds: readonly string[];
  /** A filter on the direct subdirectory names of a directory entry; when not passed everything is accepted.*/
  childName?(name: string): boolean;
  /** The log prefix, for example "MCP configuration".*/
  label: string;
  logger?: Logger;
  /** The total deadline (milliseconds) for establishing watches in one binding; injected by tests only, not passed in production, which uses \`WATCH_BIND_TIMEOUT_MS\`.*/
  bindTimeoutMs?: number;
}

export interface RefcountedRegistry<O, V> {
  /** Callers in the same process with the same key share one entry; each time it returns a view that can be released idempotently.*/
  acquire(options: O): Promise<V>;
  /** Forcibly closes all entries at process exit; a view released late afterwards does nothing.*/
  close(): void;
}
