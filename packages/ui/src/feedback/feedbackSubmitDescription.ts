import { redactFeedbackText } from "@spark/shared";
import type { FeedbackAgentModelContext } from "@/feedback/feedbackSubmitModelContext.js";
import type {
  FeedbackTicketModule,
  FeedbackTicketSeverity,
  FeedbackTicketType,
} from "@spark/shared";

const TITLE_MAX = 80;
const FEEDBACK_SPARK_AGENT_LABEL = "Spark Agent";

type MessageFormatter = (descriptor: { id: string }, values?: Record<string, string>) => string;

export function buildFeedbackTitle(description: string, formatMessage: MessageFormatter): string {
  const normalized =
    description
      .split(/\r?\n/)
      .map((line) => line.trim())
      .find((line) => line.length > 0) ?? description.replace(/\s+/g, " ").trim();
  return normalized.slice(0, TITLE_MAX) || formatMessage({ id: "feedback.title.fallback" });
}

export function buildDeveloperFacingDescription({
  raw,
  modelContext,
  ticketType = "bug",
  ticketModule = "其它",
  ticketSeverity = "P2-中",
  formatMessage,
}: {
  raw: string;
  modelContext: FeedbackAgentModelContext;
  ticketType?: FeedbackTicketType;
  ticketModule?: FeedbackTicketModule;
  ticketSeverity?: FeedbackTicketSeverity;
  formatMessage: MessageFormatter;
}): string {
  const notReported = formatMessage({ id: "feedback.submit.notReported" });
  return [
    "Original feedback",
    "",
    `Feedback type: ${ticketType}`,
    `Product module: ${ticketModule}`,
    `Severity: ${ticketSeverity}`,
    "Agent framework: zcode-agent",
    `Current agent: ${FEEDBACK_SPARK_AGENT_LABEL}`,
    `Current model: ${redactFeedbackText(modelContext.display || modelContext.model || notReported)}`,
    "Handling: the user submits a short form, the client fills in the context automatically, and the backend can generate an AI analysis asynchronously",
    "",
    "用户原始描述",
    raw.trim(),
  ].join("\n");
}
