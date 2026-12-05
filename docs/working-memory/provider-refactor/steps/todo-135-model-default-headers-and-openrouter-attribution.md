# Todo135: Restore Model Request Default Headers and OpenRouter Attribution

Status: **2026-09-12 implementation, item-by-item re-review and local verification complete; no real desktop/phone/SSH joint on-device acceptance run, no requests sent to external model services.**

### Implementation Contract (2026-09-12)

- Bootstrap reuses `buildCliZCodeSourceHeaders` to construct the execution environment's `defaultHeaders`, passed through the existing Execution Config → Model Adapter → Model Execution; it does not read the Provider Registry to infer the runtime environment.
- Model Execution, when binding a Model, merges the existing OpenRouter default attribution per this Provider Base URL, then merges user Headers; the default config, Provider config and bound Model are not modified in place by later merges.
- Header merging reuses the same case-insensitive override function; request-time auth keeps overriding the Headers it owns last, without changing request safety check, tracing and runtime refresh responsibilities.
- Currently Desktop locally injects the client version via `SPARK_APP_VERSION`; the remote launch command passes the same variable; the protocol entry explicitly passes `sourceTitle: electron`.
- No state sync, cache, IO, protocol or persistence changes introduced; desktop continuous / mobile replayable remain owned by the original chains. Title, Wiki, subagent and connection test consume through the common model factory, no business-side header patching added.

## Goal and Root Cause

Restore two behaviors dropped during the Provider refactor: the general default headers of actual model requests, and the OpenRouter-specific attribution headers. Title generation is the reported entry, but the fix cannot only patch title generation.

Comparison baseline: `e7921fb5d484d9c9d22d2e638064163fd13143a6` of `origin/main`; investigation code: `d9b071cdae`.

- The old `createDefaultProviderHeaders()` merged source info and site attribution when constructing the Provider, then allowed user Headers to override.
- The current `model-execution.ts` `toAiSdkProviderConfig()` only copies `config.api.headers`; common model requests lack default source info.
- The source constructor still exists, and business `NodeApiClient`, safety-check switch queries and routing config queries also have injection, but actual model SDK requests do not pass through these business exits, so they cannot be treated as an equivalent substitute.
- `withOpenRouterAttributionHeaders()` still exists, but the current CLI source constructor passes `undefined`, never matching OpenRouter.
- Account auth, custom Headers, request safety check and request tracing already have independent implementations and were not lost wholesale. The `X-Client-Version` on safety-check success cannot substitute the client version declaration of all model requests.

## Fix Requirements

### 1. General Default Headers

Reuse the existing source construction capability, wiring into the common model request boundary through execution environment assembly; do not restore the old Registry, and do not patch headers separately in title, Wiki, Subagent or other businesses.

| Category | Restored default content |
| --- | --- |
| Client version | `User-Agent: ZCode/<version>`, `X-ZCode-App-Version` for the effective version |
| Product source | `HTTP-Referer`, `X-Title: Z Code@electron/cli`, `X-ZCode-Agent: glm` |
| Environment | `X-Release-Channel`, `X-Client-Language`, `X-Client-Timezone` |
| Platform | `X-Platform`, `X-Os-Category`, `X-Os-Version` |

- Keep the assembly relationships of explicit client version, source and environment; do not mistake the SDK version or a remote Worker's own version for the desktop client version; review the existing source passing of local, remote Worker and standalone CLI.
- Keep the original value normalization and missing-value semantics, not writing illegal newlines etc. into Headers; when a valid version is provided it must actually be sent, not silently becoming `unknown`.
- Do not write runtime environment Headers into Built-in/Personal config, no new data migration.

### 2. OpenRouter Attribution

- Reuse the existing URL matching and attribution tooling, passing the actually configured Provider Base URL; do not guess by display name or Provider ID.
- On match, add `X-OpenRouter-Title: ZCode` and `X-OpenRouter-Categories: programming-app` by default; non-OpenRouter gets nothing.
- Keep the existing HTTPS, domain and subdomain boundaries; do not extend to similarly named sites.

### 3. Keep the Existing Composition Boundary

```text
Runtime environment → general default headers + site default attribution
                              ↓
                      Provider user Header override
                              ↓
                 existing request auth / tracing / safety check handling
                              ↓
                       SDK final network request
```

- Default source and site Headers allow explicit user override; merging must follow HTTP header-name case-insensitive semantics, producing no duplicate concatenation.
- Do not change the authoritative relationship, execution order and degradation rules of existing auth, request safety check and request attribution; do not build a parallel mechanism.
- The `X-Device-Mid` supported by the shared constructor is outside this restore's scope; do not casually send it to third-party model services because of the reuse.
- Do not change account status sync, model selection, UI, request body or desktop continuous/phone replayable semantics; phones still reuse the shared-host execution chain.

## Implementation and Acceptance Checklist

