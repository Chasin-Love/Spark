import { describe, expect, it, vi } from "vitest";
import {
  SessionEventType,
  createWorkspaceHookBundleSnapshot,
  type WorkspaceHookBundleSnapshot,
  type Logger,
} from "@spark/contracts";
import {
  InMemoryWorkspaceHookPolicyProvider,
  WorkspaceHookTrustCoordinator,
  createWorkspaceHookRuntimeAdmission,
} from "@spark/core";
import {
  WorkspaceHookReviewController,
  type WorkspaceHookReviewLifecycleEvent,
} from "../src/app/workspace-hook-review-controller.js";
import { toWorkspaceHookReviewTarget } from "../src/app/workspace-hook-review-request.js";

const WORKSPACE = "local:/workspace";
const DIGEST = "a".repeat(64);

function snapshot(
  input: {
    bundle?: string;
    enabled?: boolean;
    includeDisabledSecond?: boolean;
  } = {},
): WorkspaceHookBundleSnapshot {
  const enabled = input.enabled ?? true;
  return createWorkspaceHookBundleSnapshot({
    schemaVersion: 1,
    workspaceIdentity: WORKSPACE,
    discoveredAt: "2026-08-06T00:00:00.000Z",
    sourceFiles: [
      {
        canonicalPath: "/workspace/.spark/config.json",
        baseDir: "/workspace",
        discoveryOrder: 0,
        configFileKind: ".spark/config.json",
        explicitProjectConfig: false,
        editable: true,
        hooksRoot: { enabled: true },
      },
    ],
    hooks: [
      {
        reviewItemId: "item-0",
        event: "SessionStart",
        matcherIndex: 0,
        hookIndex: 0,
        sourceFileIndex: 0,
        sourceRelativePath: ".spark/config.json",
        matcher: "startup",
        type: "command",
        command: "echo project",
        resolvedTimeoutMs: 60_000,
        resolvedMaxOutputBytes: 32_768,
        sourceRootEnabled: enabled,
        declarationEnabled: enabled,
        runtimeHooksEnabled: true,
        configuredEnabled: enabled,
        editable: true,
        declarationDigestAlgorithm: "sha256",
        hookDeclarationDigest: DIGEST,
      },
      ...(input.includeDisabledSecond
        ? [
            {
              reviewItemId: "item-1",
              event: "UserPromptSubmit" as const,
              matcherIndex: 0,
              hookIndex: 1,
              sourceFileIndex: 0,
              sourceRelativePath: ".spark/config.json",
              matcher: null,
              type: "command" as const,
              command: "echo disabled-project",
              resolvedTimeoutMs: 60_000,
              resolvedMaxOutputBytes: 32_768,
              sourceRootEnabled: true,
              declarationEnabled: false,
              runtimeHooksEnabled: true,
              configuredEnabled: false,
              editable: true,
              declarationDigestAlgorithm: "sha256" as const,
              hookDeclarationDigest: "d".repeat(64),
            },
          ]
        : []),
    ],
    digestAlgorithm: "sha256",
    bundleDigest: input.bundle ?? "b".repeat(64),
  });
}

function fixture(
  input: {
    nextSnapshot?: WorkspaceHookBundleSnapshot;
    initialSnapshot?: WorkspaceHookBundleSnapshot;
    rebuildError?: Error;
    policyProvider?: InMemoryWorkspaceHookPolicyProvider;
    resolveTargetTrustIdentity?: (workspaceIdentity: string) => Promise<string>;
    workspaceKey?: string;
  } = {},
) {
  const coordinator = new WorkspaceHookTrustCoordinator({
    coordinatorEpoch: "epoch-1",
    ...(input.policyProvider ? { policyProvider: input.policyProvider } : {}),
  });
  coordinator.replacePersistentTrustRecords([], { status: "missing" });
  const initial = input.initialSnapshot ?? snapshot();
  let controller!: WorkspaceHookReviewController;
  const admission = createWorkspaceHookRuntimeAdmission({
    coordinator,
    enabled: true,
    ready: Promise.resolve(),
    snapshot: initial,
  });
  const events: WorkspaceHookReviewLifecycleEvent[] = [];
  const telemetry: Array<{
    message: string;
    context?: Record<string, unknown>;
  }> = [];
  const logger: Logger = {
    debug: () => undefined,
    info: (message, context) => telemetry.push({ message, context }),
    warn: () => undefined,
    error: () => undefined,
    child: () => logger,
  };
  let records: any[] = [];
  const store = {
    grant: vi.fn(async (next: any[]) => {
      records = [
        ...records.filter((record) => record.workspaceIdentity !== WORKSPACE),
        ...next,
      ];
      return { schemaVersion: 1 as const, records };
    }),
    revoke: vi.fn(async () => {
      records = [];
      return { schemaVersion: 1 as const, records };
    }),
  };
  const mutation = {
    toggle: vi.fn(async (_input, onWriteCommitted) => {
      await onWriteCommitted();
      if (input.rebuildError) throw input.rebuildError;
      return (
        input.nextSnapshot ??
        snapshot({ bundle: "c".repeat(64), enabled: false })
      );
    }),
  };
  controller = new WorkspaceHookReviewController({
    admission,
    appVersion: "1.0.0",
    coordinator,
    logger,
    host: {
      taskId: "session-1",
      runId: "run-1",
      workspaceLabel: "workspace",
      emit: async (event) => events.push(event),
    },
    mutation,
    sessionId: "session-1",
    store: Promise.resolve(store),
    ...(input.resolveTargetTrustIdentity
      ? { resolveTargetTrustIdentity: input.resolveTargetTrustIdentity }
      : {}),
    ...(input.workspaceKey ? { workspaceKey: input.workspaceKey } : {}),
  });
  return {
    admission,
    controller,
    coordinator,
    events,
    mutation,
    store,
    telemetry,
  };
}

