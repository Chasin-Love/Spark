// ============================================================
// Context Builder - System prompt assembly
// ============================================================

import type { ModelInputMessage } from "@spark/contracts";
import type {
  ContextMetaUserAttachment,
  ContextSection,
  ContextBuildResult,
  ContextBuilderConfig,
  EnvInfo,
} from "./types.js";
import type { ToolRegistry } from "../tool/registry.js";
import { estimateTokens } from "./utils.js";
import { buildCliPrefixSection } from "./sections/cli-prefix.js";
import { buildIdentitySection } from "./sections/identity.js";
import { buildWorkflowActorIdentitySection } from "./sections/workflow-actor.js";
import { buildEnvironmentSections, buildGitSystemContextSection } from "./sections/env-info.js";
import { buildRequestUserContextSection } from "./sections/request-user-context.js";
import { buildCurrentDateSection } from "./sections/current-date.js";
import { buildMemorySection } from "./sections/memory.js";
import { ACTIVE_PROJECT_MEMORY_RETRIEVAL_BRANCH } from "../memory/project-memory-retrieval-branch.js";
import { buildDesktopContextSection } from "./sections/desktop.js";
import {
  buildContextManagementSection,
  buildDynamicBehaviorSection,
  buildFinishingWorkSection,
  buildMemoryNotesSection,
  buildSessionGuidanceSection,
  buildTotalTokensSection,
} from "./dynamic-sections.js";

// -----------------------------------------------
// Context Builder
// -----------------------------------------------

const EPHEMERAL_CACHE_CONTROL = { type: "ephemeral" as const };

export class ContextBuilder {
  private config: ContextBuilderConfig;
  private customSections: ContextSection[] = [];

  constructor(config: ContextBuilderConfig) {
    this.config = config;
  }

  /**
   * Kept as a compatibility entry. Tool descriptions are carried by the tools field of the model request and are no longer mirrored into the system prompt.
   */
  setToolRegistry(_registry: ToolRegistry): this {
    return this;
  }

  setEnvInfo(envInfo: EnvInfo): this {
    this.config = {
      ...this.config,
      envInfo,
    };
    return this;
  }

  /**
   * Add a custom section (for later extension)
   */
  addSection(
    section: Omit<ContextSection, "chars" | "tokens" | "injectionTarget" | "cacheHint"> &
      Partial<Pick<ContextSection, "injectionTarget" | "cacheHint">>,
  ): this {
    this.customSections.push({
      ...section,
      injectionTarget: section.injectionTarget ?? "system",
      cacheHint: section.cacheHint ?? "dynamic",
      chars: section.content.length,
      tokens: estimateTokens(section.content),
    });
    return this;
  }

