/**
 * Why the fix: journal-contract.ts hit the oxlint max-lines limit (400 lines); the cases for run records (run creation / settlement bag / metadata columns / usage) are split into this file;
 * the public surface is still exported from journal-contract.ts (`runJournalStoreContract` calls each topic registration function in the original order).
 *
 * Note: only `it(...)` is registered here, no extra describe - the grouping and case order of the suite must be verbatim identical to before the split.
 */

import { expect, it } from "vitest";
import type { JournalStorePort } from "../engine/index.js";
import { baseRun } from "./journal-contract-helpers.js";

export function registerRunCases(factory: () => JournalStorePort): void {
  it("creates and reads back a run record", () => {
    const store = factory();
    store.createRun(baseRun("r1"));
    expect(store.getRun("r1")).toMatchObject({ runId: "r1", status: "running", spentTokens: 0 });
    expect(store.getRun("missing")).toBeUndefined();
  });

  it("rejects duplicate run creation loudly", () => {
    const store = factory();
    store.createRun(baseRun("r1"));
    expect(() => store.createRun(baseRun("r1"))).toThrow();
  });

  it("updates run status and failure", () => {
    const store = factory();
    store.createRun(baseRun("r1"));
    store.updateRunStatus("r1", "errored", {
      failure: { code: "ReportCapExceeded", message: "cap" },
    });
    const run = store.getRun("r1");
    expect(run?.status).toBe("errored");
    expect(run?.failure).toEqual({ code: "ReportCapExceeded", message: "cap" });
    expect(run?.stopReason).toBeUndefined();
  });

  // The three terminal states (docs/execution-engine.md): stopped is written in one stroke with stopReason,
  // provider / interrupted carry failure, user / model do not. Both implementations must read back field-for-field identical -
  // on the SQLite side the physical columns are still the old words (cancelled + the failure_json envelope); encoding/decoding is its own business.
  it("settles a stopped run with its reason and a ProviderStop failure", () => {
    const store = factory();
    store.createRun(baseRun("r1"));
    const failure = {
      code: "ProviderStop" as const,
      message: "Sign-in to BigModel expired.",
      providerStop: {
        kind: "auth" as const,
        reason: "auth_failed",
        providerId: "account:bigmodel-coding-plan",
        modelId: "GLM-5.3",
        providerCode: "1006",
        subagent: "verify@2",
        phase: "Verify",
        rawMessage: "[1006] token expired",
      },
    };
    store.updateRunStatus("r1", "stopped", { stopReason: "provider", failure });
    const run = store.getRun("r1");
    expect(run?.status).toBe("stopped");
    expect(run?.stopReason).toBe("provider");
    expect(run?.failure).toEqual(failure);
    expect(run?.result).toBeUndefined();
  });

  it("settles a stopped run without a failure and reads the reason back", () => {
    const store = factory();
    store.createRun(baseRun("r1"));
    store.updateRunStatus("r1", "stopped", { stopReason: "model" });
    const run = store.getRun("r1");
    expect(run?.status).toBe("stopped");
    expect(run?.stopReason).toBe("model");
    expect(run?.failure).toBeUndefined();
  });

  it("settles an interrupted run with its Interrupted failure", () => {
    const store = factory();
    store.createRun(baseRun("r1"));
    store.updateRunStatus("r1", "stopped", {
      stopReason: "interrupted",
      failure: { code: "Interrupted", message: "owner process exited" },
    });
    const run = store.getRun("r1");
    expect(run?.status).toBe("stopped");
    expect(run?.stopReason).toBe("interrupted");
    expect(run?.failure?.code).toBe("Interrupted");
  });

  // The reason the settlement bag exists: the terminal state and the artifact must be written in one stroke. Two strokes would open a crash window,
  // minting a run that is "completed but its artifact unrecoverable".
  it("settles a completed run together with its artifact", () => {
    const store = factory();
    store.createRun(baseRun("r1"));
    store.updateRunStatus("r1", "completed", { result: { answer: 42, notes: ["a", "b"] } });
    const run = store.getRun("r1");
    expect(run?.status).toBe("completed");
    expect(run?.result).toEqual({ answer: 42, notes: ["a", "b"] });
    expect(run?.failure).toBeUndefined();
  });

  // The artifact is the script top-level return value - any JSON value, not just a record.
  it.each([
    ["a string artifact", "plain text answer"],
    ["an array artifact", [1, "two", { three: true }]],
    ["a number artifact", 7],
    ["a boolean artifact", false],
    // `null` is a legal artifact and must come back as-is, not collapse into "no result".
    ["a null artifact", null],
  ])("round-trips %s", (_label, artifact) => {
    const store = factory();
    store.createRun(baseRun("r1"));
    store.updateRunStatus("r1", "completed", { result: artifact });
    const run = store.getRun("r1");
    expect(run?.status).toBe("completed");
    expect("result" in (run ?? {})).toBe(true);
    expect(run?.result).toEqual(artifact);
  });

  it("leaves result absent for an errored settlement", () => {
    const store = factory();
    store.createRun(baseRun("r1"));
    store.updateRunStatus("r1", "errored", { failure: { code: "DriverError", message: "boom" } });
    const run = store.getRun("r1");
    expect(run?.status).toBe("errored");
    expect(run?.failure).toEqual({ code: "DriverError", message: "boom" });
    expect(run?.result).toBeUndefined();
  });

  // An absent settlement bag = "do not touch failure and result". It covers both the engine own `running` writes
  // and historical rows persisted before 0020.
  it("leaves result absent when no settlement bag is passed", () => {
    const store = factory();
    store.createRun(baseRun("r1"));
    store.updateRunStatus("r1", "completed");
    expect(store.getRun("r1")!.result).toBeUndefined();
    expect(store.getRun("r1")?.status).toBe("completed");
  });

  // The storage side of rule three (apps/spark-cli/packages/dynamic-workflow/docs/execution-engine.md "Engine ownership").
  // Bug root cause (2026-09-04): the orphan sweep of a second desktop instance wrote a terminal failure onto a run whose engine in this process was still alive,
  // and the engine then completed normally - and the old semantics of "absent = do not touch" (SQLite coalesce) left that foreign failure
  // in place, the row saying both "completed" and "interrupted" at once. The failure triple is therefore **rewritten wholesale**, the artifact unchanged.
  it("clears a stale failure when a later settlement completes the run", () => {
    const store = factory();
    store.createRun(baseRun("r1"));
    store.updateRunStatus("r1", "stopped", {
      stopReason: "interrupted",
      failure: { code: "Interrupted", message: "foreign reconcile" },
    });
    store.updateRunStatus("r1", "completed", { result: { done: true } });
    const run = store.getRun("r1");
    expect(run?.status).toBe("completed");
    expect(run?.failure).toBeUndefined();
    expect(run?.stopReason).toBeUndefined();
    expect(run?.result).toEqual({ done: true });
  });

  it("clears an errored failure when a later settlement completes the run", () => {
    const store = factory();
    store.createRun(baseRun("r1"));
    store.updateRunStatus("r1", "errored", { failure: { code: "DriverError", message: "boom" } });
    store.updateRunStatus("r1", "completed", { result: { done: true } });
    const run = store.getRun("r1");
    expect(run?.status).toBe("completed");
    expect(run?.failure).toBeUndefined();
    expect(run?.result).toEqual({ done: true });
  });

  it("keeps an already-settled artifact when a later write omits it", () => {
    const store = factory();
    store.createRun(baseRun("r1"));
    store.updateRunStatus("r1", "completed", { result: { kept: true } });
    store.updateRunStatus("r1", "completed");
    expect(store.getRun("r1")!.result).toEqual({ kept: true });
  });

  // A predecessor stopped by amend: `superseded` and the successor id are persisted in one stroke and read back in one envelope
  // (docs/execution-engine.md "Amend-resume"). Missing the value in the sniff whitelist, the whole envelope fails to decode and the row degrades to user.
  it("round-trips stopped(superseded) together with supersededBy", () => {
    const store = factory();
    store.createRun(baseRun("r1"));
    store.updateRunStatus("r1", "stopped", { stopReason: "superseded", supersededBy: "r2" });
    const run = store.getRun("r1");
    expect(run?.status).toBe("stopped");
    expect(run?.stopReason).toBe("superseded");
    expect(run?.supersededBy).toBe("r2");
    expect(run?.failure).toBeUndefined();
    // Other reasons carry no successor pointer.
    store.createRun(baseRun("r3"));
    store.updateRunStatus("r3", "stopped", { stopReason: "model" });
    expect(store.getRun("r3")?.supersededBy).toBeUndefined();
  });

  // resume semantics: when a run is flipped back to non-terminal, the settlement residue of its previous life must be cleared with it.
  // The engine resume branch writes `updateRunStatus(runId, "running")` (no settlement bag), and
  // the "absent key = do not touch" terminal semantics would leave a run orphan-swept into failed+Interrupted
  // with stale failure_json coexisting with running after recovery - the journal snapshot read side would report
  // "running" and "failed" at once. So the semantics of a non-terminal write is **clearing**, not preserving.
  it("clears failure and stopReason when flipping a stopped run back to a non-terminal status", () => {
    const store = factory();
    store.createRun(baseRun("r1"));
    store.updateRunStatus("r1", "stopped", {
      stopReason: "interrupted",
      failure: { code: "Interrupted", message: "killed" },
    });
    store.updateRunStatus("r1", "running");
    const run = store.getRun("r1");
    expect(run?.status).toBe("running");
    expect(run?.failure).toBeUndefined();
    expect(run?.stopReason).toBeUndefined();
    expect(run?.supersededBy).toBeUndefined();
  });

  it("clears result when flipping a completed run back to a non-terminal status", () => {
    // A completed run is not in the resumable set, but the port semantics are defined by state category, not by caller preference:
    // non-terminal = no settlement. Letting semantics carry exceptions would only leak gate knowledge into the storage layer.
    const store = factory();
    store.createRun(baseRun("r1"));
    store.updateRunStatus("r1", "completed", { result: { stale: true } });
    store.updateRunStatus("r1", "pending");
    const run = store.getRun("r1");
    expect(run?.status).toBe("pending");
    expect(run?.result).toBeUndefined();
  });

  it("ignores a settlement bag on a non-terminal write (cleared, not stored)", () => {
    // A non-terminal run carrying a settlement bag is a contradictory caller request: a "running" run has no settlement. The semantics is set to clearing-first,
    // lest the two implementations invent different readings of the contradiction.
    const store = factory();
    store.createRun(baseRun("r1"));
    store.updateRunStatus("r1", "running", { failure: { code: "DriverError", message: "x" } });
    expect(store.getRun("r1")?.failure).toBeUndefined();
  });

  // createRun must also honor this field: the in-memory implementation clones the whole record, and if SQLite skips this column, the same record
  // stored into the two implementations and read back would diverge. The engine only creates runs as running, but the port semantics should not have this hole.
  it("creates and reads back a run carrying an artifact", () => {
    const store = factory();
    store.createRun({ ...baseRun("r1"), status: "completed", result: { seeded: true } });
    expect(store.getRun("r1")!.result).toEqual({ seeded: true });
  });

  // name is the run display label (`input.name` -> createRun -> dwf_run.name), the same
  // metadata path as scriptText/cwd. Both implementations have createRun/getRun, so it belongs to the contract: if SQLite skipped this column, the same
  // record stored into the two implementations and read back would diverge (the verbatim same argument as the result column back then).
  it("round-trips a run name and keeps it absent when unnamed", () => {
    const store = factory();
    store.createRun({ ...baseRun("named"), name: "nightly triage" });
    store.createRun(baseRun("unnamed"));

    expect(store.getRun("named")?.name).toBe("nightly triage");
    const unnamed = store.getRun("unnamed");
    expect(unnamed?.name).toBeUndefined();
    // An absent optional field must come back absent, not turned into name: null / name: undefined.
    expect(unnamed !== undefined && "name" in unnamed).toBe(false);
  });

  // The arguments (`dwf_run.args_json`, migration 0026) walk the same createRun
  // metadata path as scriptText / name, and belong to the contract on harder grounds: resume **replays** the stored arguments, so if SQLite skipped this column,
  // a recovered run would silently run with `{}` - "A was approved, B was resumed".
  it("round-trips the run args and keeps them absent when the run had none", () => {
    const store = factory();
    store.createRun({
      ...baseRun("with-args"),
      args: { target: "packages/core", depth: 3, nested: { deep: true } },
    });
    store.createRun(baseRun("no-args"));

    expect(store.getRun("with-args")?.args).toEqual({
      target: "packages/core",
      depth: 3,
      nested: { deep: true },
    });
    const bare = store.getRun("no-args");
    // An absent optional field comes back absent (the path pre-0026 historical rows walked exactly): at the record level "no
    // arguments" and "arguments are an empty bag" stay distinguishable, and only the sandbox side uniformly reads absence as `{}`.
    expect(bare?.args).toBeUndefined();
    expect(bare !== undefined && "args" in bare).toBe(false);
  });

  it("keeps the run args across a status settlement", () => {
    const store = factory();
    store.createRun({ ...baseRun("r-args"), args: { keep: "me" } });
    store.updateRunStatus("r-args", "completed", { result: "done" });
    // resume can read it back because the settle UPDATE does not touch this column.
    expect(store.getRun("r-args")?.args).toEqual({ keep: "me" });
  });

  // Settle changes only state and artifact: name is not on the write surface of updateRunStatus (if that UPDATE on the SQLite side listed
  // the name column, a run would lose its name the moment it settled).
  it("keeps the run name across a status settlement", () => {
    const store = factory();
    store.createRun({ ...baseRun("r1"), name: "keeps its name" });
    store.updateRunStatus("r1", "completed", { result: "done" });
    expect(store.getRun("r1")?.name).toBe("keeps its name");
  });

  // toolCallId is the CreateWorkflow tool call id that initiated the run - the persistent anchor for tool-card join and resume
  // across restarts (docs/execution-engine.md). It walks the same
  // createRun metadata path as scriptText/cwd and belongs to the contract: if SQLite skipped this column, the post-restart discovery query could not get the association key back.
  it("round-trips the originating toolCallId and keeps it absent when not given", () => {
    const store = factory();
    store.createRun({ ...baseRun("anchored"), toolCallId: "call-42" });
    store.createRun(baseRun("bare"));

    expect(store.getRun("anchored")?.toolCallId).toBe("call-42");
    const bare = store.getRun("bare");
    expect(bare?.toolCallId).toBeUndefined();
    // An absent optional field must come back absent, not turned into toolCallId: null / undefined.
    expect(bare !== undefined && "toolCallId" in bare).toBe(false);
  });

  // Settle changes only state and artifact: toolCallId is not on the write surface of updateRunStatus.
  it("keeps the toolCallId across a status settlement and across a resume flip", () => {
    const store = factory();
    store.createRun({ ...baseRun("r1"), toolCallId: "call-7" });
    store.updateRunStatus("r1", "stopped", { stopReason: "user" });
    expect(store.getRun("r1")?.toolCallId).toBe("call-7");
    // resume flipping a run back to running clears the settlement; the anchor must be kept as-is.
    store.updateRunStatus("r1", "running");
    expect(store.getRun("r1")?.toolCallId).toBe("call-7");
  });

  // resumedFrom is the amend-resume lineage pointer (which predecessor run this run was revised from,
  // docs/execution-engine.md). It walks the same createRun metadata path as toolCallId / args,
  // and belongs to the contract because it is a **survival dependency**: a plain resume after a revision run crashed rebuilds the
  // ImportedCache by reading this pointer back; if SQLite skipped this column, a recovered run would degrade every unconsumed cache into a live re-run.
  it("round-trips the resumedFrom lineage pointer and keeps it absent for a fresh run", () => {
    const store = factory();
    store.createRun({ ...baseRun("amended"), resumedFrom: "run-predecessor" });
    store.createRun(baseRun("fresh"));

    expect(store.getRun("amended")?.resumedFrom).toBe("run-predecessor");
    const fresh = store.getRun("fresh");
    expect(fresh?.resumedFrom).toBeUndefined();
    // An absent optional field must come back absent (NULL decodes into an absent key, not null / undefined) -
    // most runs are not revisions, and this is the normal path.
    expect(fresh !== undefined && "resumedFrom" in fresh).toBe(false);
  });

  // Neither settle nor the resume flip is on the write surface of lineage: a chained revision must trace back along this pointer to ancestors of any depth,
  // and any link losing the pointer at settle breaks the chain right there.
  it("keeps resumedFrom across a status settlement and across a resume flip", () => {
    const store = factory();
    store.createRun({ ...baseRun("r1"), resumedFrom: "run-a" });
    store.updateRunStatus("r1", "stopped", { stopReason: "user" });
    expect(store.getRun("r1")?.resumedFrom).toBe("run-a");
    store.updateRunStatus("r1", "running");
    expect(store.getRun("r1")?.resumedFrom).toBe("run-a");
  });

  it("isolates a stored artifact from later mutation of the caller's object", () => {
    const store = factory();
    store.createRun(baseRun("r1"));
    const artifact = { nested: { value: 1 } };
    store.updateRunStatus("r1", "completed", { result: artifact });
    artifact.nested.value = 999;
    // r1 was createRun-ed two lines ago, so getRun must hit; a non-null assertion replaces ?., otherwise the chained
    // .nested.value access after it is unsafe optional chaining in lint eyes (throwing straight when ?. short-circuits to undefined).
    expect((store.getRun("r1")!.result as { nested: { value: number } }).nested.value).toBe(1);
  });

  it("settles an artifact and a failure independently on separate runs", () => {
    const store = factory();
    store.createRun(baseRun("ok"));
    store.createRun(baseRun("bad"));
    store.updateRunStatus("ok", "completed", { result: "done" });
    store.updateRunStatus("bad", "errored", {
      failure: { code: "DriverError", message: "stop" },
    });
    expect(store.getRun("ok")?.result).toBe("done");
    expect(store.getRun("ok")?.failure).toBeUndefined();
    expect(store.getRun("bad")?.result).toBeUndefined();
    expect(store.getRun("bad")?.failure?.code).toBe("DriverError");
  });

  it("throws when updating an unknown run", () => {
    const store = factory();
    expect(() => store.updateRunStatus("nope", "completed")).toThrow();
  });

  it("persists accumulated usage without disturbing status or failure", () => {
    // Usage is an independent write path outside run settlement: every askStats accumulation must persist,
    // otherwise resume restarts from zero usage (the latent bug of phase 1.5).
    const store = factory();
    store.createRun(baseRun("r1"));
    store.updateRunUsage("r1", 4200);
    expect(store.getRun("r1")).toMatchObject({ spentTokens: 4200, status: "running" });
    expect(store.getRun("r1")?.failure).toBeUndefined();

    // Writing usage onto a settled (failure included) run must not rewrite state or failure reason.
    store.updateRunStatus("r1", "errored", {
      failure: { code: "DriverError", message: "over" },
    });
    store.updateRunUsage("r1", 5100);
    const run = store.getRun("r1");
    expect(run?.spentTokens).toBe(5100);
    expect(run?.status).toBe("errored");
    expect(run?.failure).toEqual({ code: "DriverError", message: "over" });
  });

  it("throws when updating the usage of an unknown run", () => {
    const store = factory();
    expect(() => store.updateRunUsage("nope", 1)).toThrow();
  });

  // The **second writer** of `caps_max_concurrency` (docs/dynamic-workflow/concurrency.md
  // "Two bounds on a run"): a revision changing only `max_concurrency` acts in place on the live run,
  // and resume reuses the caps on the row - unpersisted, a recovery would come back with the old bound. A narrow write of the same family as usage:
  // touching only this column, state / usage / settlement bag all untouched.
  it("retunes the concurrency cap without disturbing status, usage or failure", () => {
    const store = factory();
    store.createRun(baseRun("r1"));
    store.updateRunUsage("r1", 4200);
    store.updateRunCaps("r1", { maxConcurrency: 2 });
    expect(store.getRun("r1")).toMatchObject({
      caps: { maxConcurrency: 2 },
      spentTokens: 4200,
      status: "running",
    });

    // Writing the bound onto a settled (failure included) run must not rewrite state or failure reason.
    store.updateRunStatus("r1", "errored", {
      failure: { code: "DriverError", message: "over" },
    });
    store.updateRunCaps("r1", { maxConcurrency: 7 });
    const run = store.getRun("r1");
    expect(run?.caps).toEqual({ maxConcurrency: 7 });
    expect(run?.status).toBe("errored");
    expect(run?.failure).toEqual({ code: "DriverError", message: "over" });
  });

  it("throws when retuning the caps of an unknown run", () => {
    const store = factory();
    expect(() => store.updateRunCaps("nope", { maxConcurrency: 1 })).toThrow();
  });
}