async function pendingRequest(value: ReturnType<typeof fixture>) {
  // The real production entry of the soft gate is requestReview after the user clicks the Banner; tests must no longer build the flow via
  // the removed-wiring review() bypass, otherwise request idempotency and supervisor singleton lose coverage.
  const activation = value.admission.activate("startup");
  const current = value.admission.getCurrentSnapshot();
  await value.controller.requestReview({
    workspaceIdentity: current.workspaceIdentity,
    bundleDigest: current.bundleDigest,
  });
  await vi.waitFor(() => {
    expect(
      value.events.some(
        (event) => event.type === SessionEventType.WorkspaceHookReviewRequested,
      ),
    ).toBe(true);
  });
  const event = value.events.find(
    (candidate) =>
      candidate.type === SessionEventType.WorkspaceHookReviewRequested,
  );
  if (!event || !("request" in event.payload))
    throw new Error("expected review request");
  return { activation, request: event.payload.request };
}

describe("WorkspaceHookReviewController", () => {
  it("Settings 可为仅 configured-disabled 的未信任 Hook 按需创建审核 flow", async () => {
    const value = fixture({ initialSnapshot: snapshot({ enabled: false }) });
    const current = value.admission.getCurrentSnapshot();

    await expect(
      value.controller.requestReview({
        workspaceIdentity: current.workspaceIdentity,
        bundleDigest: current.bundleDigest,
      }),
    ).resolves.toMatchObject({ accepted: true });

    const requested = value.events.filter(
      (event) => event.type === SessionEventType.WorkspaceHookReviewRequested,
    );
    expect(requested).toHaveLength(1);
    expect(requested[0]).toEqual(
      expect.objectContaining({
        payload: {
          request: expect.objectContaining({
            items: [
              expect.objectContaining({
                configuredEnabled: false,
                reviewItemId: "item-0",
                trustState: "pending_trust",
              }),
            ],
            summary: expect.objectContaining({ pendingCount: 1 }),
          }),
        },
      }),
    );
  });

  it("按需请求遇到禁止持久信任的 policy 时立即返回精确拒绝，不等待不存在的 flow", async () => {
    const policyProvider = new InMemoryWorkspaceHookPolicyProvider();
    policyProvider.setWorkspacePolicy(WORKSPACE, {
      mode: "deny",
      reason: "managed",
      policyRevision: "rev-1",
    });
    const value = fixture({ policyProvider });
    const current = value.admission.getCurrentSnapshot();

    await expect(
      value.controller.requestReview({
        workspaceIdentity: current.workspaceIdentity,
        bundleDigest: current.bundleDigest,
      }),
    ).resolves.toEqual({
      accepted: false,
      reasonCode: "workspace_hooks_blocked_by_policy",
    });
    expect(
      value.events.filter(
        (event) => event.type === SessionEventType.WorkspaceHookReviewRequested,
      ),
    ).toHaveLength(0);
  });

  it("requestReview 连调两次复用同一 flow，不重复 emit Requested", async () => {
    const value = fixture();
    const current = value.admission.getCurrentSnapshot();
    const target = {
      workspaceIdentity: current.workspaceIdentity,
      bundleDigest: current.bundleDigest,
    };

    await expect(value.controller.requestReview(target)).resolves.toMatchObject({ accepted: true });
    await expect(value.controller.requestReview(target)).resolves.toMatchObject({ accepted: true });

    expect(
      value.events.filter((event) => event.type === SessionEventType.WorkspaceHookReviewRequested),
    ).toHaveLength(1);
  });

  it("同一 flow 的重复监管只发一次 ReviewSettled", async () => {
    vi.useFakeTimers();
    try {
      const value = fixture();
      const current = value.admission.getCurrentSnapshot();
      const target = {
        workspaceIdentity: current.workspaceIdentity,
        bundleDigest: current.bundleDigest,
      };

      await value.controller.requestReview(target);
      await value.controller.requestReview(target);
      await vi.advanceTimersByTimeAsync(11 * 60 * 1000);

      expect(
        value.events.filter(
          (event) =>
            event.type === SessionEventType.WorkspaceHookReviewSettled &&
            event.payload.state === "timed_out",
        ),
      ).toHaveLength(1);
    } finally {
      vi.useRealTimers();
    }
  });

  it("Trust 落盘后即使 deadline 抢先 resolve 也按 accepted 且只发一次 resolved Settled", async () => {
    vi.useFakeTimers();
    try {
      const value = fixture();
      const { request } = await pendingRequest(value);
      let releaseGrant!: () => void;
      const grantGate = new Promise<void>((resolve) => {
        releaseGrant = resolve;
      });
      let markGrantStarted!: () => void;
      const grantStarted = new Promise<void>((resolve) => {
        markGrantStarted = resolve;
      });
      value.store.grant.mockImplementationOnce(async (records) => {
        markGrantStarted();
        await grantGate;
        return { schemaVersion: 1 as const, records };
      });
      const target = {
        sessionId: request.sessionId,
        taskId: request.taskId,
        runId: request.runId,
        workspaceIdentity: request.workspaceIdentity,
        bundleDigest: request.bundleDigest,
        reviewFlowId: request.reviewFlowId,
        generation: request.generation,
        interactionId: request.interactionId,
      };

      const response = value.controller.respond(target, {
        action: "trust_selected",
        reviewItemIds: ["item-0"],
      });
      await grantStarted;
      await vi.advanceTimersByTimeAsync(11 * 60 * 1000);
      releaseGrant();

      await expect(response).resolves.toEqual({ accepted: true, reviewItemIds: ["item-0"] });
      expect(
        value.events.filter(
          (event) =>
            event.type === SessionEventType.WorkspaceHookReviewSettled &&
            event.payload.state === "resolved",
        ),
      ).toHaveLength(1);
    } finally {
      vi.useRealTimers();
    }
  });

  it("并发两个 respond 经 mutation queue 串行，第二个 superseded 且 Trust 只落一次", async () => {
    const value = fixture();
    const { request } = await pendingRequest(value);
    let releaseGrant!: () => void;
    const grantGate = new Promise<void>((resolve) => {
      releaseGrant = resolve;
    });
    let markGrantStarted!: () => void;
    const grantStarted = new Promise<void>((resolve) => {
      markGrantStarted = resolve;
    });
    value.store.grant.mockImplementationOnce(async (records) => {
      markGrantStarted();
      await grantGate;
      return { schemaVersion: 1 as const, records };
    });
    const target = {
      sessionId: request.sessionId,
      taskId: request.taskId,
      runId: request.runId,
      workspaceIdentity: request.workspaceIdentity,
      bundleDigest: request.bundleDigest,
      reviewFlowId: request.reviewFlowId,
      generation: request.generation,
      interactionId: request.interactionId,
    };

    const first = value.controller.respond(target, {
      action: "trust_selected",
      reviewItemIds: ["item-0"],
    });
    const second = value.controller.respond(target, {
      action: "trust_selected",
      reviewItemIds: ["item-0"],
    });
    await grantStarted;
    releaseGrant();

    await expect(first).resolves.toEqual({ accepted: true, reviewItemIds: ["item-0"] });
    await expect(second).resolves.toEqual({
      accepted: false,
      reasonCode: "workspace_hooks_review_superseded",
    });
    expect(value.store.grant).toHaveBeenCalledTimes(1);
  });

  it("记录 review request 与精确持久信任的安全 telemetry，不包含命令原文", async () => {
    const value = fixture();
    const { activation, request } = await pendingRequest(value);

    await expect(
      value.controller.respond(
        {
          sessionId: request.sessionId,
          taskId: request.taskId,
          runId: request.runId,
          workspaceIdentity: request.workspaceIdentity,
          bundleDigest: request.bundleDigest,
          reviewFlowId: request.reviewFlowId,
          generation: request.generation,
          interactionId: request.interactionId,
        },
        { action: "trust_selected", reviewItemIds: ["item-0"] },
      ),
    ).resolves.toMatchObject({ accepted: true });
    await activation;

    expect(value.telemetry.map((entry) => entry.context?.event)).toEqual(
      expect.arrayContaining([
        "workspace_hook.review_request_created",
        "workspace_hook.trust_selected",
      ]),
    );
    expect(JSON.stringify(value.telemetry)).not.toContain("echo project");
    expect(JSON.stringify(value.telemetry)).not.toContain("command");
  });

  it("Trust selected 原子写 store 后才提升 coordinator 并 resolve activation", async () => {
    const value = fixture();
    const { activation, request } = await pendingRequest(value);

    await expect(
      value.controller.respond(
        {
          sessionId: request.sessionId,
          taskId: request.taskId,
          runId: request.runId,
          ...(request.remoteSessionId
            ? { remoteSessionId: request.remoteSessionId }
            : {}),
          workspaceIdentity: request.workspaceIdentity,
          bundleDigest: request.bundleDigest,
          reviewFlowId: request.reviewFlowId,
          generation: request.generation,
          interactionId: request.interactionId,
        },
        { action: "trust_selected", reviewItemIds: ["item-0"] },
      ),
    ).resolves.toEqual({ accepted: true, reviewItemIds: ["item-0"] });
    await activation;

    expect(value.store.grant).toHaveBeenCalledTimes(1);
    expect(
      value.coordinator.evaluateSnapshot({
        snapshot: snapshot(),
      }).items[0]?.trustState,
    ).toBe("trusted_persistent");
    expect(value.events.at(-1)?.type).toBe(
      SessionEventType.WorkspaceHookAdmissionUpdated,
    );
    // Soft gate (D2): an AdmissionUpdated(pendingCount=0) is appended after settle, but it must come after ReviewSettled
    expect(value.events.map((event) => event.type)).toEqual(
      expect.arrayContaining([SessionEventType.WorkspaceHookReviewSettled]),
    );
  });

  it("只信任一行后为剩余未信任行发布下一代审核绑定，包括关闭状态的 Hook", async () => {
    const value = fixture({
      initialSnapshot: snapshot({ includeDisabledSecond: true }),
    });
    const { activation, request } = await pendingRequest(value);

    await expect(
      value.controller.respond(
        {
          sessionId: request.sessionId,
          taskId: request.taskId,
          runId: request.runId,
          workspaceIdentity: request.workspaceIdentity,
          bundleDigest: request.bundleDigest,
          reviewFlowId: request.reviewFlowId,
          generation: request.generation,
          interactionId: request.interactionId,
        },
        { action: "trust_selected", reviewItemIds: ["item-0"] },
      ),
    ).resolves.toEqual({ accepted: true, reviewItemIds: ["item-0"] });
    await activation;

    const requests = value.events.filter(
      (event) => event.type === SessionEventType.WorkspaceHookReviewRequested,
    );
    expect(requests).toHaveLength(2);
    expect(requests.at(-1)).toEqual(
      expect.objectContaining({
        payload: {
          request: expect.objectContaining({
            generation: request.generation + 1,
            summary: expect.objectContaining({ pendingCount: 1 }),
            items: [
              expect.objectContaining({
                reviewItemId: "item-0",
                trustState: "trusted_persistent",
              }),
              expect.objectContaining({
                configuredEnabled: false,
                reviewItemId: "item-1",
                trustState: "pending_trust",
              }),
            ],
          }),
        },
      }),
    );
  });

  it("stale generation response 不触发任何 Trust mutation", async () => {
    const value = fixture();
    const { request } = await pendingRequest(value);

    await expect(
      value.controller.respond(
        {
          sessionId: request.sessionId,
          taskId: request.taskId,
          runId: request.runId,
          ...(request.remoteSessionId
            ? { remoteSessionId: request.remoteSessionId }
            : {}),
          workspaceIdentity: request.workspaceIdentity,
          bundleDigest: request.bundleDigest,
          reviewFlowId: request.reviewFlowId,
          generation: request.generation + 1,
          interactionId: "stale",
        },
        { action: "trust_selected", reviewItemIds: ["item-0"] },
      ),
    ).resolves.toEqual({
      accepted: false,
      reasonCode: "workspace_hooks_review_superseded",
    });
    expect(value.store.grant).not.toHaveBeenCalled();
  });

  it("respond 对 snapshot 与 request 的 bundle digest 不一致 fail closed", async () => {
    // The Review line (the spec D5 watcher precondition): request binds the immutable snapshot bundle of that moment.
    // If the admission snapshot were replaced (currently only toggle calls refreshPendingFlow legitimately,
    // and a future hot watcher must not bypass it), authorization must not land on the new bundle declarations.
    const value = fixture();
    const { request } = await pendingRequest(value);
    value.admission.replaceSnapshot(snapshot({ bundle: "d".repeat(64) }));

    await expect(
      value.controller.respond(
        {
          sessionId: request.sessionId,
          taskId: request.taskId,
          runId: request.runId,
          ...(request.remoteSessionId
            ? { remoteSessionId: request.remoteSessionId }
            : {}),
          workspaceIdentity: request.workspaceIdentity,
          bundleDigest: request.bundleDigest,
          reviewFlowId: request.reviewFlowId,
          generation: request.generation,
          interactionId: request.interactionId,
        },
        { action: "trust_selected", reviewItemIds: ["item-0"] },
      ),
    ).resolves.toEqual({
      accepted: false,
      reasonCode: "workspace_hooks_snapshot_mismatch",
    });
    expect(value.store.grant).not.toHaveBeenCalled();
  });

  it("toggle 的 mutation mismatch 不再被误报为 config write 失败（错误归属）", async () => {
    // Bug cause: the bare catch of controller.toggle swallowed every
    // WorkspaceHookMutationError("workspace_hooks_snapshot_mismatch") the mutation port threw (say the bundle changed after review,
    // or a discovery read failure) into workspace_hooks_config_write_failed.
    // The user saw "config write failed" while the write path never ran; the real cause (mismatch) was masked,
    // and the fail-fast semantics died with it (a mismatch should prompt a refresh, not a write retry).
    const mismatchError = new Error(
      "Workspace Hook bundle changed after review",
    ) as Error & {
      name: string;
      code: string;
    };
    mismatchError.name = "WorkspaceHookMutationError";
    mismatchError.code = "workspace_hooks_snapshot_mismatch";
    const value = fixture();
    const { request } = await pendingRequest(value);
    value.mutation.toggle.mockReset();
    value.mutation.toggle.mockRejectedValueOnce(mismatchError);

    await expect(
      value.controller.toggle(
        {
          sessionId: request.sessionId,
          taskId: request.taskId,
          runId: request.runId,
          ...(request.remoteSessionId
            ? { remoteSessionId: request.remoteSessionId }
            : {}),
          workspaceIdentity: request.workspaceIdentity,
          bundleDigest: request.bundleDigest,
          reviewFlowId: request.reviewFlowId,
          generation: request.generation,
          interactionId: request.interactionId,
        },
        "item-0",
        false,
      ),
    ).resolves.toEqual({
      accepted: false,
      reasonCode: "workspace_hooks_snapshot_mismatch",
    });
  });

  it("policy 在 pending 后收紧时 grant 被显式策略拒绝而非误报存储损坏", async () => {
    // Bug cause: the respond catch-all once reported every assertPersistentTrustMutationAllowed policy
    // rejection as workspace_hooks_trust_store_corrupt ("trust store corrupt"), a wrong attribution.
    // The fix aligns with the revoke path: check the policy explicitly before grant and return a precise reasonCode.
    const policyProvider = new InMemoryWorkspaceHookPolicyProvider();
    const value = fixture({ policyProvider });
    const { request } = await pendingRequest(value);
    policyProvider.setWorkspacePolicy(WORKSPACE, {
      mode: "deny",
      reason: "managed",
      policyRevision: "rev-1",
    });

    await expect(
      value.controller.respond(
        {
          sessionId: request.sessionId,
          taskId: request.taskId,
          runId: request.runId,
          ...(request.remoteSessionId
            ? { remoteSessionId: request.remoteSessionId }
            : {}),
          workspaceIdentity: request.workspaceIdentity,
          bundleDigest: request.bundleDigest,
          reviewFlowId: request.reviewFlowId,
          generation: request.generation,
          interactionId: request.interactionId,
        },
        { action: "trust_selected", reviewItemIds: ["item-0"] },
      ),
    ).resolves.toEqual({
      accepted: false,
      reasonCode: "workspace_hooks_blocked_by_policy",
    });
    expect(value.store.grant).not.toHaveBeenCalled();
  });

  it("D23：worktree target（workspaceKey）经 resolver 归一后与 Trust identity snapshot 匹配，不再误判 mismatch", async () => {
    const WORKTREE_KEY = "/data/.spark/worktrees/3f2a/workspace";
    const resolveTargetTrustIdentity = vi.fn(async (identity: string) =>
      identity === WORKTREE_KEY ? WORKSPACE : identity,
    );
    const value = fixture({ resolveTargetTrustIdentity });
    void value.admission.activate("startup");

    await expect(
      value.controller.requestReview({
        workspaceIdentity: WORKTREE_KEY,
        bundleDigest: "b".repeat(64),
      }),
    ).resolves.toMatchObject({ accepted: true });
    await expect(
      value.controller.revokeCurrent({
        sessionId: "session-1",
        workspaceIdentity: WORKTREE_KEY,
        bundleDigest: "b".repeat(64),
        hookDeclarationDigests: [DIGEST],
      }),
    ).resolves.toMatchObject({ accepted: true });
    // What revoke writes is still the Trust identity (the source repository), not the worktree workspaceKey.
    expect(value.store.revoke).toHaveBeenCalledWith({
      workspaceIdentity: WORKSPACE,
      hookDeclarationDigests: [DIGEST],
    });
    expect(resolveTargetTrustIdentity).toHaveBeenCalledWith(WORKTREE_KEY);

    // Other paths the resolver does not recognize are still rejected as mismatch.
    await expect(
      value.controller.requestReview({
        workspaceIdentity: "/other/workspace",
        bundleDigest: "b".repeat(64),
      }),
    ).resolves.toEqual({ accepted: false, reasonCode: "workspace_hooks_snapshot_mismatch" });
  });

  it("D23：对外 request 与 AdmissionUpdated 只发会话 workspaceKey，Trust identity 只留在内部", async () => {
    const WORKTREE_KEY = "/data/.spark/worktrees/3f2a/workspace";
    const value = fixture({
      workspaceKey: WORKTREE_KEY,
      resolveTargetTrustIdentity: async (identity) =>
        identity === WORKTREE_KEY ? WORKSPACE : identity,
    });
    const activation = value.admission.activate("startup");
    // The UI Banner initiates requestReview with its own workspaceKey (the worktree path).
    await expect(
      value.controller.requestReview({
        workspaceIdentity: WORKTREE_KEY,
        bundleDigest: "b".repeat(64),
      }),
    ).resolves.toMatchObject({ accepted: true });
    await vi.waitFor(() => {
      expect(
        value.events.some((event) => event.type === SessionEventType.WorkspaceHookReviewRequested),
      ).toBe(true);
    });
    const requested = value.events.find(
      (event) => event.type === SessionEventType.WorkspaceHookReviewRequested,
    );
    if (!requested || !("request" in requested.payload)) throw new Error("expected review request");
    const request = requested.payload.request;
    // The UI matchesWorkspaceBinding compares request.workspaceIdentity with workspaceKey.
    expect(request.workspaceIdentity).toBe(WORKTREE_KEY);

    // The UI echoes request to build the respond target: the flow validates, and Trust is still written to the source-repository Trust identity.
    await expect(
      value.controller.respond(toWorkspaceHookReviewTarget(request), {
        action: "trust_selected",
        reviewItemIds: ["item-0"],
      }),
    ).resolves.toMatchObject({ accepted: true });
    await activation;
    expect(value.store.grant).toHaveBeenCalledWith([
      expect.objectContaining({ workspaceIdentity: WORKSPACE, hookDeclarationDigest: DIGEST }),
    ]);
    const admissionUpdates = value.events.filter(
      (event) => event.type === SessionEventType.WorkspaceHookAdmissionUpdated,
    );
    expect(admissionUpdates.length).toBeGreaterThan(0);
    for (const event of admissionUpdates) {
      expect(event.payload).toMatchObject({ workspaceIdentity: WORKTREE_KEY });
    }
  });

  it("Settings 可在没有 pending generation 时按当前 snapshot 精确撤销 persistent Trust", async () => {
    const value = fixture();

    await expect(
      value.controller.revokeCurrent({
        sessionId: "session-1",
        workspaceIdentity: WORKSPACE,
        bundleDigest: "b".repeat(64),
        hookDeclarationDigests: [DIGEST],
      }),
    ).resolves.toEqual({ accepted: true, reviewItemIds: ["item-0"] });
    expect(value.store.revoke).toHaveBeenCalledWith({
      workspaceIdentity: WORKSPACE,
      hookDeclarationDigests: [DIGEST],
    });
  });

  it("审核已 resolved 后 revoke 重新开启审核（当前会话可再次授权）", async () => {
    // Regression (2026-08-10 UAT): after authorization the panel resolved and closed; revoking trust at that point,
    // refreshPendingFlow returned directly on "no pending flow", leaving the current session with no re-authorization entry,
    // forcing the user to start a new conversation. Revoke semantics are revoked -> admission=pending (spec section 10.2),
    // and should re-prompt; and authorization still only completes via the review panel, with no new direct-grant bypass.
    const value = fixture();
    const { request } = await pendingRequest(value);

    // Authorize normally first, letting the flow enter resolved (the panel closed).
    await expect(
      value.controller.respond(
        {
          sessionId: request.sessionId,
          taskId: request.taskId,
          runId: request.runId,
          ...(request.remoteSessionId
            ? { remoteSessionId: request.remoteSessionId }
            : {}),
          workspaceIdentity: request.workspaceIdentity,
          bundleDigest: request.bundleDigest,
          reviewFlowId: request.reviewFlowId,
          generation: request.generation,
          interactionId: request.interactionId,
        },
        { action: "trust_selected", reviewItemIds: ["item-0"] },
      ),
    ).resolves.toMatchObject({ accepted: true });

    const requestedAfterTrust = value.events.filter(
      (event) => event.type === SessionEventType.WorkspaceHookReviewRequested,
    ).length;

    await expect(
      value.controller.revokeCurrent({
        sessionId: request.sessionId,
        taskId: request.taskId,
        runId: request.runId,
        ...(request.remoteSessionId
          ? { remoteSessionId: request.remoteSessionId }
          : {}),
        workspaceIdentity: request.workspaceIdentity,
        bundleDigest: request.bundleDigest,
        hookDeclarationDigests: [DIGEST],
      }),
    ).resolves.toMatchObject({ accepted: true });

    // A revoke must issue a fresh ReviewRequested: exactly the observable criterion of "the panel pops immediately".
    const requested = value.events.filter(
      (event) => event.type === SessionEventType.WorkspaceHookReviewRequested,
    );
    expect(requested.length).toBe(requestedAfterTrust + 1);
    expect(requested.at(-1)).toEqual(
      expect.objectContaining({
        payload: {
          request: expect.objectContaining({
            items: [expect.objectContaining({ trustState: "revoked" })],
          }),
        },
      }),
    );
  });

  it("revoke 新开的 flow 受监管：超时必须发出 ReviewSettled(timed_out)", async () => {
    // Regression (2026-08-11 UAT): the new flow triggered by revoke previously bypassed review() supervision,
    // with nobody awaiting flow.result - after the 10-minute deadline it silently settled
    // to timed_out inside the registry, the frontend never got ReviewSettled, the panel kept rendering pending,
    // and every later click was judged review_superseded by validate, leaving the panel permanently dead.
    vi.useFakeTimers();
    try {
      const value = fixture();
      const { request } = await pendingRequest(value);

      // Authorize first, letting the first flow resolve (the panel closed), reproducing the user real prior state.
      await value.controller.respond(
        {
          sessionId: request.sessionId,
          taskId: request.taskId,
          runId: request.runId,
          ...(request.remoteSessionId
            ? { remoteSessionId: request.remoteSessionId }
            : {}),
          workspaceIdentity: request.workspaceIdentity,
          bundleDigest: request.bundleDigest,
          reviewFlowId: request.reviewFlowId,
          generation: request.generation,
          interactionId: request.interactionId,
        },
        { action: "trust_selected", reviewItemIds: ["item-0"] },
      );

      await value.controller.revokeCurrent({
        sessionId: request.sessionId,
        taskId: request.taskId,
        runId: request.runId,
        ...(request.remoteSessionId
          ? { remoteSessionId: request.remoteSessionId }
          : {}),
        workspaceIdentity: request.workspaceIdentity,
        bundleDigest: request.bundleDigest,
        hookDeclarationDigests: [DIGEST],
      });

      const reopened = value.events
        .filter(
          (event) =>
            event.type === SessionEventType.WorkspaceHookReviewRequested,
        )
        .at(-1);
      expect(reopened).toBeDefined();

      // Advance past the deadline: the supervisor must notify the timed_out, so the panel can heal.
      await vi.advanceTimersByTimeAsync(11 * 60 * 1000);

      const settled = value.events.filter(
        (event) => event.type === SessionEventType.WorkspaceHookReviewSettled,
      );
      expect(settled.at(-1)).toEqual(
        expect.objectContaining({
          payload: expect.objectContaining({
            state: "timed_out",
            reasonCode: "workspace_hooks_interaction_timeout",
          }),
        }),
      );
    } finally {
      vi.useRealTimers();
    }
  });

  it("revoke during a pending review supersedes the projected generation", async () => {
    const value = fixture();
    const { request } = await pendingRequest(value);

    await expect(
      value.controller.revokeCurrent({
        sessionId: request.sessionId,
        taskId: request.taskId,
        runId: request.runId,
        ...(request.remoteSessionId
          ? { remoteSessionId: request.remoteSessionId }
          : {}),
        workspaceIdentity: request.workspaceIdentity,
        bundleDigest: request.bundleDigest,
        hookDeclarationDigests: [DIGEST],
      }),
    ).resolves.toEqual({ accepted: true, reviewItemIds: ["item-0"] });

    const requested = value.events.filter(
      (event) => event.type === SessionEventType.WorkspaceHookReviewRequested,
    );
    expect(requested).toHaveLength(2);
    expect(requested.at(-1)).toEqual(
      expect.objectContaining({
        payload: {
          request: expect.objectContaining({
            generation: request.generation + 1,
            items: [expect.objectContaining({ trustState: "revoked" })],
          }),
        },
      }),
    );
    await expect(
      value.controller.respond(
        {
          sessionId: request.sessionId,
          taskId: request.taskId,
          runId: request.runId,
          ...(request.remoteSessionId
            ? { remoteSessionId: request.remoteSessionId }
            : {}),
          workspaceIdentity: request.workspaceIdentity,
          bundleDigest: request.bundleDigest,
          reviewFlowId: request.reviewFlowId,
          generation: request.generation,
          interactionId: request.interactionId,
        },
        { action: "trust_selected", reviewItemIds: ["item-0"] },
      ),
    ).resolves.toEqual({
      accepted: false,
      reasonCode: "workspace_hooks_review_superseded",
    });
  });

  it("Settings revoke 对 stale bundle 或 snapshot 外 digest fail closed", async () => {
    const value = fixture();

    await expect(
      value.controller.revokeCurrent({
        sessionId: "session-1",
        workspaceIdentity: WORKSPACE,
        bundleDigest: "c".repeat(64),
        hookDeclarationDigests: [DIGEST],
      }),
    ).resolves.toEqual({
      accepted: false,
      reasonCode: "workspace_hooks_snapshot_mismatch",
    });
    await expect(
      value.controller.revokeCurrent({
        sessionId: "session-1",
        workspaceIdentity: WORKSPACE,
        bundleDigest: "b".repeat(64),
        hookDeclarationDigests: ["d".repeat(64)],
      }),
    ).resolves.toEqual({
      accepted: false,
      reasonCode: "workspace_hooks_snapshot_mismatch",
    });
    expect(value.store.revoke).not.toHaveBeenCalled();
  });

  it("toggle 原子写后 supersede old generation 并安装新 immutable snapshot", async () => {
    const next = snapshot({ bundle: "c".repeat(64), enabled: false });
    const value = fixture({ nextSnapshot: next });
    const { request } = await pendingRequest(value);
    const target = {
      sessionId: request.sessionId,
      taskId: request.taskId,
      runId: request.runId,
      ...(request.remoteSessionId
        ? { remoteSessionId: request.remoteSessionId }
        : {}),
      workspaceIdentity: request.workspaceIdentity,
      bundleDigest: request.bundleDigest,
      reviewFlowId: request.reviewFlowId,
      generation: request.generation,
      interactionId: request.interactionId,
    };

    const result = await value.controller.toggle(target, "item-0", false);

    expect(result.accepted).toBe(true);
    expect(value.mutation.toggle).toHaveBeenCalledWith(
      {
        snapshot: expect.objectContaining({
          bundleDigest: request.bundleDigest,
        }),
        reviewItemId: "item-0",
        enabled: false,
      },
      expect.any(Function),
    );
    expect(value.admission.getCurrentSnapshot().bundleDigest).toBe(
      next.bundleDigest,
    );
    expect(value.events.map((event) => event.type)).toContain(
      SessionEventType.WorkspaceHookReviewSuperseded,
    );
    await expect(
      value.controller.respond(target, {
        action: "trust_selected",
        reviewItemIds: ["item-0"],
      }),
    ).resolves.toEqual({
      accepted: false,
      reasonCode: "workspace_hooks_review_superseded",
    });
  });

  it("atomic write 成功但 rebuild 失败后 invalidates admission 并 fail closed", async () => {
    const value = fixture({ rebuildError: new Error("parse failed") });
    const { request } = await pendingRequest(value);
    const target = {
      sessionId: request.sessionId,
      taskId: request.taskId,
      runId: request.runId,
      ...(request.remoteSessionId
        ? { remoteSessionId: request.remoteSessionId }
        : {}),
      workspaceIdentity: request.workspaceIdentity,
      bundleDigest: request.bundleDigest,
      reviewFlowId: request.reviewFlowId,
      generation: request.generation,
      interactionId: request.interactionId,
    };

    await expect(
      value.controller.toggle(target, "item-0", false),
    ).resolves.toEqual({
      accepted: false,
      reasonCode: "workspace_hooks_config_rebuild_failed",
    });
    expect(
      value.admission.evaluateDispatch({
        reviewItemId: "item-0",
        hookDeclarationDigest: DIGEST,
      }),
    ).toEqual({
      allowed: false,
      reasonCode: "workspace_hooks_config_rebuild_failed",
    });
    expect(value.events.at(-1)).toEqual(
      expect.objectContaining({
        type: SessionEventType.WorkspaceHookReviewSettled,
        payload: expect.objectContaining({ state: "configuration_error" }),
      }),
    );
  });

  it("applyDecision 失败时 telemetry 记录 errorMessage，不再静默丢弃 cause（错误归属）", async () => {
    // Bug cause: the bare catch of respond reported every applyDecision failure as
    // trust_store_corrupt, and trustStoreFailure took no errorMessage, so the original cause
    // was dropped wholesale. Only reasonCode remained in the log, unable to distinguish a corrupt store, a coordinator error,
    // or resolveWorkspaceHookReviewDigests throwing on an unknown reviewItemId.
    // The fix: catch (error) and pass error.message through into telemetry.
    const value = fixture();
    const { request } = await pendingRequest(value);
    value.store.grant.mockReset();
    value.store.grant.mockRejectedValueOnce(
      new Error("trust store disk write failed"),
    );

    const result = await value.controller.respond(
      {
        sessionId: request.sessionId,
        taskId: request.taskId,
        runId: request.runId,
        ...(request.remoteSessionId
          ? { remoteSessionId: request.remoteSessionId }
          : {}),
        workspaceIdentity: request.workspaceIdentity,
        bundleDigest: request.bundleDigest,
        reviewFlowId: request.reviewFlowId,
        generation: request.generation,
        interactionId: request.interactionId,
      },
      { action: "trust_selected", reviewItemIds: ["item-0"] },
    );

    expect(result).toEqual({
      accepted: false,
      reasonCode: "workspace_hooks_trust_store_corrupt",
    });
    // telemetry must carry errorMessage, otherwise non-storage failures cannot be told apart when investigating.
    const failure = value.telemetry.find(
      (entry) => entry.context?.event === "workspace_hook.trust_store_failure",
    );
    expect(failure).toBeDefined();
    expect(failure?.context?.errorMessage).toBe(
      "trust store disk write failed",
    );
  });
});

