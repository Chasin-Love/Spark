/**
 * The standard call example of live-config-watch: a domain loader attached to the process-level registry.
 */
import { createRefcountedRegistry, createWatchedEntry } from "./watched-source.js";
import type { WatchedLoad } from "./contract.js";

interface ExampleLoad extends WatchedLoad {
  value: string;
}

export function exampleLiveConfigWatch(load: () => Promise<ExampleLoad>) {
  return createRefcountedRegistry({
    label: "Example source",
    key: (options: { root: string }) => options.root,
    // Each time it reads in full and registers the dependent files and directories; commit only when adopted.
    create: (options) => createWatchedEntry({ load, bounds: [options.root], label: "Example" }),
    view: (entry, _options, release) => ({ read: () => entry.current().value, close: release }),
  });
}
