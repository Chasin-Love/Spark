# M1 implementation log

> Status: phase audit and gap fixes complete
>
> Start date: 2026-08-11
>
> Implementation target: [`01-model-and-request.md`](./01-model-and-request.md)
>
> Target design: [`../design/model/model.md`](../design/model/model.md)
>
> Later ruling: Guide / “立即” (Send now) has been decided to take effect inside the current Loop, see [`../design/interaction/interaction.md`](../design/interaction/interaction.md). The body keeps the undecided state at the time of implementation.

This document mainly records the decisions made autonomously during implementation that went beyond the original plan but were needed to keep moving. The start baseline, verification results and progress checklist are kept as the implementation evidence of M1 at that time; the implementation logs of later phases no longer record normal commits and routine command output item by item.

The implementation log does not modify the existing design; when a conflict is found, the phase design prevails, and the conflict is handed to the phase review or a later Design discussion.

## Continued implementation after the completion audit

On 2026-08-12, after re-auditing against the phase completion conditions, it was confirmed that the model call entry has converged, but the following semantics are not yet closed:

- Microcompact and Reactive Compact do not fully inherit the Model held by the current Agent Loop.
- A Child Agent that did not explicitly select a model may still re-pick a model from the mutable Session default.
- Context Usage, Compact persistence and some Sidecar Usage may still record the pre-request ModelRef rather than the actual Model.
- `workspace/generateText` still mixes in the model properties of the current Runtime when creating the target Model.
- After the Repo Wiki migration the error boundary needs to be re-confirmed: the publicly shareable error classification must be kept, but source code echoed back by the Provider must not be written into logs or persisted tasks.

These issues are all ruled directly by the existing implementation constraints of `01-model-and-request.md`; this round continues implementing, and adds no phase design.

Whether Guide / “立即” (Send now) replaces the Model inside the current Loop is still an undecided item explicitly kept by the phase document. The current implementation fixes the Loop Model, which already differs from the old per-Step read behavior; this round will not pick the Guide semantics on its own while fixing other lifecycle problems, and only keeps the status quo and continues to record the difference here.

The pre-request Property validation has been implemented per the phase design. Whether a validation failure uses an error, a downgrade or only an observable event is still not ruled uniformly; this round only adds inheritance and attribution, and does not extend this policy.

## Start baseline

Before implementation `38d37ca50a` of `origin/staging` was merged into `provider-refactor`, with merge commit `07e4ba350f`. The merge produced no conflict.

When the implementation completion audit ran, `origin/staging` had moved on to `d8cf5a49a7`. The current branch was merged again, and the workspace changes were restored as they were through Git autostash; the newly added Core token estimate fix has no design conflict with the Model call boundary of M1.

The latest staging deleted some request shape and tool admission helper logic, and simplified several model call tests. The main chain still keeps the following facts:

```text
业务调用方
    -> ModelTextRequest（携带 model / providerOptions / 传输控制）
    -> AiSdkModelAdapter
    -> 每次请求从可变 Registry resolve ModelRef
    -> Provider SDK
```

So the goal of M1 does not need to be adjusted. The implementation needs to avoid reintroducing the old helper abstractions just deleted, and to build the new boundary directly on the final `Model` / `ModelRequest` contract.

## Autonomous decisions during implementation

### 1. The existing Adapter as the execution core of the first Model version

M1 does not rewrite the Provider SDK, stream recovery, Header refresh and error normalization. The first Model version wraps the existing `AiSdkModelAdapter` inside the Adapter package, and business callers touch only the new Model interface. The old `ModelTextRequest` temporarily becomes an Adapter-internal compatibility input, and gradually leaves the business boundary as M1 callers migrate.

### 2. The Model fixes the ordinary Registry resolution result at creation

An ordinary Model resolves the Provider, model, capability and connection info once at creation. After the Agent Loop holds this Model, later Steps no longer re-decide the model identity or the ordinary API Key from the mutable Registry. A config change affects only Models created afterwards.

Existing dynamic Header chains such as Start Plan still allow the Adapter to update the request-level auth material after explicitly executing a Header refresh. This exception must not change the Model's `providerId`, `modelId`, Properties and Options.

### 3. Transport control stays inside the Model implementation

