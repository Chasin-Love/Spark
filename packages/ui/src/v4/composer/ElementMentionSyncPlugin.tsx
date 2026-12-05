import { useEffect, useRef } from "react";
import { useLexicalComposerContext } from "@lexical/react/LexicalComposerContext";
import {
  $createParagraphNode,
  $createTextNode,
  $getRoot,
  $isElementNode,
  $isTextNode,
  $nodesOfType,
  HISTORY_MERGE_TAG,
  type EditorState,
  type TextNode,
} from "lexical";
import { HISTORY_NAVIGATION_UPDATE_TAG, PROGRAMMATIC_UPDATE_TAG } from "@/lib/editorUpdateTags.js";
import { buildElementMentionMarkdown } from "@/mentions/mentionMarkdown.js";
import { $createPromptMentionNode, PromptMentionNode } from "@/mentions/nodes/PromptMentionNode.js";

// An element picked in design mode is an element token in the composer body (docs/browser-use/2026-11-03-browser-design-mode-spec.md section 4),
// and, like Skill / Goal, text can be interleaved before and after it. The reference list (useWebElementContexts) is the only source, and here we only sync in two directions:
// list grew -> insert a token at the end of the body and put the cursor after it; list shrank -> delete the matching token; user deleted a token in the body -> notify the caller to remove that reference;
// undo and the like bring back a token whose reference was already removed -> just strip it (the reference's screenshot and page info are already lost, and an empty-shell token must not be sent).

export interface ElementMention {
  id: string;
  label: string;
}

// Truncate by display width: wide CJK characters count as 2, others as 1, about 10 Chinese characters / 20 letters
const LABEL_WIDTH = 20;
const WIDE_CHAR =
  /[\u1100-\u115f\u2e80-\ua4cf\uac00-\ud7a3\uf900-\ufaff\ufe30-\ufe4f\uff00-\uff60\uffe0-\uffe6]/u;

function elementMentionLabel(label: string) {
  const chars = [...label.replace(/\s+/gu, " ").trim()];
  let width = 0;
  for (let index = 0; index < chars.length; index += 1) {
    width += WIDE_CHAR.test(chars[index]!) ? 2 : 1;
    if (width > LABEL_WIDTH) return `${chars.slice(0, index).join("").trimEnd()}…`;
  }
  return chars.join("");
}

/** When deleting a token, also delete the space that followed it at insertion time, so no leading space is left in the body */
function $removeElementMention(node: PromptMentionNode) {
  const next = node.getNextSibling();
  if ($isTextNode(next)) {
    const text = next.getTextContent();
    if (text === " ") next.remove();
    else if (text.startsWith(" ")) next.setTextContent(text.slice(1));
  }
  node.remove();
}

function readElementMentionIds(state: EditorState): Set<string> {
  return state.read(
    () =>
      new Set(
        $nodesOfType(PromptMentionNode)
          .filter((node) => node.__category === "elements")
          .map((node) => node.__mentionId),
      ),
  );
}

export function ElementMentionSyncPlugin({
  mentions,
  onRemovedByUser,
}: {
  mentions: readonly ElementMention[];
  /** The user deleted the token in the body (programmatic clearing, clearing after send, and history backfill do not count) */
  onRemovedByUser: (ids: string[]) => void;
}) {
  const [editor] = useLexicalComposerContext();
  const mentionsRef = useRef(mentions);
  mentionsRef.current = mentions;
  const onRemovedRef = useRef(onRemovedByUser);
  onRemovedRef.current = onRemovedByUser;

  // Reference list -> body
  useEffect(() => {
    editor.update(
      () => {
        const wanted = new Map(mentions.map((mention) => [mention.id, mention]));
        const present = new Set<string>();
        for (const node of $nodesOfType(PromptMentionNode)) {
          if (node.__category !== "elements") continue;
          if (wanted.has(node.__mentionId)) present.add(node.__mentionId);
          else $removeElementMention(node);
        }
        const missing = mentions.filter((mention) => !present.has(mention.id));
        if (missing.length === 0) return;
        const root = $getRoot();
        // When the body has no text (only blank lines / spaces left), place it from the start, so the token is not pushed to the second line by a leading empty paragraph
        if (present.size === 0 && root.getTextContent().trim() === "") root.clear();
        const last = root.getLastChild();
        const paragraph = $isElementNode(last) ? last : $createParagraphNode();
        if (paragraph !== last) root.append(paragraph);
        let trailing: TextNode | null = null;
        for (const mention of missing) {
          const label = elementMentionLabel(mention.label);
          trailing = $createTextNode(" ");
          paragraph.append(
            $createPromptMentionNode({
              id: mention.id,
              category: "elements",
              label,
              value: mention.id,
              markdown: buildElementMentionMarkdown(label, mention.id),
            }),
            trailing,
          );
        }
        // The cursor lands after the new token, so typing on describes that element
        trailing?.select();
      },
      { tag: PROGRAMMATIC_UPDATE_TAG },
    );
  }, [editor, mentions]);

  // Body -> reference list: only the user's own edits are recognized
  useEffect(
    () =>
      editor.registerUpdateListener(({ editorState, prevEditorState, tags }) => {
        if (tags.has(PROGRAMMATIC_UPDATE_TAG)) return;
        const after = readElementMentionIds(editorState);
        const known = new Set(mentionsRef.current.map((mention) => mention.id));
        const orphans = [...after].filter((id) => !known.has(id));
        if (orphans.length > 0) {
          // Merge into the history step that triggered it, so pressing undo once more does not bring the empty-shell token back
          editor.update(
            () => {
              for (const node of $nodesOfType(PromptMentionNode)) {
                if (node.__category === "elements" && orphans.includes(node.__mentionId)) {
                  $removeElementMention(node);
                }
              }
            },
            { tag: [PROGRAMMATIC_UPDATE_TAG, HISTORY_MERGE_TAG] },
          );
        }
        if (tags.has(HISTORY_NAVIGATION_UPDATE_TAG)) return;
        const before = readElementMentionIds(prevEditorState);
        const removed = [...before].filter((id) => !after.has(id) && known.has(id));
        if (removed.length > 0) onRemovedRef.current(removed);
      }),
    [editor],
  );

  return null;
}
