import { createContext } from "react";
import type { ProjectTask } from "@/project-sidebar/contract.js";

/** The list display configuration comes only from the sidebar owner; it does not carry the Host row set or session runtime state. */
export const ProjectTaskListContext = createContext<{
  isWebRemoteControl?: boolean;
  activeWorkspaceKey?: string;
  mobileActiveTaskKey?: string | null;
  onOpenTaskFiles?: (task: ProjectTask, remoteSessionId?: string) => Promise<void>;
  /** Item 29: start a new chat from the CHATS header +. */
  onCreateTask?: (request?: import("@/app-shell/types.js").CreateTaskRequest) => void;
  onPin?: (task: ProjectTask, pinned: boolean, commit: () => Promise<unknown>) => Promise<void>;
}>({});
