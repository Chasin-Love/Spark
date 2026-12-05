import type {
  ForkCommitBundle,
  MessageId,
  MessageWithParts,
  ModelSelection,
  PartId,
  SessionEntryInfo,
  SessionGoal,
  SessionId,
  SessionInfo,
  TraceContext,
  TurnId,
} from "@spark/contracts";
import type { AgentRuntimeInternal } from "../internal.js";
import type {
  StableConversationForkGoalBoundary,
  StableConversationForkTarget,
  StableConversationForkTargetCwd,
} from "../types.js";

/** The complete child-local identity pre-allocated once for a stable/compact-edit fork.*/
export interface ForkIdentityMap {
  parentSessionId: SessionId;
  childSessionId: SessionId;
  messageIds: Map<MessageId, MessageId>;
  partIds: Map<PartId, PartId>;
  turnIds: Map<string, string>;
  productTurnIds: Map<string, string>;
  targetIds: Map<string, string>;
  verifierEntryIds: Map<string, string>;
  verificationIds: Map<string, string>;
  toolCallIds: Map<string, string>;
  notice: {
    hiddenMessageId: MessageId;
    hiddenPartId: PartId;
    messageId: MessageId;
    partId: PartId;
    turnId: TurnId;
    productTurnId: string;
  };
}

export interface AtomicConversationForkOptions {
  commandFact?: ForkCommitBundle["commandFact"];
  modelSelection?: ModelSelection;
  forkedSessionId?: SessionId;
  goalBoundary: StableConversationForkGoalBoundary;
  initialInput?: ForkCommitBundle["initialInput"];
  messages: readonly MessageWithParts[];
  parentSession: SessionInfo;
  revisionAtDecision?: number;
  sourceCommandId: string;
  targetMessageId: MessageId;
  target?: StableConversationForkTarget;
  /** Serves only explicit forkAssistant; by default the child session keeps the parent's cwd.*/
  targetCwd?: StableConversationForkTargetCwd;
  traceContext: TraceContext;
  kind?: "fork" | "selection_side_chat";
}

/** Keeps the existing runtime parameters, introducing no new owner or port implementation.*/
export type ForkCommitRuntime = AgentRuntimeInternal;
export interface ForkIdentityInput {
  childSessionId: SessionId;
  entries: readonly SessionEntryInfo[];
  goalSnapshots: readonly SessionGoal[];
  messages: readonly MessageWithParts[];
  parentSessionId: SessionId;
}
