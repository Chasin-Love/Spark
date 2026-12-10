import type { IRemoteBackend, RemoteUploadOptions } from "@spark/server/remote";
import { quotePosixPathArg } from "@spark/server/remote/posixShell.js";
import type { TraceId, SparkPromptAttachment } from "@spark/shared";
import { randomUUID } from "node:crypto";
import { posix as posixPath } from "node:path";

export const REMOTE_PROMPT_ATTACHMENT_ROOT = "~/.spark/tmp/prompt-attachments";
const REMOTE_PROMPT_ATTACHMENT_RELATIVE_ROOT = ".spark/tmp/prompt-attachments";

export interface RemotePromptAttachmentMaterializeInput {
  taskId?: string;
  content: string;
  traceId: TraceId | string;
  attachments?: SparkPromptAttachment[];
}

export interface RemotePromptAttachmentMaterializeResult {
  content: string;
  attachments?: SparkPromptAttachment[];
  uploadedCount: number;
}

export async function materializeRemotePromptAttachments(
  input: RemotePromptAttachmentMaterializeInput,
  options: {
    backend: Pick<IRemoteBackend, "exec" | "upload">;
    uploadOptions?: RemoteUploadOptions;
  },
): Promise<RemotePromptAttachmentMaterializeResult> {
  const attachments = input.attachments;
  if (!attachments || attachments.length === 0) {
    return { ...input, uploadedCount: 0 };
  }

  const replacements = new Map<string, string>();
  const nextAttachments: SparkPromptAttachment[] = [];
  let remoteRootPromise: Promise<string> | undefined;
  let uploadedCount = 0;
  let changed = false;

  const getRemoteRoot = () => {
    remoteRootPromise ??= resolveRemotePromptAttachmentRoot(options.backend);
    return remoteRootPromise;
  };

  for (const [index, attachment] of attachments.entries()) {
    const localPath = getAttachmentLocalPath(attachment);
    if (!localPath) {
      nextAttachments.push(attachment);
      continue;
    }

    if (isPathInRoot(localPath, REMOTE_PROMPT_ATTACHMENT_ROOT)) {
      nextAttachments.push(attachment);
      continue;
    }

    const remoteRoot = await getRemoteRoot();
    if (isRemotePromptAttachmentPath(localPath, remoteRoot)) {
      nextAttachments.push(attachment);
      continue;
    }

    const remotePath = buildRemotePromptAttachmentPath({
      filename: attachment.filename,
      index,
      root: remoteRoot,
      traceId: input.traceId,
    });

    try {
      await ensureRemotePromptAttachmentDirectory(options.backend, remotePath, remoteRoot);
      if (options.uploadOptions) {
        await options.backend.upload(localPath, remotePath, options.uploadOptions);
      } else {
        await options.backend.upload(localPath, remotePath);
      }
      await lockDownRemotePromptAttachmentFile(options.backend, remotePath);
    } catch (error) {
      // When the upload succeeded but chmod/the follow-up commit failed, the remote file already exists; only throwing would keep it
      // occupying the user's space and bypass the renderer's delete cleanup. Reclaim best-effort inside the original failure boundary here.
      await cleanupRemotePromptAttachment(options.backend, remotePath).catch(() => {});
      throw new Error(`Remote attachment upload failed: ${attachment.filename}`, {
        cause: error,
      });
    }

    // A remote workspace's agent can only read the remote file system; the host localPath must be uploaded and rewritten first.
    nextAttachments.push({
      ...attachment,
      localPath: remotePath,
    } as SparkPromptAttachment);
    replacements.set(localPath, remotePath);
    uploadedCount += 1;
    changed = true;
  }

  return {
    content: replaceContentPaths(input.content, replacements),
    attachments: changed ? nextAttachments : attachments,
    uploadedCount,
  };
}

/** Eager staging delete entry; only paths under the attachment-private root are allowed. */
export async function cleanupRemotePromptAttachment(
  backend: Pick<IRemoteBackend, "exec">,
  remotePath: string,
): Promise<void> {
  const root = await resolveRemotePromptAttachmentRoot(backend);
  if (!isRemotePromptAttachmentPath(remotePath, root)) return;
  const remoteDir = remoteDirname(remotePath);
  await waitForRemoteCommand(
    backend,
    `rm -f ${quotePosixPathArg(remotePath)} && rmdir ${quotePosixPathArg(remoteDir)} 2>/dev/null || true`,
  );
}

/** Reclaim historical staged attachments with no renderer owner after a host rebuild. */
export async function cleanupStaleRemotePromptAttachments(
  backend: Pick<IRemoteBackend, "exec">,
  olderThanMinutes = 24 * 60,
): Promise<void> {
  const root = await resolveRemotePromptAttachmentRoot(backend);
  await waitForRemoteCommand(
    backend,
    `if [ -d ${quotePosixPathArg(root)} ]; then find ${quotePosixPathArg(root)} -type f -mmin +${Math.max(1, Math.floor(olderThanMinutes))} -delete; find ${quotePosixPathArg(root)} -mindepth 1 -depth -type d -empty -delete; fi`,
  );
}

export function buildRemotePromptAttachmentPath(params: {
  filename: string;
  index: number;
  nonce?: string;
  root?: string;
  traceId: TraceId | string;
}): string {
  const traceSegment = sanitizePathSegment(String(params.traceId)).slice(0, 80) || "trace";
  const nonceSegment = sanitizePathSegment(params.nonce ?? createAttachmentNonce()).slice(0, 64);
  const filename = sanitizePathSegment(basenameFromPathLike(params.filename)) || "attachment";
  const indexSegment = String(params.index + 1).padStart(2, "0");
  const root = params.root ?? REMOTE_PROMPT_ATTACHMENT_ROOT;
  return `${root}/${traceSegment}/${nonceSegment}/${indexSegment}-${filename.slice(0, 160)}`;
}

