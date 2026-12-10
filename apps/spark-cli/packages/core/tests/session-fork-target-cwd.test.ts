// A stable fork into a managed worktree under the same workspace (forkAssistant.targetCwd, docs/git/worktree.md §8.2).
// Only verifies core's child-construction contract: cwd takes the target value, workspaceID follows the parent session, permissions migrate,
// worktree_creation is appended after the fork separator marker, and behavior is unchanged without a target.
import { describe, expect, it } from "vitest";
import type {
  MessageId,
  MessagePart,
  MessageWithParts,
  SessionId,
  SessionInfo,
  SessionStorePort,
} from "@spark/contracts";
import { forkStableConversationAtMessage } from "../src/runtime/methods/session-fork.js";

const SESSION_ID = "sess_target_ws_parent" as SessionId;
const WORKTREE_CREATION = {
  path: "/workspace/worktrees/3f2a/source",
  sha: "9e6d2f72d4",
  ref: null,
  output: "Preparing worktree (detached HEAD 9e6d2f7)\n",
};
const SOURCE_DIRECTORY = "/workspace/source";
const TARGET_DIRECTORY = "/workspace/worktrees/3f2a/source";

function textPart(messageId: MessageId, text: string): MessagePart {
  return {
    id: `part_${messageId}` as MessagePart["id"],
    sessionID: SESSION_ID,
    messageID: messageId,
    type: "text",
    text,
  };
}

const user: MessageWithParts = {
  info: {
    id: "msg_target_ws_user" as MessageId,
    sessionID: SESSION_ID,
    role: "user",
    time: { created: 1 },
    agent: "spark-agent",
    modelSelection: { modelId: "glm-4-air" as never, providerId: "glm" as never },
    tools: {},
  },
  parts: [textPart("msg_target_ws_user" as MessageId, "question")],
};

const assistant: MessageWithParts = {
  info: {
    id: "msg_target_ws_assistant" as MessageId,
    sessionID: SESSION_ID,
    role: "assistant",
    time: { created: 2, completed: 3 },
    parentID: "msg_target_ws_user" as MessageId,
    agent: "spark-agent",
    cost: 0,
    mode: "build",
    modelId: "glm-4-air" as never,
    path: { cwd: SOURCE_DIRECTORY, root: SOURCE_DIRECTORY },
    providerId: "glm" as never,
    tokens: { cache: { read: 0, write: 0 }, input: 0, output: 0, reasoning: 0, total: 0 },
  },
  parts: [textPart("msg_target_ws_assistant" as MessageId, "answer")],
};

const target = {
  productTurnId: "product-target-ws",
  transcriptTurnId: "turn-target-ws",
  orderedMessageIds: [String(user.info.id), String(assistant.info.id)],
  boundaryMessageId: String(assistant.info.id),
};

function parentSession(): SessionInfo {
  return {
    directory: SOURCE_DIRECTORY,
    id: SESSION_ID,
    path: SOURCE_DIRECTORY,
    projectID: "workspace-source",
    slug: "parent-target-ws",
    taskType: "interactive",
    permission: {
      version: 1,
      scope: "session",
      mode: "build",
      allow: [{ toolName: "Edit", ruleContent: `${SOURCE_DIRECTORY}/src/a.ts` }],
      deny: [{ toolName: "Bash", ruleContent: "rm:*" }],
    },
    time: { created: 1, updated: 1 },
    title: "parent",
    version: "test",
  } as SessionInfo;
}

function forkRuntime(parent: SessionInfo) {
  const bundles: Array<Parameters<NonNullable<SessionStorePort["commitForkBundle"]>>[0]> = [];
  const runtime = {
    appendEvent: async () => undefined,
    config: { agentName: "spark-agent", mode: "build" },
    createEvent: (_type: unknown, payload: Record<string, unknown>) => ({ payload }),
    getSessionModelSelection: () => ({ modelId: "glm-4-air", providerId: "glm" }),
    rootTraceContext: { traceId: "trace_target_workspace" },
    sessionId: SESSION_ID,
    sessionStore: {
      async commitForkBundle(bundle) {
        bundles.push(bundle);
        return bundle.child as SessionInfo;
      },
      async getSession() {
        return parent;
      },
      async messages() {
        return [user, assistant];
      },
    } satisfies Partial<SessionStorePort>,
    workingDirectory: parent.directory,
    workspaceRoot: parent.directory,
  };
  return { bundles, runtime };
}

