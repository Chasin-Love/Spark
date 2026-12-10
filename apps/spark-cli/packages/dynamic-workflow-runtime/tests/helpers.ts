/**
 * Shared assembly for the integration tests: script text -> real schema synthesis + real validate + real lowering -> sandbox child process
 * -> engine core -> AutoDriver. The whole phase-1 pipeline (one real model short) runs through here.
 */

import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  InMemoryJournalStore,
  buildAskSpecs,
  collectSites,
  createWorkflowProgram,
  synthesizeAskSchemas,
  validate,
  type AskSpec,
  type Caps,
  type JsonSchema,
  type RunSettlement,
  type ValidateFn,
} from "@spark/dynamic-workflow";
import { runWorkflowScript } from "../src/index.js";
import { AutoDriver, type AutoDriverConfig } from "./auto-driver.js";

/** Adapt the real validator to the engine’s ValidateFn contract (schema: JsonSchema -> unknown parameter widening).*/
const validateFn: ValidateFn = (schema, value) => validate(schema as JsonSchema, value);

/**
 * Synthesize ask specs from script text: go through the package’s canonical constructor {@link buildAskSpecs} (walks the site table,
 * untyped sites explicitly recorded as `{typed:false}` - the engine hard-fails a missing site as a wiring error).
 *
 * Also demonstrates "compile once": one ts.Program feeds both the site table and the schema synthesis.
 */
export function askSpecsFor(scriptText: string): Map<string, AskSpec> {
  const workflow = createWorkflowProgram(scriptText);
  const table = collectSites(workflow);
  const { schemas } = synthesizeAskSchemas(workflow, table);
  return buildAskSpecs(table, schemas);
}

interface RunScriptResult {
  settlement: RunSettlement;
  journal: InMemoryJournalStore;
  driver: AutoDriver;
}

interface RunScriptOptions extends AutoDriverConfig {
  caps?: Caps;
  timeoutMs?: number;
  journal?: InMemoryJournalStore;
  runId?: string;
  /** External cancellation signal (the resume tests use it to interrupt the first pass mid-execution, producing a running record).*/
  signal?: AbortSignal;
}

const DEFAULT_CAPS: Caps = { maxConcurrency: 16 };

/**
 * Each test file gets its own run cwd. The harness writes the entry file to `<cwd>/.spark/workflow-runs/<runId>.mjs`
 * and **keeps** it; the tests almost all use the runId "run", so sharing process.cwd() would let parallel test files overwrite the same
 * entry file (one child process running another file’s script) and leave archives in the package directory. vitest isolates modules per file,
 * so this constant is per-file; cases within a file run serially, and same-name overwrite is harmless.
 */
export const TEST_CWD: string = mkdtempSync(join(tmpdir(), "dwf-test-cwd-"));

/** Run a script through the real pipeline; AutoDriver plays the model automatically from the asks/worldReads in opts.*/
export async function runScript(scriptText: string, opts: RunScriptOptions = {}): Promise<RunScriptResult> {
  const journal = opts.journal ?? new InMemoryJournalStore();
  const driver = new AutoDriver(journal, {
    asks: opts.asks,
    worldReads: opts.worldReads,
    artifacts: opts.artifacts,
    onStartAsk: opts.onStartAsk,
  });
  const settlement = await runWorkflowScript({
    scriptText,
    cwd: TEST_CWD,
    runId: opts.runId ?? "run",
    caps: opts.caps ?? DEFAULT_CAPS,
    askSpecs: askSpecsFor(scriptText),
    validate: validateFn,
    makeDriver: (sink) => {
      driver.attach(sink);
      return driver;
    },
    timeoutMs: opts.timeoutMs ?? 20000,
    ...(opts.signal === undefined ? {} : { signal: opts.signal }),
  });
  return { settlement, journal, driver };
}