async function ensureRemotePromptAttachmentDirectory(
  backend: Pick<IRemoteBackend, "exec">,
  remotePath: string,
  root: string,
): Promise<void> {
  const remoteDir = remoteDirname(remotePath);
  const privateDirs = collectRemotePromptAttachmentPrivateDirs(remoteDir, root);
  // Prompt attachments may contain clipboard, image, and local file content, so they must not land in the public /tmp; create a user-private directory and tighten permissions before remote materialization.
  const command = [
    `mkdir -p ${quotePosixPathArg(remoteDir)}`,
    `command chmod 700 ${privateDirs.map((dir) => quotePosixPathArg(dir)).join(" ")}`,
  ].join(" && ");
  await waitForRemoteCommand(backend, command);
}

async function lockDownRemotePromptAttachmentFile(
  backend: Pick<IRemoteBackend, "exec">,
  remotePath: string,
): Promise<void> {
  await waitForRemoteCommand(backend, `command chmod 600 ${quotePosixPathArg(remotePath)}`);
}

async function resolveRemotePromptAttachmentRoot(
  backend: Pick<IRemoteBackend, "exec">,
): Promise<string> {
  const homeDir = await readRemoteCommandStdout(backend, 'printf %s "$HOME"');
  const normalizedHome = homeDir.trim().replace(/\/+$/u, "");
  if (!normalizedHome.startsWith("/")) {
    throw new Error("remote HOME is not an absolute path");
  }
  return `${normalizedHome}/${REMOTE_PROMPT_ATTACHMENT_RELATIVE_ROOT}`;
}

async function readRemoteCommandStdout(
  backend: Pick<IRemoteBackend, "exec">,
  command: string,
): Promise<string> {
  const stream = await backend.exec(command);
  let stdoutText = "";
  let stderrText = "";
  stream.stdout.on("data", (chunk: Buffer | string) => {
    stdoutText += chunk.toString();
  });
  stream.stderr.on("data", (chunk: Buffer | string) => {
    stderrText += chunk.toString();
  });
  await new Promise<void>((resolve, reject) => {
    stream.onClose((code) => {
      if (code === 0) {
        resolve();
        return;
      }
      reject(
        new Error(
          `remote command failed with exit code ${code}: ${command}${
            stderrText ? `: ${stderrText}` : ""
          }`,
        ),
      );
    });
  });
  return stdoutText;
}

async function waitForRemoteCommand(
  backend: Pick<IRemoteBackend, "exec">,
  command: string,
): Promise<void> {
  const stream = await backend.exec(command);
  await new Promise<void>((resolve, reject) => {
    stream.onClose((code) => {
      if (code === 0) {
        resolve();
        return;
      }
      reject(new Error(`remote command failed with exit code ${code}: ${command}`));
    });
  });
}

function getAttachmentLocalPath(attachment: SparkPromptAttachment): string | undefined {
  const localPath = attachment.localPath?.trim();
  return localPath ? attachment.localPath : undefined;
}

function isRemotePromptAttachmentPath(path: string, remoteRoot: string): boolean {
  return isPathInRoot(path, REMOTE_PROMPT_ATTACHMENT_ROOT) || isPathInRoot(path, remoteRoot);
}

function isPathInRoot(path: string, root: string): boolean {
  // Normalize dot segments first so "/root/../etc" can never pass the prefix check.
  const normalizedPath = posixPath.normalize(path);
  const normalizedRoot = posixPath.normalize(root).replace(/\/+$/, "");
  return normalizedPath === normalizedRoot || normalizedPath.startsWith(`${normalizedRoot}/`);
}

function remoteDirname(remotePath: string): string {
  const slashIndex = remotePath.lastIndexOf("/");
  return slashIndex > 0 ? remotePath.slice(0, slashIndex) : REMOTE_PROMPT_ATTACHMENT_ROOT;
}

function collectRemotePromptAttachmentPrivateDirs(remoteDir: string, root: string): string[] {
  const relativeDir = remoteDir.startsWith(`${root}/`) ? remoteDir.slice(root.length + 1) : "";
  const segments = relativeDir.split("/").filter(Boolean);
  const dirs = [root];
  let current = root;
  for (const segment of segments) {
    current = `${current}/${segment}`;
    dirs.push(current);
  }
  return dirs;
}

function createAttachmentNonce(): string {
  return randomUUID();
}

function replaceContentPaths(content: string, replacements: Map<string, string>): string {
  let next = content;
  const orderedReplacements = [...replacements.entries()].sort(
    ([left], [right]) => right.length - left.length,
  );
  for (const [from, to] of orderedReplacements) {
    next = next.split(from).join(to);
  }
  return next;
}

function basenameFromPathLike(pathLike: string): string {
  const segments = pathLike.split(/[\\/]/u).filter(Boolean);
  return segments.at(-1) ?? pathLike;
}

function sanitizePathSegment(value: string): string {
  const sanitized = value
    .replaceAll("\0", "-")
    .replace(/[^A-Za-z0-9._-]+/gu, "-")
    .replace(/^-+/u, "")
    .replace(/-+$/u, "");
  return sanitized || "attachment";
}
