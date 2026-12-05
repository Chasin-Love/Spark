# OpenAI-compatible `extra_body` Minimal Unwrapping Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** without changing the existing model policy, namespace pass-through and provider dialects, shallowly unwrap the canonical `openaiCompatible.extra_body` into the real Chat Completions body.

**Architecture:** add one shallow-unwrap helper only at the existing canonical → provider-name projection boundary in `runner-options.ts`, and keep reusing the existing `mergePlainRecords`. Illegal wrappers reuse the existing generate/stream failure closeout; the formal E2E only updates the existing I14/I15, with I17 as the direct-field control.

**Tech Stack:** TypeScript、Vitest、AI SDK `@ai-sdk/openai-compatible`、WebdriverIO、case-local DeepSeek replay fixture。

## Global Constraints

- No new model or provider special-casing, field allowlist, snake/camel alias, 400 retry or model-io.
- No change to reasoning/default policy or the models-dev snapshot.
- canonical `extra_body` and direct fields only get a top-level shallow merge; direct wins.
- The pre-existing generic → raw provider-name merge and all sibling namespace pass-through stay unchanged.
- TDD order: see the real AI SDK wire test fail first, then change production code.

---

### Task 1: Fix the Minimal Request Contract in Place

**Files:**

- Modify: `docs/conversation-session-case-catalog.md`
- Modify: `docs/testing/conversation-session-e2e-coverage-matrix.md`
- Modify: `apps/spark-cli/packages/adapters/tests/runner-options.test.ts`
- Create: `apps/spark-cli/packages/adapters/tests/openai-compatible-extra-body-wire.test.ts`
- Modify: `packages/desktop/test/e2e/conversation-session/models/conversation-session-glm52-reasoning-request-shape.test.ts`
- Modify: `packages/desktop/test/e2e/conversation-session/models/conversation-session-deepseek-v4-reasoning-request-shape.test.ts`
- Modify: `packages/desktop/test/e2e/conversation-session/models/conversation-session-gpt-openai-compatible-reasoning-effort.test.ts`
- Modify: `packages/desktop/test/e2e/helpers/upstream-capture.ts`
- Modify: `packages/desktop/test/e2e/fixtures/upstream/conversation-session/conversation-session-glm52-reasoning-request-shape.json`
- Modify: `packages/desktop/test/e2e/fixtures/upstream/conversation-session/conversation-session-deepseek-v4-reasoning-request-shape.json`
- Modify: `packages/desktop/test/e2e/fixtures/upstream/conversation-session/conversation-session-gpt-openai-compatible-reasoning-effort.json`

**Interfaces:**

- Consumes: `createGenerateTextOptions()` / `createStreamTextOptions()` and the existing I14/I15/I17 replay cases.
- Produces: an executable contract where the final wire has no `extra_body` and GLM/DeepSeek extension fields sit at the top level.

- [ ] **Step 1: Update the NL contract**

Change I14 to top-level `chat_template_kwargs` and I15 to top-level `thinking`, both making explicit that the final body has no
`extra_body`; I17 is explicit as the direct `reasoning_effort` no-regression control. Sync the coverage matrix with the same semantics.

- [ ] **Step 2: Change the options unit-test expectations**

The existing GLM case must expect:

```ts
expect(options.providerOptions).toEqual({
  openaiCompatible: {
    extra_body: {
      chat_template_kwargs: { reasoning_effort: "max" },
    },
  },
  "GLM52 E2E": {
    chat_template_kwargs: { reasoning_effort: "max" },
  },
});
```

Add one pass-through case, inputting canonical, raw provider-name, camel sibling and other namespaces,
asserting only the raw result after canonical unwrap projection and the pre-existing override semantics; other siblings stay verbatim.

Also add one `extra_body: []` case, asserting the options construction throws with code `InvalidModelRequest`, message
`openaiCompatible.extra_body 必须是对象` (literal error message, kept verbatim), as an `AiSdkModelAdapterError`.

- [ ] **Step 3: Write the real SDK wire failing test**

Using `createOpenAICompatible({ fetch })`, a fake API key and `generateText()`, with input:

```ts
openaiCompatible: {
  extra_body: { thinking: { type: "enabled" } },
  reasoningEffort: "max",
}
```

Assert the captured body contains top-level `thinking`, `reasoning_effort: "max"`, and does not contain `extra_body`.

- [ ] **Step 4: Run RED**

Run:

```bash
pnpm --dir apps/spark-cli --filter @spark/adapters test -- --run tests/openai-compatible-extra-body-wire.test.ts tests/runner-options.test.ts
```

Expected: FAIL; the current code copies `extra_body` verbatim into the provider-name namespace, so the wire body still contains the wrapper.

- [ ] **Step 5: Update the existing E2E contracts without claiming a pass yet**

I14/I15 now read top-level fields and assert `extra_body` is `undefined`; I17 keeps asserting direct
`reasoning_effort`. The six main fixture matchers add `extra_body` to their `bodyExcludes`. The shared
`upstream-capture.ts` OpenAI Chat branch now reads top-level `thinking.type`.

### Task 2: Implement the Single Shallow Unwrap

**Files:**

- Modify: `apps/spark-cli/packages/adapters/src/model/runner-options.ts`

**Interfaces:**

- Consumes: the canonical `Record<string, unknown>` and the existing `mergePlainRecords()`.
- Produces: `unwrapOpenAiCompatibleExtraBody(options): Record<string, unknown>`。

