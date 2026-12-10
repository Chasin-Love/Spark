// session/releaseUnderDirectory (docs/git/worktree.md section 8.3): the CLI is the sole adjudicator of resident sessions and their busyness.
// Before deleting a managed worktree, Host uses it to unload all resident sessions whose cwd is inside the worktree: when any session is busy, none unload.
import { join } from "node:path";
import { describe, expect, it, vi } from "vitest";
import { forgeProtocolMethods, type ForgeProtocolMessage } from "@spark/shared";
import { ForgeProtocolAgentServer } from "../src/forge-protocol/server.js";
import { createFakeApp } from "./helpers/fake-forge-app.js";

const PROJECT = join("/fixture", "repo");
const WORKTREE = join("/fixture", "worktrees", "3f2a", "repo");

async function request(server: ForgeProtocolAgentServer, method: string, params: unknown) {
  const response = await server.handleMessage({ id: 1, method, params } as ForgeProtocolMessage);
  if (!response || !("result" in response)) throw new Error(JSON.stringify(response));
  return response.result;
}

/** Two sessions: one cwd in a worktree subdirectory, one in the project main directory. */
async function boot() {
  const apps: Array<ReturnType<typeof createFakeApp>> = [];
  const server = new ForgeProtocolAgentServer({
    createSparkApp: (options) => {
      const app = createFakeApp(options);
      apps.push(app);
      return app;
    },
  });
  await request(server, forgeProtocolMethods.sessionCreate, {
    workspace: { workspacePath: join(WORKTREE, "packages", "ui"), workspaceKey: PROJECT },
  });
  await request(server, forgeProtocolMethods.sessionCreate, {
    workspace: { workspacePath: PROJECT, workspaceKey: PROJECT },
  });
  const [inWorktree, inProject] = apps as [
    ReturnType<typeof createFakeApp>,
    ReturnType<typeof createFakeApp>,
  ];
  return { server, inWorktree, inProject };
}

describe("session/releaseUnderDirectory", () => {
  it("只卸载 cwd 位于目录内的空闲会话", async () => {
    const { server, inWorktree, inProject } = await boot();
    const closeWorktree = vi.spyOn(inWorktree, "close");
    const closeProject = vi.spyOn(inProject, "close");
    expect(
      await request(server, forgeProtocolMethods.sessionReleaseUnderDirectory, {
        directory: WORKTREE,
      }),
    ).toEqual({ released: [inWorktree.sessionId], busy: [] });
    expect(closeWorktree).toHaveBeenCalled();
    expect(closeProject).not.toHaveBeenCalled();
  });

  it("任一会话忙时全部不卸载，返回忙的会话", async () => {
    const { server, inWorktree } = await boot();
    const close = vi.spyOn(inWorktree, "close");
    vi.spyOn(inWorktree.runtime, "hasResidencyBlockingWork").mockReturnValue(true);
    expect(
      await request(server, forgeProtocolMethods.sessionReleaseUnderDirectory, {
        directory: WORKTREE,
      }),
    ).toEqual({ released: [], busy: [inWorktree.sessionId] });
    expect(close).not.toHaveBeenCalled();
  });

  it("目录内没有驻留会话时返回空结果", async () => {
    const { server } = await boot();
    expect(
      await request(server, forgeProtocolMethods.sessionReleaseUnderDirectory, {
        directory: join("/fixture", "worktrees", "9999", "repo"),
      }),
    ).toEqual({ released: [], busy: [] });
  });
});
