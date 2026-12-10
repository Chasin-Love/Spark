import type { Event } from "@spark/rpc";
import type { FileWatchEvent } from "@spark/shared";
import { ServiceChannels } from "@spark/shared";
import { createServiceDescriptor } from "../descriptors.js";

/**
 * File system watch service
 *
 * Manages watcher instances at path granularity. When the UI expands a directory it calls the non-recursive watch(),
 * and workspace-level state such as Git may call the recursive watch(). Events are streamed through onDynamicChange as an RPC event.
 */
export interface IFileWatcherService {
  /** Starts watching a path. Returns a watcherId, used for unwatch and event subscription */
  watch(params: { path: string; recursive?: boolean }): Promise<{ id: string }>;
  /** Stops watching. Releases the watcher and related resources */
  unwatch(params: { id: string }): Promise<void>;
  /** Stops all watching. Used on host exit cleanup to uniformly release the underlying fs.watch handles */
  disposeAll(): void;
  /** Subscribes to change events by watcherId (onDynamic* mode, automatically routed by RPC) */
  onDynamicChange(id: string): Event<FileWatchEvent>;
}

export const IFileWatcherService = createServiceDescriptor<IFileWatcherService>(
  ServiceChannels.FileWatcher,
);
