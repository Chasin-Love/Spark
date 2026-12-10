/**
 * The facade stream section (docs/dynamic-workflow/authoring.md "Streams"): channel / future.
 *
 * Its own module only because dts.ts sits at the max-lines limit (prose inside a template literal counts as code lines); the contract is unchanged:
 * this section is still spliced by dts.ts into `FACADE_DTS` and `SNIPPET_FACADE_DTS`, and tests/facade-dts.test.ts pins
 * the spliced result by sha256. The section starts and ends with a single newline, same rule as the other sections.
 */

/**
 * The pipeline primitives: channel / future (docs/dynamic-workflow/authoring.md "Streams"). Present in both facades
 * - a snippet is precisely the workbench for rehearsing a stretch of pipeline logic. Both are pure in-sandbox promise mechanisms (sitting alongside Promise.all):
 * no sites, no journal rows, nothing on the wire; lowering only rewrites the calls into `__host.channel` /
 * `__host.future`, and the implementations live entirely in the cell of child-source.ts.
 */
export const FACADE_STREAM_SEGMENT = String.raw`
/**
 * A stream of typed items between two stages: one stage send()s, another drains it with
 * for await. Unbounded, first-in-first-out, each item to exactly one receiver.
 */
declare interface Channel<T> extends AsyncIterable<T> {
  /** Enqueue one item; synchronous, never waits. Throws ChannelClosed after close(). */
  send(item: T): void;
  /**
   * End the stream: receivers get the remaining items, then their loops exit. Idempotent.
   * A channel nobody closes fails the run as ChannelDeadlock, naming it, once nothing in
   * flight could send to it again.
   */
  close(): void;
}

/**
 * Create a channel. The name labels the deadlock message; it is not an identity. A receiver
 * on an empty, open channel waits until a send or the close.
 */
declare function channel<T>(name?: string): Channel<T>;

/**
 * Run an async block as a concurrent stage. It starts immediately, not when awaited, and
 * returns its promise.
 */
declare function future<T>(body: () => Promise<T>): Promise<T>;
`;