- [ ] **Step 1: Add the minimal helper**

```ts
function unwrapOpenAiCompatibleExtraBody(
  options: Record<string, unknown>,
): Record<string, unknown> {
  if (options.extra_body === undefined) {
    return options;
  }

  const extraBody = asPlainRecord(options.extra_body);
  if (!extraBody) {
    throw new AiSdkModelAdapterError(
      ModelErrorCode.InvalidModelRequest,
      "openaiCompatible.extra_body 必须是对象",
      { context: { namespace: "openaiCompatible", option: "extra_body" } },
    );
  }

  const { extra_body: _extraBody, ...directOptions } = options;
  return { ...extraBody, ...directOptions };
}
```

- [ ] **Step 2: Only replace the projection base**

```ts
[providerOptionsName]: mergePlainRecords(
  unwrapOpenAiCompatibleExtraBody(openAiCompatibleOptions),
  existingProviderOptions,
),
```

Do not delete `...input.providerOptions`, do not read camel aliases, do not modify `mergePlainRecords()`.

- [ ] **Step 3: Run GREEN**

Run:

```bash
pnpm --dir apps/spark-cli --filter @spark/adapters test -- --run tests/openai-compatible-extra-body-wire.test.ts tests/runner-options.test.ts
```

Expected: both test files fully pass, and the real wire has no `extra_body`.

### Task 3: Close Out the Illegal-Wrapper Lifecycle

**Files:**

- Modify: `apps/spark-cli/packages/adapters/src/model/failure-classifier.ts`
- Modify: `apps/spark-cli/packages/adapters/src/model/runner-generate.ts`
- Modify: `apps/spark-cli/packages/adapters/tests/runner.test.ts`

**Interfaces:**

- Consumes: `AiSdkModelAdapterError(ModelErrorCode.InvalidModelRequest)`。
- Produces: a generate/stream-consistent non-retryable `invalid_request` failure contract.

- [ ] **Step 1: Write the generate/stream failure tests**

Both tests pass `openaiCompatible.extra_body: []`, asserting:

```ts
expect(runtimeCallCount).toBe(0);
expect(retryStatusCount).toBe(0);
expect(startedStatusCount).toBe(0);
expect(failedStatus).toMatchObject({
  type: "model_request_failed",
  reason: "invalid_request",
  retryable: false,
  message: "openaiCompatible.extra_body 必须是对象",
});
```

The caller receives an `AiSdkModelAdapterError` with code `InvalidModelRequest`; model-io is not checked or added.

- [ ] **Step 2: Run RED**

Run:

```bash
pnpm --dir apps/spark-cli --filter @spark/adapters test -- --run tests/runner.test.ts
```

Expected: stream does not yet preserve a clear invalid-request message; generate's options exception does not yet enter the unified catch.

- [ ] **Step 3: Minimally adjust the classifier and generate try boundary**

`classifyModelFailure()` returns the original error message, `invalid_request`, non-retryable for `InvalidModelRequest`.
`runGenerateText()` keeps `resolveModelForAttempt()` outside the try, only moving options construction, started publication and the runtime
call into the existing try; when options were not constructed, skip `recordGenerateTextDebug()`.

- [ ] **Step 4: Run GREEN**

Run:

```bash
pnpm --dir apps/spark-cli --filter @spark/adapters test -- --run tests/runner.test.ts
```

Expected: both new generate/stream tests pass, and existing runner tests have no regression.

### Task 4: E2E and Repo Verification

**Files:**

- Verify only: all files above。

**Interfaces:**

- Consumes: I14/I15/I17 case-local fixtures。
- Produces: a committable minimal fix and verification record.

- [ ] **Step 1: Check the three fixture contracts**

```bash
pnpm --filter @spark/desktop e2e:fixture:check -- --spec ./test/e2e/conversation-session/models/conversation-session-glm52-reasoning-request-shape.test.ts
pnpm --filter @spark/desktop e2e:fixture:check -- --spec ./test/e2e/conversation-session/models/conversation-session-deepseek-v4-reasoning-request-shape.test.ts
pnpm --filter @spark/desktop e2e:fixture:check -- --spec ./test/e2e/conversation-session/models/conversation-session-gpt-openai-compatible-reasoning-effort.test.ts
```

- [ ] **Step 2: Run the three default replay E2E**

```bash
pnpm --filter @spark/desktop exec wdio run wdio.conf.ts --spec './test/e2e/conversation-session/models/conversation-session-glm52-reasoning-request-shape.test.ts'
pnpm --filter @spark/desktop exec wdio run wdio.conf.ts --spec './test/e2e/conversation-session/models/conversation-session-deepseek-v4-reasoning-request-shape.test.ts'
pnpm --filter @spark/desktop exec wdio run wdio.conf.ts --spec './test/e2e/conversation-session/models/conversation-session-gpt-openai-compatible-reasoning-effort.test.ts'
```

- [ ] **Step 3: Run the static and coverage gates**

```bash
pnpm --filter @spark/desktop typecheck:e2e
pnpm audit:conversation-session-coverage
pnpm typecheck
pnpm lint
```

- [ ] **Step 4: Review the final diff and commit**

Only spec/plan, runner options/error boundary, targeted adapter tests, I14/I15/I17 and their existing fixtures
may change. Commit message:

```bash
git commit -m "fix(model): unwrap OpenAI-compatible extra body"
```
