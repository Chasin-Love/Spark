import type { SelectionCommentEditorProps } from "@/selection-comment/contract.js";

/** Standard call: when "Comment" is clicked, the selection position and original text are frozen, and on save the comment (possibly empty) is written back to the same annotation. */
export function exampleSelectionCommentEditorProps(
  anchor: { center: number; top: number; bottom: number },
  quote: string,
  nextNumber: number,
  addReference: (comment: string) => boolean,
  close: () => void,
): SelectionCommentEditorProps {
  // When addReference returns false (annotations full, etc.), the popover stays open, and the caller passes a separate error prompt.
  return {
    ...anchor,
    mode: "add",
    number: nextNumber,
    quote,
    onSave: addReference,
    onCancel: close,
  };
}
