/**
 * The JournalStorePort contract suite: written once, run many times. Phase one runs it against the in-memory implementation, phase two reuses it against SQLite.
 * The implementation under test is injected via a factory `() => JournalStorePort`, covering the write-read semantics and isolation of run/actor/node/event.
 *
 * Why it lives in src/ (rather than tests/): the SQLite implementation lives in @spark/adapters and needs to import
 * this same suite via the `@spark/dynamic-workflow/testing` subpath. vitest stays a devDependency -
 * this file executes only in the consumer test process, never entering any runtime path.
 *
 * Cases live by topic in sibling modules (journal-contract-runs / -script / -nodes / -artifacts / -events / -isolation / -reads.ts,
 * shared fixtures in journal-contract-helpers.ts; split reason: the oxlint max-lines limit of 400 lines). This file keeps only
 * the entry: within one describe, the case groups are registered in the pre-split order, the suite grouping and order verbatim unchanged.
 */

import { describe } from "vitest";
import type { JournalStorePort } from "../engine/index.js";
import { registerRunCases } from "./journal-contract-runs.js";
import { registerScriptCases } from "./journal-contract-script.js";
import { registerNodeCases } from "./journal-contract-nodes.js";
import { registerArtifactCases } from "./journal-contract-artifacts.js";
import { registerEventCases } from "./journal-contract-events.js";
import { registerIsolationCases } from "./journal-contract-isolation.js";
import { registerReadCases } from "./journal-contract-reads.js";

export function runJournalStoreContract(factory: () => JournalStorePort): void {
  describe("JournalStorePort contract", () => {
    registerRunCases(factory);
    registerScriptCases(factory);
    registerNodeCases(factory);
    registerArtifactCases(factory);
    registerEventCases(factory);
    registerIsolationCases(factory);
    registerReadCases(factory);
  });
}
