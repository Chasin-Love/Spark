import { describe, expect, it, vi } from "vitest";
import type { ReadTextOutput } from "@spark/contracts";
import type { RuntimeMessageEntry } from "../src/agent/message-history.js";
import {
  buildPostCompactFileRestore,
  replaceReadFileStateAfterCompact,
  type PostCompactFileRead,
} from "../src/runtime/helpers/compact-post-reminders.js";
import { READ_FILE_UNCHANGED_STUB } from "../src/tool/handlers/read-text.js";
import { createReadFileStatePathKey } from "../src/tool/read-file-state.js";
import type { ReadFileStateEntry, ReadFileStateMap } from "../src/tool/types.js";

const root = "/tmp/zcode-post-compact-file-restore";

describe("post-compact file restore", () => {
  it("re-reads Read, Write and Edit records and skips other writers and excluded paths", async () => {
    const files = {
      read: `${root}/src/read.ts`,
      written: `${root}/src/written.ts`,
      edited: `${root}/src/edited.ts`,
      bashBackfill: `${root}/src/bash.ts`,
      seeded: `${root}/memory/MEMORY.md`,
      draft: `${root}/.spark/workflows/draft.js`,
      plan: `${root}/.spark/plans/plan-session.md`,
      instructions: `${root}/AGENTS.md`,
      codexMemory: "/Users/dev/.codex/memories/note.md",
      superpowersPlan: `${root}/docs/superpowers/plans/plan.md`,
      git: `${root}/.git/config`,
    };
    const readFileState = createState([
      entry(files.read, { mtimeMs: 9, sourceTool: "Read" }),
      entry(files.written, { mtimeMs: 8, sourceTool: "Write" }),
      entry(files.edited, { mtimeMs: 7, sourceTool: "Edit" }),
      entry(files.bashBackfill, { mtimeMs: 20 }),
      entry(files.seeded, { mtimeMs: 20, seededFromContext: true }),
      entry(files.draft, { mtimeMs: 20, sourceTool: "CreateWorkflow" }),
      entry(files.plan, { mtimeMs: 20, sourceTool: "Read" }),
      entry(files.instructions, { mtimeMs: 20, sourceTool: "Read" }),
      entry(files.codexMemory, { mtimeMs: 20, sourceTool: "Read" }),
      entry(files.superpowersPlan, { mtimeMs: 20, sourceTool: "Read" }),
      entry(files.git, { mtimeMs: 20, sourceTool: "Read" }),
    ]);
    const readFiles = vi.fn(perFile(async (filePath) => textRead(filePath, `disk ${filePath}`)));

    const restore = await buildPostCompactFileRestore({
      excludedPaths: [files.plan, files.instructions],
      readFiles,
      readFileState,
    });

    // Get all candidates at once, so the read permission rules need to be loaded only once.
    expect(readFiles.mock.calls.map(([paths]) => paths)).toEqual([
      [files.read, files.written, files.edited],
    ]);
    // What is added back is the current content on disk, not the cached view in the read state.
    expect(restore.entries.map(attachmentText)).toEqual([
      ...restoredText(files.read, `1\tdisk ${files.read}`),
      ...restoredText(files.written, `1\tdisk ${files.written}`),
      ...restoredText(files.edited, `1\tdisk ${files.edited}`),
    ]);
    expect(restore.entries.every(isFileRestoreAttachment)).toBe(true);
    expect(restore.readFileStateEntries.map((restored) => restored.path)).toEqual([
      files.read,
      files.written,
      files.edited,
    ]);
    expect(readFileState.size).toBe(11);
  });

  it("reads range records as the whole current file and records full views", async () => {
    const file = `${root}/src/range.ts`;
    const readFileState = createState([
      entry(file, { content: "two", limit: 1, offset: 2, sourceTool: "Read" }),
    ]);

    const restore = await buildPostCompactFileRestore({
      readFiles: perFile(async (filePath) => textRead(filePath, "one\ntwo\nthree")),
      readFileState,
    });

    expect(restore.entries.map(attachmentText)).toEqual(
      restoredText(file, "1\tone\n2\ttwo\n3\tthree"),
    );
    expect(restore.readFileStateEntries).toEqual([
      expect.objectContaining({
        content: "one\ntwo\nthree",
        isPartialView: false,
        path: file,
        sourceTool: "Read",
      }),
    ]);
  });

  it("uses the Read tool result text for the restored body", async () => {
    const file = `${root}/src/empty.ts`;
    const restore = await buildPostCompactFileRestore({
      readFiles: perFile(async (filePath) =>
        textRead(filePath, "", { numLines: 0, startLine: 1, totalLines: 0 }),
      ),
      readFileState: createState([entry(file, { sourceTool: "Read" })]),
    });

    expect(restore.entries.map(attachmentText)).toEqual(
      restoredText(
        file,
        "<system-reminder>Warning: the file exists but the contents are empty.</system-reminder>",
      ),
    );
  });

  it("skips files Read in the preserved segment unless that Read returned file_unchanged", async () => {
    const preservedFile = `${root}/src/preserved.ts`;
    const unchangedFile = `${root}/src/unchanged.ts`;
    const preservedEntries: RuntimeMessageEntry[] = [
      {
        message: {
          role: "assistant",
          content: "",
          toolCalls: [
            { id: "read-preserved", input: { file_path: preservedFile }, name: "Read" },
            { id: "read-unchanged", input: { file_path: unchangedFile }, name: "Read" },
          ],
        },
      },
      {
        message: {
          role: "tool",
          content: "1\texport const preserved = 1;",
          toolCallId: "read-preserved",
          toolName: "Read",
        },
      },
      {
        message: {
          role: "tool",
          content: READ_FILE_UNCHANGED_STUB,
          toolCallId: "read-unchanged",
          toolName: "Read",
        },
      },
    ];
    const readFiles = vi.fn(perFile(async (filePath) => textRead(filePath, "current")));

    await buildPostCompactFileRestore({
      preservedEntries,
      readFiles,
      readFileState: createState([
        entry(preservedFile, { mtimeMs: 2, sourceTool: "Read" }),
        entry(unchangedFile, { mtimeMs: 1, sourceTool: "Read" }),
      ]),
    });

    expect(readFiles.mock.calls.map(([paths]) => paths)).toEqual([[unchangedFile]]);
  });

  it("selects the five newest records before reading and lets skipped files keep their slot", async () => {
    const live = (name: string, mtimeMs: number, readAtMs: number) =>
      entry(`${root}/src/${name}.ts`, { mtimeMs, readAt: new Date(readAtMs), sourceTool: "Read" });
    const readFileState = createState([
      live("oldest", 1, 900),
      live("missing", 60, 10),
      live("newest", 70, 10),
      // Records recovered by cold restore are sorted by read time, regardless of mtimeMs.
      entry(`${root}/src/resumed.ts`, {
        mtimeMs: 1,
        readAt: new Date(65),
        restoredFromSession: true,
        sourceTool: "Read",
      }),
      // When mtimeMs is missing, the read time is used.
      entry(`${root}/src/no-mtime.ts`, { readAt: new Date(50), sourceTool: "Edit" }),
      live("fifth", 40, 10),
      live("sixth", 30, 10),
    ]);
    const readFiles = vi.fn(
      perFile(
        async (filePath): Promise<PostCompactFileRead> =>
          filePath.endsWith("missing.ts") ? { type: "skipped" } : textRead(filePath, filePath),
      ),
    );

    const restore = await buildPostCompactFileRestore({ readFiles, readFileState });

    expect(readFiles.mock.calls.map(([paths]) => paths)).toEqual([
      [
        `${root}/src/newest.ts`,
        `${root}/src/resumed.ts`,
        `${root}/src/missing.ts`,
        `${root}/src/no-mtime.ts`,
        `${root}/src/fifth.ts`,
      ],
    ]);
    expect(restore.readFileStateEntries.map((restored) => restored.path)).toEqual([
      `${root}/src/newest.ts`,
      `${root}/src/resumed.ts`,
      `${root}/src/no-mtime.ts`,
      `${root}/src/fifth.ts`,
    ]);
  });

  it("references files over the per-file token cap and records them as partial views", async () => {
    const capped = `${root}/src/capped.ts`;
    const truncated = `${root}/src/truncated.ts`;
    const tooLarge = `${root}/src/too-large.ts`;
    const restore = await buildPostCompactFileRestore({
      maxFileTokens: 10,
      readFiles: perFile(async (filePath): Promise<PostCompactFileRead> => {
        if (filePath === capped) return textRead(filePath, "x".repeat(31));
        if (filePath === truncated) {
          return textRead(filePath, "short", { truncated: true, truncatedByTokenCap: true });
        }
        return { type: "too_large" };
      }),
      readFileState: createState([
        entry(capped, { mtimeMs: 3, sourceTool: "Read" }),
        entry(truncated, { mtimeMs: 2, sourceTool: "Read" }),
        entry(tooLarge, { mtimeMs: 1, sourceTool: "Read" }),
      ]),
    });

    expect(restore.entries.map(attachmentText)).toEqual([
      referenceText(capped),
      referenceText(truncated),
      referenceText(tooLarge),
    ]);
    // The reference hint uses its own source and is projected like the other compaction attachments; the added-back body is what is on the user side.
    expect(restore.entries.every(isFileReferenceAttachment)).toBe(true);
    expect(
      restore.readFileStateEntries.map((restored) => [restored.path, restored.isPartialView]),
    ).toEqual([
      [capped, true],
      [truncated, true],
    ]);
  });

  it("drops files that exceed the total token budget without a note or a record", async () => {
    const first = `${root}/src/first.ts`;
    const dropped = `${root}/src/dropped.ts`;
    const small = `${root}/src/small.ts`;
    // About 150 tokens per file (100 tokens of body plus the call description), and about 50 tokens for a small file.
    const contents: Record<string, string> = {
      [first]: "a".repeat(300),
      [dropped]: "b".repeat(300),
      [small]: "c",
    };
    const restore = await buildPostCompactFileRestore({
      maxFileTokens: 150,
      maxTotalTokens: 250,
      readFiles: perFile(async (filePath) => textRead(filePath, contents[filePath] ?? "")),
      readFileState: createState([
        entry(first, { mtimeMs: 3, sourceTool: "Read" }),
        entry(dropped, { mtimeMs: 2, sourceTool: "Read" }),
        entry(small, { mtimeMs: 1, sourceTool: "Read" }),
      ]),
    });

    const text = restore.entries.map(attachmentText).join("\n");
    expect(text).toContain(first);
    expect(text).not.toContain(dropped);
    expect(text).toContain(small);
    expect(restore.readFileStateEntries.map((restored) => restored.path)).toEqual([first, small]);
  });

  it("propagates reader failures", async () => {
    const file = `${root}/src/aborted.ts`;
    await expect(
      buildPostCompactFileRestore({
        readFiles: async () => {
          throw new Error("read aborted");
        },
        readFileState: createState([entry(file, { sourceTool: "Read" })]),
      }),
    ).rejects.toThrow("read aborted");
  });
});

