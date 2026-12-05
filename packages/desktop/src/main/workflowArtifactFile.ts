import { createHash, randomUUID } from "node:crypto";
import { link, mkdir, unlink, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { getSparkDataRootDir } from "@spark/services/node";
import type {
  MaterializeWorkflowArtifactFileRequest,
  MaterializeWorkflowArtifactFileResult,
} from "@spark/shared";

/**
 * The host copy of a dwf artifact "opened as a file" (docs/dynamic-workflow/authoring.md "How the user sees them").
 *
 * Warning on terms: artifact = the output a script publishes for the user via `artifact.*`, not the engine's `RunSettlement.artifact`.
 *
 * Why desktop writes its own copy instead of opening the file in the CLI artifact store:
 *   - the store follows the CLI, and the CLI of an SSH / WSL / Docker workspace is on another machine;
 *   - an external editor writing the store's file amounts to changing a published version under the journal record;
 *   - the protocol would have to hand the host path to the renderer.
 * The bytes are exactly the copy the artifact tab already read, so no protocol or CLI change is needed here.
 */

const WORKFLOW_ARTIFACT_DIR = "workflow-artifacts";

/** At the same byte-cap level as `artifact.file` (dynamic-workflow/src/facade/artifact-caps.ts). */
export const WORKFLOW_ARTIFACT_FILE_MAX_BYTES = 20 * 1024 * 1024;

const MAX_SEGMENT_LENGTH = 120;
const WINDOWS_RESERVED_NAME = /^(con|prn|aux|nul|com[1-9]|lpt[1-9])(\..*)?$/iu;

/**
 * The landing path: `~/.spark/tmp/workflow-artifacts/<runId>-<digest>/<artifactId>-<digest>/v<N>/<name>` (see {@link identitySegment}).
 *
 * **Write only when the path is empty**: one version's bytes never change, so an existing copy is either the same bytes or the user's edit
 * in an external App - both should be kept, and reopening still gives the same file. The write is "temp file + link": link fails with EEXIST
 * when the target exists and never overwrites, so two concurrent clicks still land only one complete file, while a process crashing
 * mid-write leaves no half file at the final path (which would then never be rewritten because it "already exists").
 */
export async function materializeWorkflowArtifactFile(
  payload: MaterializeWorkflowArtifactFileRequest,
): Promise<MaterializeWorkflowArtifactFileResult> {
  const request = parseRequest(payload);
  const dir = join(
    getSparkDataRootDir(),
    "tmp",
    WORKFLOW_ARTIFACT_DIR,
    identitySegment(request.runId),
    identitySegment(request.artifactId),
    `v${request.version}`,
  );
  const localPath = join(dir, sanitizeFileName(request.fileName, request.artifactId));

  await mkdir(dir, { recursive: true });
  const temporaryPath = join(dir, `.${randomUUID()}.partial`);
  await writeFile(temporaryPath, request.bytes, { flag: "wx" });
  try {
    await link(temporaryPath, localPath);
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== "EEXIST") throw error;
  } finally {
    await unlink(temporaryPath).catch(() => undefined);
  }
  return { localPath };
}

/** The request comes from a renderer (the IPC boundary); shape and caps are validated once more before touching disk. */
function parseRequest(payload: unknown): MaterializeWorkflowArtifactFileRequest {
  const fields = (payload ?? {}) as Partial<
    Record<keyof MaterializeWorkflowArtifactFileRequest, unknown>
  >;
  const { runId, artifactId, version, fileName, bytes } = fields;
  if (
    typeof runId !== "string" ||
    runId.trim().length === 0 ||
    typeof artifactId !== "string" ||
    artifactId.trim().length === 0 ||
    typeof version !== "number" ||
    !Number.isInteger(version) ||
    version < 1 ||
    typeof fileName !== "string" ||
    !(bytes instanceof Uint8Array)
  ) {
    throw new Error("Workflow artifact file request is invalid");
  }
  if (bytes.byteLength > WORKFLOW_ARTIFACT_FILE_MAX_BYTES) {
    throw new Error(
      `Workflow artifact is too large to open as a file (${bytes.byteLength} bytes, cap ${WORKFLOW_ARTIFACT_FILE_MAX_BYTES})`,
    );
  }
  return { runId, artifactId, version, fileName, bytes };
}

/**
 * The run / artifact directory: the sanitized id is human-readable, and the suffix is a digest of the **original** id, guaranteeing ids different in the engine's eyes land in different directories.
 *
 * Fix reason (MR !2837 review CR-02): the directory name used to be only the sanitized id, while "EEXIST means the same copy" presumes the path
 * maps one-to-one to (run, artifact, version). Two kinds of legal ids collide: macOS / Windows filesystems are case-insensitive by default
 * (`Report` vs `report`), and sanitization strips leading dots (`.notes` vs `notes`). After a collision, a same-named file hits the other's copy
 * with EEXIST, and what opens is another artifact, along with the user's edits on it. runId is minted by the CLI as `dwfrun-<uuid>` and would never
 * collide, but the IPC boundary validates only non-emptiness, and directory uniqueness should not rest on that convention, so both segments follow the same rule.
 */
function identitySegment(id: string): string {
  const digest = createHash("sha256").update(id, "utf8").digest("hex").slice(0, 8);
  return `${sanitizeSegment(id)}-${digest}`;
}

/** Directory segments (runId / artifactId): keep only `[A-Za-z0-9._-]`, strip leading dots (no `.` / `..`, no hidden directories). */
function sanitizeSegment(value: string): string {
  const cleaned = value
    .replace(/[^A-Za-z0-9._-]/gu, "_")
    .replace(/^\.+/u, "")
    .slice(0, MAX_SEGMENT_LENGTH);
  return cleaned.length === 0 ? "_" : cleaned;
}

/**
 * The filename: take the last segment (both `/` and `\` count as separators), replace each platform's illegal characters and control characters, keep Unicode
 * and the extension - the extension decides which App the system opens it with. Strip leading dots (no hidden files, no `..`) and trailing
 * dots and spaces (Windows silently swallows them), and prefix Windows reserved names with `_`. If sanitization empties it, use the artifact id.
 */
function sanitizeFileName(fileName: string, artifactId: string): string {
  const leaf = fileName.split(/[\\/]/u).at(-1) ?? "";
  let cleaned = leaf
    // oxlint-disable-next-line no-control-regex -- control characters are exactly what is being replaced.
    .replace(/[<>:"|?*\u0000-\u001f]/gu, "_")
    .trim()
    .replace(/^\.+/u, "")
    .replace(/[. ]+$/u, "");
  if (cleaned.length === 0) cleaned = sanitizeSegment(artifactId);
  if (WINDOWS_RESERVED_NAME.test(cleaned)) cleaned = `_${cleaned}`;
  if (cleaned.length > MAX_SEGMENT_LENGTH) {
    const dot = cleaned.lastIndexOf(".");
    const extension = dot > 0 && cleaned.length - dot <= 16 ? cleaned.slice(dot) : "";
    cleaned = cleaned.slice(0, MAX_SEGMENT_LENGTH - extension.length) + extension;
  }
  return cleaned;
}
