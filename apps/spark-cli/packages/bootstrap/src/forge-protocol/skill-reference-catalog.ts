// The Composer Skill read-only catalog.
// Separate from the Skills Settings management interface: here sessionId decides authority, and no enable/disable/delete capability is offered.
import {
  forgeSkillsReferenceCatalogParamsSchema,
  type SparkSkillReferenceCatalogEntry,
  type SparkSkillsReferenceCatalogResult,
} from "@spark/shared";
import type { SkillLoadOutcome, SkillMetadata } from "@spark/contracts";
import { listSparkSkills } from "../skills.js";
import {
  parseParams,
  requireSession,
  type ForgeProtocolAgentServerContext,
} from "./server-types.js";

export async function getSkillReferenceCatalog(
  context: ForgeProtocolAgentServerContext,
  rawParams: unknown,
): Promise<SparkSkillsReferenceCatalogResult> {
  const params = parseParams(forgeSkillsReferenceCatalogParamsSchema, rawParams);
  if (params.sessionId) {
    const record = requireSession(context, params.sessionId);
    const outcome = await record.app.getSkillCatalog();
    return toResult("session", outcome);
  }

  // The old UI cache scanned only at first workspace mount; after the user manually adds a
  // Skill from the filesystem, new conversations still sat on the old snapshot. Draft requests reuse the CLI official discovery config on the Agent side,
  // reading the current workspace catalog every time the reference panel opens.
  const outcome = await listSparkSkills({
    env: context.deps.env,
    includeVisualize: true,
    logger: context.logger,
    pluginPreparation: context.deps?.pluginPreparation,
    pluginDiscovery: context.deps?.pluginDiscovery,
    workspaceIdentity: params.workspace.workspaceIdentity,
    remoteSessionId: params.workspace.remoteSessionId,
    workingDirectory: params.workspace.workspacePath,
  });
  return toResult("workspace", outcome);
}

function toResult(
  authority: SparkSkillsReferenceCatalogResult["authority"],
  outcome: SkillLoadOutcome,
): SparkSkillsReferenceCatalogResult {
  return {
    authority,
    // The bundled skill package (bundled-skills.ts) does not enter the reference panel: it is loaded by built-in commands (`/workflow`), not an object the user
    // manages or references; the protocol scope is a closed enum, old clients validate strictly, and the enum is not extended for it here.
    skills: outcome.skills
      .filter((skill) => skill.source !== "bundled")
      .map(toReferenceCatalogEntry),
  };
}

function toReferenceCatalogEntry(skill: SkillMetadata): SparkSkillReferenceCatalogEntry {
  const scope =
    skill.source === "plugin" ? "plugin" : skill.scope === "project" ? "workspace" : "user";
  return {
    // `glm:` is the existing UI provider filter contract; the path keeps a stable row identity for same-name skills from different sources.
    id: `glm:${scope}:${skill.path}`,
    name: skill.name,
    description: skill.description,
    path: skill.path,
    scope,
    enabled: true,
    ...(skill.pluginName ? { pluginName: skill.pluginName } : {}),
  };
}
