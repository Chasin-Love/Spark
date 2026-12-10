// Workspace Hook Trust end-to-end integration (docs/specs/workspace-hook-trust.md D23/D24).
// Real filesystem + real config discovery + real Trust store + the bootstrap createWorkspaceHookRuntimeSecurity assembly,
// with only a recording ExecutionPort replacing process launch:
// 1) remote workspace: Settings pretrust -> notify active sessions to reload -> Hook executes -> blocked after revoke;
// 2) replacing or deleting a trusted script mid-session: HookRunBlocked, no process created; the onError: deny guard intercepts the tool call.
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import {
  HookEventName,
  SessionEventType,
  type ExecutionPort,
  type HookInput,
  type HookRunLifecyclePayload,
  type Logger,
  type SessionEvent,
} from "@spark/contracts";
import { createConfigWithPluginMigrations } from "@spark/adapters/config";
import { InMemoryWorkspaceHookPolicyProvider, createConfiguredHookRunner } from "@spark/core";
import { buildRemoteWorkspaceIdentity } from "@spark/shared";
import { createWorkspaceHookRuntimeSecurity } from "../src/app/workspace-hook-trust.js";
import { grantWorkspaceHookTrust } from "../src/workspace-hook-trust-cli.js";
import { grantWorkspaceHookTrustForProtocol } from "../src/zcode-protocol/workspace-hook-trust.js";
import { notifyWorkspaceHookTrustGrantSessions } from "../src/zcode-protocol/server.js";

const logger: Logger = {
  debug: () => undefined,
  info: () => undefined,
  warn: () => undefined,
  error: () => undefined,
  child: () => logger,
};
const SSH = { kind: "ssh", host: "example.test", port: 22, username: "coder" } as const;
const roots: string[] = [];

afterEach(async () => {
  await Promise.all(roots.splice(0).map((path) => rm(path, { recursive: true, force: true })));
});

async function fixture(event: "SessionStart" | "PreToolUse", hook: Record<string, unknown>) {
  const root = await mkdtemp(join(tmpdir(), "zcode-hook-trust-flow-"));
  roots.push(root);
  const homeDir = join(root, "home");
  const workspace = join(root, "workspace");
  const userConfigPath = join(homeDir, ".spark", "cli", "config.json");
  await mkdir(join(homeDir, ".spark", "security"), { recursive: true });
  await mkdir(join(homeDir, ".spark", "cli"), { recursive: true });
  await mkdir(join(workspace, ".spark"), { recursive: true });
  await mkdir(join(workspace, ".git"));
  // storage.dir points at the test HOME: CLI/protocol authorization and session assembly read and write the same Trust store, never touching the real HOME.
  await writeFile(
    userConfigPath,
    JSON.stringify({ storage: { dir: join(homeDir, ".spark") }, hooks: { enabled: true, events: {} } }),
  );
  await writeFile(
    join(workspace, ".spark", "config.json"),
    JSON.stringify({ hooks: { enabled: true, events: { [event]: [{ hooks: [hook] }] } } }),
  );
  await writeFile(join(workspace, "hook.sh"), "echo one\n", "utf8");
  return { homeDir, userConfigPath, workspace };
}

