import type { PluginUiRowPinResolver } from "@/plugin-ui/index.js";
import type { BotTopicPreparation } from "@spark/shared";
import type {
  AssistantTextRow,
  ConversationRow,
  HookInvocationRow,
  SessionPhase,
  TimelineMarkerRow,
  TurnHeaderRow,
  UserInputRow,
  WorkflowLaunchMeta,
} from "@spark/shared/forge-protocol-v4";
import type { AssistantWorkRow, ConversationTurnFlowItem } from "@/v4/conversationTurnFlowItems.js";
import type {
  ConversationTurnWorkSegment,
  ConversationTurnWorkStatus,
} from "@/v4/conversationTurnWorkSegments.js";
import type { HighspeedOutputFooterMark } from "@/highspeed/highspeedOutputFooter.js";

export interface ConversationTurnRenderUnit extends HighspeedOutputFooterMark {
  /** Display projection of an unaccepted Bot message; not written into CLI rows or the navigation/share index. */
  topicPreparations?: readonly BotTopicPreparation[];
  key: string;
  turnId: string;
  header?: TurnHeaderRow;
  visibleUserInputs: UserInputRow[];
  assistantWorkRows: AssistantWorkRow[];
  /**
   * The aggregate of history rows of all visual work segments, only for copy, preview and old-call compatibility.
   * The actual fold boundary reads workSegments, and within each segment the CLI row total order must be kept.
   */
  assistantHistoryRows: AssistantWorkRow[];
  /** Rows after the operation body anchor and before the real end-of-turn marker; rendered in place keeping the CLI total order. */
  assistantFollowingRows: AssistantWorkRow[];
  assistantTailRows: AssistantWorkRow[];
  /** Browser automatic end-of-turn screenshots: in the completed state rendered after the file diff summary and before the message action bar. */
  browserTurnEndRows: AssistantWorkRow[];
  /** turn-local Hook product rows; they do not enter assistant work/folding, and are only for the end-of-turn detail action. */
  hookInvocations: HookInvocationRow[];
  /** S2: all assistant text segments of the whole turn, used for copy/preview aggregation, and not representing a render position. */
  assistantTextRows: AssistantTextRow[];
  /** Light boundary (modelChange, S13): the turn-top separator rendered before the user input. */
  leadingBoundaryRows: TimelineMarkerRow[];
  /** The completed-state end-of-turn final body; fork/retry/action/preview attach only to this segment. */
  latestAssistantTextRow?: AssistantTextRow;
  /** The visible interleaving order of user/assistant within the same product turn; adjacent work rows stay grouped. */
  flowItems: ConversationTurnFlowItem[];
  /** One segment of the original input; guides taken out at the same drain boundary share the one segment opened by the first, with the segment head from header.workSegments. */
  workSegments?: ConversationTurnWorkSegment[];
  renderRows: ConversationRow[];
  isLastTurn: boolean;
  isRunning: boolean;
  assistantHistoryDefaultOpen: boolean;
  timelineOnly: boolean;
  /** Turn-level aggregate work state, only for old-call compatibility; new components consume workSegments[].workStatus. */
  workStatus?: ConversationTurnWorkStatus;
  startedAt?: number;
  /** Launch metadata of a turn started directly by the hub (rules in `workflowLaunchTurn.ts`); when present the turn is presented by the run card, with no user bubble. */
  workflowLaunch?: WorkflowLaunchMeta;
}

export interface BuildConversationTurnRenderUnitsOptions {
  nowMs?: number;
  sessionPhase?: SessionPhase;
  /** The plugin card folding decision (the timeline assembles it from the derived result + manual state). */
  pluginUiPinResolver?: PluginUiRowPinResolver;
}
