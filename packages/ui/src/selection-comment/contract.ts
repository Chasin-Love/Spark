import type { SelectionCommentEditor } from "@/selection-comment/SelectionCommentEditor.js";

/**
 * The input contract of the selection annotation popover, with the actual component as the single type source.
 * The caller holds the annotated reference and anchor; the component only collects the annotation text, and after save (non-empty, trimmed) or cancel the caller closes it.
 */
export type SelectionCommentEditorProps = Parameters<typeof SelectionCommentEditor>[0];