  /**
   * Build the context and return a structured result
   */
  build(): ContextBuildResult {
    const sections: ContextSection[] = [];
    const activeOutputStyle = this.config.outputStyle?.prompt.trim()
      ? this.config.outputStyle
      : undefined;
    // A custom system prompt is sent as-is without trim; it is treated as unset only when it is all whitespace.
    const customSystemPrompt = this.config.customSystemPrompt;
    const hasCustomSystemPrompt = Boolean(customSystemPrompt?.trim());
    // Workflow subagent identity: the third path. Mutually exclusive with
    // customSystemPrompt - having both can only be a wiring mistake (the persona should come in through workflowActor,
    // and should not be stuffed into systemPrompt again), so fail loudly rather than silently picking one of the two.
    const workflowActor = this.config.workflowActor;
    if (workflowActor !== undefined && hasCustomSystemPrompt) {
      throw new Error(
        "ContextBuilder: workflowActor and customSystemPrompt are mutually exclusive",
      );
    }
    const isWorkflowActor = workflowActor !== undefined;
    const midConversationSystem = this.config.midConversationSystem !== false;

    // 1. CLI / product prefix. A workflow subagent only returns results to the script,
    // does not use the user-interaction identity prefix, and starts directly with the workflow identity.
    if (!isWorkflowActor) {
      sections.push(buildCliPrefixSection());
    }

    // 2. Stable agent behavior or custom prompt body
    if (hasCustomSystemPrompt) {
      sections.push(
        createSection({
          name: "Custom System Prompt",
          source: "custom_system_prompt",
          injectionTarget: "system",
          cacheHint: "stable",
          content: customSystemPrompt ? `\n${customSystemPrompt}` : "",
        }),
      );
    } else if (workflowActor !== undefined) {
      sections.push(buildWorkflowActorIdentitySection(workflowActor, midConversationSystem));
    } else {
      sections.push(buildIdentitySection(activeOutputStyle, midConversationSystem));
    }

    // Environment and model are runtime announcements (meta_user), do not enter system, and are sent as usual when a custom prompt is used.
    const environmentSections = buildEnvironmentSections(
      this.config.envInfo,
      this.config.model,
      this.config.additionalDirectories,
    );

    // 3. Dynamic system context
    // A custom prompt does not just replace the stable body, it skips the dynamic segments of the default system prompt; otherwise after a user
    // supplies a custom prompt, dynamic system segments such as Session Guidance would still be mixed in.
    // The workflow subagent skips the three segments aimed at "talking with the user" (desktop, Dynamic Behavior, session
    // guidance - the contract already moved Report outcomes faithfully over), and also skips the Finishing work and
    // memory notes segments; it keeps memory, Context management and the token budget line.
    if (!hasCustomSystemPrompt) {
      if (!isWorkflowActor && this.config.presentationSurface === "forge_desktop") {
        sections.push(buildDesktopContextSection(Boolean(this.config.genUiOutputDirectory)));
      }

      // behaviour part right after stable sp...
      if (!isWorkflowActor) {
        sections.push(buildDynamicBehaviorSection());
      }

      // Session-specific guidance
      const sessionGuidanceSection = isWorkflowActor
        ? null
        : buildSessionGuidanceSection(
            this.config.guidanceToolNames ?? [],
            (this.config.skills?.skills.length ?? 0) > 0,
          );
      if (sessionGuidanceSection) {
        sections.push(sessionGuidanceSection);
      }

      // Memory
      if (this.config.memoryRoot) {
        const memorySection = buildMemorySection(
          this.config.memoryRoot,
          ACTIVE_PROJECT_MEMORY_RETRIEVAL_BRANCH,
        );
        if (memorySection) {
          sections.push(memorySection);
        }
      }
      sections.push(...environmentSections);

      // Context Management
      sections.push(buildContextManagementSection());
      // A workflow subagent has its own wrap-up contract and does not take these two segments of the main session.
      if (!isWorkflowActor) {
        sections.push(buildFinishingWorkSection(), buildMemoryNotesSection());
      }
      const totalTokensSection = buildTotalTokensSection(this.config.totalTokensReminder === true);
      if (totalTokensSection) {
        sections.push(totalTokensSection);
      }

      const gitSystemContextSection = buildGitSystemContextSection(this.config.envInfo);
      if (gitSystemContextSection) {
        sections.push(gitSystemContextSection);
      }
    } else {
      sections.push(...environmentSections);
    }

    // 4. The skill list is not rendered here: the runtime's skills_listing collector appends increments by the live directory
    // (docs/skills-live-catalog.md at the root). A full list used to be rendered again here from the directory at session start,
    // and after switching to increments it has no reader, so it was deleted.

    // 5. Meta user context (workspace instructions / project memory); the date is an independent announcement after it.
    const requestUserContextSection = buildRequestUserContextSection({
      userInstructions: this.config.userInstructions,
      memoryIndexContent: this.config.memoryIndexContent,
      memoryRoot: this.config.memoryRoot,
    });
    if (requestUserContextSection) {
      sections.push(requestUserContextSection);
    }

    // Idea 1: the workspace orientation map sits right after the workspace instructions, stable for the session.
    const repoMapSection = buildRepoMapSection(this.config.repoMapText);
    if (repoMapSection) {
      sections.push(repoMapSection);
    }

    const currentDateSection = buildCurrentDateSection(this.config.currentDate);
    if (currentDateSection) {
      sections.push(currentDateSection);
    }

    // 6. Custom sections
    sections.push(...this.customSections);

    const orderedSections = orderSectionsForInjection(sections);

    // Compute the total
    const totalChars = orderedSections.reduce((sum, s) => sum + s.chars, 0);
    const totalTokens = orderedSections.reduce((sum, s) => sum + s.tokens, 0);

    const systemMessages = this.assembleSystemMessages(orderedSections);
    const metaUserAttachments = buildMetaUserAttachments(orderedSections);

    return {
      sections: orderedSections,
      totalChars,
      totalTokens,
      systemMessages,
      metaUserAttachments,
    };
  }