/**
 * D24 (ZP-20261110-06): an entry whose entry script is unavailable has nothing reviewable.
 * Even in the same flow as other pending entries, selecting it rejects the decision wholesale and writes nothing to the store.
 */
describe("WorkspaceHookReviewController 入口脚本不可用（D24）", () => {
  it("选中入口不可用的条目时整体拒绝，不写 Trust store", async () => {
    const base = snapshot();
    const withUnavailable = createWorkspaceHookBundleSnapshot({
      ...base,
      hooks: [
        ...base.hooks,
        {
          ...base.hooks[0]!,
          reviewItemId: "item-1",
          hookIndex: 1,
          command: "./missing.sh",
          scriptEntry: { path: "missing.sh", state: { kind: "missing" } },
          hookDeclarationDigest: "e".repeat(64),
        },
      ],
    });
    const value = fixture({ initialSnapshot: withUnavailable });
    const { request } = await pendingRequest(value);
    expect(request.summary.pendingCount).toBe(1);
    expect(request.items.find((item) => item.reviewItemId === "item-1")?.trustState).toBe(
      "blocked_untrusted",
    );

    await expect(
      value.controller.respond(toWorkspaceHookReviewTarget(request), {
        action: "trust_selected",
        reviewItemIds: ["item-0", "item-1"],
      }),
    ).resolves.toEqual({ accepted: false, reasonCode: "workspace_hook_script_unavailable" });
    expect(value.store.grant).not.toHaveBeenCalled();
  });
});
