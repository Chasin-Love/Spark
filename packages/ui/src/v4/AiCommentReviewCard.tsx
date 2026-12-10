import { memo, useCallback, useEffect, useRef, useState } from "react";
import type {
  ISparkSessionService,
  SparkSessionStagedAiComment,
} from "@spark/services";
import { Button } from "@/components/ui/button.js";
import { toast } from "@/components/ui/toast.js";
import { logger } from "@/logger.js";

/**
 * v128: AI comment review. The watch only STAGES detected comments; this card shows each staged comment with
 * its file, line and intended effect, and nothing is ever sent or rewritten without Chasin clicking Approve.
 * Approve sends the comment as his message (the host settles the marker to "AI." once the send is admitted);
 * Dismiss drops it and leaves the file untouched. Warn, never block: a poll failure just skips a round.
 * English-only strings, same as the v119 ProjectStrip precedent.
 */
export interface AiCommentReviewCardProps {
  sparkSessionService: ISparkSessionService | undefined;
  sessionId: string;
  workspacePath: string;
  workspaceIdentity?: string;
}

const POLL_MS = 2500;

export const AiCommentReviewCard = memo(function AiCommentReviewCard(props: AiCommentReviewCardProps) {
  const { sparkSessionService, sessionId, workspacePath, workspaceIdentity } = props;
  const [staged, setStaged] = useState<SparkSessionStagedAiComment[]>([]);
  const [busyId, setBusyId] = useState<string | null>(null);
  const stagedRef = useRef(staged);
  stagedRef.current = staged;

  useEffect(() => {
    if (!sparkSessionService || !workspacePath) return;
    let cancelled = false;
    const tick = async () => {
      try {
        const list = await sparkSessionService.listStagedAiComments({
          sessionId,
          workspacePath,
          workspaceIdentity,
          root: workspacePath,
        });
        if (!cancelled) setStaged(Array.isArray(list) ? list : []);
      } catch (error) {
        // Warn, never block: a failed poll leaves the current list as is.
        logger.warn("[ai-comment-review] poll failed", { error: String(error) });
      }
    };
    void tick();
    const timer = setInterval(() => void tick(), POLL_MS);
    return () => {
      cancelled = true;
      clearInterval(timer);
    };
  }, [sparkSessionService, sessionId, workspacePath, workspaceIdentity]);

  const resolve = useCallback(
    async (entry: SparkSessionStagedAiComment, action: "approve" | "dismiss") => {
      if (!sparkSessionService) return;
      setBusyId(entry.id);
      try {
        const result = await sparkSessionService.resolveStagedAiComment({
          sessionId,
          workspacePath,
          workspaceIdentity,
          root: workspacePath,
          id: entry.id,
          action,
        });
        if (action === "approve" && result?.outcome === "rejected") {
          toast("Could not send the comment. It stays in the review list.");
        }
        // The next poll refreshes the list; remove locally right away when the host resolved it.
        if (result && result.outcome !== "rejected" && result.outcome !== "unknown") {
          setStaged(stagedRef.current.filter((candidate) => candidate.id !== entry.id));
        }
      } catch (error) {
        logger.warn("[ai-comment-review] resolve failed", { error: String(error) });
        toast("Could not reach Spark. Nothing changed; the comment stays in the review list.");
      } finally {
        setBusyId(null);
      }
    },
    [sparkSessionService, sessionId, workspacePath, workspaceIdentity],
  );

  if (staged.length === 0) return null;

  return (
    <div
      role="region"
      aria-label="AI comments waiting for review"
      data-testid="ai-comment-review-card"
      className="w-full min-w-0 rounded-xl border border-border bg-surface px-4 py-3"
    >
      <div className="text-ui-sm font-medium text-foreground">
        AI comments waiting for your review
      </div>
      <div className="mt-1 text-ui-xs text-foreground-subtle">
        Nothing runs until you approve it. Approve sends the comment as your message; dismiss leaves the file
        untouched.
      </div>
      <ul className="mt-2 flex flex-col gap-2">
        {staged.map((entry) => (
          <li
            key={entry.id}
            data-testid="ai-comment-review-item"
            className="rounded-lg border border-border-subtle bg-background px-3 py-2"
          >
            <div className="text-ui-xs text-foreground-subtle">
              {entry.path}:{entry.comment.line} - {entry.comment.kind === "act" ? "asks Spark to do this" : "asks Spark a question"}
            </div>
            <div className="mt-0.5 text-ui-sm text-foreground">{entry.comment.text}</div>
            <div className="mt-2 flex gap-2">
              <Button
                size="sm"
                data-testid="ai-comment-review-approve"
                disabled={busyId !== null}
                onClick={() => void resolve(entry, "approve")}
              >
                Approve and send
              </Button>
              <Button
                size="sm"
                variant="ghost"
                data-testid="ai-comment-review-dismiss"
                disabled={busyId !== null}
                onClick={() => void resolve(entry, "dismiss")}
              >
                Dismiss
              </Button>
            </div>
          </li>
        ))}
      </ul>
    </div>
  );
});
