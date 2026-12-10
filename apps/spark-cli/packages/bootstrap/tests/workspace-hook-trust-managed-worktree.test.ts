// CLI-side Hook Trust identity integration (docs/specs/workspace-hook-trust.md D23, docs/git/worktree.md section 6.2).
// A real git temp repository + a SPARK_DATA_BASE_DIR temp directory, building a managed worktree in the <dataBaseDir>/.spark/worktrees/<4hex>/<repo>
// layout, verifying the Trust CLI, protocol grants and active-session reload all work by Trust identity.
import { execFile } from "node:child_process";
import { mkdir, mkdtemp, realpath, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { promisify } from "node:util";
import { afterEach, describe, expect, it, vi } from "vitest";
import { InMemoryWorkspaceHookPolicyProvider } from "@spark/core";
import { buildRemoteWorkspaceIdentity } from "@spark/shared";
import {
  grantWorkspaceHookTrust,
  inspectWorkspaceHookTrust,
} from "../src/workspace-hook-trust-cli.js";
import { grantWorkspaceHookTrustForProtocol } from "../src/forge-protocol/workspace-hook-trust.js";
import { notifyWorkspaceHookTrustGrantSessions } from "../src/forge-protocol/server.js";

const execFileAsync = promisify(execFile);
const roots: string[] = [];
const BUCKET = "3f2a";
const REPO = "repo";

afterEach(async () => {
  vi.unstubAllEnvs();
  await Promise.all(roots.splice(0).map((path) => rm(path, { recursive: true, force: true })));
});

async function git(cwd: string, ...args: string[]): Promise<void> {
  await execFileAsync(
    "git",
    ["-c", "user.name=Forge Test", "-c", "user.email=test@example.com", ...args],
    { cwd },
  );
}

async function fixture() {
  // The resolver judges by realpath; the macOS temp directory is a symlink, so the fixture uniformly uses realpath.
  const root = await realpath(await mkdtemp(join(tmpdir(), "forge-hook-trust-worktree-")));
  roots.push(root);
  const source = join(root, "projects", REPO);
  const dataBaseDir = join(root, "data");
  const worktree = join(dataBaseDir, ".spark", "worktrees", BUCKET, REPO);
  const userConfigPath = join(root, "config.json");
  await writeFile(
    userConfigPath,
    JSON.stringify({
      storage: { dir: join(root, "user-data") },
      hooks: { enabled: true, events: {} },
    }),
  );
  await mkdir(join(source, ".spark"), { recursive: true });
  await writeFile(
    join(source, ".spark", "config.json"),
    JSON.stringify({
      hooks: {
        enabled: true,
        events: {
          SessionStart: [
            { matcher: "startup", hooks: [{ type: "command", command: "./start.sh" }] },
          ],
        },
      },
    }),
  );
  // The entry script must exist to be authorized (D24); committed with the repository, identical content in the worktree, identical digest.
  await writeFile(join(source, "start.sh"), "echo start\n");
  await git(source, "init", "-q");
  await git(source, "add", ".");
  await git(source, "commit", "-q", "-m", "init");
  await mkdir(join(dataBaseDir, ".spark", "worktrees", BUCKET), { recursive: true });
  await git(source, "worktree", "add", "-q", "--detach", worktree);
  const env = { SPARK_DATA_BASE_DIR: dataBaseDir };
  return { dataBaseDir, env, root, source, userConfigPath, worktree };
}

async function trustSourceHook(value: Awaited<ReturnType<typeof fixture>>) {
  const pending = await inspectWorkspaceHookTrust({
    workspacePath: value.source,
    userConfigPath: value.userConfigPath,
    env: value.env,
  });
  const digest = pending.items[0]!.hookDeclarationDigest;
  await grantWorkspaceHookTrust({
    workspacePath: value.source,
    userConfigPath: value.userConfigPath,
    env: value.env,
    hookDeclarationDigests: [digest],
  });
  return digest;
}

describe("Workspace Hook Trust：受管 worktree 继承源仓库", () => {
  it("源仓库已有 Trust record 时，worktree 中同一声明直接 trusted，identity 为源仓库路径", async () => {
    const value = await fixture();
    const digest = await trustSourceHook(value);

    const status = await inspectWorkspaceHookTrust({
      workspacePath: value.worktree,
      userConfigPath: value.userConfigPath,
      env: value.env,
    });
    expect(status.workspacePath).toBe(value.worktree);
    expect(status.workspaceIdentity).toBe(value.source);
    expect(status.reasonCode).toBe("workspace_hooks_trusted_persistent");
    expect(status.items).toEqual([
      expect.objectContaining({ hookDeclarationDigest: digest, trustState: "trusted_persistent" }),
    ]);
  });

  it("伪造 gitdir 反向链接时不继承，worktree 中该声明回到 pending", async () => {
    const value = await fixture();
    await trustSourceHook(value);
    await writeFile(
      join(value.source, ".git", "worktrees", REPO, "gitdir"),
      `${join(value.root, "elsewhere", ".git")}\n`,
    );

    const status = await inspectWorkspaceHookTrust({
      workspacePath: value.worktree,
      userConfigPath: value.userConfigPath,
      env: value.env,
    });
    expect(status.workspaceIdentity).toBe(value.worktree);
    expect(status.reasonCode).toBe("workspace_hooks_pending_trust");
  });

  it("路径一致的远程 identity 原样作为 Trust identity，不做本地解析", async () => {
    const value = await fixture();
    const identity = buildRemoteWorkspaceIdentity(value.worktree, {
      kind: "ssh",
      host: "example.test",
      port: 22,
      username: "coder",
    });
    const status = await inspectWorkspaceHookTrust({
      workspacePath: value.worktree,
      workspaceIdentity: identity,
      userConfigPath: value.userConfigPath,
      env: value.env,
    });
    expect(status.workspaceIdentity).toBe(identity);
  });

  // CR-01 regression: a bare path already authorized in a standalone store; a remote identity with a mismatched path once fell back to the bare path and hit directly.
  it("远程 identity 不命中本地裸路径或源仓库的已有授权", async () => {
    const value = await fixture();
    const digest = await trustSourceHook(value);
    const ssh = { kind: "ssh", host: "example.test", port: 22, username: "coder" } as const;
    const server = { kind: "server", serverId: "example-server", url: "https://example.com" } as const;
    const cases = [
      { workspacePath: value.source, identity: buildRemoteWorkspaceIdentity("/workspace/repo", ssh) },
      { workspacePath: value.source, identity: buildRemoteWorkspaceIdentity("/workspace/repo", server) },
      {
        workspacePath: value.source,
        identity: buildRemoteWorkspaceIdentity(`${value.source}/../${REPO}`, server),
      },
      { workspacePath: value.worktree, identity: buildRemoteWorkspaceIdentity("/workspace/repo", ssh) },
      { workspacePath: value.source, identity: buildRemoteWorkspaceIdentity(value.source, ssh) },
    ];
    const identities = new Set<string>();
    for (const { workspacePath, identity } of cases) {
      const status = await inspectWorkspaceHookTrust({
        workspacePath,
        workspaceIdentity: identity,
        userConfigPath: value.userConfigPath,
        env: value.env,
      });
      expect(status.workspaceIdentity).not.toBe(value.source);
      expect(status.workspaceIdentity).not.toBe(value.worktree);
      expect(status.items).toEqual([
        expect.objectContaining({ hookDeclarationDigest: digest, trustState: "pending_trust" }),
      ]);
      identities.add(status.workspaceIdentity);
    }
    // ssh and server share no record; the same execution directory on the same host gets the same key.
    expect(identities).toEqual(
      new Set([
        buildRemoteWorkspaceIdentity(value.source, ssh),
        buildRemoteWorkspaceIdentity(value.source, server),
        buildRemoteWorkspaceIdentity(value.worktree, ssh),
      ]),
    );
  });

  it("协议授予在 worktree 中按 Trust identity 评估 policy 并写入源仓库 record", async () => {
    const value = await fixture();
    vi.stubEnv("SPARK_DATA_BASE_DIR", value.dataBaseDir);
    const pending = await inspectWorkspaceHookTrust({
      workspacePath: value.worktree,
      userConfigPath: value.userConfigPath,
      env: value.env,
    });
    const policyProvider = new InMemoryWorkspaceHookPolicyProvider({
      mode: "user_decides",
      policyRevision: "test:user-decides:v1",
    });
    const getPolicy = vi.spyOn(policyProvider, "getPolicy");
    const grant = vi.fn((input: Parameters<typeof grantWorkspaceHookTrust>[0]) =>
      grantWorkspaceHookTrust({ ...input, userConfigPath: value.userConfigPath }),
    );

    await expect(
      grantWorkspaceHookTrustForProtocol(
        {
          workspace: { workspacePath: value.worktree, workspaceKey: value.worktree },
          bundleDigest: pending.bundleDigest!,
          hookDeclarationDigest: pending.items[0]!.hookDeclarationDigest,
        },
        { grant, policyProvider },
      ),
    ).resolves.toEqual({ accepted: true });
    expect(getPolicy).toHaveBeenCalledWith(value.source);
    const sourceStatus = await inspectWorkspaceHookTrust({
      workspacePath: value.source,
      userConfigPath: value.userConfigPath,
      env: value.env,
    });
    expect(sourceStatus.reasonCode).toBe("workspace_hooks_trusted_persistent");
  });

  it("Trust 授予通知同一 Trust identity 下的源仓库与 worktree session，跳过无关 workspace", async () => {
    const value = await fixture();
    vi.stubEnv("SPARK_DATA_BASE_DIR", value.dataBaseDir);
    const session = (workspacePath: string) => {
      const reload = vi.fn(async () => undefined);
      return {
        reload,
        record: {
          app: { reloadWorkspaceHookTrust: reload },
          workspace: { workspaceKey: workspacePath, workspacePath },
        } as never,
      };
    };
    const inSource = session(value.source);
    const inWorktree = session(value.worktree);
    const other = session(join(value.root, "other"));

    await notifyWorkspaceHookTrustGrantSessions({
      grantedWorkspace: { workspaceKey: value.source, workspacePath: value.source },
      sessions: new Map([
        ["s-source", inSource.record],
        ["s-worktree", inWorktree.record],
        ["s-other", other.record],
      ]),
    });
    expect(inSource.reload).toHaveBeenCalledTimes(1);
    expect(inWorktree.reload).toHaveBeenCalledTimes(1);
    expect(other.reload).not.toHaveBeenCalled();
  });
});