describe("post-compact file restore paths and read state", () => {
  // Reason for the fix: the Read file_path in the kept segment used to be compared without resolving, so a file the model read by a relative path would not match and would be added back a second time.
  it("resolves preserved Read paths against the working directory before excluding them", async () => {
    const preservedFile = `${root}/src/relative.ts`;
    const readFiles = vi.fn(perFile(async (filePath) => textRead(filePath, "current")));

    await buildPostCompactFileRestore({
      preservedEntries: [
        {
          message: {
            role: "assistant",
            content: "",
            toolCalls: [
              { id: "read-relative", input: { file_path: "src/relative.ts" }, name: "Read" },
            ],
          },
        },
      ],
      readFiles,
      readFileState: createState([entry(preservedFile, { sourceTool: "Read" })]),
      workingDirectory: root,
    });

    expect(readFiles).not.toHaveBeenCalled();
  });

  // Reason for the fix: the added-back records used to be written in selection order (newest to oldest), the opposite of the convention that "Map iteration order is write order".
  it("replaces the shared map in place and writes the newest restored file last", () => {
    const readFileState = createState([entry(`${root}/src/before.ts`, { sourceTool: "Read" })]);
    const shared = readFileState;
    const newest = entry(`${root}/src/newest.ts`, { sourceTool: "Read" });
    const oldest = entry(`${root}/src/oldest.ts`, { sourceTool: "Read" });

    replaceReadFileStateAfterCompact(readFileState, [newest, oldest]);

    expect(readFileState).toBe(shared);
    expect([...readFileState.values()]).toEqual([oldest, newest]);
  });
});

