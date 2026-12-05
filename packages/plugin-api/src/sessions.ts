// @spark-dev/plugin-api/sessions (docs/plugins/extension-host.md §17.9): session projection v1, session action inputs and returns, read events.
export type {
  // Session actions: SessionActionInput<"createSession"> etc.
  SessionAction,
  SessionActionInput,
  SessionActionResult,
  // Session references (read out and passed verbatim to write actions)
  AppProjectRef,
  AppSessionRef,
  AppWorkspaceRef,
  // Read connections (§17.5)
  SessionConversationEvent,
  SessionListEvent,
  SessionListRow,
  SessionReadRowsInput,
  SessionReadRowsResult,
  SessionRow,
  SessionRowsEvent,
  SessionTargetInput,
  // Answering approvals, questions and switching permission modes (§17.12)
  ExtensionAnswerableInteractionKind,
  ExtensionPermissionMode,
  SessionInteractionsEvent,
  SessionResolveInteractionInput,
  SessionResolveInteractionResult,
  SessionSetPermissionModeInput,
  SessionSetPermissionModeResult,
} from "@spark/shared/extension-host";
