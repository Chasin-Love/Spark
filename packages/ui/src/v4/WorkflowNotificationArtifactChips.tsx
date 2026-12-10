import { TID_CHAT_WORKFLOW_ARTIFACT_CHIP } from "@spark/shared";
import type { WorkflowNotificationMeta } from "@spark/shared/forge-protocol-v4";
import { WorkflowArtifactStrip } from "@/components/workflow-timeline/WorkflowArtifactStrip.js";

/**
 * The artifact strip at the tail of the terminal-state notification row's collapsed header: small artifact pills, <= 3 + `+N`.
 *
 * Warning on terminology: the artifact on the strip is the output a script publishes to the user via `artifact.*`, and is not the same thing as the
 * `result` (the script's top-level return value) in the same notification.
 *
 * Payload absent (batch turn / old transcript / old CLI) => the whole block is absent, and the notification row is pixel-for-pixel the same as today.
 * Callback absent (cold restore cannot join, read-only session) => the pills are disabled rather than vanishing: "what this run delivered" is a fact,
 * and whether it can be opened is a capability. Events stop at the strip layer -- the whole header is a collapse toggle, and the pills are not part of it.
 */
export function WorkflowNotificationArtifactChips({
  artifacts,
  truncated,
  onOpenArtifact,
}: {
  artifacts: NonNullable<Extract<WorkflowNotificationMeta, { kind: "terminal" }>["artifacts"]>;
  /** The emitting side cut it (over 8 or filtered) -- so "+N" may under-report, use "..." rather than a number. */
  truncated?: boolean;
  onOpenArtifact?: (artifactId: string) => void;
}) {
  return (
    <WorkflowArtifactStrip
      artifacts={artifacts}
      moreTestId="workflow-notification-artifacts-more"
      pillTestId={TID_CHAT_WORKFLOW_ARTIFACT_CHIP}
      size="sm"
      variant="link"
      testId="workflow-notification-artifacts"
      {...(truncated === undefined ? {} : { truncated })}
      {...(onOpenArtifact === undefined ? {} : { onOpenArtifact })}
    />
  );
}
