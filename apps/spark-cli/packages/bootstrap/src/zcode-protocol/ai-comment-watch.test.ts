// v128 security proofs: a file change alone must neither send a model turn nor rewrite the source file.
// Detection stages the comment for in-app review; only Chasin's explicit approve sends anything.

import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import {
  listStagedAiComments,
  resetAiCommentWatchesForTesting,
  startAiCommentWatchForSession,
  stopAiCommentWatchForSession,
} from "./ai-comment-watch.js";
import type { ZCodeProtocolAgentServerContext } from "./server-types.js";

const waitFor = async (check: () => boolean, timeoutMs = 4000): Promise<void> => {
  const start = Date.now();
  while (!check()) {
    if (Date.now() - start > timeoutMs) throw new Error("timed out waiting for the watch");
    await new Promise((resolve) => setTimeout(resolve, 50));
  }
};

describe("AI comment watch staging (v128)", () => {
  let dir: string;
  let handleCommand: ReturnType<typeof vi.fn>;
  let context: ZCodeProtocolAgentServerContext;

  beforeEach(async () => {
    dir = await mkdtemp(join(tmpdir(), "aiwatch-stage-"));
    handleCommand = vi.fn();
    context = {
      v4Gateway: { handleCommand },
      logger: { info: vi.fn(), warn: vi.fn() },
    } as unknown as ZCodeProtocolAgentServerContext;
  });

  afterEach(async () => {
    stopAiCommentWatchForSession("s1");
    resetAiCommentWatchesForTesting();
    await rm(dir, { recursive: true, force: true });
  });

  it("stages a newly saved trigger comment and neither sends a model turn nor rewrites the file", async () => {
    startAiCommentWatchForSession({ context, root: dir, sessionId: "s1" });

    const file = join(dir, "note.ts");
    const original = "export const x = 1;\n// rename this to total AI!\n";
    // First save: snapshot only (comments present at first sight never fire).
    await writeFile(file, "export const x = 1;\n", "utf8");
    await new Promise((resolve) => setTimeout(resolve, 900));
    await writeFile(file, original, "utf8");

    await waitFor(() => listStagedAiComments(dir).length === 1);

    const staged = listStagedAiComments(dir);
    expect(staged[0]).toMatchObject({ path: file });
    expect(staged[0].comment).toMatchObject({ line: 2, kind: "act", text: "rename this to total" });

    // Proof 1: no model turn was sent by the file change.
    expect(handleCommand).not.toHaveBeenCalled();
    // Proof 2: the source file is byte-identical; the marker is still "AI!".
    expect(await readFile(file, "utf8")).toBe(original);
  });

  it("does not stage comments that already existed at watch start", async () => {
    const file = join(dir, "old.ts");
    await writeFile(file, "// legacy marker AI!\n", "utf8");
    startAiCommentWatchForSession({ context, root: dir, sessionId: "s1" });
    await new Promise((resolve) => setTimeout(resolve, 1200));
    expect(listStagedAiComments(dir)).toHaveLength(0);
    expect(handleCommand).not.toHaveBeenCalled();
  });
});

describe("AI comment review resolve (v128)", () => {
  let dir: string;
  let handleCommand: ReturnType<typeof vi.fn>;
  let context: ZCodeProtocolAgentServerContext;

  beforeEach(async () => {
    dir = await mkdtemp(join(tmpdir(), "aiwatch-resolve-"));
    handleCommand = vi.fn().mockResolvedValue({ status: "accepted" });
    context = {
      v4Gateway: { handleCommand },
      logger: { info: vi.fn(), warn: vi.fn() },
    } as unknown as ZCodeProtocolAgentServerContext;
  });

  afterEach(async () => {
    stopAiCommentWatchForSession("s1");
    resetAiCommentWatchesForTesting();
    await rm(dir, { recursive: true, force: true });
  });

  const stageOne = async (file: string, content: string): Promise<void> => {
    startAiCommentWatchForSession({ context, root: dir, sessionId: "s1" });
    await writeFile(file, "export const x = 1;\n", "utf8");
    await new Promise((resolve) => setTimeout(resolve, 900));
    await writeFile(file, content, "utf8");
    await waitFor(() => listStagedAiComments(dir).length === 1);
  };

  it("approve sends exactly the staged text with its source, settles the marker, and clears the stage", async () => {
    const { resolveAiCommentStagedForProtocol } = await import("./ai-comment-watch.js");
    const file = join(dir, "note.ts");
    await stageOne(file, "export const x = 1;\n// rename this to total AI!\n");

    const staged = listStagedAiComments(dir)[0];
    const result = await resolveAiCommentStagedForProtocol(context, {
      root: dir,
      id: staged.id,
      action: "approve",
    });

    expect(result).toEqual({ outcome: "sent" });
    expect(handleCommand).toHaveBeenCalledTimes(1);
    const command = handleCommand.mock.calls[0][0];
    expect(command.type).toBe("sendText");
    expect(command.payload).toEqual({
      text: "rename this to total",
      source: { kind: "aiComment", path: file, line: 2 },
    });
    // Marker settled to AI. and the stage cleared.
    expect(await readFile(file, "utf8")).toBe("export const x = 1;\n// rename this to total AI.\n");
    expect(listStagedAiComments(dir)).toHaveLength(0);
  });

  it("dismiss sends nothing and leaves the file byte-identical", async () => {
    const { resolveAiCommentStagedForProtocol } = await import("./ai-comment-watch.js");
    const file = join(dir, "note.ts");
    const original = "export const x = 1;\n// why twice? AI?\n";
    await stageOne(file, original);

    const staged = listStagedAiComments(dir)[0];
    const result = await resolveAiCommentStagedForProtocol(context, {
      root: dir,
      id: staged.id,
      action: "dismiss",
    });

    expect(result).toEqual({ outcome: "dismissed" });
    expect(handleCommand).not.toHaveBeenCalled();
    expect(await readFile(file, "utf8")).toBe(original);
    expect(listStagedAiComments(dir)).toHaveLength(0);
  });

  it("a rejected approve keeps the marker and the staged entry", async () => {
    const { resolveAiCommentStagedForProtocol } = await import("./ai-comment-watch.js");
    handleCommand.mockResolvedValue({ status: "rejected" });
    const file = join(dir, "note.ts");
    const original = "export const x = 1;\n// rename this AI!\n";
    await stageOne(file, original);

    const staged = listStagedAiComments(dir)[0];
    const result = await resolveAiCommentStagedForProtocol(context, {
      root: dir,
      id: staged.id,
      action: "approve",
    });

    expect(result).toEqual({ outcome: "rejected" });
    expect(await readFile(file, "utf8")).toBe(original);
    expect(listStagedAiComments(dir)).toHaveLength(1);
  });
});