`statusSink`, Trace, stream recovery, idle timeout, the Provider stream boundary and runtime Header refresh do not enter the public `ModelRequest`. The first implementation carries these capabilities through an internal execution context injected when the Model is created. Business callers cannot freely assemble transport parameters per request.

### 4. ModelResult and ModelEvent converge semantics first, then clean up old names

M1.1 takes the currently normalized fields of `ModelTextResult` and `ModelStreamEvent` as the migration basis, defines the final public names and removes inputs business code should not control. Raw Provider SDK types are still isolated by the Adapter. After caller migration completes, the aliases and request types that serve only the old `ModelPort` are deleted.

### 5. Properties are formed from existing capability and connection judgments

`contextWindow`, image, PDF, Tool Call and Structured Output first reuse the existing `ModelCapability` facts; Native Web Search and Mid-conversation System are computed at Model creation by reusing the current judgment logic. Core afterwards reads only the Model Properties, and no longer infers capability from the Provider kind, URL or model name.

### 6. Repo Wiki goes through the unified Model, with no independent Provider client kept

The way Repo Wiki is connected must be chosen according to the actual dependency direction of the current Services and Core. Whether it finally gets the Model capability through the existing workspace protocol or reuses a lower-level Model implementation, at the end of M1 it must use the same `ModelRequest` semantics, and no longer resolve the API Key, Endpoint and protocol request on its own.

The actual implementation keeps the existing process boundary: Services request the CLI through `workspace/generateText`, and the CLI creates the Model internally and executes. The Repo Wiki client that used to handle the API Key, Endpoint, OpenAI/Anthropic requests, the Tool loop and Usage on its own has been deleted. To keep cancellation semantics, the workspace request adds an operation id; the AbortSignal of the Host both ends the local wait and notifies the CLI to abort the matching model task.

### 7. The internal call context uses AsyncLocalStorage

Transport controls such as Trace, status sink, stream recovery and Header refresh did not enter the public `ModelRequest`. Core writes the invocation context at the model call boundary, and the Adapter reads it in the same async chain. Streaming calls additionally wrap `next`, `return` and `throw` of the AsyncIterator, to avoid the context being established only when the iterator is created and lost at actual consumption.

### 8. "Disable reasoning" for auxiliary tasks first becomes a Model construction intent

Title, Git Commit Message and Memory Selector used to rewrite the Anthropic, OpenAI and OpenAI-compatible parameters directly in business code. M1 narrows the callers to the compatibility factory input `reasoningMode: "disabled"`. The official Bootstrap factory hands that intent to the Adapter to convert; the old Provider dialect logic is kept only in the one compatibility Model Factory, for old tests that construct Core directly and for migration calls.

This adds no public Reasoning level, and does not change the user-selectable levels. The full Reasoning config model is still left to a later Provider/Registry phase per the existing dedicated research.

### 9. Properties are formed at Model creation

The old Provider kind, URL and model name judgments for Native Web Search and Mid-conversation System have moved to the Model creation path. The main Agent, Compact, Project Memory and model-type tools read the Model Properties. The non-executing preview of the tool catalog can still use the old connection judgment when there is no Model; that path issues no model request, and will be deleted once the Registry/Descriptor of M2 becomes the official viewing source.

### 10. The old ModelPort is left with only one compatibility entry

Production callers all use `Model.generateText()` or `Model.streamText()`. Direct calls to the old `modelAdapter.generateText/streamText` in Core exist only in the compatibility factory of `runtime-model.ts`, for tests that construct `AgentRuntime` directly without Bootstrap assembly and for old embedded calls. When the second phase replaces the Model source, this one entry can be deleted as a whole.

### 11. Agent Loop, Compact and Child Agent share an immutable Model

The ordinary Agent Loop creates the Model at the start, and later Steps, automatic Compact, Microcompact, Reactive Compact and Child Agents without an explicit model choice all keep using that object. A Child Agent that explicitly selects a model creates its own Model. Changes to the Session default model, Config or Registry while the Loop runs do not rewrite an ordinary Model already referenced; dynamic Header Providers such as Start Plan still update the auth material through the existing pre-request refresh chain, but must not change the Model identity.

### 12. Run history and Usage are attributed to the actual Model