async function session(input: {
  homeDir: string;
  userConfigPath: string;
  workspace: string;
  workspaceKey?: string;
}) {
  const config = await createConfigWithPluginMigrations({
    env: {},
    userConfigPath: input.userConfigPath,
    workingDirectory: input.workspace,
    ...(input.workspaceKey ? { workspaceIdentity: input.workspaceKey } : {}),
  });
  const snapshot = config.sources.project.workspaceHookSnapshot;
  if (!snapshot) throw new Error("expected workspace hook snapshot");
  const security = createWorkspaceHookRuntimeSecurity({
    homeDir: input.homeDir,
    logger,
    policyProvider: new InMemoryWorkspaceHookPolicyProvider(),
    reviewHost: { taskId: "task-1", runId: "run-1", workspaceLabel: "workspace" },
    emitReviewEvent: async () => undefined,
    runtimeRoot: { enabled: true, timeoutMs: 60_000, maxOutputBytes: 32_768 },
    sessionId: "sess-flow" as never,
    snapshot,
    userConfigPath: input.userConfigPath,
    workspaceHookTrustEnabled: true,
    ...(input.workspaceKey ? { workspaceKey: input.workspaceKey } : {}),
    workingDirectory: input.workspace,
  });
  if (!security) throw new Error("expected runtime security");
  const commands: string[] = [];
  const events: SessionEvent[] = [];
  const executionPort: ExecutionPort = {
    async run(request) {
      commands.push(
        request.command.mode === "shell"
          ? request.command.command
          : [request.command.file, ...(request.command.args ?? [])].join(" "),
      );
      const now = new Date();
      return {
        status: "completed",
        exitCode: 0,
        stdout: { text: "", bytes: 0, truncated: false },
        stderr: { text: "", bytes: 0, truncated: false },
        durationMs: 1,
        timedOut: false,
        cancelled: false,
        startedAt: now,
        completedAt: now,
      };
    },
  };
  const runner = createConfiguredHookRunner({
    config: { enabled: true, events: {}, maxOutputBytes: 32_768, timeoutMs: 60_000 },
    emitEvent: async (event) => {
      events.push(event);
    },
    executionPort,
    getWorkingDirectory: () => input.workspace,
    workspaceHookAdmission: security.admission,
    workspaceHookSnapshot: security.snapshot,
  });
  if (!runner) throw new Error("expected configured runner");
  await security.admission.activate("startup");
  return { commands, events, runner, security, snapshot };
}

function hookInput(event: HookEventName, cwd: string): HookInput {
  return {
    cwd,
    hookEventName: event,
    mode: "build",
    sessionId: "sess-flow" as never,
    source: "startup",
    timestamp: new Date().toISOString(),
    toolInput: {},
    toolName: "Write",
    traceId: "trace-flow" as never,
  } as HookInput;
}

function lastErrorCode(events: SessionEvent[]): string | undefined {
  return (events.at(-1)?.payload as HookRunLifecyclePayload | undefined)?.errorCode;
}

describe("远程工作区：Settings 预信任 → 活跃会话重载 → Hook 执行 → revoke 后阻断", () => {
  it("全链路使用 host + 执行目录作为 Trust identity，其他 host 的会话不被通知", async () => {
    const value = await fixture("SessionStart", {
      type: "process",
      command: "sh",
      args: ["hook.sh"],
    });
    const workspaceKey = buildRemoteWorkspaceIdentity(value.workspace, SSH);
    const live = await session({ ...value, workspaceKey });
    const entry = live.snapshot.hooks[0]!;
    expect(live.snapshot.workspaceIdentity).toBe(workspaceKey);
    expect(entry.scriptEntry?.state.kind).toBe("file");

    // Untrusted: blocked, no process created.
    await live.runner.run(hookInput(HookEventName.SessionStart, value.workspace), {
      matchValue: "startup",
    });
    expect(live.commands).toEqual([]);
    expect(lastErrorCode(live.events)).toBe("workspace_hooks_pending_trust");

    // Settings pretrust (the taskless protocol entry), the store written under the test HOME.
    const ref = { workspacePath: value.workspace, workspaceIdentity: workspaceKey, workspaceKey };
    await expect(
      grantWorkspaceHookTrustForProtocol(
        {
          workspace: ref,
          bundleDigest: live.snapshot.bundleDigest,
          hookDeclarationDigest: entry.hookDeclarationDigest,
        },
        {
          grant: (input) => grantWorkspaceHookTrust({ ...input, userConfigPath: value.userConfigPath }),
          policyProvider: new InMemoryWorkspaceHookPolicyProvider(),
        },
      ),
    ).resolves.toEqual({ accepted: true });

    // After the grant lands on disk, active sessions are notified to reload by Trust identity; same-path sessions on other hosts unaffected.
    const otherReload = vi.fn(async () => undefined);
    const otherKey = buildRemoteWorkspaceIdentity(value.workspace, {
      ...SSH,
      host: "other.example.test",
    });
    await notifyWorkspaceHookTrustGrantSessions({
      grantedWorkspace: ref,
      sessions: new Map([
        ["live", { workspace: ref, app: { reloadWorkspaceHookTrust: () => live.security.reloadTrust() } }],
        [
          "other",
          {
            workspace: { workspacePath: value.workspace, workspaceIdentity: otherKey, workspaceKey: otherKey },
            app: { reloadWorkspaceHookTrust: otherReload },
          },
        ],
      ]) as never,
    });
    expect(otherReload).not.toHaveBeenCalled();

    await live.runner.run(hookInput(HookEventName.SessionStart, value.workspace), {
      matchValue: "startup",
    });
    expect(live.commands).toEqual(["sh hook.sh"]);
    expect(live.events.at(-1)?.type).toBe(SessionEventType.HookRunCompleted);

    // The next dispatch after revoke is blocked, no more processes created.
    await expect(
      live.security.revokeCurrent({
        sessionId: "sess-flow",
        workspaceIdentity: workspaceKey,
        bundleDigest: live.snapshot.bundleDigest,
        hookDeclarationDigests: [entry.hookDeclarationDigest],
      }),
    ).resolves.toMatchObject({ accepted: true });
    await live.runner.run(hookInput(HookEventName.SessionStart, value.workspace), {
      matchValue: "startup",
    });
    expect(live.commands).toEqual(["sh hook.sh"]);
    expect(live.events.at(-1)?.type).toBe(SessionEventType.HookRunBlocked);
  });
});