describe("stable fork 到受管 worktree cwd", () => {
  it("child 的 id/directory/path/projectID 取目标值，workspaceID 沿用父会话，allow 规则不跨目录", async () => {
    const parent = parentSession();
    const parentPermissionBefore = structuredClone(parent.permission);
    const { bundles, runtime } = forkRuntime(parent);

    const result = await forkStableConversationAtMessage.call(runtime as never, {
      forkedSessionId: "sess_target_ws_child" as SessionId,
      goalBoundary: { kind: "none" },
      sourceCommandId: "cmd-target-ws",
      target,
      targetCwd: {
        directory: TARGET_DIRECTORY,
        // bootstrap derives by the path mapped back to the source repository, and shares permission records with the parent project (§6.6.3).
        projectID: "workspace-source" as never,
        worktreeCreation: WORKTREE_CREATION,
      },
    });

    expect(result.forkedSessionId).toBe("sess_target_ws_child");
    // conversation-only: no rollback and no restoring of any checkpoint.
    expect(result.restoredFiles).toEqual([]);
    const child = bundles[0]!.child;
    expect(child).toMatchObject({
      id: "sess_target_ws_child",
      parentID: SESSION_ID,
      taskType: "fork",
      directory: TARGET_DIRECTORY,
      path: TARGET_DIRECTORY,
      projectID: "workspace-source",
    });
    expect(child.workspaceID).toBeUndefined();
    // The allow rule is bound to the parent directory path and does not enter the child; deny can only tighten, and mode/scope/version are independent of the path.
    expect(child.permission).toEqual({
      version: 1,
      scope: "session",
      mode: "build",
      deny: [{ toolName: "Bash", ruleContent: "rm:*" }],
    });
    expect(parent.permission).toEqual(parentPermissionBefore);
    expect(bundles[0]!.commandFact.ack.result).toEqual({
      type: "forkAssistant",
      sessionId: "sess_target_ws_child",
    });
    const copiedTexts = bundles[0]!.messages.flatMap((message) =>
      message.parts.flatMap((part) => (part.type === "text" ? [part.text] : [])),
    );
    expect(copiedTexts).toEqual(expect.arrayContaining(["question", "answer"]));
    expect(bundles[0]!.messages.every((message) => message.info.sessionID === child.id)).toBe(true);
    // After the fork separator marker, "worktree created" is appended, in the same host message as session_fork.
    const timelineParts = bundles[0]!.messages.flatMap((message) =>
      message.parts.flatMap((part) => (part.type === "timeline" ? [part] : [])),
    );
    expect(timelineParts.map((part) => part.timelineType)).toEqual([
      "session_fork",
      "worktree_creation",
    ]);
    expect(timelineParts[1]).toMatchObject({
      display: "worklog",
      worktreeCreation: WORKTREE_CREATION,
    });
    expect(timelineParts[0]!.messageID).toBe(timelineParts[1]!.messageID);
  });

  it("不带 targetCwd 时 child 原样沿用父会话目录身份与权限，不追加 worktree 标记", async () => {
    const parent = parentSession();
    const { bundles, runtime } = forkRuntime(parent);
    await forkStableConversationAtMessage.call(runtime as never, {
      goalBoundary: { kind: "none" },
      sourceCommandId: "cmd-parent-ws",
      target,
    });
    expect(bundles[0]!.child).toMatchObject({
      directory: SOURCE_DIRECTORY,
      path: SOURCE_DIRECTORY,
      projectID: "workspace-source",
      permission: parent.permission,
    });
    const timelineTypes = bundles[0]!.messages.flatMap((message) =>
      message.parts.flatMap((part) => (part.type === "timeline" ? [part.timelineType] : [])),
    );
    expect(timelineTypes).toEqual(["session_fork"]);
  });
});
