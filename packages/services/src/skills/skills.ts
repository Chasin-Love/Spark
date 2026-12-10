import type { SparkProvider, SkillsPromptContext, SkillsListResult } from "@spark/shared";
import { ServiceChannels } from "@spark/shared";
import { createServiceDescriptor } from "../descriptors.js";

export interface ISkillsService {
  list(params: {
    workspacePath: string;
    workspaceIdentity?: string;
    provider?: SparkProvider;
  }): Promise<SkillsListResult>;
  setEnabled(params: {
    workspacePath: string;
    workspaceIdentity?: string;
    provider?: SparkProvider;
    scope?: "workspace" | "user" | "plugin";
    skillId: string;
    enabled: boolean;
  }): Promise<void>;
  buildPromptContext(params: {
    workspacePath: string;
    workspaceIdentity?: string;
    provider?: SparkProvider;
    prompt: string;
  }): Promise<SkillsPromptContext>;
  /** Copy the given skill to the generic directory (.spark/skills); on success return the new skill's path. */
  copyToCommon(params: {
    workspacePath: string;
    workspaceIdentity?: string;
    skillId: string;
  }): Promise<{ newPath: string }>;
  /** Remove the given skill from the generic directory (effective only when the skill is in .spark/skills). */
  removeFromCommon(params: {
    workspacePath: string;
    workspaceIdentity?: string;
    skillId: string;
  }): Promise<void>;
  /**
   * Delete a local skill (workspace/user scope only; plugin scope is rejected).
   * Deletes the directory the skill lives in, allowed only when it hits the .spark/skills or .agents/skills roots; out of bounds is rejected.
   */
  deleteSkill(params: {
    workspacePath: string;
    workspaceIdentity?: string;
    skillId: string;
  }): Promise<void>;
}

export const ISkillsService = createServiceDescriptor<ISkillsService>(ServiceChannels.Skills);
