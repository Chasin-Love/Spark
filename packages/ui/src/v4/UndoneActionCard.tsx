/**
 * v126: the card shown above the input box after a "Restore files and chat" - it re-shows the first
 * undone action (the user message that was rolled back) with run / edit / skip. Run sends it again
 * as a new message; Edit loads it into the input box unchanged; Skip dismisses the card. Nothing is
 * re-sent or deleted by the card itself.
 */
import { Play, Pencil, X } from "lucide-react";
import { Button } from "@/components/ui/button.js";

export const TID_UNDONE_ACTION_CARD = "spark-undone-action-card";
export const TID_UNDONE_ACTION_RUN = "spark-undone-action-run";
export const TID_UNDONE_ACTION_EDIT = "spark-undone-action-edit";
export const TID_UNDONE_ACTION_SKIP = "spark-undone-action-skip";

const PREVIEW_MAX_LENGTH = 140;

export function UndoneActionCard({
  text,
  onRun,
  onEdit,
  onSkip,
}: {
  text: string;
  onRun: () => void;
  onEdit: () => void;
  onSkip: () => void;
}) {
  const preview =
    text.length > PREVIEW_MAX_LENGTH ? `${text.slice(0, PREVIEW_MAX_LENGTH)}...` : text;
  return (
    <div
      data-testid={TID_UNDONE_ACTION_CARD}
      className="mx-auto mb-2 w-full max-w-3xl rounded-lg border border-border bg-card/60 px-3 py-2"
    >
      <p className="text-xs text-muted-foreground">
        Undone by the restore. Run it again, edit it first, or skip it.
      </p>
      <p className="mt-1 truncate text-sm text-foreground">"{preview}"</p>
      <div className="mt-2 flex justify-end gap-2">
        <Button type="button" size="sm" data-testid={TID_UNDONE_ACTION_RUN} onClick={onRun}>
          <Play className="size-3.5" />
          Run
        </Button>
        <Button type="button" size="sm" variant="secondary" data-testid={TID_UNDONE_ACTION_EDIT} onClick={onEdit}>
          <Pencil className="size-3.5" />
          Edit
        </Button>
        <Button type="button" size="sm" variant="ghost" data-testid={TID_UNDONE_ACTION_SKIP} onClick={onSkip}>
          <X className="size-3.5" />
          Skip
        </Button>
      </div>
    </div>
  );
}