function perFile(
  read: (filePath: string) => Promise<PostCompactFileRead>,
): (filePaths: readonly string[]) => Promise<PostCompactFileRead[]> {
  return (filePaths) => Promise.all(filePaths.map(read));
}

function createState(entries: ReadFileStateEntry[]): ReadFileStateMap {
  const state: ReadFileStateMap = new Map();
  for (const item of entries) state.set(createReadFileStatePathKey(item.path), item);
  return state;
}

function entry(path: string, overrides: Partial<ReadFileStateEntry> = {}): ReadFileStateEntry {
  return {
    content: `cached ${path}`,
    isPartialView: false,
    path,
    readAt: new Date(1),
    ...overrides,
  };
}

function textRead(
  filePath: string,
  content: string,
  overrides: Partial<ReadTextOutput> = {},
): PostCompactFileRead {
  const lineCount = content.split("\n").length;
  const output: ReadTextOutput = {
    content,
    filePath,
    numLines: lineCount,
    startLine: 1,
    totalLines: lineCount,
    type: "text",
    ...overrides,
  };
  return {
    output,
    readFileStateEntry: {
      content,
      isPartialView: output.truncatedByTokenCap === true,
      mtimeMs: 1,
      path: filePath,
      readAt: new Date(2),
      revisionId: `rev:${filePath}`,
      sizeBytes: Buffer.byteLength(content, "utf8"),
      sourceTool: "Read",
    },
    type: "text",
  };
}

// Two entries per file: one for the call description, one for the result.
function restoredText(filePath: string, body: string): string[] {
  return [
    `Called the Read tool with the following input: ${JSON.stringify({ file_path: filePath })}`,
    `Result of calling the Read tool:\n${body}`,
  ];
}

function referenceText(filePath: string): string {
  return `Note: ${filePath} was read before the last conversation was summarized, but the contents are too large to include. Use Read tool if you need to access it.`;
}

function attachmentText(entry: RuntimeMessageEntry): string {
  return "message" in entry ? String(entry.message.content) : entry.content;
}

function isFileRestoreAttachment(entry: RuntimeMessageEntry): boolean {
  return !("message" in entry) && entry.metadata.source === "resume_referenced_session_context";
}

function isFileReferenceAttachment(entry: RuntimeMessageEntry): boolean {
  return !("message" in entry) && entry.metadata.source === "compact_file_reference";
}
