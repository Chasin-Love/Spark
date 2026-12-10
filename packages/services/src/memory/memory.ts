import type { Memory, MemoryConfig } from "@spark/shared";
import { ServiceChannels } from "@spark/shared";
import { createServiceDescriptor } from "../descriptors.js";

export const PROJECT_MEMORY_PREVIEW_LIMIT_EXCEEDED_ERROR_CODE =
  "PROJECT_MEMORY_PREVIEW_LIMIT_EXCEEDED";
export const PROJECT_MEMORY_FILE_CHANGED_ERROR_CODE =
  "PROJECT_MEMORY_FILE_CHANGED";

export interface ProjectMemoryFileSummary {
  name: string;
  /** The actual path already validated by MemoryService and confined to the local Project Memory root directory. */
  path: string;
  kind: "index" | "item";
  size: number;
  updatedAt: number;
}

export interface ProjectMemoryWorkspaceSummary {
  id: string;
  label: string;
  updatedAt: number;
  files: ProjectMemoryFileSummary[];
}

export interface IMemoryService {
  /**
   * Loads the memory file of the specified agent
   * @param workspacePath workspace path
   * @param agentId agent ID (such as 'claude', 'gemini', etc.)
   */
  loadMemory(params: {
    workspacePath: string;
    agentId: string;
  }): Promise<{ memory: Memory | null }>;

  /**
   * Saves the memory config
   */
  saveMemory(params: {
    workspacePath: string;
    agentId: string;
    config: MemoryConfig;
  }): Promise<void>;

  /**
   * Clears the memory content
   */
  clearMemory(params: {
    workspacePath: string;
    agentId: string;
  }): Promise<void>;

  /**
   * Gets the user-level memory directory path, and ensures the directory exists
   */
  getUserMemoryDirectory(): Promise<{ path: string }>;

  /** Lists the Project Memory viewable in the current local profile. */
  listProjectMemories(): Promise<ProjectMemoryWorkspaceSummary[]>;

  /** Reads a Project Memory Markdown file as is. */
  readProjectMemoryFile(params: {
    workspaceId: string;
    fileName: string;
  }): Promise<{ content: string; updatedAt: number }>;
}

export const IMemoryService = createServiceDescriptor<IMemoryService>(
  ServiceChannels.Memory,
);