describe("会话中替换或删除已信任脚本（真实文件系统）", () => {
  async function trustedGuard() {
    const value = await fixture("PreToolUse", {
      type: "process",
      command: "sh",
      args: ["hook.sh"],
      onError: "deny",
    });
    const live = await session(value);
    const entry = live.snapshot.hooks[0]!;
    await grantWorkspaceHookTrust({
      workspacePath: value.workspace,
      userConfigPath: value.userConfigPath,
      hookDeclarationDigests: [entry.hookDeclarationDigest],
    });
    await live.security.reloadTrust();
    const first = await live.runner.run(hookInput(HookEventName.PreToolUse, value.workspace));
    expect(live.commands).toEqual(["sh hook.sh"]);
    expect(first.permissionBehavior).toBeUndefined();
    return { ...value, ...live };
  }

  it("脚本被替换：HookRunBlocked(declaration_changed)，不创建进程，onError: deny 拦截工具", async () => {
    const value = await trustedGuard();
    await writeFile(join(value.workspace, "hook.sh"), "echo replaced\n", "utf8");
    const result = await value.runner.run(hookInput(HookEventName.PreToolUse, value.workspace));
    expect(value.commands).toEqual(["sh hook.sh"]);
    expect(value.events.at(-1)?.type).toBe(SessionEventType.HookRunBlocked);
    expect(lastErrorCode(value.events)).toBe("workspace_hook_declaration_changed");
    expect(result.permissionBehavior).toBe("deny");
  });

  it("脚本被删除：HookRunBlocked(script_unavailable)，不创建进程，onError: deny 拦截工具", async () => {
    const value = await trustedGuard();
    await rm(join(value.workspace, "hook.sh"));
    const result = await value.runner.run(hookInput(HookEventName.PreToolUse, value.workspace));
    expect(value.commands).toEqual(["sh hook.sh"]);
    expect(lastErrorCode(value.events)).toBe("workspace_hook_script_unavailable");
    expect(result.permissionBehavior).toBe("deny");
  });

  // At the discovery stage there is nothing reviewable, no way to prove the current declaration is the once-trusted one (the round-seven CR DoS); skipped as untrusted.
  it("下一个会话发现阶段脚本已删除：守卫被跳过，不启动进程，不拦截工具", async () => {
    const value = await trustedGuard();
    await rm(join(value.workspace, "hook.sh"));
    const next = await session(value);
    expect(next.snapshot.hooks[0]?.scriptEntry?.state.kind).toBe("missing");
    const result = await next.runner.run(hookInput(HookEventName.PreToolUse, value.workspace));
    expect(next.commands).toEqual([]);
    expect(lastErrorCode(next.events)).toBe("workspace_hook_script_unavailable");
    expect(result.permissionBehavior).toBeUndefined();
  });
});