- [x] First add final network request tests reproducing the drop, then implement; do not only assert helper return values or the safety check config object.
- [x] Cover `generateText` / streaming requests and the three API formats at the common model exit; cover standard API Key, account path and safety-check off/degraded, confirming the default version declaration does not depend on safety-check success.
- [x] Take title generation as the key regression; review whether main session, explicit/inherited Subagent, Wiki, connection test and other entries all go through the fixed exit; bypasses, if any, must be wired in or explicitly recorded, not copied per business.
- [x] Cover OpenRouter hit/miss, custom Header case override, missing/illegal environment values; confirm existing auth, tracing Headers and request content do not regress.
- [x] Compare the source assembly of desktop local, remote Worker and standalone CLI, verifying client version and source correctness; items untested in real environments marked truthfully.
- [x] Merge-run related unit tests, typecheck, lint and architecture checks; capture real SDK requests with injected transport/local service, not substituting constructor tests for wire assertions. No need to run large-scale desktop regression for each small change.
- [x] After completion, review item by item against the two goals above, confirming nothing missed, no duplicate implementation, no extra identity field spread, then commit the implementation and evidence.

## Implementation Results and Post-Completion Re-review

- Baseline: `27eba110b4`; pre-execution freshness and architecture checks passed; re-fetched `origin/main` still `e7921fb5d4`.
- General headers: the existing source constructor enters common Model Execution via `defaultHeaders`. No new source constructor built, and no Headers written into Registry / Built-in / Personal.
- OpenRouter: deleted Bootstrap's ineffective attribution call passing `undefined`; when binding the model, reuse the original matcher per the actual Base URL. Tests include the official domain, subdomains, fake suffixes and non-HTTPS.
- Merge: extracted the original request auth's case-insensitive override algorithm, shared by default values, user values and request auth; the latter's priority unchanged. Construction and requests use copies; an old Model does not change with new Provider config, and request auth is not crossed.
- Call chain re-review: production `new AiSdkModelAdapter` exists only in Bootstrap `model-factory.ts`, assembled by `create-app.ts`; the main session and child Runtimes reuse this factory. The title sidecar uses `createRuntimeModel`; Wiki and connection test go through session facade → workspace runtime → the same factory. No production bypass needing separate business-side header patching found; an explicitly injected substitute ModelAdapter remains the caller's responsibility.
- Title special: real `AgentRuntime.maybeStartSessionTitleGenerationFromExternalInput` → sidecar → Model → actual SDK → injected fetch capture, asserting the original title Prompt, title writeback, version, other type, Session/Trace Headers; not just replicating a snippet of title Prompt.
- Version attribution: desktop `desktopRuntimeEnv.ts` injects the version, SSH `remote/connect.ts` passes the version, the protocol entry is explicitly electron, standalone CLI uses the original source detection. Tests confirm the client environment version wins over the Worker version; OS info still describes the actual execution machine, consistent with main.
- Architecture: infrastructure config passed along the original Bootstrap → Adapter boundary. The module is legacy/unmanaged `zcode-cli`, with no new modules, state owners, caches, notifications or protocol; continuous/replayable event order and recovery semantics unaffected.
- Untouched: real accounts, user config, database, model selection, request body, safety check and degradation strategy. No extra `X-Device-Mid` injected.

### Verification Evidence

| Scope | Result | Local log |
| --- | --- | --- |
| Bootstrap wire, source assembly, Registry, runtime headers | 6 files 39 passed; including 20 new final-request tests | `/tmp/todo135-bootstrap-tests.log` |
| Adapter Header, auth and binding, model requests | 5 files 55 passed; including 2 new merge/binding tests | `/tmp/todo135-adapters-tests.log` |
| Existing manual Coding Plan safety check and endpoint routing | 2 files 47 passed | `/tmp/todo135-signing-tests.log` |
| Desktop environment, remote launch command, OpenRouter matching | 3 files 43 passed, 4 macOS-only cases skipped on Linux | `/tmp/todo135-source-tests.log` |
| Root types, Bootstrap types, Adapter build | Passed | `/tmp/todo135-typecheck.log`, `/tmp/todo135-bootstrap-typecheck.log`, `/tmp/todo135-adapters-build.log` |
| New/modified tests standalone strict typecheck | Passed, using NodeNext / ES2023 / strict | `/tmp/todo135-test-types.log`, `/tmp/todo135-adapter-test-types.log` |
| Root lint, CLI changed-files lint, architecture | Root 0 errors / 42 pre-existing warnings; CLI 7 files 0 warnings/errors; architecture 0 violations | `/tmp/todo135-lint.log`, `/tmp/todo135-cli-lint.log`, `/tmp/todo135-architecture.log` |

Root lint excludes CLI by default, so CLI changed files were actually checked with a temporary config keeping the same max-lines and test exception rules; the repo lint config was not changed. Bootstrap tests use the Adapter's package exports, building the Adapter first to avoid validating old dist as current code.

The wire tests written first confirmed the missing Spark version and OpenRouter headers on the old implementation; then the account auth fixture and stream responses were completed before finishing regression. Safety-check tests use different fake Keys to isolate the process-level switch cache, not resetting production caches or touching real services. The first binding test directly modifying the Registry frozen config was correctly rejected, and was adjusted to create a new config before binding, not loosening freeze protection.

On-device limits: this run did not run real Electron, phone shared-host, SSH workspace model requests or Windows/macOS whole-machine verification. The environment passing cases and SDK requests over injected network transport prove the code chain, not replacing that on-device evidence.

This item does not authorize releasing online config, modifying real user data or auto-pushing; the implementation and records are committed on the current work branch.
