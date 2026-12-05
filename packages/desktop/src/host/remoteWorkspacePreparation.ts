import type { IFileService } from "@spark/services";
import {
  REMOTE_WORKSPACE_DIRECTORY_UNAVAILABLE_ERROR_CODE,
  REMOTE_WORKSPACE_DIRECTORY_UNRESPONSIVE_ERROR_CODE,
  REMOTE_WORKSPACE_PREPARATION_TIMEOUT_MS,
} from "@spark/shared";

interface RemoteWorkspaceIdentityInput {
  workspacePath: string;
  stableWorkspaceIdentity: string;
  legacyRouteHint?: string;
  signal?: AbortSignal;
}

// Why (ZCT-2113660144497782784): the deadline only ended Desktop's wait, while that remote readdir still occupied one of Core's
// libuv threads. Every user retry issued another one; after 4 retries Core's thread pool was full, and no file operation on the device ever returned.
// Fix: while a previous read of the same connection and same path has not returned, reuse it instead of issuing a new remote call; delete it immediately on return, without caching the result.
// The remote File Service is unique per physical connection; distinguish connections by its instance.
const inFlightDirectoryReads = new WeakMap<object, Map<string, Promise<unknown>>>();

function readWorkspaceDirectory(
  fileService: Pick<IFileService, "readdir">,
  workspacePath: string,
): Promise<unknown> {
  const byPath = inFlightDirectoryReads.get(fileService) ?? new Map<string, Promise<unknown>>();
  inFlightDirectoryReads.set(fileService, byPath);
  const pending = byPath.get(workspacePath);
  if (pending) return pending;
  const read = fileService.readdir({ path: `${workspacePath}/.` });
  byPath.set(workspacePath, read);
  const clear = () => {
    if (byPath.get(workspacePath) === read) byPath.delete(workspacePath);
  };
  read.then(clear, clear);
  return read;
}

// Why (R8): a remote file-system call on the project directory may never return (for example, macOS waiting for folder access authorization,
// or an unresponsive network drive). This RPC wait previously had no deadline, so the connection stayed at "starting and checking compatibility" forever.
// After the deadline, only this wait ends and reports which step is stuck; that remote call does not end because of it, and the Source connection stays online.
export async function prepareRemoteWorkspaceIdentity(
  fileService: Pick<IFileService, "readdir">,
  input: RemoteWorkspaceIdentityInput,
  bindWorkspaceIdentity?: (input: RemoteWorkspaceIdentityInput) => Promise<void>,
  options: { timeoutMs?: number } = {},
): Promise<void> {
  const timeoutMs = options.timeoutMs ?? REMOTE_WORKSPACE_PREPARATION_TIMEOUT_MS;
  // Why: the deadline used to only fail the wait without canceling this admission. When the Host's bind path fails, it does not abort the
  // caller's signal, so the remote readdir returning after the deadline would still register the identity. The deadline must abort this admission.
  const deadlineController = new AbortController();
  const signal = input.signal
    ? AbortSignal.any([input.signal, deadlineController.signal])
    : deadlineController.signal;
  let timer: ReturnType<typeof setTimeout> | undefined;
  const deadline = new Promise<never>((_resolve, reject) => {
    timer = setTimeout(() => {
      const error = Object.assign(
        new Error(
          `Remote workspace directory did not respond within ${Math.round(timeoutMs / 1000)} seconds: ${input.workspacePath}`,
        ),
        { code: REMOTE_WORKSPACE_DIRECTORY_UNRESPONSIVE_ERROR_CODE, retryable: true },
      );
      deadlineController.abort(error);
      reject(error);
    }, timeoutMs);
  });
  try {
    await Promise.race([
      prepareWorkspace(fileService, { ...input, signal }, bindWorkspaceIdentity),
      deadline,
    ]);
  } finally {
    clearTimeout(timer);
  }
}

async function prepareWorkspace(
  fileService: Pick<IFileService, "readdir">,
  input: RemoteWorkspaceIdentityInput,
  bindWorkspaceIdentity?: (input: RemoteWorkspaceIdentityInput) => Promise<void>,
): Promise<void> {
  input.signal?.throwIfAborted();
  const unavailable = () =>
    Object.assign(
      new Error(
        `Remote workspace directory is missing, is not a directory, or cannot be accessed: ${input.workspacePath}`,
      ),
      { code: REMOTE_WORKSPACE_DIRECTORY_UNAVAILABLE_ERROR_CODE, retryable: false },
    );
  // After a leaf directory revokes permission, stat still succeeds, and the identity mapping is stored outside the directory; neither may let it through.
  // Reuse the remote readdir to verify read permission; keep the trailing /. so the remote also checks traverse permission on the target directory.
  // Do not normalize away the /. with path.join, and do not use the controlling side's platform path rules or local file system.
  try {
    await readWorkspaceDirectory(fileService, input.workspacePath);
  } catch (error) {
    input.signal?.throwIfAborted();
    // A symlink loop also makes the directory unusable; passing ELOOP through would skip the Renderer's Host ready notification,
    // leaving other projects of the same Source unable to continue recovering.
    if (
      error &&
      typeof error === "object" &&
      "code" in error &&
      ["ENOENT", "ENOTDIR", "EACCES", "EPERM", "ELOOP"].includes(String(error.code))
    ) {
      throw unavailable();
    }
    // Network/protocol errors keep their original semantics and must not be read as the remote directory having been deleted.
    throw error;
  }
  input.signal?.throwIfAborted();
  await bindWorkspaceIdentity?.(input);
  input.signal?.throwIfAborted();
}
