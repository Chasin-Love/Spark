# Subagent Provider Registry Cold Start Fix Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** fix the problem where, in desktop local and remote workspaces, when a subagent profile binds a provider the main session has never used, the CLI child runtime cannot find the provider config.

**Architecture:** the fix semantics are "any agent runtime that will execute a subagent must own the complete app provider registry before the turn". The implementation splits into two chains: for local desktop, `zcodeAgentService` injects the full registry of `providerRegistrySource` into the current CLI workspace inside the service; remote workspaces keep the existing `remoteWorkspaceProviderSync` dedicated chain, not mixing local behavior into remote replayable semantics. The subagent is not responsible for provider injection and keeps reusing the parent runtime's `modelAdapter`.

**Tech Stack:** TypeScript, `@spark/protocol`, Spark Services, React/UI remote sync guard tests, Vitest, Spark Desktop WDIO E2E.

## Global Constraints

- New or changed functionality must leave a `spec` or plan in `docs`; this file is this bugfix's execution plan.
- When fixing a bug, leave Chinese comments explaining why it broke and why it is fixed this way.
- process / services logic must keep both the desktop local flow and the phone remote-control chain unaffected.
- The remote-control chain must keep the desktop `continuous` and web remote `replayable` boundary; this fix does not change stream/snapshot/queue recovery semantics.
- `workspaceIdentity` / `workspacePath` must not be mixed; the identity-isolation key is `workspaceKey = workspaceIdentity?.trim() || workspacePath`.
- Do not change the `Agent` tool schema, and do not put provider config into provider-visible tool input, child prompts or tool results.
- Do not put workspace provider registry sync into the runtime headers hot path.
- Do not refactor the existing remote semantics of `packages/ui/src/lib/remoteWorkspaceProviderSync.ts`.
- After changes, run `pnpm --filter @spark/desktop typecheck:e2e`, `pnpm typecheck`, `pnpm lint`.
- The regression E2E uses the formal failing case: `packages/desktop/test/e2e/conversation-session/subagents/conversation-session-subagent-provider-registry-cold-start.test.ts`.

---

## Root Cause

The committed `SR / I14` E2E proves that in the current chain:

- the subagent profile has loaded, and `custom:e2e-deepseek-alt:deepseek-v4-pro` is also resolved into a child model ref.
- `apps/spark-cli/packages/core/src/runtime/methods/subagent.ts` reuses the parent runtime's `this.modelAdapter` when creating the child runtime.
- On local cold start, the CLI workspace catalog / model adapter only has the main session's primary provider; the alternate provider is not injected by the complete app registry.
- The child runtime throws `Model provider is not configured: e2e-deepseek-alt` when resolving `e2e-deepseek-alt/deepseek-v4-pro`.

A single `runtimeModel` can only override the current main session's model, not replace the complete provider registry. A subagent profile may reference a provider the main session never selected, so the complete registry must be injected at the workspace/modelAdapter layer.

## Decision

Adopt **agent apply watermark + local service synchronizer + existing remote sync guard**:

1. **Agent apply boundary:** record `providerRegistryGeneratedAt` at the `workspace/updateProviderRegistry` apply boundary in `apps/spark-cli/packages/bootstrap/src/zcode-protocol/workspace-model-catalog.ts`. If the incoming registry's `generatedAt` is earlier than the currently applied registry, return the current catalog without overwriting the provider map.
2. **Local desktop:** add a local provider registry synchronizer inside `packages/services/src/spark-agent/zcodeAgentService.ts`. It only works when `providerRegistrySource` exists; a remote attached host has no such source, so it naturally never takes the local branch.
3. **Local create/resume/read:** before `createSession`, `resumeSession`, `readSession` and `readWorkspaceState` send protocol requests, ensure the current CLI client has applied the complete provider registry.
4. **Local provider changes:** extend the existing `providerRegistrySource.onDidChangeProviderRegistry` subscription. For local active workspaces in `activeClientsByWorkspaceKey`, first push the complete `workspace/updateProviderRegistry`, then update existing sessions' runtimeModel.
5. **Remote workspace:** keep `syncAppGlobalStateToRemoteWorkspace` / `syncWorkspaceModelProvidersToAgent` as-is. Remote subagent scenarios keep being served by the existing remote preflight delivering the complete registry before prepare/create/resume/send; because remote goes through the same agent protocol apply boundary, stale-registry protection covers remote too.

