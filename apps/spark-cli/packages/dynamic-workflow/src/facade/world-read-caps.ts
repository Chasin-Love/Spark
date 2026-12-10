/**
 * The world-read cap constants.
 *
 * **Enforcement lives in the driver, the constants in the pure package** - the two are separate for a reason: only the driver side can "not produce" -
 * stopping ripgrep at 2000 beats materializing a million and measuring afterwards. But the constants belong to the contract, not driver
 * private: the engine and compile-side use cases assert against them, and a number written only in the driver would be copied by tests,
 * until one day the two copies disagree.
 *
 * The overflow policy is **rejecting the node** (`WorldReadCapExceeded`, catchable by the script), never truncating with a flag bit.
 * Truncation hands the script a quietly incomplete world view, and the script would fan out from it - the fan-out is the expensive step.
 */

/**
 * The per-output-channel journal budget of `world.run` (16 MiB). It is not a model-context budget: `dwf_node.result_json`
 * stores the result verbatim and resume replays it verbatim, so the value the script gets and the value in the journal must be byte-identical - overflow can only
 * reject, never truncate. A script wanting bounded output declares it at the call site with `opts.output` (`"discard"` / `{ tail }`),
 * and the two copies are then the same bounded thing. The `{ tail: n }` cap also takes this number.
 */
const RUN_STREAM_MAX_BYTES = 16 * 1024 * 1024;

/** The caps of grep / git.diff / git.log. The numbers are the contract (see the top of this module). */
export const WORLD_READ_CAPS = {
  /**
   * The maximum matched-file count of `files.glob`. glob previously had no cap of its own, so the filesystem
   * port UI-tooling default (100, mtime descending) silently took effect - exactly the
   * "silent clamping to a cap" this registry exists to ban. Every world-read cap must have a name here.
   */
  globMaxFiles: 2000,
  /** The maximum hit count of `files.grep`. */
  grepMaxMatches: 2000,
  /** The maximum serialized bytes of `files.grep` results (**whichever rejects first** with the count cap). */
  grepMaxSerializedBytes: 256 * 1024,
  /** The maximum output bytes of `git.diff`. */
  gitDiffMaxBytes: 512 * 1024,
  /** The maximum requestable entries of `git.log`; beyond it a structured rejection, not a silent clamp. */
  gitLogMaxCount: 100,
  /** The entry count of `git.log` when count is unspecified. */
  gitLogDefaultCount: 20,
  /** The maximum stdout bytes of `world.run` with `output: "full"` (reject, never truncate, with a cap+1 probe). */
  runStdoutMaxBytes: RUN_STREAM_MAX_BYTES,
  /** The maximum stderr bytes of `world.run` with `output: "full"` (same as above). */
  runStderrMaxBytes: RUN_STREAM_MAX_BYTES,
  /** The wall clock (ms) of `world.run` when timeoutMs is unspecified. **No upper clamp**: designed for truly long-running tests. */
  runDefaultTimeoutMs: 300_000,
} as const;
