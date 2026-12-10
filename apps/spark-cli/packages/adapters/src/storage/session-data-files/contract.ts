// The external contract of cli-session-data-files: the data files located by session and directory under the CLI storage root.
/** Memory is derived per directory; the caller injects the same function as the CLI memory resolution, and the hash rule is not copied here.*/
export interface SessionDataDirectory {
  workspacePath: string;
  workspaceIdentity?: string;
}

/**
 * The files of a session and a directory under the CLI storage root. The size counts only real files (lstat, not following symlinks),
 * remove returns the byte count measured before deletion; a path that does not exist is treated as 0, so repeated deletion is idempotent.
 */
export interface SessionDataFile {
  name: string;
  relativePath: string;
  kind: "artifact" | "record";
  bytes: number;
}
export interface SessionDataFilesPort {
  listSessionFiles?(sessionId: string): Promise<SessionDataFile[]>;
  measureSession(sessionId: string): Promise<number>;
  removeSession(sessionId: string, retainedArtifactIds?: readonly string[]): Promise<number>;
  measureMemory(directory: SessionDataDirectory): Promise<number>;
  removeMemory(directory: SessionDataDirectory): Promise<number>;
}