**Review adjustment:** `ProviderRegistrySnapshot.revision` is a `sha256:*` content fingerprint with no ordering. Stale protection should not live only before the desktop service sends; every entry eventually lands on `workspace/updateProviderRegistry`, so for now `generatedAt` is used as a best-effort watermark at the agent apply boundary. The local synchronizer also uses a single workspace/client drain worker to serially deliver pending registries, ignoring snapshots older than the current pending/applied `generatedAt`. An old-`generatedAt` snapshot must not overwrite an applied newer registry; same-millisecond, system-clock rollback and cross-machine clock drift remain best-effort limits, and the long-term fix should upgrade the protocol to CAS/monotonic source sequence.

## Non-Goals

- Do not generalize `packages/ui/src/lib/remoteWorkspaceProviderSync.ts` into a local + remote common helper.
- Do not unconditionally sync the registry in `getClient()`.
- Do not sync the workspace registry in `sendPrompt`'s runtime headers hot path.
- Do not change CLI subagent profile resolution or the child runtime's model-selection logic.
- Do not add Docker preset admission in this task; after the fix, run local replay first and handle Docker admission separately.

## File Map

- Modify: `packages/services/src/spark-agent/zcodeAgentService.ts`
  - Add the service-internal provider registry sync state and helper.
  - Sync the complete registry before local create/resume/read/readWorkspaceState.
  - Hot-push the complete registry to active local clients on the provider registry changed event.
- Modify: `apps/spark-cli/packages/bootstrap/src/zcode-protocol/workspace-model-catalog.ts`
  - At the `workspace/updateProviderRegistry` apply boundary, use `providerRegistryGeneratedAt` to ignore stale snapshots.
- Modify: `apps/spark-cli/packages/bootstrap/src/zcode-protocol/server-types.ts`
  - Record the current registry snapshot's `generatedAt` watermark on the workspace model catalog record.
- Modify: `apps/spark-cli/packages/bootstrap/tests/zcode-protocol.test.ts`
  - Add an agent apply-boundary unit test: apply a new `generatedAt` registry first, then send an old `generatedAt` registry; the old snapshot must not overwrite the current provider catalog.
- Modify: `packages/services/test/zcodeAgentService.providerRegistry.test.ts`
  - Add a red-green unit test for syncing the complete registry before local session/create.
  - Add a unit test for hot-pushing the registry to active workspaces after a provider change.
  - Add a provider registry sync concurrency-timing unit test: after an old in-flight finishes, a new `generatedAt` registry is still delivered; after a new registry is applied, an old `generatedAt` event is ignored.
  - Add a public `updateProviderRegistry` stale-response cache-boundary unit test: when the agent did not apply this input, the service does not cache that input as the remote workspace's provider registry.
  - Keep the existing test that runtime headers do not trigger workspace hot-sync.
- Read/Guard: `packages/ui/src/lib/remoteWorkspaceProviderSync.ts`
  - Do not change the implementation; only prove through existing tests that the remote dedicated chain is unbroken.
- Read/Guard: `packages/ui/test/remoteWorkspaceProviderSync.test.ts`
  - Run the existing remote sync tests.
- Read/Guard: `packages/ui/test/zcodeSessionPromptControl.test.ts`
  - Run the existing create/resume/send remote preflight ordering tests.
- Modify after E2E green: `docs/testing/conversation-session-e2e-coverage-matrix.md`
  - Only after the E2E passes, change I14 from `failing` to `covered`.

---

## Phase 0: Baseline Red Evidence

**Files:**
- Test: `packages/desktop/test/e2e/conversation-session/subagents/conversation-session-subagent-provider-registry-cold-start.test.ts`
- Fixture: `packages/desktop/test/e2e/fixtures/upstream/conversation-session/conversation-session-subagent-provider-registry-cold-start.json`

**Interfaces:**
- Consumes: committed failing E2E `SR / I14`.
- Produces: baseline artifact proving current bug is still red before implementation.

- [ ] **Step 1: Validate fixture contract**

Run:

```bash
pnpm --filter @spark/desktop e2e:fixture:check -- --spec ./test/e2e/conversation-session/subagents/conversation-session-subagent-provider-registry-cold-start.test.ts
```

Expected:

```text
Fixture check passed.
```

The title fixture may warn that its matcher has no E2E marker. That warning is acceptable because title generation is not this case's product assertion.

- [ ] **Step 2: Confirm the current E2E is red**

Run:

```bash
SPARK_DESKTOP_AGENT_BUILD_MODE=pnpm \
E2E_PROVIDER_REPLAY_FIXTURE_PATH=packages/desktop/test/e2e/fixtures/upstream/common.json,packages/desktop/test/e2e/fixtures/upstream/conversation-session/conversation-session-subagent-provider-registry-cold-start.json \
pnpm --filter @spark/desktop exec wdio run wdio.conf.ts --spec './test/e2e/conversation-session/subagents/conversation-session-subagent-provider-registry-cold-start.test.ts'
```

