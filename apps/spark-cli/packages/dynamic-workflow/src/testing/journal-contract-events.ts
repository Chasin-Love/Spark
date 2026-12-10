/**
 * Why the fix: journal-contract.ts hit the oxlint max-lines limit (400 lines); the cases for events (append sequence, resume continuation, cursor pagination, per-run isolation) are split into this file;
 * the public surface is still exported from journal-contract.ts (`runJournalStoreContract` calls each topic registration function in the original order).
 *
 * Note: only `it(...)` is registered here, no extra describe - the grouping and case order of the suite must be verbatim identical to before the split.
 */

import { expect, it } from "vitest";
import type { JournalStorePort } from "../engine/index.js";
import { baseRun, logs } from "./journal-contract-helpers.js";

export function registerEventCases(factory: () => JournalStorePort): void {
  it("appends events with monotonic sequence and lists them in order", () => {
    const store = factory();
    store.createRun(baseRun("r1"));
    const a = store.appendEvent("r1", { type: "log", message: "one" });
    const b = store.appendEvent("r1", { type: "log", message: "two" });
    expect(a.sequence).toBe(0);
    expect(b.sequence).toBe(1);
    const events = store.listEvents("r1", { types: "all", reportItems: "all" });
    expect(events.map((e) => e.sequence)).toEqual([0, 1]);
    expect(events.map((e) => (e.event.type === "log" ? e.event.message : ""))).toEqual([
      "one",
      "two",
    ]);
  });

  it("stamps timeCreated on append and gives the same instant back on read", () => {
    // The only clock in the event log (docs/execution-engine.md "The journal"): the age of a log row and the moment of a subagent last
    // action can only be computed from it. Both implementations must fill it - letting readers fall back to Date.now() would mark
    // a whole week-old history as "just now" in a cold replay. The append path and the read-back path must give the same number, otherwise the two faces of one event disagree.
    const store = factory();
    store.createRun(baseRun("r1"));
    const before = Date.now();
    const appended = store.appendEvent("r1", { type: "log", message: "one" });
    const after = Date.now();
    expect(appended.timeCreated).toBeTypeOf("number");
    expect(appended.timeCreated!).toBeGreaterThanOrEqual(before);
    expect(appended.timeCreated!).toBeLessThanOrEqual(after);

    const [read] = store.listEvents("r1", { types: "all", reportItems: "all" });
    expect(read?.timeCreated).toBe(appended.timeCreated);
  });

  it("throws when appending an event to an unknown run", () => {
    // An orphan event written in is never readable back (listEvents fetches by runId), the same contract violation
    // as putActor/putNode, and must fail loudly on the spot. On the SQLite side the dwf_event FK guarantees the same semantics.
    const store = factory();
    expect(() => store.appendEvent("nope", { type: "log", message: "orphan" })).toThrow();
  });

  it("continues event sequence monotonically over a pre-populated store (resume case)", () => {
    // resume semantics: when a new engine takes over a store with existing events, appendEvent must continue after the existing maximum sequence,
    // neither resetting nor reusing numbers. The in-memory implementation satisfies this naturally; this assertion forces the phase-two SQLite implementation to the same MAX(sequence)+1 semantics.
    const store = factory();
    store.createRun(baseRun("r1"));
    store.appendEvent("r1", { type: "log", message: "pre-0" });
    store.appendEvent("r1", { type: "log", message: "pre-1" });

    // Simulating resume: continuing to append on the same store (in production, another engine instance takes over).
    const resumed = store.appendEvent("r1", { type: "log", message: "post" });
    expect(resumed.sequence).toBe(2);

    const sequences = store
      .listEvents("r1", { types: "all", reportItems: "all" })
      .map((e) => e.sequence);
    expect(sequences).toEqual([0, 1, 2]);
    // Sequences are unique (no reuse) and monotonically increasing.
    expect(new Set(sequences).size).toBe(sequences.length);
    for (let i = 1; i < sequences.length; i++)
      expect(sequences[i]!).toBeGreaterThan(sequences[i - 1]!);
  });

  it("pages events with afterSequence as a strictly-greater cursor", () => {
    // A cursor is "the last sequence already read", not an offset: afterSequence: 0 must skip
    // sequence 0 (it has been read), not start from the 0th. Sequences start at 0, so an implementation treating the cursor
    // as an offset is only exposed by this assertion - its first page would repeat one row.
    const store = factory();
    store.createRun(baseRun("r1"));
    for (const message of ["e0", "e1", "e2"]) store.appendEvent("r1", { type: "log", message });

    expect(logs(store.listEvents("r1", { types: "all", reportItems: "all" }))).toEqual([
      "e0",
      "e1",
      "e2",
    ]);
    expect(
      logs(store.listEvents("r1", { types: "all", reportItems: "all", afterSequence: 0 })),
    ).toEqual(["e1", "e2"]);
    expect(
      logs(store.listEvents("r1", { types: "all", reportItems: "all", afterSequence: 1 })),
    ).toEqual(["e2"]);
    expect(store.listEvents("r1", { types: "all", reportItems: "all", afterSequence: 2 })).toEqual(
      [],
    );
  });

  it("returns an empty page for an out-of-range cursor instead of throwing", () => {
    // The detail page refetches when lastEventSequence rises; there is a race window between the projection and the journal,
    // and a client coming back with a not-yet-existing cursor is normal timing, not an error.
    const store = factory();
    store.createRun(baseRun("r1"));
    store.appendEvent("r1", { type: "log", message: "only" });
    expect(store.listEvents("r1", { types: "all", reportItems: "all", afterSequence: 99 })).toEqual(
      [],
    );
    // An unknown run likewise gives an empty page: that is the full-form semantics of listEvents today, and adding a cursor does not change it.
    expect(
      store.listEvents("nope", { types: "all", reportItems: "all", afterSequence: 0 }),
    ).toEqual([]);
  });

  it("caps a page at limit and keeps it anchored at the cursor", () => {
    const store = factory();
    store.createRun(baseRun("r1"));
    for (let i = 0; i < 5; i++) store.appendEvent("r1", { type: "log", message: `e${i}` });

    expect(logs(store.listEvents("r1", { types: "all", reportItems: "all", limit: 2 }))).toEqual([
      "e0",
      "e1",
    ]);
    expect(
      logs(
        store.listEvents("r1", { types: "all", reportItems: "all", afterSequence: 1, limit: 2 }),
      ),
    ).toEqual(["e2", "e3"]);
    // A limit beyond the remaining count gives all the remainder, padded with nothing.
    expect(
      logs(
        store.listEvents("r1", { types: "all", reportItems: "all", afterSequence: 3, limit: 10 }),
      ),
    ).toEqual(["e4"]);
    expect(store.listEvents("r1", { types: "all", reportItems: "all", limit: 0 })).toEqual([]);
  });

  it("walks every event exactly once when paging by cursor (no overlap, no gap)", () => {
    // The holistic property of pagination: advancing the cursor page by page through the whole journal must be verbatim identical to one full read.
    // An off-by-one error (>= instead of >, or limit and cursor interfering) is only exposed by this assertion.
    const store = factory();
    store.createRun(baseRun("r1"));
    const total = 7;
    for (let i = 0; i < total; i++) store.appendEvent("r1", { type: "log", message: `e${i}` });

    const walked: number[] = [];
    let cursor: number | undefined;
    for (let guard = 0; guard <= total; guard++) {
      const page = store.listEvents("r1", {
        types: "all",
        reportItems: "all",
        afterSequence: cursor,
        limit: 3,
      });
      if (page.length === 0) break;
      for (const stored of page) walked.push(stored.sequence);
      cursor = page[page.length - 1]!.sequence;
    }

    expect(walked).toEqual(
      store.listEvents("r1", { types: "all", reportItems: "all" }).map((e) => e.sequence),
    );
    expect(new Set(walked).size).toBe(total);
  });

  it("keeps the cursor valid across resume", () => {
    // After resume the sequence continues after the existing maximum, so a cursor recorded before the run still
    // fetches only new events; an implementation that "renumbers from 0 per run" or sorts by row id instead of sequence
    // would make the client re-receive old events or miss new ones.
    const store = factory();
    store.createRun(baseRun("r1"));
    store.appendEvent("r1", { type: "log", message: "pre-0" });
    store.appendEvent("r1", { type: "log", message: "pre-1" });
    const cursor = store.listEvents("r1", { types: "all", reportItems: "all" }).at(-1)!.sequence;

    // Simulating resume: another engine instance takes over the same store and continues appending.
    store.updateRunStatus("r1", "running");
    store.appendEvent("r1", { type: "log", message: "post-0" });
    store.appendEvent("r1", { type: "log", message: "post-1" });

    const tail = store.listEvents("r1", {
      types: "all",
      reportItems: "all",
      afterSequence: cursor,
    });
    expect(logs(tail)).toEqual(["post-0", "post-1"]);
    expect(tail.map((e) => e.sequence)).toEqual([cursor + 1, cursor + 2]);
  });

  it("scopes event pages per runId", () => {
    const store = factory();
    store.createRun(baseRun("r1"));
    store.createRun(baseRun("r2"));
    store.appendEvent("r1", { type: "log", message: "r1-0" });
    store.appendEvent("r2", { type: "log", message: "r2-0" });
    store.appendEvent("r2", { type: "log", message: "r2-1" });
    // Each run sequence starts from 0 of its own, so the cursor must be filtered together with runId.
    expect(
      logs(store.listEvents("r1", { types: "all", reportItems: "all", afterSequence: 0 })),
    ).toEqual([]);
    expect(
      logs(store.listEvents("r2", { types: "all", reportItems: "all", afterSequence: 0 })),
    ).toEqual(["r2-1"]);
  });
}
