import { TID_WORKFLOW_ARTIFACT_CHIP, type SparkSavedWorkflowRun } from "@spark/shared";
import type { ArtifactPillSize } from "@/components/workflow-timeline/WorkflowArtifactPill.js";
import { WorkflowArtifactStrip } from "@/components/workflow-timeline/WorkflowArtifactStrip.js";

/**
 * The artifact strip in the hub: a small pill after the status word of a run history row,
 * and the "Latest artifact" strip in the detail page header uses the regular size.
 *
 * ⚠ Terminology: artifact = the output a script publishes to the user through `artifact.*`.
 *
 * It is the **same** component as the artifact strips under notification rows and timelines - the same artifact must look the same in all four places. The payload types
 * (legacy `workflows/runs` rows) differ from the v4 notification meta, but the four fields (id / kind / title / version)
 * exist on both sides, and the strip reads only those four.
 */
export function SavedWorkflowArtifactChips({
  artifacts,
  onOpenArtifact,
  className,
  size = "sm",
}: {
  artifacts: NonNullable<SparkSavedWorkflowRun["artifacts"]>;
  /** Absence means the pill is disabled (an old row has no `parentSessionId`, or the host did not inject the open capability). */
  onOpenArtifact?: (artifactId: string) => void;
  size?: ArtifactPillSize;
  className?: string;
}) {
  return (
    <WorkflowArtifactStrip
      artifacts={artifacts}
      moreTestId="workflow-run-artifact-chips-more"
      pillTestId={TID_WORKFLOW_ARTIFACT_CHIP}
      size={size}
      testId="workflow-run-artifact-chips"
      {...(className === undefined ? {} : { className })}
      {...(onOpenArtifact === undefined ? {} : { onOpenArtifact })}
    />
  );
}