Assistant messages, Compact records, Tool persistence diagnostics, Context Usage, Usage Fact and Trace no longer read the mutable `defaultModelRef` after the request completes. These paths all receive the Model that actually issued the request, or the ModelRef formed from it. An independent task that disables reasoning, such as Title, forms a Model with `reasoningLevel: "disabled"`, so Usage records the real execution options, and not the old reasoning level of the Session.

### 13. The output budget is chosen by the caller and strictly validated by the Model

The review found that the initial implementation projected the minimum budget of Provider fixed thinking as `maxOutputTokens.min`, and provided a public clamp helper for callers to silently adjust the request. This leaked the Provider dialect into the general Model contract, and also made general entries such as `workspace/generateText` change the caller's input.

The corrected public Option declares only the default and the maximum. `maxOutputTokens` means the total generation hard cap shared by reasoning and the final answer; the Model accepts only a positive integer not above the cap. The fixed budgets of Compact, Memory, WebFetch, WebSearch and ReadSessionContext belong to each task's own policy, and the caller explicitly picks the smaller of the task budget and the model cap. `workspace/generateText` no longer silently adjusts the input, and when out of bounds the Model returns an error.

The existing Adapter reasoning mapping and wire request are unchanged. Fixed thinking continues to limit the level budget to `maxOutputTokens - 1` inside the Adapter, and does not expose the associated constraint as a public Option Spec. The native effort/adaptive migration and the `3/4` allocation policy of fixed-budget are left to a later Adapter topic.

### 14. Repo Wiki keeps a safe error boundary

Repo Wiki already uses the Model inside the CLI through `workspace/generateText`. A raw exception returned by the Provider may contain the request body, and Repo Wiki persists the failure reason into the task, so the Services boundary keeps only the HTTP status that is safe to expose, and normalizes the rest of the error body into a generic failure message. Abort and the Deadline error of Repo Wiki itself keep their original control semantics.

### 15. Compatibility with the old minimal Model Adapter injection

The official production Adapter provides `createModel()` and `resolveConnection()`, and Bootstrap uses the official Model Factory. Some unit tests and old embedded calls inject only a minimal `generateText/streamText` Adapter; for such objects Bootstrap does not install the official factory, so that they all fall to the one compatibility factory of Core. This branch adds no second production call chain.

### 16. Truncation recovery of Repo Wiki is business policy

After Repo Wiki moved into `workspace/generateText`, the unified Model could already produce a structured `finishReason` and Usage, but the first workspace protocol returned only text and the model identity. When the old Wiki client was deleted, the truncation upgrade retry that depended on `finish_reason=max_tokens` was lost with it: the catalog could fail on half a JSON, and a page could save half a Markdown as a success result.

The fixed workspace result passes through `finishReason` and Usage. Repo Wiki normalizes `length`, `max_tokens` and `max_output_tokens` into a truncation error at its own call boundary, and the existing Catalog/Page retry policy raises the request budget once: Catalog from 16384 to 32768, and Page from 8192 to 16384. The upgrade happens at most once, is not counted into the ordinary retry count configured by the user, and the final request is still validated by the Model against the model's `maxOutputTokens` cap.

This policy still belongs to Repo Wiki. The Model only returns the real call result and validates the request, is unaware of the budget upgrade of Wiki, and does not restore the old Provider, Endpoint or protocol client of Wiki.

`finishReason` stays optional in the workspace wire schema, so that other calls that do not depend on the finish reason can still read old app-server responses. Repo Wiki cannot safely stay compatible with a result missing this field: half a Markdown is still structurally valid, and Services cannot recover the completeness fact from the body. So when Wiki meets an old response it fails explicitly and prompts to update or restart Spark, with no tool downgrade or ordinary retry, and does not save this Catalog/Page.

## Post-implementation review conclusions

