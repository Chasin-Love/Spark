/**
 * The conversation-share-interaction module manifest (an architecture-governance managed module).
 * Layer: ui. When changing requires, update architecture-policy.yaml in step (the checker validates that the two agree).
 */
export const conversationShareInteractionModule = {
  id: "conversation-share-interaction",
  requires: ["services", "shared", "ui"],
  provides: ["conversation-share-interaction"],
  publicEntrypoints: [
    "index.ts",
    "contract.ts",
    "ConversationSharePopover.tsx",
    "ConversationShareExpiryPicker.tsx",
    "ConversationSharePreflightStatus.tsx",
    "conversationSharePopoverActions.ts",
    "conversationSharePreflightRequest.ts",
    "conversationSharePreflightResponse.ts",
    "SettingsShareManagement.tsx",
  ],
} as const;
