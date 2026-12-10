import { resolve } from "node:path";
import { describe, expect, it, vi } from "vitest";
import {
  createSessionId,
  createToolCallId,
  SessionEventType,
  type SessionStorePort,
  type ToolPart,
} from "@spark/contracts";
import { createReadFileStatePathKey } from "../src/tool/read-file-state.js";
import { parseReadFileStateMetadata } from "../src/tool/read-file-state-metadata.js";
import type { ReadFileStateMap } from "../src/tool/types.js";
import { MemoryFileSystem } from "./memory-test-utils.js";
import { createRecordingMessageStore } from "./runtime-output-token-continuation-test-helpers.js";
import { createTestAgentRuntime } from "./test-agent-runtime.js";
import { createTestSessionEventStore } from "./test-event-store.js";
import { createTestModelFactory } from "./test-runtime-model.js";

const FULL_READ_CALL_ID = "snapshot-order-full-read";
const RANGE_READ_CALL_ID = "snapshot-order-range-read";
const FILE_CONTENT = "one\ntwo\nthree\n";
const FILE_MTIME_MS = 1;

/**
 * The full Read reads the file after the range Read is written, so what live writes last is the full view.
 * - `returns-last`: the full Read is released only after the range Read's result event has been written, and the full Read also returns later.
 * - `returns-first`: the full Read is released when the range Read's result event begins to be written, and this write waits for the full Read's result event to
 *   be written; the full Read is written later but returns first (this is how it goes when result event writes are slow).
 */
type ReturnOrder = "returns-last" | "returns-first";

/** The full Read stops at a barrier; the declaration order, write order and return order are decided by the barrier.*/
class HeldFullReadFileSystem extends MemoryFileSystem {
  constructor(
    files: Record<string, string>,
    fileMtimes: Record<string, number>,
    private readonly fullReadGate: Promise<void>,
  ) {
    super(files, fileMtimes);
  }

  // The file read snapshot requires the adapter revision; without it Read writes no metadata, and cold restore has nothing to replay.
  override async stat(request: Parameters<MemoryFileSystem["stat"]>[0]) {
    const stat = await super.stat(request);
    return {
      ...stat,
      revision: { id: `rev:${request.path}`, mtimeMs: stat.mtimeMs, sizeBytes: stat.sizeBytes },
    };
  }

  override async readTextFileRange(
    request: Parameters<MemoryFileSystem["readTextFileRange"]>[0],
  ): ReturnType<MemoryFileSystem["readTextFileRange"]> {
    if (request.limitLines === undefined) await this.fullReadGate;
    return super.readTextFileRange(request);
  }
}

function createFixture(returnOrder: ReturnOrder) {
  const sessionId = createSessionId(`read-state-snapshot-order-${returnOrder}`);
  const workingDirectory = resolve("/tmp/zcode-read-state-snapshot-order");
  const file = resolve(workingDirectory, "notes.txt");
  const store = {
    ...createRecordingMessageStore(),
    async getProjectPermission() {
      return null;
    },
  };
  const eventStore = createTestSessionEventStore();
  const releaseFullRead = Promise.withResolvers<void>();
  const fullResultAppended = Promise.withResolvers<void>();
  const append = eventStore.append.bind(eventStore);
  vi.spyOn(eventStore, "append").mockImplementation(async (event) => {
    const toolCallId = (event.payload as { toolCallId?: string }).toolCallId;
    const isResult = event.type === SessionEventType.ToolCallResult;
    if (isResult && toolCallId === RANGE_READ_CALL_ID && returnOrder === "returns-first") {
      releaseFullRead.resolve();
      await fullResultAppended.promise;
    }
    const stored = await append(event);
    if (isResult && toolCallId === RANGE_READ_CALL_ID && returnOrder === "returns-last") {
      // After the result event the executor still has to hand the result back to the caller; release in the next macrotask, and the range Read certainly returns first.
      setTimeout(releaseFullRead.resolve, 0);
    }
    if (isResult && toolCallId === FULL_READ_CALL_ID) setTimeout(fullResultAppended.resolve, 0);
    return stored;
  });
  const fileSystemPort = new HeldFullReadFileSystem(
    { [file]: FILE_CONTENT },
    { [file]: FILE_MTIME_MS },
    releaseFullRead.promise,
  );
  let requestCount = 0;
  const modelFactory = createTestModelFactory({
    async generateText() {
      requestCount += 1;
      if (requestCount === 1) {
        return {
          text: "",
          finishReason: "tool-calls",
          usage: {},
          toolCalls: [
            { id: FULL_READ_CALL_ID, name: "Read", input: { file_path: file }, blockIndex: 0 },
            {
              id: RANGE_READ_CALL_ID,
              name: "Read",
              input: { file_path: file, offset: 2, limit: 1 },
              blockIndex: 1,
            },
          ],
        };
      }
      return { text: "done", finishReason: "stop", usage: {} };
    },
  } as never);
  const buildRuntime = (events = eventStore) =>
    createTestAgentRuntime(
      sessionId,
      {
        mode: "yolo",
        modelStreaming: "off",
        titleGeneration: { enabled: false },
        workingDirectory,
      },
      {
        eventStore: events,
        fileSystemPort,
        modelFactory,
        sessionStore: store as unknown as SessionStorePort,
      },
    );
  return { buildRuntime, file, store };
}