- The first version of a Property conflict returns `InvalidModelRequest`, with no OTEL invariant added yet; the product downgrade policy is still to be decided later per Property.
- The invocation context uses AsyncLocalStorage, and covers the consumption boundaries of Promise and AsyncIterable.
- A dynamic Header Provider can refresh the auth material before an Adapter retry; the model identity after the refresh must match the current Model.
- Repo Wiki is connected through the existing Host -> CLI workspace protocol, and the layering problem did not spread to the public Model interface.
- The old `ModelPort` and `ModelTextRequest` are still migration objects inside the Adapter/compatibility factory; business callers no longer construct them.
- The repo-wide production call scan found no leftover direct model clients of Repo Wiki/OpenAI/Anthropic; scripts, test tools and historical docs do not count as production callers.
- Embedded Search still judges the branch by old Connection info, but it issues no model request itself, and has been recorded as a later Provider/Capability cleanup item, not blocking M1.
- Guide / “立即” (Send now) is unified to take effect inside the Loop: on successfully entering the current Loop, the Model Selection and Model used by the later Steps of that Loop are switched at the same time. An ordinary Submission still fixes its own Model when a new Loop starts.

### 17. Video input enters the unified Model Property

The design document already defined `supportsVideo` as a Model Property, but the executable contract of M1 initially implemented only images and PDF. M2 found and filled this gap when preparing to connect the Registry Model Factory:

- `ModelProperties` explicitly carries `supportsVideo`;
- The Model validates video file input before the Provider call;
- When the model explicitly does not support video, the media projection of Core removes the raw video data, and keeps a traceable text placeholder;
- When an old Factory does not yet provide this field it is conservatively treated as `false`, and a Model created by the new Registry must provide it explicitly from the full Model Config.

This change completes the existing Model contract, and does not change the layering of Provider Config, Registry or Adapter.

## Verification record

Passed:

- Root workspace `pnpm typecheck`.
- Typecheck of 23 packages of Spark CLI, including Contracts, Adapters, Core, Bootstrap and CLI.
- Root workspace `pnpm lint` (0 error; existing warnings unchanged).
- Full root workspace unit tests before merging the final staging: 1148 files, 9831 items passed, 8 skipped.
- Full Adapter tests: 75 files, 1159 passed, 3 skipped.
- M1 Core key tests: Model lifecycle, Compact, Memory, WebFetch, WebSearch, ReadSessionContext and so on.
- Services key tests: Git Commit Message, Repo Wiki, Spark Protocol Client.
- Bootstrap workspace model generation and cancellation protocol tests.
- Full Contracts tests after this round's gap fixes and the newly added streaming call context regression: 28 files, 202 items passed.
- Full Adapter tests after this round's gap fixes: 77 files, 1191 items passed, 3 skipped.
- Services key tests after this round's gap fixes: 5 files, 82 items passed.
- Root workspace `pnpm typecheck` and `pnpm lint` after this round's gap fixes; lint has 0 error and 35 existing warnings.

After the final merge of `d8cf5a49a7`, the full root workspace unit tests were run again: 1171 files, 9989 items passed, 4 failed, 8 skipped. All failures came from the Settings source text assertions newly merged from staging in this round; the current branch and `origin/staging` have no difference in the related implementation and test files. The 155 Provider/Core related regression tests after the merge all passed.

The final full root workspace unit tests after the completion audit were 1170 files passed, 4 files failed, 1 file skipped; 9989 items passed, 5 failed, 8 skipped. The four Settings source text assertions and one Web Remote reconnect timing test are all in unmodified files; the Settings failures can be confirmed directly on staging code, and the Web Remote one is an independent timing failure in this full run. The failures of the Bootstrap full tests in steering, resume title, marketplace, v4 boundary and the telemetry mock were also re-checked on staging or unmodified files, and are not Provider migration regressions.

Several existing failures in the full Core tests of Spark CLI were reproduced on the unmodified staging workspace, including the old steering tests and a missing local external fixture dependency; these failures are not introduced by this migration. The full CLI lint still hits the max-lines baseline already in the repo, and linting the changed files alone gives 0 error.

## Progress

- [x] Merge the latest staging and check model-call-related changes.
- [x] M1.1: public types, compatibility Model Wrapper, unit tests.
- [x] M1.2: main Agent Loop, Automatic Compact, Usage, Trace.
- [x] M1.3：Child Agent、Title、Goal verifier、Project Memory。
- [x] M1.4：Git、workspace generateText、WebFetch、WebSearch。
- [x] M1.5：Repo Wiki。
- [x] M1.6: delete the old business-side reads, complete the executable gate; the baseline failures already in the repo are recorded separately.
