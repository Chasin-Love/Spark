# Memory E2E

This E2E runs from the real `createSparkApp` entry, using an isolated temporary workspace/storage and a local
scripted provider. It verifies that the Memory main chain is composed correctly, without depending on an online model:

- The Main Memory prompt is identical verbatim to the frozen fixture, and persists through the tool continuation;
- The scripted provider recognizes both the `default-index` and `semantic-recall` contracts, and reads the current one from the build artifact
  active branch；
- In the current `default-index` build, a non-empty `MEMORY.md` enters every
  Main request as the exact request user-context source, and by the aggregated field semantics makes this section render `# agentsMd` only once; no Selector request is sent,
  and no `relevant_memory` is injected;
- If the only production constant is switched to `semantic-recall`, the same runner verifies there is no pointer/index, and that after the full tool
  continuation `relevant_memory` is consumed once;
- Facts already in the project root are not automatically modified by the dormant Recall;
- After a successful Main turn: the background Extraction, the `MEMORY.md` pointer update, the explicit drain and the file landing on disk;
- Closing the session while the Extraction provider request is in flight aborts immediately; close does not wait for its natural return, and a late
  tool-use neither writes files nor triggers the next turn;
- After the Extraction completes, a new session consumes the new pointer from the request user-context source of the default branch, and still
  sends no Selector request;
- The custom agent persistent Memory prompt, tool projection, independent root and writes;
- When Memory is disabled there is no Memory prompt, selector, Extraction or root creation; the
  `# Memory, notes and feedback` section of the default prompt is sent as usual, and does not count as Memory injection.
- A headless Runtime with `memory.extractionEnabled=false` still keeps the Main Memory prompt and the current retrieval
  branch, but after an explicit drain there is no Extraction request, and the existing `MEMORY.md` and fact files stay unchanged; this assertion is judged by
  the Main/Extraction category, and does not take a Selector that is allowed to start or cancel asynchronously during a semantic direct-answer as evidence for the
  Extraction gate.

Run:

`--memory-bench` additionally starts a real child process from the CLI `run` entry, injecting an isolated config and a scripted provider, to verify that
the process stays alive while Extraction is blocked and exits only after the write, as well as the default headless, Memory off and SIGTERM cancellation.
This fixture uses a non-streaming provider; the final output order of CLI text/JSON/stream-json is described by `memory-bench.test.ts`,
which covers it. Run `pnpm --dir apps/spark-cli/e2e/memory run e2e:bench` standalone, and the artifact path is printed to the console,
containing each scenario's provider capture, lifecycle order, stdout/stderr, the final Memory files and results.

```bash
pnpm --dir apps/spark-cli run test:e2e:memory
```

Reuse the already built artifacts:

```bash
pnpm --dir apps/spark-cli/e2e/memory run e2e -- --artifacts /tmp/forge-memory-e2e
```

Output:

```text
provider-capture.json
trajectory.jsonl
trajectory-summary.json
memory-files.json
result.json
```

`trajectory.jsonl` saves the real provider requests classified by `main | selector | extraction | custom_agent`;
the evidence check rejects, according to the active branch in the build artifact, any mixed combination of pointer/index with Selector/Recall.
The frozen fixture is additionally verified directly against the request body contract by `memory-provider-body.test.ts`; the Desktop WDIO extracts the same `# Memory` section and the
`MEMORY.md` user-context source from a real capture and reuses this contract.
Dream currently has no product trigger entry, so no test entry is added here; the gate, lock, tool loop and
`memory_update` are covered by the core runtime integration tests, and the final Anthropic Messages request body is covered by
`memory-provider-body.test.ts`.