Expected before fix: FAIL with:

```text
No child subagent request for the alternate provider was captured
```

The failure diagnostics should list child marker candidates using `deepseek-v4-flash`, not `deepseek-v4-pro`.

- [ ] **Step 3: Stop if the E2E unexpectedly passes**

If the E2E already passes before code changes, inspect recent commits and update this plan instead of applying duplicate sync logic.

---

## Phase 1: Add Local Provider Registry Sync Tests

**Files:**
- Modify: `packages/services/test/zcodeAgentService.providerRegistry.test.ts`

**Interfaces:**
- Consumes: `createZCodeAgentService({ providerRegistrySource })`.
- Consumes: `zcodeProtocolMethods.workspaceUpdateProviderRegistry`.
- Produces: tests that require full registry sync before local session/create and after local provider registry changes.

- [ ] **Step 1: Add test for session/create preflight**

Add this test to `describe("createZCodeAgentService provider registry", ...)`:

```ts
it("syncs the full local provider registry before session/create", async () => {
  const calls: string[] = [];
  const request = vi.fn(async (method: string) => {
    calls.push(method);
    if (method === sparkProtocolMethods.workspaceUpdateProviderRegistry) {
      return {
        workspace: {
          workspacePath: "/workspace/app",
          workspaceKey: "/workspace/app",
        },
        appliedProviderRevision: "sha256:provider-registry-full",
        status: "applied" as const,
        providerCount: 2,
      };
    }
    if (method === sparkProtocolMethods.sessionCreate) {
      return createSessionSnapshot({
        model: { providerId: "e2e-primary", modelId: "deepseek-v4-flash" },
      });
    }
    throw new Error(`Unexpected method ${method}`);
  });
  vi.resetModules();
  vi.doMock("../src/spark-agent/zcodeAgentProcessManager.js", () => ({
    SparkAgentProcessManager: class {
      async getClient() {
        return {
          request,
          transportKind: "stdio",
          onNotification: () => ({ dispose() {} }),
          onRequest: () => ({ dispose() {} }),
          onClose: () => ({ dispose() {} }),
        };
      }
      disposeAll() {}
    },
  }));
  const { createZCodeAgentService } = await import(
    "../src/spark-agent/zcodeAgentService.js"
  );
  const service = createZCodeAgentService({
    providerRegistrySource: {
      async getProviderRegistrySnapshot() {
        return {
          generatedAt: 2,
          providers: [
            {
              providerId: "e2e-primary",
              kind: "anthropic",
              baseURL: "https://primary.example.com",
              models: [{ modelId: "deepseek-v4-flash" }],
            },
            {
              providerId: "e2e-alt",
              kind: "anthropic",
              baseURL: "https://alt.example.com",
              models: [{ modelId: "deepseek-v4-pro" }],
            },
          ],
          revision: "sha256:provider-registry-full",
        };
      },
    },
  });

  await service.createSession({
    workspacePath: "/workspace/app",
    model: { providerId: "e2e-primary", modelId: "deepseek-v4-flash" },
  });

  expect(calls).toEqual([
    sparkProtocolMethods.workspaceUpdateProviderRegistry,
    sparkProtocolMethods.sessionCreate,
  ]);
  expect(request).toHaveBeenNthCalledWith(
    1,
    sparkProtocolMethods.workspaceUpdateProviderRegistry,
    expect.objectContaining({
      registry: expect.objectContaining({
        revision: "sha256:provider-registry-full",
        providers: expect.arrayContaining([
          expect.objectContaining({ providerId: "e2e-alt" }),
        ]),
      }),
      workspace: expect.objectContaining({
        workspacePath: "/workspace/app",
        workspaceKey: "/workspace/app",
      }),
      includeWorkspaceState: false,
    }),
    expect.any(Object),
  );
});
```

- [ ] **Step 2: Add test for provider registry change hot push**

Add a tiny event source in the test file:

```ts
function createProviderRegistryChangeSource(initial: SparkProviderRegistrySnapshot) {
  let listener:
    | ((event: { reason: string; snapshot: SparkProviderRegistrySnapshot }) => void)
    | undefined;
  return {
    source: {
      async getProviderRegistrySnapshot() {
        return initial;
      },
      onDidChangeProviderRegistry(callback) {
        listener = callback;
        return { dispose() {} };
      },
    },
    emit(reason: string, snapshot: SparkProviderRegistrySnapshot) {
      listener?.({ reason, snapshot });
    },
  };
}
```

Then add this test:

