// ZP-20261110-04: for a target inside the draft directory, the Write/Edit handlers must hand the working directory to the fs port as symlinkFreeBase,
// and the adapter verifies it level by level at the write point (see adapters/tests/fs-workflow-draft-symlink.test.ts).
// An ordinary path does not carry this field, and behavior is unchanged.

import { describe, expect, it } from "vitest";
import {
  createFileSystemError,
  type FileSystemPort,
  type FileSystemWriteTextRequest,
} from "@spark/contracts";
import { editHandler } from "../src/tool/handlers/edit.js";
import { writeHandler } from "../src/tool/handlers/write.js";
import type { ToolExecutionContext } from "../src/tool/types.js";

const WORKING_DIRECTORY = "/repo/project";

describe("Write handler workflow draft symlink guard", () => {
  it("passes the working directory as symlinkFreeBase for an absolute draft path", async () => {
    const port = createRecordingPort();
    await writeHandler(
      { file_path: `${WORKING_DIRECTORY}/.spark/workflow-drafts/nightly.dwf.ts`, content: "x" },
      contextWith(port),
    );

    expect(port.writes).toHaveLength(1);
    expect(port.writes[0]?.symlinkFreeBase).toBe(WORKING_DIRECTORY);
  });

  it("passes symlinkFreeBase for a relative draft path resolved against the working directory", async () => {
    const port = createRecordingPort();
    await writeHandler(
      { file_path: ".spark/workflow-drafts/nightly.dwf.ts", content: "x" },
      contextWith(port),
    );

    expect(port.writes[0]?.symlinkFreeBase).toBe(WORKING_DIRECTORY);
  });

  it("does not pass symlinkFreeBase for an ordinary workspace path", async () => {
    const port = createRecordingPort();
    await writeHandler({ file_path: "src/index.ts", content: "x" }, contextWith(port));

    expect(port.writes).toHaveLength(1);
    expect("symlinkFreeBase" in (port.writes[0] ?? {})).toBe(false);
  });
});

// Edit and Write are both draft confirmation-exempt tools, and the write goes through writeEditResult, so the wiring needs separate protection.
// With an empty old_string and a missing file, it takes the create branch and goes straight to writing.
describe("Edit handler workflow draft symlink guard", () => {
  it("passes the working directory as symlinkFreeBase for a draft path", async () => {
    const port = createRecordingPort();
    await editHandler(
      { file_path: ".spark/workflow-drafts/nightly.dwf.ts", old_string: "", new_string: "x" },
      contextWith(port),
    );

    expect(port.writes).toHaveLength(1);
    expect(port.writes[0]?.symlinkFreeBase).toBe(WORKING_DIRECTORY);
  });

  it("does not pass symlinkFreeBase for an ordinary workspace path", async () => {
    const port = createRecordingPort();
    await editHandler(
      { file_path: "src/index.ts", old_string: "", new_string: "x" },
      contextWith(port),
    );

    expect(port.writes).toHaveLength(1);
    expect("symlinkFreeBase" in (port.writes[0] ?? {})).toBe(false);
  });
});

function notFound(path: string): never {
  throw createFileSystemError({ code: "not_found", path, message: `File not found: ${path}` });
}

function createRecordingPort(): FileSystemPort & { writes: FileSystemWriteTextRequest[] } {
  const writes: FileSystemWriteTextRequest[] = [];
  // Implements only the methods the Write/Edit handlers use; read and stat always return not_found, so the handler goes straight to writing.
  const port = {
    writes,
    async readTextFile(request: { path: string }) {
      notFound(request.path);
    },
    async stat(request: { path: string }) {
      notFound(request.path);
    },
    async writeTextFile(request: FileSystemWriteTextRequest) {
      writes.push(request);
      return { path: request.path, bytesWritten: request.content.length };
    },
  };
  return port as unknown as FileSystemPort & { writes: FileSystemWriteTextRequest[] };
}

function contextWith(fileSystemPort: FileSystemPort): ToolExecutionContext {
  return {
    toolCallId: "tool_test",
    traceId: "trace_test",
    spanId: "span_test",
    abortSignal: new AbortController().signal,
    fileSystemPort,
    readFileState: undefined,
    workingDirectory: WORKING_DIRECTORY,
    workspaceRoot: WORKING_DIRECTORY,
    sessionId: "sess_test",
    turnId: "turn_test",
  };
}
