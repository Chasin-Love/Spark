import { Hourglass, MessageCircleQuestion, Workflow } from "lucide-react";
import { useCallback, useEffect, useMemo, useState } from "react";
import type {
  BackgroundResultOriginMeta,
  WorkflowBlockedMeta,
  WorkflowNotificationMeta,
  WorkflowRunHole,
} from "@spark/shared/zcode-protocol-v4";
import { CodeBlock, CodeBlockHeader } from "@/components/ai-elements/code-block.js";
import { WorkflowNotificationHoleRow } from "@/v4/WorkflowNotificationHoleRow.js";
import { ToolLayout } from "@/ToolCallBlocks/ToolLayout.js";
import { useSparkIntl } from "@/i18n/IntlProvider.js";
import type { Theme } from "@/useTheme.js";
import { workflowRunQuestionWaitedLabel } from "@/app-shell/workflowRunQuestions.js";
import { WorkflowNotificationArtifactChips } from "@/v4/WorkflowNotificationArtifactChips.js";

/**
 * Background workflow notification row.
 *
 * The manifest ledger form was rejected (judged "too flowery"), and the existing tool card syntax is used instead:
 * the notification row is visually fully of the same family as an ordinary tool call row (ToolLayout: icon + kindLabel + primaryText + expanded body).
 * The data contract / emitting side / hydration / pendingQuestions join are all untouched -- this is only the presentation layer.
 *
 * Pure display: the join results (onOpenRun / pendingQids) are resolved from the projection by the host and injected, and the component does not fetch the store itself,
 * so it is testable under renderToStaticMarkup (the expanded state is passed through to ToolLayout via forceOpen).
 */

/** The testid base name of the notification row's root node. */
const TID_CHAT_WORKFLOW_NOTIFICATION_ROW = "chat-workflow-notification-row";

/** The single-line summary limit of the collapsed header, following the escalate card: the summary is only "roughly what was asked", and the full text is in the expanded body. */
const INLINE_PREVIEW_MAX_LENGTH = 160;

const TERMINAL_ICON = <Workflow className="size-4 shrink-0 text-foreground-subtle" />;
const ESCALATION_ICON = (
  <MessageCircleQuestion className="size-4 shrink-0 text-foreground-subtle" />
);

/** Panel body (question / result prose): following the border-border bg-panel convention of escalate / submit-result. */
const PANEL_CLASS =
  "whitespace-pre-wrap break-words rounded-lg border border-border bg-panel px-4 py-3 text-ui-base leading-5";
/** Failure error panel: following the border-destructive/40 convention of resolve-question outcome (not a row-level failure device). */
const ERROR_PANEL_CLASS =
  "whitespace-pre-wrap break-words rounded-lg border border-destructive/40 bg-panel px-4 py-3 text-ui-base leading-5 text-foreground";

/** Fold into a single-line summary: line breaks fold into spaces, overlong is truncated (following the escalate card's toInlinePreview). */
function toInlinePreview(value: string): string | undefined {
  const collapsed = value.replace(/\s+/gu, " ").trim();
  if (collapsed.length === 0) return undefined;
  return collapsed.length > INLINE_PREVIEW_MAX_LENGTH
    ? `${collapsed.slice(0, INLINE_PREVIEW_MAX_LENGTH)}…`
    : collapsed;
}

const TERMINAL_KIND_LABEL_ID: Record<"completed" | "errored" | "stopped", string> = {
  completed: "chat.backgroundResult.workflow.completed",
  errored: "chat.backgroundResult.workflow.errored",
  stopped: "chat.backgroundResult.workflow.stopped",
};

/** The kindLabel of a stall row: the run is still running, only with no successful model request for 20 minutes. */
const STALL_KIND_LABEL_ID = "chat.backgroundResult.workflow.stall";
const STALL_ICON = <Hourglass className="size-4 shrink-0 text-foreground-subtle" />;

/**
 * The kindLabel of a blocked row: the reminder sent when the main agent is idle and the run still owes a decision (docs/dynamic-workflow/
 * transcript-and-notifications.md "Reminding an idle main agent"). The same hourglass as stall -- both are
 * "waiting", and who is waited for is said by the kindLabel; it likewise describes only the moment of sending and does not flip with later state (whether each decision is answered
 * is on its own escalation / hole row).
 */
const BLOCKED_KIND_LABEL_ID = "chat.backgroundResult.workflow.blocked";