async function readWholeFile(
  runtime: ReturnType<typeof createTestAgentRuntime>,
  file: string,
  id: string,
) {
  return runtime.getToolExecutor().execute({
    id: createToolCallId(id),
    input: { file_path: file },
    name: "Read",
  });
}

function snapshotIndexOf(part: ToolPart | undefined): number | undefined {
  if (part?.state.status !== "completed") return undefined;
  return parseReadFileStateMetadata(part.state.metadata)?.snapshotIndex;
}

describe("read file state snapshot order", () => {
  // Reason for the fix: parts are stored in declaration order before the tool starts and updated in place on completion; the order in which tool results return is also not the write order
  // (after the handler writes there are still async steps such as serialization, hooks and result events). When cold restore replays snapshots by these two orders, the full view written later in a parallel
  // Read would be overwritten by the range view, and the same full Read result would differ before and after a restart.
  it.each(["returns-last", "returns-first"] as const)(
    "restores the view of the parallel Read that wrote last when it %s",
    async (returnOrder) => {
      const fixture = createFixture(returnOrder);
      const runtime = fixture.buildRuntime();

      expect((await runtime.executeTurn("read the file twice")).response).toBe("done");

      const readParts = fixture.store.savedParts.filter(
        (part): part is ToolPart => part.type === "tool" && part.tool === "Read",
      );
      expect(readParts.map((part) => [part.callID, part.blockIndex, part.state.status])).toEqual([
        [FULL_READ_CALL_ID, 0, "completed"],
        [RANGE_READ_CALL_ID, 1, "completed"],
      ]);
      const [fullRead, rangeRead] = readParts;
      expect(typeof snapshotIndexOf(rangeRead)).toBe("number");
      expect(snapshotIndexOf(fullRead)).toBeGreaterThan(snapshotIndexOf(rangeRead) ?? Infinity);

      const live = await readWholeFile(runtime, fixture.file, "snapshot-order-live-probe");
      const resumed = fixture.buildRuntime(createTestSessionEventStore());
      await resumed.resumeFromStore();
      // Records produced by cold restore carry an in-process marker, and compaction sorts them by read time.
      const resumedState = (resumed as unknown as { readFileState: ReadFileStateMap })
        .readFileState;
      expect(resumedState.get(createReadFileStatePathKey(fixture.file))?.restoredFromSession).toBe(
        true,
      );
      const cold = await readWholeFile(resumed, fixture.file, "snapshot-order-cold-probe");

      const unchanged = { type: "file_unchanged", filePath: fixture.file };
      expect([live.output, cold.output]).toEqual([unchanged, unchanged]);
    },
  );
});
