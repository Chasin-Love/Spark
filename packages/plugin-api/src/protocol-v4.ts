// @spark-dev/plugin-api/protocol-v4 (docs/plugins/extension-host.md §17.9): full rows, context composition and generation rate.
// Versioned with the v4 protocol (manifest protocols.rows).
export type {
  ArtifactRow,
  AssistantTextRow,
  ContextComposition,
  ContextCompositionCategory,
  ContextCompositionCategoryId,
  ContextCompositionItem,
  ContextCompositionPhase,
  ContextCompositionToolOrigin,
  ContextCompositionUsageSource,
  ConversationInputSource,
  ConversationRow,
  ConversationRowKind,
  HookInvocationRow,
  PendingInteraction,
  PermissionRequestPayload,
  ReasoningRow,
  SubagentRow,
  TimelineMarkerRow,
  ToolCallRow,
  TurnHeaderRow,
  UnreadableConversationRow,
  UserInputQuestionPayload,
  UserInputRequestPayload,
  UserInputRow,
  WireConversationRow,
} from "@spark/shared/zcode-protocol-v4";
// Defined in extension-host-protocol (the ctx.models.onDidGenerate event); the root entry exports the same type.
export type { GenerationMetrics } from "@spark/shared/extension-host";