/** A `label: value` fact row inside the expanded body (a stall's wait duration / reason / concurrency count). */
function factLine(label: string, value: string, key: string) {
  return (
    <p key={key} className="text-ui-sm text-foreground-subtle">
      <span className="text-foreground-subtlest">{label}</span> {value}
    </p>
  );
}

/**
 * The escalation row's kindLabel has three states (flipped live by the presence join of pendingQuestions, the same logic as the manifest):
 *   pendingQids contains qid -> waiting (waiting for an answer);
 *   run present and qid absent -> answered (the question was answered);
 *   run not present (pendingQids === undefined) -> asked (neutral: a question was raised).
 * No flashing and no shimmer -- shimmer semantics is "working", while a parked question is waiting for the main agent.
 */
function escalationState(
  pendingQids: ReadonlySet<string> | undefined,
  qid: string,
): "waiting" | "answered" | "asked" {
  if (pendingQids === undefined) return "asked";
  return pendingQids.has(qid) ? "waiting" : "answered";
}

/**
 * What one notification row draws: the on-wire `workflowNotification`, or an idle reminder. The reminder is not a member of that union on the wire
 * (one more kind in a closed set would make old clients reject the whole frame, see shared's workflowBlockedMetaSchema), and lives on a key of originMeta
 * itself; only here are they merged into one view branching by `kind`, so the row component need not know which key it came from.
 */
export type WorkflowRowNotification =
  | WorkflowNotificationMeta
  | ({ kind: "blocked" } & WorkflowBlockedMeta);

/** The originMeta of a background result turn -> the notification this row should draw; when both payloads are absent (batch turn, old transcript) it is a bare title row. */
export function workflowRowNotification(
  originMeta: BackgroundResultOriginMeta | undefined,
): WorkflowRowNotification | undefined {
  if (originMeta?.backgroundSource !== "workflow") return undefined;
  if (originMeta.workflowNotification) return originMeta.workflowNotification;
  return originMeta.workflowBlocked
    ? { kind: "blocked", ...originMeta.workflowBlocked }
    : undefined;
}

export interface WorkflowNotificationToolRowProps {
  notification: WorkflowRowNotification;
  /** Run name = originMeta.title (given authoritatively by the CLI, not localized). */
  runName: string;
  /** The testid suffix + ToolLayout persist key, taking unit.key. */
  testIdKey: string;
  /** The application theme for CodeBlock (the json result goes through it). */
  theme: Theme;
  /** The pre-bound callback to open run details; when unavailable, the "Open run details" link is not rendered in the expanded body. */
  onOpenRun?: () => void;
  /**
   * The pre-bound callback to open the artifact tab (injected by the host from the join, same as `onOpenRun`). When absent the chips still render,
   * only not clickable -- "what was delivered" is a fact, and "whether it can be opened" is a capability.
   */
  onOpenArtifact?: (artifactId: string) => void;
  /** Presence join for the escalation row: undefined = the run is not in the live projection; a Set containing qid = Waiting; not containing = Answered. */
  pendingQids?: ReadonlySet<string>;
  /** Test/host force-expand (passed through to ToolLayout.forceOpen); collapsed by default in the product. */
  forceOpen?: boolean;
  /**
   * Presence join for the blank row (docs/dynamic-workflow/transcript-and-notifications.md "The hole row's live state"):
   * the `holes` in the run projection; undefined = the run is not in the live projection (neutral wording).
   */
  holes?: readonly WorkflowRunHole[];
}

export function WorkflowNotificationToolRow(props: WorkflowNotificationToolRowProps) {
  // The blank row is split out as a separate piece (WorkflowNotificationHoleRow.tsx): it has its own three states and expanded body, and stuffing it into the three
  // branches below would only add an extra "not a hole" line to each branch.
  if (props.notification.kind === "hole") {
    return (
      <WorkflowNotificationHoleRow
        forceOpen={props.forceOpen ?? false}
        holes={props.holes}
        notification={props.notification}
        runName={props.runName}
        toolId={`${TID_CHAT_WORKFLOW_NOTIFICATION_ROW}-${props.testIdKey}`}
        {...(props.onOpenRun === undefined ? {} : { onOpenRun: props.onOpenRun })}
      />
    );
  }
  return <WorkflowNotificationBaseRow {...props} notification={props.notification} />;
}

