import type { IFileService } from "@spark/services";
import { WORKSPACE_FILE_ENTRIES_CHUNK_SIZE } from "@spark/shared/workspaceFileEntriesCodec";

/**
 * Fetch the columnar packed string of the workspace file index in chunks.
 * Reassembling the framing of a single large RPC message (65MB) at the renderer receiving end is a 4.6-6.3s main-thread long task,
 * and input would freeze; with chunks (~4MB each) + setTimeout(0) between chunks yielding the event loop, the main thread
 * handles only a small chunk each time (~50ms), and typing events can always cut in. The total time is unchanged, but the UI never freezes.
 */
export async function fetchWorkspaceFileEntriesPacked(
  fileService: Pick<IFileService, "listWorkspaceFilesLength" | "listWorkspaceFilesRange">,
  rootPath: string,
): Promise<string> {
  const totalLength = await fileService.listWorkspaceFilesLength({ rootPath });
  let packed = "";
  for (let offset = 0; offset < totalLength; offset += WORKSPACE_FILE_ENTRIES_CHUNK_SIZE) {
    const chunk = await fileService.listWorkspaceFilesRange({
      rootPath,
      offset,
      length: WORKSPACE_FILE_ENTRIES_CHUNK_SIZE,
    });
    packed += chunk;
    // Yield between chunks: before handling the next chunk, let queued input/render tasks go first.
    await new Promise<void>((resolve) => setTimeout(resolve, 0));
  }
  return packed;
}