```ts
it("pushes changed local provider registry to active workspace clients", async () => {
  const request = vi.fn(async (method: string) => {
    if (method === sparkProtocolMethods.workspaceUpdateProviderRegistry) {
      return {
        workspace: {
          workspacePath: "/workspace/app",
          workspaceKey: "/workspace/app",
        },
        appliedProviderRevision: "sha256:registry",
        status: "applied" as const,
        providerCount: 1,
      };
    }
    if (method === sparkProtocolMethods.sessionCreate) {
      return createSessionSnapshot({
        model: { providerId: "e2e-primary", modelId: "deepseek-v4-flash" },
      });
    }
    if (method === sparkProtocolMethods.sessionUpdateRuntimeModelConfig) {
      return {
        sessionId: "sess_1",
        modelRuntimeRevision: "model-runtime:updated",
        stateRevision: 2,
      };
    }
    throw new Error(`Unexpected method ${method}`);
  });
  vi.resetModules();
  vi.doMock("../src/spark-agent/zcodeAgentProcessManager.js", () => ({
    SparkAgentProcessManager: class {
      async getClient() {
        return {
          request,
          transportKind: "stdio",
          onNotification: () => ({ dispose() {} }),
          onRequest: () => ({ dispose() {} }),
          onClose: () => ({ dispose() {} }),
        };
      }
      disposeAll() {}
    },
  }));
  const initial = {
    generatedAt: 1,
    providers: [
      {
        providerId: "e2e-primary",
        kind: "anthropic" as const,
        baseURL: "https://primary.example.com",
        models: [{ modelId: "deepseek-v4-flash" }],
      },
    ],
    revision: "sha256:registry-1",
  };
  const changed = {
    generatedAt: 2,
    providers: [
      ...initial.providers,
      {
        providerId: "e2e-alt",
        kind: "anthropic" as const,
        baseURL: "https://alt.example.com",
        models: [{ modelId: "deepseek-v4-pro" }],
      },
    ],
    revision: "sha256:registry-2",
  };
  const providerRegistrySource = createProviderRegistryChangeSource(initial);
  const { createZCodeAgentService } = await import(
    "../src/spark-agent/zcodeAgentService.js"
  );
  const service = createZCodeAgentService({
    providerRegistrySource: providerRegistrySource.source,
  });

  await service.createSession({
    workspacePath: "/workspace/app",
    model: { providerId: "e2e-primary", modelId: "deepseek-v4-flash" },
  });
  providerRegistrySource.emit("provider_saved", changed);
  await vi.waitFor(() => {
    expect(request).toHaveBeenCalledWith(
      sparkProtocolMethods.workspaceUpdateProviderRegistry,
      expect.objectContaining({
        registry: expect.objectContaining({
          revision: "sha256:registry-2",
          providers: expect.arrayContaining([
            expect.objectContaining({ providerId: "e2e-alt" }),
          ]),
        }),
      }),
      expect.any(Object),
    );
  });
});
```

If TypeScript complains about the inline source type, type the helper as:

```ts
import type { Event } from "@spark/rpc";
```

and return the callback as an `Event<ModelProviderRegistryChangedEvent>` using the local event shape already exported by services. Do not weaken the production type.

- [ ] **Step 3: Verify tests fail before implementation**

Run:

```bash
pnpm exec vitest run packages/services/test/zcodeAgentService.providerRegistry.test.ts
```

Expected before implementation: the new tests fail because `session/create` currently happens before `workspace/updateProviderRegistry`, and registry change does not hot-push full workspace registry.

---

## Phase 2: Implement Agent Apply Waterline and Local Service Synchronizer

**Files:**
- Modify: `apps/spark-cli/packages/bootstrap/src/zcode-protocol/server-types.ts`
- Modify: `apps/spark-cli/packages/bootstrap/src/zcode-protocol/workspace-model-catalog.ts`
- Modify: `packages/services/src/spark-agent/zcodeAgentService.ts`

**Interfaces:**
- Consumes: `providerRegistrySource?: ZCodeProviderRegistrySource`.
- Consumes: `ZCodeProtocolClient.request(zcodeProtocolMethods.workspaceUpdateProviderRegistry, ...)`.
- Produces: agent-side stale snapshot guard plus private helpers that sync complete provider registry to local active CLI clients without touching remote helper code.

- [ ] **Step 1: Add agent-side registry generatedAt waterline**

In `ZCodeProtocolWorkspaceModelCatalogRecord`, add:

```ts
  providerRegistryGeneratedAt?: number;
```

In `workspace/updateProviderRegistry`:

