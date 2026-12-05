// ============================================================
// Instruction file blocks and change announcements
// ============================================================

import { createHash } from "node:crypto";

import type {
  InstructionAnnouncement,
  InstructionFile,
  InstructionRefreshReason,
} from "../types.js";

export const INSTRUCTIONS_PREAMBLE =
  "Codebase and user instructions are shown below. Be sure to adhere to these instructions. IMPORTANT: These instructions OVERRIDE any default behavior and you MUST follow them exactly as written.";

export const INSTRUCTION_TYPE_PROJECT = "project instructions, checked into the codebase";
export const INSTRUCTION_TYPE_USER = "user's private global instructions for all projects";
export const INSTRUCTION_TYPE_AUTO_MEMORY = "user's auto-memory, persists across conversations";

const INSTRUCTION_TYPES = [
  INSTRUCTION_TYPE_PROJECT,
  INSTRUCTION_TYPE_USER,
  INSTRUCTION_TYPE_AUTO_MEMORY,
] as const;

const REFRESH_REASON_TEXT: Record<InstructionRefreshReason, string> = {
  session_start: "when this session started",
  compaction: "after the conversation was compacted",
};

export function renderInstructionFile(file: InstructionFile): string {
  return `Contents of ${file.path} (${file.type}):\n\n${file.body}`;
}

/** Full announcement: the preamble plus all file blocks.*/
export function renderInstructionAnnouncement(files: readonly InstructionFile[]): string {
  return `${INSTRUCTIONS_PREAMBLE}\n\n${files.map(renderInstructionFile).join("\n\n")}`;
}

/**
 * Incremental announcement: changed or newly added files share one sentence of explanation, followed by the full file blocks; one paragraph for each deleted file.
 * When there are only deletions, the first paragraph only says they were re-read. Paragraphs are separated by one blank line.
 */
export function renderInstructionDelta(
  changed: readonly InstructionFile[],
  removed: readonly string[],
  reason: InstructionRefreshReason,
): string {
  const reread = `Instruction files were re-read ${REFRESH_REASON_TEXT[reason]}`;
  const head =
    changed.length > 0
      ? `${reread}; these differ from their earlier copies — each replaces its earlier copy, and the instructions preamble above still applies:\n\n${changed.map(renderInstructionFile).join("\n\n")}`
      : `${reread}.`;
  return [head, ...removed.map((path) => `Instructions no longer present: ${path}`)].join("\n\n");
}

/**
 * Build an instruction file: strip leading and trailing whitespace from the body, and compute the hash once here.
 * Optimization reason: held files change only when read, and a sha256 used to be recomputed for every file before every request.
 */
export function createInstructionFile(path: string, type: string, body: string): InstructionFile {
  const trimmed = body.trim();
  return { path, type, body: trimmed, hash: createHash("sha256").update(trimmed).digest("hex") };
}

export function instructionFileRecord(
  file: InstructionFile,
): InstructionAnnouncement["files"][number] {
  return { path: file.path, type: file.type, hash: file.hash };
}

export function parseInstructionAnnouncement(value: unknown): InstructionAnnouncement | undefined {
  if (typeof value !== "object" || value === null) return undefined;
  const { files, removed, reason } = value as Record<string, unknown>;
  if (!Array.isArray(files)) return undefined;
  const parsedFiles: InstructionAnnouncement["files"] = [];
  for (const file of files) {
    if (typeof file !== "object" || file === null) return undefined;
    const { path, type, hash } = file as Record<string, unknown>;
    if (typeof path !== "string" || typeof type !== "string" || typeof hash !== "string")
      return undefined;
    parsedFiles.push({ path, type, hash });
  }
  if (
    removed !== undefined &&
    (!Array.isArray(removed) || !removed.every((path) => typeof path === "string"))
  )
    return undefined;
  if (reason !== undefined && reason !== "session_start" && reason !== "compaction")
    return undefined;
  return {
    files: parsedFiles,
    ...(removed && removed.length > 0 ? { removed: [...(removed as string[])] } : {}),
    ...(reason ? { reason } : {}),
  };
}

const LEGACY_HEADING = new RegExp(
  `^Contents of (.+) \\((${INSTRUCTION_TYPES.map(escapeRegExp).join("|")})\\):$`,
  "gm",
);

/**
 * An old full announcement without metadata: split out the files by title line. A body runs to the next title line, and its hash is taken after the same trim as a new record.
 */
export function parseLegacyInstructionFiles(content: string): InstructionAnnouncement["files"] {
  const headings = [...content.matchAll(LEGACY_HEADING)];
  return headings.map((heading, index) => {
    const start = heading.index + heading[0].length;
    const end = headings[index + 1]?.index ?? content.length;
    return instructionFileRecord(
      createInstructionFile(heading[1]!, heading[2]!, content.slice(start, end)),
    );
  });
}

function escapeRegExp(text: string): string {
  return text.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}
