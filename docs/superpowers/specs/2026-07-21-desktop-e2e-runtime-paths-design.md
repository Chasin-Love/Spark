# Desktop E2E Runtime Paths Design

## Background

Some Desktop conversation E2E specs, provider replay fixtures and case manifests write runtime files under `/tmp`. On macOS, Node.js and POSIX Bash resolve it to the same directory; on Windows, Node.js resolves `/tmp` to the current drive root, while Git Bash maps `/tmp` to the Windows user temp directory. A cross-process barrier can therefore fork into "the spec created the release file, but child Bash never sees it".

BG25's product timing is fine. The failure happens before the child Bash tool result, so the child never receives the later coordinator question and the parent never consumes the model-only reply. The fix target is unifying the E2E file coordinate system, not changing the coordinator, runtime command queue or background notification semantics.

## Path contract

`.e2e-home` stays the isolated HOME of the whole test process; case temp files uniformly go under `.zcode-e2e/<case>` inside the Agent's real execution workspace `ZCodeProject`. Runtime logs have confirmed the child's `workingDirectory` points here, not at the conversation backing workspace:

```text
.e2e-home/
└── SparkProject/                    Agent workspace cwd
    └── .zcode-e2e/
        ├── shared/
        └── <case>/                  case-owned runtime files
```

The same file is exposed in two representations per consumer:

```text
Node/spec/tool input: <native-or-portable absolute workspace>/.zcode-e2e/<case>/file
Bash command:         .zcode-e2e/<case>/file
```

- Node file APIs use the native absolute path.
- Provider tool inputs like Read/Write/Edit/Glob/Grep use forward-slash normalized absolute paths; the Windows file API accepts `C:/...`, so fixtures never deal with JSON backslash escaping.
- Bash starts from the workspace cwd, using platform-agnostic POSIX relative paths, avoiding Windows drive, Git Bash mount and space-containing TEMP directory conversions.
- Each case cleans up its own directory; shared read-only inputs go in `.zcode-e2e/shared`.

## Replay fixture variables

The replay server takes static `fixtureVariables`, recursively replacing all strings after the fixture loads and before request matching. Path fixtures use `{{e2eRuntimeRoot}}`, whose value WDIO computes from the current `E2E_HOME_DIR`.

Replacement must cover matchers, prompts, tool inputs, raw SSE bodies, chunks and events. The existing per-request extracted `{{latestAgentId}}` stays a dynamic response variable, never mixed with static path variables.

The replay/capture server and the WDIO worker share artifacts across processes. A writer must first write a complete temp JSON, then replace the target file by rename, so a reader never catches half-written JSON between truncate and completion.

```text
fixture JSON
  -> parse
  -> apply static fixtureVariables
  -> request matcher
  -> apply request-derived latestAgentId
  -> replay response
```

## Migration scope

Clear bare `/tmp` from the `packages/desktop/test/e2e` run directories:

- formal and manual-review/pending conversation specs;
- case-local and legacy DeepSeek replay fixtures;
- case manifests；
- the bots harness and E2E test data like unregistered-tool snapshots.

The migration never changes case IDs, setup/action/assert, provider request classification or timing policy. Plain unit tests creating real temp directories with `tmpdir()`, and parser samples that never touch the E2E runtime filesystem, are outside this contract.

## Anti-regression and verification

- Replay server unit tests first prove static variables can join matchers and reach tool input/raw response.
- A path contract unit test scans `packages/desktop/test/e2e`, forbidding bare `/tmp` from being recommitted.
- The fixture checker validates the affected cases' manifest/provider contracts.
- Targeted replays cover BG25, BG21, permission, tool-cross-product and other real file consumers.
- Before finishing, run `pnpm --filter @spark/desktop typecheck:e2e`, `pnpm typecheck` and `pnpm lint`.

## Non-goals

- Never change desktop continuous, web remote replayable, snapshot, owner/lease or workspace identity semantics.
- No new Agent runtime, protocol fields or main/relay state.
- No promise to run POSIX Bash fixtures under CMD; Windows Desktop E2E keeps using the existing Git Bash resolver.