- Log `incomingGeneratedAt` and previous applied `providerRegistryGeneratedAt`.
- Before mutating `catalog.providers`, if `catalog.providerRevision` and `catalog.providerRegistryGeneratedAt` are both present and `params.registry.generatedAt < catalog.providerRegistryGeneratedAt`, return the current catalog as `status: "unchanged"` and do not clear or rewrite providers/secrets.
- If the revision is unchanged, update `providerRegistryGeneratedAt` to `Math.max(current, params.registry.generatedAt)`.
- After a successful registry apply, set `catalog.providerRevision = params.registry.revision` and `catalog.providerRegistryGeneratedAt = params.registry.generatedAt`.
- When legacy `workspace/upsertModelProvider` or `workspace/removeModelProvider` mutates the catalog outside registry snapshots, clear both `providerRevision` and `providerRegistryGeneratedAt`.

Add a Chinese bugfix comment at the stale guard explaining:

```ts
// Bugfix: workspace/updateProviderRegistry 可能从 session preflight、热同步、远端同步等入口并发到达。
// revision 是 sha256 指纹不能排序，所以在真正 apply 边界用 generatedAt 做 best-effort 水位线，
// 避免较旧快照晚到时把 CLI 内部 catalog 覆盖回旧 provider 集合。
```

- [ ] **Step 2: Add workspace sync state**

Near existing maps in `createZCodeAgentService`, add:

```ts
  const providerRegistrySyncByWorkspaceKey = new Map<
    string,
    {
      client: SparkProtocolClient;
      generatedAt?: number;
      inFlight?: Promise<void>;
      pending?: {
        includeWorkspaceState: boolean;
        reason: string;
        registry: SparkProviderRegistrySnapshot;
      };
      revision?: string;
    }
  >();
```

This state is separate from `providerRegistryByWorkspaceKey`. The latter is still used by desktop-attached remote fallback; this new map records whether a concrete protocol client has already received a local registry revision and serializes local delivery. Do not use this service-side map as the stale snapshot correctness boundary; that boundary lives in agent apply code.

- [ ] **Step 3: Clear sync state when a client closes**

Inside `wireClient(... onClose ...)`, where the code already deletes `providerRegistryByWorkspaceKey`, also delete the new sync state:

```ts
            providerRegistrySyncByWorkspaceKey.delete(workspaceKey);
```

Add a Chinese comment immediately above or near the new delete:

```ts
            // Bugfix: provider registry 是 CLI 进程内存态；client 重建后即使 app revision 没变也必须重推。
```

- [ ] **Step 4: Add private sync helper**

Add `syncProviderRegistrySnapshotToClient(...)` before `resolveRuntimeModelConfig`.

Required behavior:

- Resolve `workspaceKey` with `resolveWorkspaceKey(params.workspace)`.
- Keep one sync state per concrete workspace/client.
- Incoming snapshots older than the current pending/applied `generatedAt` are ignored after awaiting any current in-flight worker.
- Incoming snapshots not older than the current pending/applied `generatedAt` become `pending`; if a worker is already running, callers await that worker.
- The drain worker sends one `workspace/updateProviderRegistry` at a time with the merged `includeWorkspaceState` flag.
- When the worker sees a pending snapshot older than the applied `generatedAt`, it logs and skips it instead of sending stale registry to CLI.
- Only cache `params.registry` into `providerRegistryByWorkspaceKey` and `providerRegistrySyncByWorkspaceKey.revision` when `result.appliedProviderRevision === params.registry.revision`. If agent ignored this request as stale and returned a different applied revision, do not cache the stale input.

This helper is a delivery/cache optimization and a session preflight. It is not the final stale snapshot correctness guard.

- [ ] **Step 5: Add local-only ensure helper**

Add:

```ts
  async function ensureLocalProviderRegistrySynced(params: {
    client: SparkProtocolClient;
    includeWorkspaceState?: boolean;
    reason: string;
    workspace: SparkAgentWorkspaceTarget;
  }): Promise<void> {
    if (!providerRegistrySource) {
      return;
    }
    const registry = await providerRegistrySource.getProviderRegistrySnapshot();
    // Bugfix: 本地 desktop 的 CLI 不读取 app provider store；session create/resume/read 前
    // 必须先注入完整 registry，否则 subagent profile 引用未选中过的 provider 会 provider_not_found。
    await syncProviderRegistrySnapshotToClient({
      client: params.client,
      includeWorkspaceState: params.includeWorkspaceState,
      registry,
      reason: params.reason,
      workspace: params.workspace,
    });
  }
```

This helper must return immediately when `providerRegistrySource` is absent or the target is a desktop-attached remote workspace. That keeps desktop-attached remote behavior on the existing remote sync path.

- [ ] **Step 6: Guard public updateProviderRegistry cache**

In `async updateProviderRegistry(params)`, keep the direct protocol request so the method still returns the protocol result to the caller. After the response, only update local pushed-registry cache when the agent actually applied this input revision.

Low-risk implementation:

```ts
      const result = await client.request(
        sparkProtocolMethods.workspaceUpdateProviderRegistry,
        {
          workspace: buildWorkspaceRef(params),
          registry: params.registry,
          ...(typeof params.includeWorkspaceState === "boolean"
            ? { includeWorkspaceState: params.includeWorkspaceState }
            : {}),
        },
        sparkWorkspaceUpdateProviderRegistryResultSchema,
      );
      if (result.appliedProviderRevision === params.registry.revision) {
        providerRegistryByWorkspaceKey.set(resolveWorkspaceKey(params), params.registry);
        providerRegistrySyncByWorkspaceKey.set(resolveWorkspaceKey(params), {
          client,
          revision: params.registry.revision,
        });
      }
```

Do not change this method's external contract.

---

## Phase 3: Wire Local Sync Into Session Read/Create/Resume

**Files:**
- Modify: `packages/services/src/spark-agent/zcodeAgentService.ts`

**Interfaces:**
- Consumes: `ensureLocalProviderRegistrySynced(...)`.
- Produces: local CLI has full provider registry before session creation, session resume, session read, and workspace state reads.

- [ ] **Step 1: Sync before session/create**

In `createSession`, after:

```ts
      const client = await getClient(params);
```

add:

```ts
      await ensureLocalProviderRegistrySynced({
        client,
        reason: "session_create",
        workspace: params,
      });
```

Keep this before `resolveRuntimeModelConfig(...)` so `session/create` and runtime model fallback both see a CLI workspace whose catalog has already been updated.

- [ ] **Step 2: Sync before session/resume**

In `resumeSession`, after `const client = await getClient(params);`, add:

```ts
      await ensureLocalProviderRegistrySynced({
        client,
        reason: "session_resume",
        workspace: params,
      });
```

Keep `allowDefaultModelForSession: false` unchanged. The registry sync must not make old sessions silently fall back to a different current workspace model.

- [ ] **Step 3: Sync before readSession and readWorkspaceState**

In `readSession`, after `const client = await getClient(params);`, add:

```ts
      await ensureLocalProviderRegistrySynced({
        client,
        reason: "session_read",
        workspace: params,
      });
```

In `readWorkspaceState`, after `const client = await getClient(params);`, add:

```ts
      await ensureLocalProviderRegistrySynced({
        client,
        includeWorkspaceState: false,
        reason: "workspace_read_state",
        workspace: params,
      });
```

Do not add this to `respondProviderRuntimeHeaders`. Do not add a blanket sync to every `sendPrompt`.

- [ ] **Step 4: Run service tests**

Run:

```bash
pnpm exec vitest run packages/services/test/zcodeAgentService.providerRegistry.test.ts
```

Expected: PASS.

---

## Phase 4: Hot Push Local Provider Registry Changes

**Files:**
- Modify: `packages/services/src/spark-agent/zcodeAgentService.ts`
- Test: `packages/services/test/zcodeAgentService.providerRegistry.test.ts`

**Interfaces:**
- Consumes: `providerRegistrySource.onDidChangeProviderRegistry`.
- Produces: active local workspace clients receive full registry updates when provider config changes.

- [ ] **Step 1: Extract existing runtimeModel event work into an async function**

Replace the current inline event body with a call:

```ts
  let providerRegistrySubscription = providerRegistrySource?.onDidChangeProviderRegistry?.(
    (event) => {
      void handleProviderRegistryChanged(event).catch((error) => {
        console.warn(
          formatLogPrefix("spark-agent", process.pid),
          "provider registry 热同步失败",
          { message: error instanceof Error ? error.message : String(error) },
        );
      });
    },
  );
```

- [ ] **Step 2: Implement `handleProviderRegistryChanged`**

Add this function near the subscription:

```ts
  async function handleProviderRegistryChanged(event: ModelProviderRegistryChangedEvent) {
    if (providerRegistrySource) {
      await Promise.all(
        Array.from(activeClientsByWorkspaceKey.entries()).map(
          async ([workspaceKey, active]) => {
            await syncProviderRegistrySnapshotToClient({
              client: active.client,
              registry: event.snapshot,
              reason: event.reason,
              workspace: active.workspace,
            });
            logger.info(undefined, "provider registry 变更已推送到本地 active workspace", {
              providerCount: event.snapshot.providers.length,
              reason: event.reason,
              revision: event.snapshot.revision,
              workspaceKey,
              workspacePath: active.workspace.workspacePath,
            });
          },
        ),
      );
    }

    for (const [key, previousRuntimeModel] of runtimeModelConfigBySessionKey) {
      const target = runtimeModelSessionTargetByKey.get(key);
      if (!target) {
        continue;
      }
      const active = activeClientsByWorkspaceKey.get(resolveWorkspaceKey(target));
      if (!active) {
        continue;
      }
      const runtimeModel = createRuntimeModelConfig({
        model: previousRuntimeModel.model,
        providerRegistry: event.snapshot,
        thoughtLevel: previousRuntimeModel.thoughtLevel,
      });
      if (!runtimeModel || runtimeModel.revision === previousRuntimeModel.revision) {
        continue;
      }
      await updateRuntimeModelConfigOnClient({ ...target, runtimeModel }, active.client);
    }
  }
```

