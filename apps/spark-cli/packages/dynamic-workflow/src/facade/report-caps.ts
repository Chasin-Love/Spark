/**
 * The `report` cap constants.
 *
 * Split into two modules with `world-read-caps.ts` because the two **enforcement sides differ**: the world-read caps are enforced by the
 * driver (only it can "not produce" - stopping ripgrep at 2000), the report caps by the **engine core**
 * (report never passes the driver; persisting into the journal in the core is the whole of it). One module would make readers believe they are enforced
 * by the same side; the numbers being contract is the same in both places.
 *
 * The overflow policy is **failing the whole run** (`ReportCapExceeded`), not rejecting a node like world-read.
 * This is not a severity judgment but the fact of the **rejection channel**: `report` returns `void`, and the script has nowhere to `catch`.
 * And precisely because a script author cannot write a recovery path, these two numbers must be wide enough that a reasonable script never touches them.
 */

/**
 * The per-run report count, single-item serialized bytes and run-level total-byte caps. The numbers are the contract (see the top of this module).
 *
 * The truly limited resource is **bytes** (each entry is stored twice on disk: one copy on the node row, one on the event); the count and single-item bytes are only its
 * two proxies. The three together give the worst case: at most 1 GiB of items per run, about 2 GiB on disk.
 */
export const REPORT_CAPS = {
  /**
   * The maximum `report` count within one run. Originally 256: set "as wide as it" while the node cap (100) still existed;
   * after the node cap was removed, one "one report per task" fan-out could reasonably hit it, and the cost of hitting it is the whole run
   * failing. The count itself is not expensive: no reader reads items beyond the display boundary into memory (docs/execution-engine.md
   * "Reading the journal"); the on-disk total is governed by {@link REPORT_CAPS.maxBytesPerRun}.
   */
  maxItemsPerRun: 65_536,
  /**
   * The maximum serialized bytes of a single item. Originally 32 KiB; the 1 MiB bound comes from an item needing to fit inside one protocol
   * message (single-frame cap 16 MiB, one page of a board or event log 4 MiB carrying at least one), with headroom for
   * readers of whole items - a cold replay and GetWorkflowRun read at most 64 entries at once, at most 64 MiB of transient memory.
   * Larger output belongs in `artifact.file` (cap 20 MiB, read in chunks).
   */
  maxItemSerializedBytes: 1024 * 1024,
  /**
   * The total serialized-bytes cap of all items in one run. Without it, 65,536 entries x 1 MiB would be 64 GiB of
   * items (128 GiB on disk). Restored from the journal by `sumResultBytes` at resume, continuous across resumes.
   */
  maxBytesPerRun: 1024 * 1024 * 1024,
} as const;
