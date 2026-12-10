import { MessageCircleQuestionIcon } from "lucide-react";
import type { WorkflowRunPendingQuestion } from "@spark/shared/forge-protocol-v4";
import { cn } from "@/components/lib/utils.js";
import { useSparkIntl } from "@/i18n/IntlProvider.js";
import { workflowRunQuestionWaitedLabel } from "@/app-shell/workflowRunQuestions.js";

/**
 * An escalated question: hung below the asker's row.
 *
 * **Read-only, no answer box in v1**: the answerer is the main agent, not the user - when unsure it can already ask the user via AskUserQuestion.
 * The qid is the token the main agent needs to answer; the user cannot answer it themselves, but showing it lets them point at
 * a specific question for the main agent to answer - the only relayable handle on a read-only surface.
 */
export function WorkflowRunQuestionRow({
  className,
  now,
  question,
  showAsker = false,
}: {
  /** Placement is given by the caller (on the spine, hung below the asker with another 26px back; a trailing orphan block has its own indent). */
  className?: string;
  /** The "now" fed in by the list's timer, so waiting durations keep ticking without an event stream. */
  now: number;
  question: WorkflowRunPendingQuestion;
  /** A question that matches no asker (hung at the phase's end) must name itself; one hung below a row need not repeat. */
  showAsker?: boolean;
}) {
  const { intl } = useSparkIntl();
  const waited = workflowRunQuestionWaitedLabel(question.askedAt, now, (descriptor, values) =>
    intl.formatMessage(descriptor, values),
  );

  return (
    <div
      className={cn(
        "mt-1 flex min-w-0 items-start gap-2 rounded-lg bg-[var(--color-interaction-confirmation-surface)] px-2 py-1.5 text-ui-sm text-[var(--color-interaction-confirmation-foreground)]",
        className,
      )}
      data-qid={question.qid}
      data-testid="workflow-run-question"
    >
      <MessageCircleQuestionIcon aria-hidden className="mt-0.5 size-3.5 shrink-0" />
      <div className="min-w-0 flex-1">
        {showAsker ? (
          <span className="mr-2 font-mono text-ui-xs font-medium">
            {question.actorName ??
              (question.actorSiteId === undefined
                ? intl.formatMessage({ id: "chat.toolCall.workflow.graph.lane.anonymous" })
                : `${question.actorSiteId}@${question.actorOrdinal}`)}
          </span>
        ) : null}
        {/* The question body is human language, not a technical value, so it is laid out as body text; pre-wrap keeps line breaks the model may include. */}
        <span className="whitespace-pre-wrap break-words">{question.question}</span>
        {question.context === undefined ? null : (
          <p
            className="mt-0.5 whitespace-pre-wrap break-words text-ui-xs opacity-80"
            data-testid="workflow-run-question-context"
          >
            {question.context}
          </p>
        )}
      </div>
      <span className="flex shrink-0 items-baseline gap-2 font-mono text-ui-xs">
        {/* How long it has waited. Deliberately **not** colored as a warning: a long wait is a normal by-design state, not an alarm. When askedAt
            is absent (replay of an old journal) the whole part is not rendered, and a made-up "just now" is never invented. */}
        {waited === undefined ? null : (
          <span data-testid="workflow-run-question-waited">{waited}</span>
        )}
        <span className="opacity-70">{question.qid}</span>
      </span>
    </div>
  );
}
