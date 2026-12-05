import type {
  FileBinaryPreview,
  FileEntry,
  FileMediaPreview,
  FileStat,
  WorkspaceFileEntry,
  FileTextSlice,
} from "@spark/shared";
import { ServiceChannels } from "@spark/shared";
import { createServiceDescriptor } from "../descriptors.js";

export interface WorkspaceFileSearchParams {
  rootPath: string;
  workspaceIdentity?: string;
  query: string;
  limit?: number;
  /** Rescan on no hit: bypasses the file index that has not yet expired. */
  refresh?: boolean;
}

export interface IFileService {
  /** The Host matches and returns bounded candidates, so the Renderer does not download the full file index. */
  searchWorkspaceFiles(params: WorkspaceFileSearchParams): Promise<WorkspaceFileEntry[]>;
  readdir(params: { path: string; includeHidden?: boolean }): Promise<FileEntry[]>;
  stat(params: { path: string }): Promise<FileStat>;
  checkFilesExist(params: { paths: string[] }): Promise<Array<{ path: string; exists: boolean }>>;
  resolvePath(params: { path: string }): Promise<string>;
  ensureConversationWorkspace(): Promise<{
    path: string;
    created: boolean;
    workspacePurpose: "conversation";
  }>;
  createDefaultWorkspace(): Promise<{ path: string }>;
  createScratchWorkspace(params: { name: string }): Promise<{ path: string }>;
  readTextFile(params: { path: string; offset?: number; length?: number }): Promise<FileTextSlice>;
  readMediaPreview(params: { path: string; maxBytes?: number }): Promise<FileMediaPreview>;
  /**
   * Reads a segment of raw bytes from a file by offset, for on-demand segmented loading of large binary files (such as PDF).
   * The return value must stay a top-level Uint8Array: RPC serialization uses the raw-byte channel only for top-level binary,
   * nested in an object field it degrades to JSON+base64. Returns a short array at EOF.
   */
  readFileRange(params: { path: string; offset: number; length: number }): Promise<Uint8Array>;
  readBinaryPreview(params: { path: string; maxBytes?: number }): Promise<FileBinaryPreview>;
  /**
   * Length (in characters) of the columnar-packed workspace file index. Paired with listWorkspaceFilesRange,
   * callers pull chunks by length (see fetchWorkspaceFileEntriesPacked).
   * Returns number: the RPC Int fast path.
   */
  listWorkspaceFilesLength(params: { rootPath: string }): Promise<number>;
  /**
   * Returns the columnar-packed string in chunks (workspaceFileEntriesCodec format, [offset, offset+length)).
   * Must be a bare top-level string return: the RPC String fast path (length prefix + raw bytes); an Object would
   * JSON-escape the large string (measured 6-9s main-thread long task). A single chunk must not exceed ~4MB: reassembling large messages from frames
   * on the renderer receiving side is a seconds-long task (measured 4.6-6.3s); with chunking plus yielding between chunks,
   * the main thread handles only a small chunk at a time (~50ms), so input never freezes.
   * The Host side has a whole-package cache with a 60s TTL + .zcodeignore fingerprint signature; chunking is only slicing.
   */
  listWorkspaceFilesRange(params: {
    rootPath: string;
    offset: number;
    length: number;
  }): Promise<string>;
  /**
   * Read/write of the workspace search ignore rules (.zcodeignore), for editing in the settings page.
   * source: "file" is existing file content; "template" is a preview of the initial content when not yet created (written to disk only on save).
   */
  readWorkspaceFileSearchIgnore(params: {
    rootPath: string;
  }): Promise<{ content: string; source: "file" | "template" }>;
  /**
   * Settings page section operations (return new content to fill the edit box; written to disk only on save):
   * "sync-gitignore" rewrites only the gitignore sync section (keeping the defaults section and custom section);
   * "reset-defaults" resets only the default exclusion section (keeping the gitignore section and custom section).
   */
  applyWorkspaceFileSearchIgnoreTransform(params: {
    rootPath: string;
    transform: "sync-gitignore" | "reset-defaults";
  }): Promise<{ content: string }>;
  writeWorkspaceFileSearchIgnore(params: { rootPath: string; content: string }): Promise<void>;
  /**
   * For the built-in browser design tool to write back to source (docs/browser-use/2026-11-03-browser-design-mode-spec.md section 5):
   * reads/writes only .html / .htm, read whole (limit 4 MB). Writes are validated: write only if the file content still equals expectedContent,
   * otherwise return changed, never overwriting content the Agent or someone else just wrote.
   */
  readDesignSourceFile(params: { path: string }): Promise<{ content: string }>;
  writeDesignSourceFile(params: {
    path: string;
    expectedContent: string;
    content: string;
  }): Promise<{ written: boolean }>;
}

export const IFileService = createServiceDescriptor<IFileService>(ServiceChannels.File);
