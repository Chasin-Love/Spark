// @zcode-dev/plugin-api root entry (docs/plugins/extension-host.md §17.9): types for extension code.
// Only re-exports extension-host-protocol types, never a hand-written second copy; no runtime code.
export type {
  // ctx and entry modules
  CommandCall,
  Disposable,
  ExtensionContext,
  ExtensionLocalContext,
  ExtensionModule,
  CapabilitySubscriptionErrorListener,
  // Capability inputs and returns (same derivation as the ctx members)
  CapabilityId,
  ExtensionCapabilityInput,
  ExtensionCapabilityOutput,
  // Errors: distinguished by code; ExtensionError is type-only
  ExtensionError,
  ExtensionErrorCode,
  // Scope and slot values
  ResolvedScope,
  ScopeInput,
  SlotBadge,
  SlotItemPatch,
  SlotValue,
  WorkspaceRef,
  // Extension views
  ExtensionViewInput,
  JsonSchemaObject,
  McpServerLike,
  ViewCall,
  ViewDefinition,
  ViewInstance,
  ViewResource,
  ViewServerFactory,
  ViewTool,
  // Per-capability value types
  ExtensionEnv,
  ExtensionModel,
  ExtensionSettings,
  ExtensionSettingsUpdate,
  GenerationMetrics,
  MentionCommandArgs,
  MentionItemsResult,
  NotificationSkipReason,
  NotificationsShowInput,
  NotificationsShowResult,
  WorkbenchSession,
  WorkbenchStartDraftInput,
} from "@spark/shared/extension-host";
