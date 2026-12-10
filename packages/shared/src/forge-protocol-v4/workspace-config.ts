// workspace-config topic (new in v4 additive): the live data source of the workspace-level config catalog.
// Background: in the old protocol the provider registry / model catalog hot updates were sent down via per-session `state.updated` (settings patch),
// and the host-side sparkTaskIndexSyncer turned them into a workspace_config_options_update broadcast to the UI;
// the old session/subscribe + state.updated vocabulary does not carry the config catalog, so it now goes uniformly through this topic.
// Semantics: conflated latest state (same as sessions-index); the payload is the workspace-level config catalog + the slash command catalog.
// Note this is workspace-level not session-level: the session-level current selection is in the `config` of the conversation topic
// (sessionConfigStateSchema); the currentValue of this topic means the workspace default.
// Discipline: additive evolution: adding a topic / adding an optional field is legal, changing the shape of an existing field is not.
import { z } from "zod";

// Structurally aligned with the host-side SparkConfigSelectValue (forge-task-types-core):
// when the syncer forwards workspace_config_options_update it passes straight through with zero mapping, and the downstream useSparkConfig consumer is unchanged.
export const workspaceConfigSelectValueSchema = z.object({
  value: z.string(),
  name: z.string(),
  description: z.string().optional(),
  // Value source: the native model list or a session-side injected item (for UI dedup and display control).
  origin: z.enum(["native", "injected"]).optional(),
  // The provider/group id a model option belongs to (provider -> model group selection).
  modelProviderId: z.string().optional(),
  modelProviderName: z.string().optional(),
  // Missing means an old payload / unknown capability; an empty array means the catalog knows there is no selectable reasoning level.
  modelThoughtLevels: z.array(z.string()).optional(),
  modelDefaultThoughtLevel: z.string().optional(),
});
export type WorkspaceConfigSelectValue = z.infer<typeof workspaceConfigSelectValueSchema>;

// Structurally aligned with the host-side SparkConfigOption (id: model / mode / thought_level / custom).
export const workspaceConfigOptionSchema = z.object({
  id: z.string(),
  name: z.string(),
  description: z.string().optional(),
  category: z.string().optional(),
  type: z.enum(["select", "boolean"]),
  currentValue: z.union([z.string(), z.boolean()]),
  options: z.array(workspaceConfigSelectValueSchema).optional(),
});
export type WorkspaceConfigOption = z.infer<typeof workspaceConfigOptionSchema>;

// The slash command catalog (workspace-level; aligned with the host-side SparkSlashCommand).
export const workspaceSlashCommandSchema = z.object({
  name: z.string(),
  description: z.string(),
  inputHint: z.string().optional(),
  source: z.enum(["builtin", "custom"]).optional(),
});
export type WorkspaceSlashCommand = z.infer<typeof workspaceSlashCommandSchema>;

// The topic payload itself: whole replacement semantics (conflated latest state, never deep merge: the same discipline).
export const workspaceConfigStateSchema = z.object({
  configOptions: z.array(workspaceConfigOptionSchema),
  slashCommands: z.array(workspaceSlashCommandSchema),
});
export type WorkspaceConfigState = z.infer<typeof workspaceConfigStateSchema>;

export const workspaceConfigSnapshotSchema = z.object({
  protocolVersion: z.literal(1),
  workspaceId: z.string(),
  // The host-level config log generation (isomorphic to the logEpoch of sessions-index, and independent of it).
  logEpoch: z.string(),
  config: workspaceConfigStateSchema,
});
export type WorkspaceConfigSnapshot = z.infer<typeof workspaceConfigSnapshotSchema>;

// The delta set deliberately has only one op: the config catalog is a small whole-replacement state, with no field-level increments.
export const workspaceConfigDeltaSchema = z.discriminatedUnion("op", [
  z.object({ op: z.literal("config.updated"), config: workspaceConfigStateSchema }),
]);
export type WorkspaceConfigDelta = z.infer<typeof workspaceConfigDeltaSchema>;

/** Construct the workspace-config topic key (the dual of parseWorkspaceConfigTopic). */
export function workspaceConfigTopic(workspaceId: string): string {
  return `workspace-config/${workspaceId}`;
}

/** Parse the workspace-config topic key ("workspace-config/<workspaceId>"). */
export function parseWorkspaceConfigTopic(topic: string): string | null {
  if (!topic.startsWith("workspace-config/")) return null;
  const workspaceId = topic.slice("workspace-config/".length);
  return workspaceId.length > 0 ? workspaceId : null;
}