If `ModelProviderRegistryChangedEvent` is not imported in this file, import it from the existing model-provider type source instead of using `any`.

- [ ] **Step 3: Keep failure isolation**

If one workspace fails to update, it should not prevent other active workspaces from receiving the new registry. If the direct `Promise.all` in Step 2 is too brittle for existing conventions, use:

```ts
      await Promise.allSettled(
        Array.from(activeClientsByWorkspaceKey.entries()).map(async ([workspaceKey, active]) => {
          try {
            await syncProviderRegistrySnapshotToClient({
              client: active.client,
              registry: event.snapshot,
              reason: event.reason,
              workspace: active.workspace,
            });
          } catch (error) {
            logger.warn(undefined, "provider registry 变更推送到 active workspace 失败", {
              message: error instanceof Error ? error.message : String(error),
              reason: event.reason,
              revision: event.snapshot.revision,
              workspaceKey,
              workspacePath: active.workspace.workspacePath,
            });
            throw error;
          }
        }),
      );
```

Pick one style and keep tests aligned. Prefer `Promise.allSettled` if the product expectation is "one workspace's sync failure does not affect other workspaces".

- [ ] **Step 4: Run focused tests again**

Run:

```bash
pnpm exec vitest run packages/services/test/zcodeAgentService.providerRegistry.test.ts
```

Expected: PASS.

---

## Phase 5: Remote Workspace Guard

**Files:**
- Read/Guard: `packages/ui/src/lib/remoteWorkspaceProviderSync.ts`
- Read/Guard: `packages/ui/test/remoteWorkspaceProviderSync.test.ts`
- Read/Guard: `packages/ui/test/zcodeSessionPromptControl.test.ts`
- Read/Guard: `packages/ui/src/lib/zcodeSessionPromptControl.ts`

**Interfaces:**
- Consumes: existing remote provider registry preflight.
- Produces: evidence that remote subagent users remain covered and remote helper semantics were not changed.

- [ ] **Step 1: Do not modify remote sync implementation**

Keep these exports and their behavior unchanged:

```ts
syncAppGlobalStateToRemoteWorkspace(...)
syncWorkspaceModelProvidersToAgent(...)
syncWorkspaceModelProvidersToRemote(...)
```

Remote workspace remains responsible for receiving full app provider registry from desktop host before prepare/create/resume/send. This is still required because remote host does not have local `providerRegistrySource`.

- [ ] **Step 2: Run remote sync tests**

Run:

```bash
pnpm exec vitest run packages/ui/test/remoteWorkspaceProviderSync.test.ts
```

Expected: PASS.

- [ ] **Step 3: Run prompt-control preflight ordering tests**

Run:

```bash
pnpm exec vitest run packages/ui/test/zcodeSessionPromptControl.test.ts
```

Expected: PASS, including tests that verify remote/replayable create/resume/send call `syncAppGlobalStateBeforeRemoteSession` before agent commands.

- [ ] **Step 4: Inspect changed files**

Run:

```bash
git diff -- packages/ui/src/lib/remoteWorkspaceProviderSync.ts packages/ui/src/lib/zcodeSessionPromptControl.ts
```

Expected:

```text
no diff for packages/ui/src/lib/remoteWorkspaceProviderSync.ts
```

If remote helper changed, stop and explain why the change is necessary before continuing.

---

## Phase 6: E2E Acceptance

**Files:**
- Test: `packages/desktop/test/e2e/conversation-session/subagents/conversation-session-subagent-provider-registry-cold-start.test.ts`
- Fixture: `packages/desktop/test/e2e/fixtures/upstream/conversation-session/conversation-session-subagent-provider-registry-cold-start.json`
- Modify after green: `docs/testing/conversation-session-e2e-coverage-matrix.md`

**Interfaces:**
- Consumes: local service provider registry preflight.
- Produces: provider-visible child subagent request using alternate provider model.

- [ ] **Step 1: Re-run fixture check**

Run:

```bash
pnpm --filter @spark/desktop e2e:fixture:check -- --spec ./test/e2e/conversation-session/subagents/conversation-session-subagent-provider-registry-cold-start.test.ts
```

Expected: PASS with the known title fixture warning.

