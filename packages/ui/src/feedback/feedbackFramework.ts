import {
  DEFAULT_FEEDBACK_TICKET_FRAMEWORK,
  type SparkProvider,
  type FeedbackTicketFramework,
} from "@spark/shared";

export function inferFeedbackFrameworkFromAgentProvider(
  _provider: SparkProvider | null | undefined,
): FeedbackTicketFramework {
  return DEFAULT_FEEDBACK_TICKET_FRAMEWORK;
}
