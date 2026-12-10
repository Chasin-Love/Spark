// The "worktree created" item in session history (docs/git/worktree.md §6.6.4): written into history by the CLI,
// and desktop, mobile and after a restart all see the same item; collapsed by default, and can be expanded to view the git and copy output.
import { TID_WORKTREE_CREATED_MARKER } from "@spark/shared/test-ids";
import { useSparkIntl } from "@/i18n/IntlProvider.js";
import { WorktreeOutputBlock } from "./WorktreeOutputBlock.js";

export function WorktreeCreatedMarker({
  rowId,
  output,
}: {
  rowId: string | number;
  output: string;
}) {
  const { intl } = useSparkIntl();
  return (
    <div data-row-id={rowId} className="py-1">
      <WorktreeOutputBlock
        testId={TID_WORKTREE_CREATED_MARKER}
        title={intl.formatMessage({ id: "git.managedWorktree.created.title" })}
        status="done"
        output={output}
      />
    </div>
  );
}