  private assembleSystemMessages(sections: ContextSection[]): ModelInputMessage[] {
    const messages: ModelInputMessage[] = [];

    const cliPrefixContent = buildSectionContent(
      sections.filter(
        (section) => section.injectionTarget === "system" && section.source === "cli_prefix",
      ),
    );
    if (cliPrefixContent) {
      messages.push({
        role: "system",
        content: cliPrefixContent,
      });
    }

    const stableBodyContent = buildSectionContent(
      sections.filter(
        (section) =>
          section.injectionTarget === "system" &&
          section.cacheHint === "stable" &&
          section.source !== "cli_prefix",
      ),
    );
    if (stableBodyContent) {
      messages.push({
        role: "system",
        content: stableBodyContent,
        cacheControl: EPHEMERAL_CACHE_CONTROL,
      });
    }

    const dynamicSystemContent = buildSectionContent(
      sections.filter(
        (section) => section.injectionTarget === "system" && section.cacheHint === "dynamic",
      ),
    );
    if (dynamicSystemContent) {
      messages.push({
        role: "system",
        // Spark by design: the Main Agent's dynamic system block carries its own left boundary, consistent across all providers.
        content: `\n\n${dynamicSystemContent}`,
        cacheControl: EPHEMERAL_CACHE_CONTROL,
      });
    }

    return messages;
  }
}

// Environment (including the Desktop segment), model and date are announced by the runtime from the current facts; the builder keeps sections only as switches and usage statistics.
const RUNTIME_ANNOUNCED_SOURCES: ReadonlySet<ContextSection["source"]> = new Set([
  "env_info",
  "desktop_context",
  "model",
  "current_date",
]);

export function buildMetaUserAttachments(sections: ContextSection[]): ContextMetaUserAttachment[] {
  // Sources are explicitly separated; the date, environment and Git are no longer folded into the instruction carrier.
  const sourceMap: Partial<Record<ContextSection["source"], ContextMetaUserAttachment["source"]>> =
    {
      request_user_context: "context_prefix",
      session_context: "session_context",
    };
  const attachments: ContextMetaUserAttachment[] = [];
  for (const attachmentSource of Object.values(sourceMap)) {
    const grouped = sections.filter(
      (section) =>
        section.injectionTarget === "meta_user" &&
        !RUNTIME_ANNOUNCED_SOURCES.has(section.source) &&
        (sourceMap[section.source] ?? "context_prefix") === attachmentSource,
    );
    const content = buildSectionContent(grouped);
    if (!content) continue;
    const files = grouped.flatMap((section) => section.instructionFiles ?? []);
    attachments.push({
      source: attachmentSource,
      content,
      ...(files.length > 0 ? { files } : {}),
    });
  }
  return attachments;
}

function orderSectionsForInjection(sections: ContextSection[]): ContextSection[] {
  return [
    ...sections.filter(
      (section) => section.injectionTarget === "system" && section.cacheHint === "stable",
    ),
    ...sections.filter(
      (section) => section.injectionTarget === "system" && section.cacheHint === "dynamic",
    ),
    ...sections.filter(
      (section) => section.injectionTarget === "meta_user" && section.cacheHint === "stable",
    ),
    ...sections.filter(
      (section) => section.injectionTarget === "meta_user" && section.cacheHint === "dynamic",
    ),
  ];
}

function buildSectionContent(sections: ContextSection[]): string {
  return sections.map((section) => section.content).join("\n\n");
}

function buildRepoMapSection(repoMapText?: string): ContextSection | null {
  if (!repoMapText || repoMapText.trim().length === 0) return null;
  const content = [
    "Repo map of the workspace, built once at session start (file: symbols). It is an orientation aid, not a file",
    "listing: entries may be stale after edits, and absent files simply were not ranked into the budget.",
    "",
    repoMapText.trim(),
  ].join("\n");
  return createSection({
    name: "Repo Map",
    source: "repo_map",
    injectionTarget: "meta_user",
    cacheHint: "stable",
    content,
  });
}

function createSection(input: {
  name: string;
  source: ContextSection["source"];
  injectionTarget: ContextSection["injectionTarget"];
  cacheHint: ContextSection["cacheHint"];
  content: string;
}): ContextSection {
  return {
    ...input,
    chars: input.content.length,
    tokens: estimateTokens(input.content),
    preview: input.content.slice(0, 100),
  };
}

// -----------------------------------------------
// Factory
// -----------------------------------------------

export function createContextBuilder(config: ContextBuilderConfig): ContextBuilder {
  return new ContextBuilder(config);
}