function WorkflowNotificationBaseRow({
  notification,
  runName,
  testIdKey,
  theme,
  onOpenRun,
  onOpenArtifact,
  pendingQids,
  forceOpen = false,
}: WorkflowNotificationToolRowProps & {
  notification: Exclude<WorkflowRowNotification, { kind: "hole" }>;
}) {
  const { intl } = useSparkIntl();

  // The wait duration must keep advancing even without an event stream (a parked run precisely emits no events), feeding a fresh "now" at a fixed interval.
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    const timer = setInterval(() => setNow(Date.now()), 30_000);
    return () => clearInterval(timer);
  }, []);

  const openRunLink = onOpenRun ? (
    <button
      type="button"
      onClick={onOpenRun}
      className="text-ui-sm text-foreground-subtle decoration-dotted underline-offset-2 hover:text-foreground hover:underline"
    >
      {intl.formatMessage({ id: "chat.toolCall.workflow.openRunDetails" })}
    </button>
  ) : null;

  const isEscalation = notification.kind === "escalation";
  const isStall = notification.kind === "stall";
  const isBlocked = notification.kind === "blocked";

  // kindLabel + primaryText + expanded body, minted separately for the three kinds of notification.
  const escalationView = isEscalation ? escalationState(pendingQids, notification.qid) : undefined;

  // The stopped reason word follows the kindLabel.
  const stopReason =
    notification.kind === "terminal" && notification.status === "stopped"
      ? notification.stopReason
      : undefined;
  const kindLabel = isEscalation
    ? intl.formatMessage({ id: `chat.backgroundResult.workflow.${escalationView!}` })
    : isStall
      ? intl.formatMessage({ id: STALL_KIND_LABEL_ID })
      : notification.kind === "blocked"
        ? intl.formatMessage({ id: BLOCKED_KIND_LABEL_ID })
        : stopReason !== undefined
          ? `${intl.formatMessage({ id: TERMINAL_KIND_LABEL_ID[notification.status] })} · ${intl.formatMessage({ id: `chat.toolCall.workflow.run.stopReason.${stopReason}` })}`
          : intl.formatMessage({ id: TERMINAL_KIND_LABEL_ID[notification.status] });

  const primaryText = useMemo(() => {
    if (notification.kind !== "escalation") {
      return (
        <span className="inline-flex min-w-0 items-center gap-2">
          <span aria-hidden>·</span>
          <span className="min-w-0 truncate">{runName}</span>
        </span>
      );
    }
    const preview = toInlinePreview(notification.question);
    return <span className="min-w-0 truncate">{preview ?? runName}</span>;
  }, [notification, runName]);

  // The artifact chips at the tail of the collapsed header.
  // Go through ToolLayout's `secondaryText` slot, together with the existing `hideSecondaryTextWhenOpen` --
  // Shown only in the **collapsed header**: after expanding the body itself states the result, and keeping chips hanging there would only repeat it.
  const artifactChips =
    notification.kind === "terminal" &&
    notification.artifacts !== undefined &&
    notification.artifacts.length > 0 ? (
      <span className="inline-flex min-w-0 items-center gap-2">
        <span aria-hidden>·</span>
        <WorkflowNotificationArtifactChips
          artifacts={notification.artifacts}
          {...(notification.artifactsTruncated === undefined
            ? {}
            : { truncated: notification.artifactsTruncated })}
          {...(onOpenArtifact === undefined ? {} : { onOpenArtifact })}
        />
      </span>
    ) : undefined;

  // Expand gate: the terminal state looks at the artifact (errored / the error where the provider stopped, otherwise result), an escalation always has a question body,
  // and stall and blocked always have waiting facts.
  const hasDetails =
    notification.kind !== "terminal"
      ? true
      : notification.error !== undefined
        ? true
        : Boolean(notification.result);

  const waited =
    escalationView === "waiting" && notification.kind === "escalation"
      ? workflowRunQuestionWaitedLabel(notification.askedAt, now, (descriptor, values) =>
          intl.formatMessage(descriptor, values),
        )
      : undefined;

  const renderContent = useCallback(() => {
    if (notification.kind === "escalation") {
      const contextHeading = intl.formatMessage({ id: "chat.toolCall.workflow.escalate.context" });
      return (
        <div className="space-y-3">
          {/* Full question text (the original answer text is not quoted - the answer is in the adjacent ResolveWorkflowQuestion card). */}
          <p className={`${PANEL_CLASS} text-foreground`}>{notification.question}</p>
          {notification.context !== undefined ? (
            <section className="space-y-1.5">
              <h4 className="text-ui-sm font-medium text-foreground-subtlest">{contextHeading}</h4>
              <p className={`${PANEL_CLASS} text-foreground-subtle`}>{notification.context}</p>
            </section>
          ) : null}
          {waited ? <p className="text-ui-sm text-foreground-subtle">{waited}</p> : null}
          {openRunLink}
        </div>
      );
    }

    if (notification.kind === "stall") {
      const minutes = Math.max(1, Math.round(notification.sinceMs / 60_000));
      return (
        <div className="space-y-1" data-testid="workflow-notification-stall">
          <p className={`${PANEL_CLASS} text-foreground`}>
            {intl.formatMessage({ id: "chat.backgroundResult.workflow.stall.body" }, { minutes })}
          </p>
          {notification.reason !== undefined
            ? factLine(
                intl.formatMessage({ id: "chat.backgroundResult.workflow.stall.reason" }),
                notification.reason,
                "reason",
              )
            : null}
          {notification.cap !== undefined
            ? factLine(
                intl.formatMessage({ id: "chat.backgroundResult.workflow.stall.cap" }),
                String(notification.cap),
                "cap",
              )
            : null}
          {openRunLink}
        </div>
      );
    }

    if (notification.kind === "blocked") {
      // One line: what is open (a kind with zero does not appear) and the longest wait among them. The count words are the same group as the summary chip on the run card.
      const minutes = Math.max(1, Math.round(notification.sinceMs / 60_000));
      const facts = [
        ...(notification.questions > 0
          ? [
              intl.formatMessage(
                {
                  id:
                    notification.questions === 1
                      ? "chat.toolCall.workflow.digest.question"
                      : "chat.toolCall.workflow.digest.questions",
                },
                { count: notification.questions },
              ),
            ]
          : []),
        ...(notification.holes > 0
          ? [
              intl.formatMessage(
                {
                  id:
                    notification.holes === 1
                      ? "chat.toolCall.workflow.card.hole"
                      : "chat.toolCall.workflow.card.holes",
                },
                { count: notification.holes },
              ),
            ]
          : []),
        intl.formatMessage({ id: "chat.backgroundResult.workflow.blocked.openFor" }, { minutes }),
      ];
      return (
        <div className="space-y-1" data-testid="workflow-notification-blocked">
          <p className="text-ui-sm text-foreground-subtle">{facts.join(" · ")}</p>
          {openRunLink}
        </div>
      );
    }

    // errored, or stopped with error details (provider / interrupted): error panel.
    if (notification.error !== undefined) {
      return (
        <div className="space-y-3">
          <p className={ERROR_PANEL_CLASS}>{notification.error}</p>
          {openRunLink}
        </div>
      );
    }

    // completed / stopped: show only the result (prose <p> / json CodeBlock, following the submit-result convention).
    const { result, resultForm } = notification;
    let resultCode = result ?? "";
    if (resultForm === "json") {
      try {
        resultCode = JSON.stringify(JSON.parse(resultCode), null, 2);
      } catch {
        /* Historically truncated JSON keeps the original text, and the result is not discarded. */
      }
    }
    return (
      <div className="mb-2 min-w-0 space-y-2" data-testid="workflow-notification-result">
        {resultForm === "json" ? (
          <CodeBlock
            appTheme={theme}
            code={resultCode}
            language="json"
            className="border border-border bg-card"
            contentClassName="max-h-80 overflow-auto"
            wrapLongLines
          >
            <CodeBlockHeader className="pl-3 pr-2 pt-2" language="json" />
          </CodeBlock>
        ) : (
          <p className="max-h-80 overflow-auto whitespace-pre-wrap break-words text-ui-base leading-relaxed text-foreground">
            {result}
          </p>
        )}
        {openRunLink}
      </div>
    );
  }, [notification, theme, waited, openRunLink, intl]);

  const toolId = `${TID_CHAT_WORKFLOW_NOTIFICATION_ROW}-${testIdKey}`;

  return (
    <div data-testid={toolId}>
      <ToolLayout
        toolId={toolId}
        persistOpenKey={toolId}
        icon={isEscalation ? ESCALATION_ICON : isStall || isBlocked ? STALL_ICON : TERMINAL_ICON}
        // The icon is already distinguished by kind; showIcon defaults to shown.
        canToggle={hasDetails}
        forceOpen={forceOpen && hasDetails}
        hideSecondaryTextWhenOpen
        kindLabel={kindLabel}
        primaryText={primaryText}
        secondaryText={artifactChips}
        // Key point: **do not** go through ToolLayout's failure status device (that has the semantics of "this call broke");
        // "Workflow failed" is said by the kindLabel, and the error details are in the expanded body. Also do not set isRunning (no shimmer).
        title={runName}
        renderContent={hasDetails ? renderContent : undefined}
      />
    </div>
  );
}
