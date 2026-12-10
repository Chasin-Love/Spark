import { mkdir, readdir, rm, writeFile } from "node:fs/promises";
import { randomUUID } from "node:crypto";
import { join } from "node:path";
import { getSparkDataRootDir } from "@spark/services/node";
import type {
  CreateTempTextAttachmentRequest,
  CreateTempTextAttachmentResult,
} from "@spark/shared";

const TEMP_TEXT_ATTACHMENT_DIR = "paste-attachments";
const MIME_TYPE = "text/plain" as const;
/** Pasted text can hold secrets, so dated folders older than this are removed (best effort). */
export const TEMP_TEXT_ATTACHMENT_RETENTION_DAYS = 7;
const DATE_DIR_PATTERN = /^\d{4}-\d{2}-\d{2}$/u;

export async function cleanupOldTempTextAttachments(
  baseDir: string,
  now: Date = new Date(),
  retentionDays: number = TEMP_TEXT_ATTACHMENT_RETENTION_DAYS,
): Promise<number> {
  let removed = 0;
  let names: string[];
  try {
    names = await readdir(baseDir);
  } catch {
    return 0;
  }
  const cutoff = now.getTime() - retentionDays * 24 * 60 * 60 * 1000;
  for (const name of names) {
    if (!DATE_DIR_PATTERN.test(name)) continue;
    const [y, m, d] = name.split("-").map(Number);
    const dirTime = new Date(y!, m! - 1, d!).getTime();
    if (!Number.isFinite(dirTime) || dirTime >= cutoff) continue;
    try {
      await rm(join(baseDir, name), { recursive: true, force: true });
      removed++;
    } catch {
      // Cleanup must never block a paste.
    }
  }
  return removed;
}

export async function createTempTextAttachment(
  payload: CreateTempTextAttachmentRequest,
): Promise<CreateTempTextAttachmentResult> {
  if (typeof payload.text !== "string" || payload.text.length === 0) {
    throw new Error("Temporary text attachment content is empty");
  }

  const now = new Date();
  const dateDir = [now.getFullYear(), pad(now.getMonth() + 1), pad(now.getDate())].join("-");
  const baseDir = join(getSparkDataRootDir(), "tmp", TEMP_TEXT_ATTACHMENT_DIR);
  const rootDir = join(baseDir, dateDir);
  await mkdir(rootDir, { recursive: true });
  void cleanupOldTempTextAttachments(baseDir, now);

  const filename = buildTempTextAttachmentFilename(payload.filename);
  const localPath = join(rootDir, filename);
  const content = Buffer.from(payload.text, "utf8");
  await writeFile(localPath, content, { flag: "wx" });

  return {
    filename,
    localPath,
    mimeType: MIME_TYPE,
    sizeBytes: content.byteLength,
  };
}

function buildTempTextAttachmentFilename(filename: string | undefined): string {
  const rawBase = filename?.trim() || "pasted-text.txt";
  const normalized = rawBase.replaceAll("\0", "-").replace(/[\\/:]/gu, "-");
  const safeName = normalized.endsWith(".txt") ? normalized : `${normalized}.txt`;
  const suffix = randomUUID().slice(0, 8);
  const dotIndex = safeName.lastIndexOf(".");
  if (dotIndex <= 0) {
    return `${safeName}-${suffix}.txt`;
  }
  return `${safeName.slice(0, dotIndex)}-${suffix}${safeName.slice(dotIndex)}`;
}

function pad(value: number): string {
  return String(value).padStart(2, "0");
}