- [ ] **Step 2: Run case-local replay**

Run:

```bash
SPARK_DESKTOP_AGENT_BUILD_MODE=pnpm \
E2E_PROVIDER_REPLAY_FIXTURE_PATH=packages/desktop/test/e2e/fixtures/upstream/common.json,packages/desktop/test/e2e/fixtures/upstream/conversation-session/conversation-session-subagent-provider-registry-cold-start.json \
pnpm --filter @spark/desktop exec wdio run wdio.conf.ts --spec './test/e2e/conversation-session/subagents/conversation-session-subagent-provider-registry-cold-start.test.ts'
```

Expected after fix: PASS.

Acceptance evidence:

```text
child subagent request model = deepseek-v4-pro
parent continuation request model = deepseek-v4-flash
Agent tool block status = completed
session state = idle
queueCount = 0
```

- [ ] **Step 3: If E2E still fails, inspect runtime evidence**

Run:

```bash
rg "workspace/updateProviderRegistry|provider_not_found|e2e-deepseek-alt|deepseek-v4-pro" \
  packages/desktop/.e2e-home/.spark/cli/log \
  packages/desktop/.e2e-artifacts
```

Expected after fix:

```text
workspace/updateProviderRegistry appears before child subagent request
no provider_not_found for e2e-deepseek-alt
```

- [ ] **Step 4: Update matrix only after E2E is green**

In `docs/testing/conversation-session-e2e-coverage-matrix.md`, change I14 from:

```markdown
| I14 | failing  | SR     | The formal E2E reproduces the current defect: at cold start the CLI only has primary runtime/config and the subagent profile binds an alternate provider; the current implementation did not capture the alternate child request, and after the fix it should reach idle in the end |
```

to:

```markdown
| I14 | covered  | SR     | At cold start the CLI only has primary runtime/config and the subagent profile binds an alternate provider; the child subagent request uses the alternate provider and reaches idle in the end |
```

Do not mark `covered` before the replay passes.

---

## Phase 7: Repository Gates And Commit

**Files:**
- Existing changed files only.

**Interfaces:**
- Consumes: passing unit tests and E2E.
- Produces: a Conventional Commit containing only this bugfix and doc status update.

- [ ] **Step 1: Run required gates**

Run:

```bash
pnpm --filter @spark/desktop typecheck:e2e
pnpm typecheck
pnpm lint
git diff --check
```

Expected:

```text
typecheck:e2e exits 0
typecheck exits 0
lint exits 0
git diff --check exits 0
```

If lint exits 0 with warnings, record the warning count and verify no warning was introduced by this fix.

- [ ] **Step 2: Check staged surface**

Run:

```bash
git status --short
git diff --stat
```

Expected changed files:

```text
packages/services/src/spark-agent/zcodeAgentService.ts
packages/services/test/zcodeAgentService.providerRegistry.test.ts
docs/testing/conversation-session-e2e-coverage-matrix.md
```

`packages/ui/src/lib/remoteWorkspaceProviderSync.ts` should not appear unless a separate approved remote fix was added.

- [ ] **Step 3: Commit**

Run:

```bash
git add \
  packages/services/src/spark-agent/zcodeAgentService.ts \
  packages/services/test/zcodeAgentService.providerRegistry.test.ts \
  docs/testing/conversation-session-e2e-coverage-matrix.md
git commit -m "fix(desktop): sync provider registry before local agent sessions"
```

Omit `docs/testing/conversation-session-e2e-coverage-matrix.md` from `git add` if E2E is still red and I14 remains `failing`.

---

## Final Checklist

- [ ] Local desktop session create/resume/read/readWorkspaceState sync complete provider registry before CLI session operations.
- [ ] Provider config changes hot-push complete registry to active local workspace clients.
- [ ] Remote workspace provider registry sync implementation remains unchanged.
- [ ] Remote preflight tests still pass.
- [ ] Runtime headers path does not trigger workspace registry hot-sync.
- [ ] `Agent` tool schema and provider-visible request shape are unchanged.
- [ ] Formal E2E captures child subagent request model `deepseek-v4-pro`.
- [ ] I14 is marked `covered` only after E2E passes.
- [ ] Required typecheck/lint/diff gates pass.

## Rollback Plan

If local provider registry sync introduces startup latency or repeated protocol calls:

1. Revert only `packages/services/src/spark-agent/zcodeAgentService.ts`.
2. Keep the failing E2E and tests as evidence.
3. Re-run `packages/services/test/zcodeAgentService.providerRegistry.test.ts` to confirm the red local sync expectation returns.
4. Reconsider a narrower public `workspace/prepareProviderRegistry` protocol call, but keep remote helper untouched unless remote evidence requires a separate fix.
