/* eslint-disable max-lines */
/**
 * LexicalChatInput - the Lexical-based chat input
 *
 * A Lexical-based chat input supporting slash commands and mention tags.
 * - Enter sends, Shift+Enter breaks a line
 * - IME input supported
 * - Auto height (3 rows by default, scrolls beyond)
 * - disabled state
 * - Trigger panels for `/` / `@` via SlashCommandPlugin / MentionPlugin
 *
 * A standalone input display shell carrying no conversation orchestration logic, with only three adaptations:
 * 1. useChatViewActiveTaskProvider comes from @/v4/activeTaskProvider.js (config-surface reading);
 * 2. ChatComposerPasteEvent converges into the structural type this file exports;
 * 3. The mention panel is controlled by enableMentionPanel; slash commands always read the CLI workspace catalog.
 */
import { $getPromptMarkdown } from "@/mentions/promptSerialization.js";
import { PromptClipboardPlugin } from "@/mentions/PromptClipboardPlugin.js";
import {
  resolveComposerKeyAction,
  shouldBareEnterFallThroughToNewline,
} from "@/shortcuts/composerShortcuts.js";
import { useEffectiveShortcutBindings } from "@/shortcuts/useShortcutBindings.js";
import { useCallback, useEffect, useMemo, useRef } from "react";
import { LexicalComposer } from "@lexical/react/LexicalComposer";
import { PlainTextPlugin } from "@lexical/react/LexicalPlainTextPlugin";
import { ContentEditable } from "@lexical/react/LexicalContentEditable";
import { HistoryPlugin } from "@lexical/react/LexicalHistoryPlugin";
import { useLexicalComposerContext } from "@lexical/react/LexicalComposerContext";
import {
  $createParagraphNode,
  $createRangeSelection,
  $createTextNode,
  $getSelection,
  $getNodeByKey,
  $setSelection,
  $getRoot,
  $isElementNode,
  $isParagraphNode,
  $isRangeSelection,
  $isTextNode,
  KEY_ARROW_DOWN_COMMAND,
  KEY_ARROW_UP_COMMAND,
  KEY_BACKSPACE_COMMAND,
  COMMAND_PRIORITY_HIGH,
  COMMAND_PRIORITY_LOW,
  CLEAR_HISTORY_COMMAND,
  COMPOSITION_END_COMMAND,
  COMPOSITION_START_COMMAND,
  HISTORY_MERGE_TAG,
  KEY_ENTER_COMMAND,
  type EditorState,
  type LexicalEditor,
  type NodeKey,
  type PointType,
  type TextNode,
} from "lexical";
import { SlashCommandPlugin } from "./SlashCommandPlugin.js";
import type { AppSlashCommand } from "./slashCommandHelpers.js";
import { MentionPlugin } from "./mentions/MentionPlugin.js";
import { useChatViewActiveTaskProvider } from "@/v4/activeTaskProvider.js";
import {
  $createPromptMentionNode,
  $isPromptMentionNode,
  PromptMentionNode,
} from "./mentions/nodes/PromptMentionNode.js";
import { logger } from "./logger.js";
import { recordInputLag } from "./lib/uiPerfArmsTelemetry.js";
import { navigatePromptHistory } from "./lib/promptHistory.js";
import { resolveMobileInputTextSizeClassName } from "@/lib/mobileTextInput.js";
import type { MentionItemData } from "@/mentions/mentionTypes.js";
import type { ComposerMentionPrefill } from "@/store/sparkSessionStoreTypes.js";

/** The old useChatComposer is deleted; paste events converge into the minimal structural type (ClipboardEvent structurally compatible). */
export interface ChatComposerPasteEvent {
  clipboardData: DataTransfer | null;
  preventDefault: () => void;
  stopPropagation?: () => void;
}

export interface UserInputPresence {
  raw: boolean;
  trimmed: boolean;
}

export interface LexicalChatInputHandle {
  clear: () => void;
  clearHistory: () => void;
  focus: () => void;
  getEditorState: () => EditorState;
  getMarkdown: () => string;
  getText: () => string;
  appendText: (text: string) => void;
  /**
   * Voice input: replace the "voice text" with the recognition snapshot, inserted at the cursor the first time (docs/chat/composer-voice-input.md).
   * Text the user appended after the voice text stays behind it. With preserveSelection, the user's cursor does not move.
   * Returning false means the user has already edited the voice text itself, and this write is skipped.
   */
  setVoiceText: (text: string, options?: { preserveSelection?: boolean }) => boolean;
  /** Voice input start: record the cursor now; when the user takes over before the first recognition result, the final text inserts here */
  beginVoiceText: () => void;
  /** Voice input end: remove deletes the voice text (Escape), otherwise it stays as ordinary text */
  endVoiceText: (options: { remove: boolean }) => void;
  appendFileMention: (
    label: string,
    value: string,
    markdown: string,
    data?: MentionItemData,
    trailingText?: string,
  ) => void;
  prependMentionIfMissing: (mention: ComposerMentionPrefill) => boolean;
  setMention: (mention: ComposerMentionPrefill, trailingText?: string) => void;
  insertMention: (mention: ComposerMentionPrefill, selectionState?: EditorState) => void;
  setText: (text: string) => void;
  setTextWithPluginMentions: (text: string) => void;
  setEditorStateJson: (editorStateJson: string) => void;
  setSkillMention: (skillName: string, markdown?: string, trailingText?: string) => void;
  setSlashCommandMention: (commandName: string, markdown?: string, trailingText?: string) => void;
}

interface LexicalEnterSubmitOptions {
  allowSubmitWhenEmpty?: boolean;
  ctrlKey?: boolean;
  enterSubmits: boolean;
  isComposing?: boolean;
  metaKey?: boolean;
  shiftKey?: boolean;
  text: string;
}

interface LexicalModifiedEnterSubmitOptions {
  allowSubmitWhenEmpty?: boolean;
  ctrlKey?: boolean;
  isComposing?: boolean;
  metaKey?: boolean;
  modifiedEnterSubmits: boolean;
  shiftKey?: boolean;
  text: string;
}

export type LexicalSubmitResult = boolean | void;

interface LeadingChineseSlashAliasInputOptions {
  data: string | null;
  inputType: string;
  isAtEditorStart: boolean;
  isComposing?: boolean;
}

const CHINESE_SLASH_ALIAS = ", ";
const STANDARD_SLASH_TRIGGER = "/";

import { HISTORY_NAVIGATION_UPDATE_TAG, PROGRAMMATIC_UPDATE_TAG } from "./lib/editorUpdateTags.js";

export function shouldSubmitLexicalEnter({
  allowSubmitWhenEmpty = false,
  ctrlKey = false,
  enterSubmits,
  isComposing = false,
  metaKey = false,
  shiftKey = false,
  text,
}: LexicalEnterSubmitOptions): boolean {
  if (!enterSubmits) {
    return false;
  }
  if (shiftKey || ctrlKey || metaKey || isComposing) {
    return false;
  }
  return Boolean(text.trim() || allowSubmitWhenEmpty);
}

export function shouldSubmitLexicalModifiedEnter({
  allowSubmitWhenEmpty = false,
  ctrlKey = false,
  isComposing = false,
  metaKey = false,
  modifiedEnterSubmits,
  shiftKey = false,
  text,
}: LexicalModifiedEnterSubmitOptions): boolean {
  return (
    modifiedEnterSubmits &&
    (ctrlKey || metaKey) &&
    !shiftKey &&
    !isComposing &&
    Boolean(text.trim() || allowSubmitWhenEmpty)
  );
}

export function shouldResetLexicalEditorAfterSubmit(result: LexicalSubmitResult): boolean {
  return result !== false;
}

export function shouldNormalizeLeadingChineseSlashAliasInput({
  data,
  inputType,
  isAtEditorStart,
  isComposing = false,
}: LeadingChineseSlashAliasInputOptions): boolean {
  return (
    data === CHINESE_SLASH_ALIAS && inputType === "insertText" && isAtEditorStart && !isComposing
  );
}

/** Extract editor content; mention nodes emit markdown here */
function getEditorMarkdown(editorState: EditorState): string {
  let text = "";
  editorState.read(() => {
    text = $getPromptMarkdown();
  });
  return text;
}

function replaceEditorText(editor: LexicalEditor, text: string) {
  editor.update(
    () => {
      const root = $getRoot();
      root.clear();

      // Lexical getTextContent() separates paragraphs with \n\n; handle symmetrically to prevent line breaks doubling
      for (const line of text.split("\n\n")) {
        const paragraph = $createParagraphNode();
        if (line) {
          paragraph.append($createTextNode(line));
        }
        root.append(paragraph);
      }

      root.getLastChild()?.selectEnd();
    },
    { tag: PROGRAMMATIC_UPDATE_TAG },
  );
}

const INLINE_PLUGIN_MENTION_PATTERN =
  /\[@((?:\\.|[^\]])+)\]\(plugin:\/\/([a-zA-Z0-9._-]+@[a-zA-Z0-9._-]+)\)/g;

function replaceEditorTextWithPluginMentions(editor: LexicalEditor, text: string) {
  editor.update(
    () => {
      const root = $getRoot();
      root.clear();
      for (const line of text.split("\n\n")) {
        const paragraph = $createParagraphNode();
        let cursor = 0;
        for (const match of line.matchAll(INLINE_PLUGIN_MENTION_PATTERN)) {
          const start = match.index ?? 0;
          if (start > cursor) paragraph.append($createTextNode(line.slice(cursor, start)));
          const markdown = match[0];
          const label = match[1]?.replaceAll("\\]", "]").replaceAll("\\[", "[") ?? "";
          const pluginId = match[2] ?? "";
          paragraph.append(
            $createPromptMentionNode({
              id: `plugin:${pluginId}`,
              category: "plugins",
              label,
              value: pluginId,
              markdown,
              data: { pluginId },
            }),
          );
          cursor = start + markdown.length;
        }
        if (cursor < line.length || paragraph.getChildrenSize() === 0) {
          paragraph.append($createTextNode(line.slice(cursor)));
        }
        root.append(paragraph);
      }
      root.getLastChild()?.selectEnd();
    },
    { tag: PROGRAMMATIC_UPDATE_TAG },
  );
}

export function replaceEditorWithMention(
  editor: LexicalEditor,
  mention: ComposerMentionPrefill,
  trailingText = " ",
) {
  editor.update(
    () => {
      const root = $getRoot();
      root.clear();
      const paragraph = $createParagraphNode();
      // After prefill keep the space for the user to continue typing directly; selection correctness is guaranteed by the TextNode text/DOM contract.
      const trailing = $createTextNode(trailingText || " ");
      paragraph.append($createPromptMentionNode(mention), trailing);
      root.append(paragraph);
      trailing.selectEnd();
    },
    { tag: PROGRAMMATIC_UPDATE_TAG },
  );
}

/**
 * Insert a structured mention at the draft's start while keeping existing Lexical nodes and paragraphs.
 *
 * Do not rebuild via getMarkdown -> setMention: setMention is a replacing prefill that would serialize old mentions
 * and put them back as ordinary TextNodes, degrading existing Plugin / file / Skill chips.
 */
export function prependEditorMentionIfMissing(
  editor: LexicalEditor,
  mention: ComposerMentionPrefill,
): boolean {
  let inserted = false;
  editor.update(
    () => {
      const root = $getRoot();
      const alreadyPresent = root
        .getAllTextNodes()
        .some(
          (node) =>
            $isPromptMentionNode(node) &&
            node.getMention().category === mention.category &&
            node.getMention().value === mention.value,
        );
      if (alreadyPresent) return;

      const mentionNode = $createPromptMentionNode(mention);
      const separator = $createTextNode(" ");
      const firstBlock = root.getFirstChild();
      if ($isParagraphNode(firstBlock)) {
        const firstInline = firstBlock.getFirstChild();
        if (firstInline) {
          firstInline.insertBefore(mentionNode);
          mentionNode.insertAfter(separator);
        } else {
          firstBlock.append(mentionNode, separator);
        }
      } else {
        const paragraph = $createParagraphNode().append(mentionNode, separator);
        if (firstBlock) firstBlock.insertBefore(paragraph);
        else root.append(paragraph);
      }
      separator.selectEnd();
      inserted = true;
    },
    { discrete: true, tag: PROGRAMMATIC_UPDATE_TAG },
  );
  return inserted;
}

function replaceEditorStateJson(editor: LexicalEditor, editorStateJson: string) {
  const editorState = editor.parseEditorState(editorStateJson);
  editor.setEditorState(editorState, { tag: PROGRAMMATIC_UPDATE_TAG });
}

function resetEditor(editor: LexicalEditor) {
  replaceEditorText(editor, "");
}

function replaceEditorWithSkillMention(
  editor: LexicalEditor,
  skillName: string,
  markdown = `$${skillName}`,
  trailingText = " ",
) {
  editor.update(
    () => {
      const root = $getRoot();
      root.clear();
      const paragraph = $createParagraphNode();
      paragraph.append(
        $createPromptMentionNode({
          id: `prefill-skill:${skillName}`,
          category: "skills",
          // The prefill entry used to insert a skill node whose stored markdown stayed fixed as `$slug`,
          // so an entry like New Skill, even with full translated content in theory, was silently degraded once inside the input.
          // Here the original markdown passes through explicitly and the frontmatter name shows directly, avoiding the UI reprocessing the skill title.
          label: skillName,
          value: skillName,
          markdown,
        }),
        $createTextNode(trailingText),
      );
      root.append(paragraph);
      root.getLastChild()?.selectEnd();
    },
    { tag: PROGRAMMATIC_UPDATE_TAG },
  );
}

function replaceEditorWithSlashCommandMention(
  editor: LexicalEditor,
  commandName: string,
  markdown = `/${commandName}`,
  trailingText = " ",
) {
  editor.update(
    () => {
      const root = $getRoot();
      root.clear();
      const paragraph = $createParagraphNode();
      paragraph.append(
        $createPromptMentionNode({
          id: `prefill-slash:${commandName}`,
          category: "commands",
          label: commandName,
          value: commandName,
          markdown,
        }),
        $createTextNode(trailingText),
      );
      root.append(paragraph);
      root.getLastChild()?.selectEnd();
    },
    { tag: PROGRAMMATIC_UPDATE_TAG },
  );
}

function appendEditorFileMention(
  editor: LexicalEditor,
  label: string,
  value: string,
  markdown: string,
  data?: MentionItemData,
  trailingText = " ",
) {
  editor.update(
    () => {
      const root = $getRoot();
      const lastChild = root.getLastChild();
      const paragraph = $isParagraphNode(lastChild) ? lastChild : $createParagraphNode();
      if (!$isParagraphNode(lastChild)) {
        root.append(paragraph);
      }

      const currentText = paragraph.getTextContent();
      if (currentText.length > 0 && !/\s$/.test(currentText)) {
        paragraph.append($createTextNode(" "));
      }

      paragraph.append(
        $createPromptMentionNode({
          id: `dropped-file:${value}`,
          category: "files",
          label,
          value,
          markdown,
          data,
        }),
        $createTextNode(trailingText),
      );
      paragraph.selectEnd();
    },
    { tag: PROGRAMMATIC_UPDATE_TAG },
  );
}

function appendEditorPlainText(editor: LexicalEditor, text: string) {
  editor.update(
    () => {
      const root = $getRoot();
      const lastChild = root.getLastChild();
      const paragraph = $isParagraphNode(lastChild) ? lastChild : $createParagraphNode();
      if (!$isParagraphNode(lastChild)) {
        root.append(paragraph);
      }

      const currentText = paragraph.getTextContent();
      if (currentText.length > 0 && !/\s$/.test(currentText)) {
        paragraph.append($createTextNode(" "));
      }

      paragraph.append($createTextNode(text));
      paragraph.selectEnd();
    },
    { tag: PROGRAMMATIC_UPDATE_TAG },
  );
}

type VoicePoint = { key: NodeKey; offset: number; type: "text" | "element" };

/** The recording start point: coordinates plus the content before the start point at record time, used to judge whether the start point still points at the same spot */
type VoiceStartPoint = VoicePoint & { before: string };

function $readVoicePoint(point: PointType): VoicePoint {
  return { key: point.key, offset: point.offset, type: point.type };
}

/** The content before the start point: a text node takes the text before offset; an element node takes the key sequence of children before offset */
function $readContentBefore(point: VoicePoint): string | null {
  const node = $getNodeByKey(point.key);
  if (point.type === "text") {
    return $isTextNode(node) ? node.getTextContent().slice(0, point.offset) : null;
  }
  return $isElementNode(node)
    ? node
        .getChildren()
        .slice(0, point.offset)
        .map((child) => child.getKey())
        .join(",")
    : null;
}

function $readVoiceStartPoint(point: PointType): VoiceStartPoint | null {
  const value = $readVoicePoint(point);
  const before = $readContentBefore(value);
  return before === null ? null : { ...value, before };
}

/**
 * Fix reason: when only offset bounds were checked, after the user inserted or deleted text before the start point the old offset still counted as valid,
 * and voice text would insert into the middle of existing text (E2E: "ab-prefix" became "ab-hello-world-prefix").
 * Now the content before the start point must match what was recorded; changes after it (like the user typing right on) do not matter.
 */
function $isVoiceStartPointValid(point: VoiceStartPoint): boolean {
  return $isVoicePointValid(point) && $readContentBefore(point) === point.before;
}

function $isVoicePointValid(point: VoicePoint): boolean {
  const node = $getNodeByKey(point.key);
  if (point.type === "text") return $isTextNode(node) && point.offset <= node.getTextContentSize();
  return $isElementNode(node) && point.offset <= node.getChildrenSize();
}

/**
 * Fix reason: when the user started typing before the first recognition result, the final text used to insert at the current cursor and move the cursor after it,
 * interrupting where the user was typing. Here it inserts at the recording-start position (speaking precedes typing, and the order is right) without moving the cursor.
 * When the recording start point is already invalid (earlier content changed or the node gone), append at the end.
 */
function $insertVoiceTextKeepingCaret(node: TextNode, startPoint: VoiceStartPoint | null) {
  const selection = $getSelection();
  const caret = $isRangeSelection(selection)
    ? { anchor: $readVoicePoint(selection.anchor), focus: $readVoicePoint(selection.focus) }
    : null;
  const point = startPoint && $isVoiceStartPointValid(startPoint) ? startPoint : null;
  if (point) {
    const target = $createRangeSelection();
    target.anchor.set(point.key, point.offset, point.type);
    target.focus.set(point.key, point.offset, point.type);
    // insertNodes prefers the current selection internally; it must be set as the current selection first, or the insert lands at the user's cursor.
    $setSelection(target);
    target.insertNodes([node]);
  } else {
    $getRoot().selectEnd().insertNodes([node]);
  }
  if (!caret) {
    $setSelection(null);
    return;
  }
  // The insert splits the text node at the start point: a cursor landing after the split point moves to the split-off latter node.
  const after = node.getNextSibling();
  const remap = (value: VoicePoint): VoicePoint =>
    point &&
    point.type === "text" &&
    value.type === "text" &&
    value.key === point.key &&
    value.offset > point.offset &&
    $isTextNode(after)
      ? { key: after.getKey(), offset: value.offset - point.offset, type: "text" }
      : value;
  const anchor = remap(caret.anchor);
  const focus = remap(caret.focus);
  const restored = $createRangeSelection();
  restored.anchor.set(anchor.key, anchor.offset, anchor.type);
  restored.focus.set(focus.key, focus.offset, focus.type);
  $setSelection(restored);
}

/**
 * The voice text writer. The sole data source is the node key recorded here and the last written text.
 *
 * - The voice text is an unmergeable standalone TextNode: text the user types before it or elsewhere is never merged in.
 * - With the cursor at the voice text's end, typing appends the characters into the same node. So a write accepts only
 *   "node content starts with the last written text": the leading part is replaced with the new recognition result, and the user's appended suffix stays as-is.
 *   If the leading part was edited by the user (e.g. editing inside the voice text), the write is refused and the user's version stays.
 * - An ordinary write puts the cursor at the node's end; when the user has taken over input (preserveSelection) the cursor does not move -
 *   a cursor inside the node shifts by the length difference, avoiding interrupting where the user is typing when the final result lands.
 * - The first write becomes its own undo record, and later interim results merge into it with HISTORY_MERGE_TAG;
 *   the final result after the user took over becomes its own record, not merged with the user's typing.
 */
function createVoiceTextWriter(editor: LexicalEditor) {
  let voice: { key: NodeKey; text: string } | null = null;
  let startPoint: VoiceStartPoint | null = null;
  /**
   * Replace the voice text (the voice.text at the node's start) with text; the suffix the user appended after it stays as-is.
   * Returns false when the node is gone or its start was edited by the user, without touching the editor.
   * With preserveSelection, a cursor inside the node shifts by the length difference; otherwise the cursor goes to the node's end.
   */
  const $replaceVoicePrefix = (text: string, preserveSelection: boolean): boolean => {
    if (!voice) return false;
    const node = $getNodeByKey(voice.key);
    const current = $isTextNode(node) ? node.getTextContent() : null;
    if (!$isTextNode(node) || current === null || !current.startsWith(voice.text)) return false;
    const previousLength = voice.text.length;
    const next = text + current.slice(previousLength);
    if (!next) {
      node.remove();
      voice = null;
      return true;
    }
    const selection = $getSelection();
    const mapOffset = (offset: number) =>
      offset >= previousLength
        ? offset - previousLength + text.length
        : Math.min(offset, text.length);
    const anchor =
      $isRangeSelection(selection) && selection.anchor.key === node.getKey()
        ? mapOffset(selection.anchor.offset)
        : null;
    const focus =
      $isRangeSelection(selection) && selection.focus.key === node.getKey()
        ? mapOffset(selection.focus.offset)
        : null;
    node.setTextContent(next);
    if (!preserveSelection) node.select();
    else if ($isRangeSelection(selection)) {
      if (anchor !== null) selection.anchor.set(node.getKey(), anchor, "text");
      if (focus !== null) selection.focus.set(node.getKey(), focus, "text");
    }
    voice = { key: node.getKey(), text };
    return true;
  };
  return {
    beginVoiceText() {
      startPoint = editor.getEditorState().read(() => {
        const selection = $getSelection();
        return $isRangeSelection(selection) ? $readVoiceStartPoint(selection.anchor) : null;
      });
    },
    setVoiceText(text: string, options?: { preserveSelection?: boolean }): boolean {
      const preserveSelection = options?.preserveSelection === true;
      const tag =
        voice && !preserveSelection
          ? [PROGRAMMATIC_UPDATE_TAG, HISTORY_MERGE_TAG]
          : [PROGRAMMATIC_UPDATE_TAG];
      let accepted = true;
      editor.update(
        () => {
          if (!voice) {
            if (!text) return;
            const created = $createTextNode(text).toggleUnmergeable();
            if (preserveSelection) {
              $insertVoiceTextKeepingCaret(created, startPoint);
            } else {
              let selection = $getSelection();
              if (!$isRangeSelection(selection)) selection = $getRoot().selectEnd();
              selection.insertNodes([created]);
              created.select();
            }
            voice = { key: created.getKey(), text };
            return;
          }
          accepted = $replaceVoicePrefix(text, preserveSelection);
        },
        { tag, discrete: true },
      );
      return accepted;
    },
    endVoiceText({ remove }: { remove: boolean }) {
      if (!voice) return;
      const key = voice.key;
      editor.update(
        () => {
          // Fix reason: deletion used to require the node's full text to equal the voice text, so when the user appended input after the voice text (same node) and pressed
          // Escape, nothing was deleted at all (E2E: "prefix-simulated-temp-abc" stayed verbatim). Now it judges by prefix, same as writing:
          // only the voice text is deleted, keeping the user's suffix and cursor; when the user rewrote the prefix, the user's version stays.
          if (remove) $replaceVoicePrefix("", true);
          // Deleted or not, the remaining node returns to being a mergeable ordinary text node.
          const node = $getNodeByKey(key);
          if ($isTextNode(node) && node.isUnmergeable()) node.toggleUnmergeable();
          voice = null;
        },
        { tag: [PROGRAMMATIC_UPDATE_TAG, HISTORY_MERGE_TAG], discrete: true },
      );
    },
  };
}

function getPromptMentionIdAfterDomSelection(rootElement: HTMLElement): string | null {
  const selection = window.getSelection();
  if (!selection?.isCollapsed || !selection.anchorNode) {
    return null;
  }

  const anchorNode = selection.anchorNode;
  if (!rootElement.contains(anchorNode)) {
    return null;
  }

  if (anchorNode.nodeType === Node.ELEMENT_NODE) {
    const child = anchorNode.childNodes.item(selection.anchorOffset);
    return getPromptMentionIdFromBoundaryNode(child);
  }

  if (anchorNode.nodeType !== Node.TEXT_NODE) {
    return null;
  }

  if (selection.anchorOffset !== (anchorNode.textContent ?? "").length) {
    return null;
  }

  return getPromptMentionIdFromBoundaryNode(anchorNode.nextSibling);
}

function getPromptMentionIdFromBoundaryNode(node: Node | null): string | null {
  if (!(node instanceof HTMLElement) || !node.matches("[data-mention-id]")) {
    return null;
  }
  return node.dataset.mentionId ?? null;
}

function selectAfterPromptMentionById(mentionId: string): boolean {
  const mentionNode = $getRoot()
    .getAllTextNodes()
    .find(
      (node): node is PromptMentionNode =>
        $isPromptMentionNode(node) && node.getMention().id === mentionId,
    );
  if (!mentionNode) {
    return false;
  }

  const nextSibling = mentionNode.getNextSibling();
  if ($isTextNode(nextSibling)) {
    const text = nextSibling.getTextContent();
    const offset = /^\s/.test(text) ? Math.min(1, text.length) : 0;
    nextSibling.select(offset, offset);
    return true;
  }

  mentionNode.selectNext(0, 0);
  return true;
}

/**
 * The keyboard behavior plugin: Enter sends, Shift+Enter breaks a line
 *
 * Intercept the Enter key with COMMAND_PRIORITY_HIGH,
 * blocking Lexical's default paragraph insertion.
 */
function KeyboardPlugin({
  onSubmit,
  onModifiedSubmit,
  disabled,
  submitDisabled,
  allowSubmitWhenEmpty,
  enterSubmits,
}: {
  onSubmit: (text: string) => LexicalSubmitResult;
  onModifiedSubmit?: (text: string) => LexicalSubmitResult;
  disabled?: boolean;
  submitDisabled?: boolean;
  allowSubmitWhenEmpty?: boolean;
  enterSubmits: boolean;
}) {
  const [editor] = useLexicalComposerContext();
  // Scope rebinding layer: read the composer command slice of the effective table; the ref pass-through avoids re-hanging key listeners.
  const effectiveShortcutBindings = useEffectiveShortcutBindings();
  const composerEffectiveRef = useRef({
    composerSend: effectiveShortcutBindings.composerSend ?? [],
    composerInsertNewline: effectiveShortcutBindings.composerInsertNewline ?? [],
  });
  composerEffectiveRef.current = {
    composerSend: effectiveShortcutBindings.composerSend ?? [],
    composerInsertNewline: effectiveShortcutBindings.composerInsertNewline ?? [],
  };

  useEffect(() => {
    const unregisterEnter = editor.registerCommand(
      KEY_ENTER_COMMAND,
      (event: KeyboardEvent | null) => {
        if (!event) return false;

        if (disabled) {
          event.preventDefault();
          return true;
        }

        // IME composition in progress (e.g. a Chinese IME); do not intercept
        if (event.isComposing) {
          return false;
        }

        const text = getEditorMarkdown(editor.getEditorState());

        // Scope rebinding layer: the user's keymap wins over the built-in default.
        // Hitting newline -> let Lexical insert the paragraph; hitting send -> go through the gate branch equivalent to the main chain;
        // no hit -> fall to the main chain below (inverted delivery / modified-combo newline / viewport gate).
        const composerEffective = composerEffectiveRef.current;
        const scopedAction = resolveComposerKeyAction(event, composerEffective);
        if (scopedAction === "newline") {
          return false;
        }
        if (scopedAction === "send") {
          const modifiedScopedEnter = event.shiftKey || event.ctrlKey || event.metaKey;
          // With inverted delivery on, a modified combo yields to the main chain (Ctrl+Enter = reverse delivery; delivery semantics beats keymap specificity)
          if (!(modifiedScopedEnter && onModifiedSubmit)) {
            // The gate equivalent to the main chain's bare Enter: no modified combo is subject to submitDisabled / the phone viewport's enterSubmits;
            // a modified combo skips the viewport gate (consistent with the main chain's onModifiedSubmit path).
            if (submitDisabled || (!modifiedScopedEnter && !enterSubmits)) {
              return false;
            }
            event.preventDefault();
            if (
              shouldSubmitLexicalEnter({
                allowSubmitWhenEmpty,
                enterSubmits: modifiedScopedEnter ? true : enterSubmits,
                text,
              })
            ) {
              const submitResult = onSubmit(text);
              if (shouldResetLexicalEditorAfterSubmit(submitResult)) {
                resetEditor(editor);
              }
            }
            return true;
          }
        }

        // The main chain's pre-check: when composerSend is rebound away (the effective binding contains no bare Enter),
        // Bare Enter no longer means send; let Lexical break the line (the expected behavior after the "Ctrl+Enter camp" rebinds).
        if (
          !event.shiftKey &&
          !event.ctrlKey &&
          !event.metaKey &&
          shouldBareEnterFallThroughToNewline(composerEffective)
        ) {
          return false;
        }

        if (
          !submitDisabled &&
          onModifiedSubmit &&
          shouldSubmitLexicalModifiedEnter({
            allowSubmitWhenEmpty,
            ctrlKey: event.ctrlKey,
            metaKey: event.metaKey,
            modifiedEnterSubmits: true,
            shiftKey: event.shiftKey,
            text,
          })
        ) {
          event.preventDefault();
          const submitResult = onModifiedSubmit(text);
          if (shouldResetLexicalEditorAfterSubmit(submitResult)) {
            resetEditor(editor);
          }
          return true;
        }

        // Shift+Enter, and Ctrl/Meta+Enter when inverted delivery is off, keep breaking lines.
        if (event.shiftKey || event.ctrlKey || event.metaKey) {
          return false;
        }

        // While the current request is in flight, the input still allows editing the draft, but it must not submit again.
        // It used to map the state straight to disabled, killing input and the suggestion panel together; removing only disabled
        // would have Enter wrongly trigger submit and clear the draft. Here, with submitDisabled, Enter goes back to Lexical for a line break.
        if (submitDisabled || !enterSubmits) {
          return false;
        }

        event.preventDefault();

        if (
          shouldSubmitLexicalEnter({
            allowSubmitWhenEmpty,
            enterSubmits,
            text,
          })
        ) {
          const submitResult = onSubmit(text);
          // The business layer may reject this submission and ask the draft to stay in the input.
          // The Enter keyboard layer must not reset unconditionally, or the user's input would be eaten even when the business layer never sent.
          if (shouldResetLexicalEditorAfterSubmit(submitResult)) {
            resetEditor(editor);
          }
        }
        return true;
      },
      COMMAND_PRIORITY_HIGH,
    );

    const unregisterBackspace = editor.registerCommand(
      KEY_BACKSPACE_COMMAND,
      (event: KeyboardEvent | null) => {
        const selection = $getSelection();
        if (!$isRangeSelection(selection) || !selection.isCollapsed()) {
          return false;
        }

        const anchor = selection.anchor;
        if (anchor.type !== "text") {
          return false;
        }

        const node = anchor.getNode();
        if (!$isTextNode(node)) {
          return false;
        }

        const text = node.getTextContent();
        if (anchor.offset !== 1 || text !== " ") {
          return false;
        }

        const previousSibling = node.getPreviousSibling();
        if (!$isPromptMentionNode(previousSibling)) {
          return false;
        }

        // A mention insert automatically appends a space for continued typing,
        // and Backspace used to delete that space first, then the token - the user felt "two presses to delete a tag".
        // Here, when "the cursor sits right after the padding space", the space + mention token are deleted in one go.
        event?.preventDefault();
        previousSibling.remove();
        node.remove();
        node.getParent()?.selectEnd();
        return true;
      },
      COMMAND_PRIORITY_HIGH,
    );

    const handleRootKeyDownCapture = (event: KeyboardEvent) => {
      if (
        disabled ||
        event.key !== "ArrowRight" ||
        !event.altKey ||
        event.shiftKey ||
        event.ctrlKey ||
        event.metaKey ||
        event.isComposing
      ) {
        return;
      }

      const rootElement = editor.getRootElement();
      if (!rootElement) {
        return;
      }

      const mentionId = getPromptMentionIdAfterDomSelection(rootElement);
      if (!mentionId) {
        return;
      }

      // macOS Option+ArrowRight word-jumps by DOM text and used to land the cursor on
      // the filename text inside a mention token; the next input would make Lexical delete the token as replaced content.
      // At a token's left boundary, explicitly move the selection to the token's far side, keeping the mention's atomic editing semantics.
      event.preventDefault();
      event.stopImmediatePropagation();
      editor.update(
        () => {
          selectAfterPromptMentionById(mentionId);
        },
        { tag: PROGRAMMATIC_UPDATE_TAG },
      );
    };

    // Scope rebinding layer, non-Enter dispatch (uniform open policy): KEY_ENTER_COMMAND dispatches only for Enter;
    // when the user binds send/newline to a non-Enter key (like F9), root keydown capture dispatches,
    // or the rebinding would be dead, and bare Enter falling back to newline would lose keyboard send capability wholesale.
    // A non-Enter physical key has no phone soft-keyboard accidental-send problem, so send skips the enterSubmits viewport gate;
    // it has no intersection with inverted delivery (which responds only to Ctrl/Meta+Enter) and need not yield.
    const handleNonEnterScopedKeydown = (event: KeyboardEvent) => {
      if (disabled || event.repeat || event.isComposing || event.key === "Enter") {
        return;
      }
      const scopedAction = resolveComposerKeyAction(event, composerEffectiveRef.current);
      if (!scopedAction) {
        return;
      }
      if (scopedAction === "newline") {
        event.preventDefault();
        editor.update(() => {
          const selection = $getSelection();
          if ($isRangeSelection(selection)) {
            selection.insertLineBreak();
          }
        });
        return;
      }
      if (submitDisabled) {
        return;
      }
      event.preventDefault();
      const text = getEditorMarkdown(editor.getEditorState());
      if (shouldSubmitLexicalEnter({ allowSubmitWhenEmpty, enterSubmits: true, text })) {
        const submitResult = onSubmit(text);
        if (shouldResetLexicalEditorAfterSubmit(submitResult)) {
          resetEditor(editor);
        }
      }
    };

    const unregisterRootListener = editor.registerRootListener(
      (rootElement, previousRootElement) => {
        previousRootElement?.removeEventListener("keydown", handleRootKeyDownCapture, {
          capture: true,
        });
        rootElement?.addEventListener("keydown", handleRootKeyDownCapture, {
          capture: true,
        });
        previousRootElement?.removeEventListener("keydown", handleNonEnterScopedKeydown, {
          capture: true,
        });
        rootElement?.addEventListener("keydown", handleNonEnterScopedKeydown, {
          capture: true,
        });
      },
    );

    return () => {
      unregisterEnter();
      unregisterBackspace();
      unregisterRootListener();
      editor.getRootElement()?.removeEventListener("keydown", handleRootKeyDownCapture, {
        capture: true,
      });
      editor.getRootElement()?.removeEventListener("keydown", handleNonEnterScopedKeydown, {
        capture: true,
      });
    };
  }, [
    allowSubmitWhenEmpty,
    disabled,
    editor,
    enterSubmits,
    onModifiedSubmit,
    onSubmit,
    submitDisabled,
  ]);

  return null;
}

export function shouldRecordUserInputStart(tags: ReadonlySet<string>): boolean {
  return !tags.has(PROGRAMMATIC_UPDATE_TAG) && !tags.has(HISTORY_NAVIGATION_UPDATE_TAG);
}

interface TextContentPublicationState {
  lastPublishedText: string;
  pendingComposition: boolean;
}

export function resolveTextContentPublication(params: {
  composing: boolean;
  nextText: string;
  state: TextContentPublicationState;
}): { publish: string | null; state: TextContentPublicationState } {
  if (params.composing) {
    return {
      publish: null,
      state: { ...params.state, pendingComposition: true },
    };
  }
  if (params.nextText === params.state.lastPublishedText) {
    return {
      publish: null,
      state: params.state.pendingComposition
        ? { ...params.state, pendingComposition: false }
        : params.state,
    };
  }
  return {
    publish: params.nextText,
    state: { lastPublishedText: params.nextText, pendingComposition: false },
  };
}

/**
 * The text-change plugin
 *
 * With Lexical's own OnChangePlugin, the first character typed into an empty editor is skipped outright by its internal
 * `prevEditorState.isEmpty()`, so the parent's input state misses the first character and the send button and input content misalign.
 * Here we listen to updates ourselves, syncing only when the serialized markdown truly changes, and first-character input reports back reliably.
 */
function TextContentPlugin({
  onChange,
  onUserInputClear,
  onUserInputPresenceChange,
  onUserInputStart,
  taskId,
}: {
  onChange?: (text: string) => void;
  onUserInputClear?: () => void;
  onUserInputPresenceChange?: (presence: UserInputPresence) => void;
  onUserInputStart?: () => void;
  taskId?: string | null;
}) {
  const [editor] = useLexicalComposerContext();
  // The IME composition flag: not read directly from editor.isComposing(), because whether it already reflects the composition state
  // while an update listener runs synchronously has timing uncertainty, and missing a true would misreport long Chinese/Japanese composition cost as typing jank.
  // Maintained ourselves from compositionstart/compositionend events instead - robust and controllable.
  const composingRef = useRef(false);
  const compositionEndFrameRef = useRef<number | null>(null);
  const publicationRef = useRef<TextContentPublicationState | null>(null);
  if (!publicationRef.current) {
    publicationRef.current = {
      lastPublishedText: getEditorMarkdown(editor.getEditorState()),
      pendingComposition: false,
    };
  }

  const publishEditorState = useCallback(() => {
    if (!onChange || composingRef.current) return false;
    const nextText = getEditorMarkdown(editor.getEditorState());
    onUserInputPresenceChange?.({
      raw: nextText.length > 0,
      trimmed: nextText.trim().length > 0,
    });
    const publication = resolveTextContentPublication({
      composing: false,
      nextText,
      state: publicationRef.current!,
    });
    publicationRef.current = publication.state;
    if (publication.publish === null) return false;
    onChange(publication.publish);
    return true;
  }, [editor, onChange, onUserInputPresenceChange]);

  useEffect(() => {
    const startComposition = () => {
      composingRef.current = true;
      publicationRef.current = {
        ...publicationRef.current!,
        pendingComposition: true,
      };
      if (compositionEndFrameRef.current !== null) {
        cancelAnimationFrame(compositionEndFrameRef.current);
        compositionEndFrameRef.current = null;
      }
    };
    const finishComposition = () => {
      composingRef.current = false;
      if (compositionEndFrameRef.current !== null) {
        cancelAnimationFrame(compositionEndFrameRef.current);
      }
      // Chrome has already handled input before compositionend; Firefox/Safari may handle it right after.
      // The next frame is only a cross-browser fallback; when the real update listener publishes first, this no-ops on identical content.
      compositionEndFrameRef.current = requestAnimationFrame(() => {
        compositionEndFrameRef.current = null;
        publishEditorState();
      });
    };
    const unregisterStart = editor.registerCommand(
      COMPOSITION_START_COMMAND,
      () => {
        startComposition();
        return false;
      },
      COMMAND_PRIORITY_LOW,
    );
    const unregisterEnd = editor.registerCommand(
      COMPOSITION_END_COMMAND,
      () => {
        finishComposition();
        return false;
      },
      COMMAND_PRIORITY_LOW,
    );
    const unregisterRoot = editor.registerRootListener((rootElement, previousRootElement) => {
      previousRootElement?.removeEventListener("compositionstart", startComposition);
      previousRootElement?.removeEventListener("compositionend", finishComposition);
      rootElement?.addEventListener("compositionstart", startComposition);
      rootElement?.addEventListener("compositionend", finishComposition);
    });
    return () => {
      unregisterStart();
      unregisterEnd();
      unregisterRoot();
      if (compositionEndFrameRef.current !== null) {
        cancelAnimationFrame(compositionEndFrameRef.current);
        compositionEndFrameRef.current = null;
      }
    };
  }, [editor, publishEditorState]);

  useEffect(() => {
    if (!onChange) {
      return;
    }

    return editor.registerUpdateListener(({ dirtyElements, dirtyLeaves, editorState, tags }) => {
      if (dirtyElements.size === 0 && dirtyLeaves.size === 0) {
        return;
      }

      const userInputUpdate = shouldRecordUserInputStart(tags);
      if (userInputUpdate) onUserInputStart?.();
      // The candidate content stays in Lexical, but the send button keeps the old interaction, subscribing only to the has-content boolean.
      if (composingRef.current) {
        editorState.read(() => {
          const nextText = $getRoot().getTextContent();
          onUserInputPresenceChange?.({
            raw: nextText.length > 0,
            trimmed: nextText.trim().length > 0,
          });
        });
        return;
      }
      // Typing-jank timing: ordinary typing serializes the current state once per keystroke; the IME candidate phase stays entirely in Lexical,
      // and only the final update after compositionend serializes and publishes to the React draft owner.
      const startedAt = performance.now();
      const nextText = getEditorMarkdown(editorState);
      onUserInputPresenceChange?.({
        raw: nextText.length > 0,
        trimmed: nextText.trim().length > 0,
      });
      if (nextText.length === 0 && userInputUpdate) onUserInputClear?.();
      const publicationState = publicationRef.current!;
      const compositionCommit = publicationState.pendingComposition;
      const publication = resolveTextContentPublication({
        composing: composingRef.current,
        nextText,
        state: publicationState,
      });
      publicationRef.current = publication.state;
      if (publication.publish === null) return;

      onChange(publication.publish);

      const lagMs = performance.now() - startedAt;
      // Programmatic rewrites and IME composition do not count as typing jank (uniformly short-circuited in recordInputLag).
      recordInputLag({
        lagMs,
        textLength: nextText.length,
        isProgrammatic: tags.has(PROGRAMMATIC_UPDATE_TAG),
        isComposing: composingRef.current || compositionCommit,
        taskId: taskId ?? undefined,
      });
    });
  }, [editor, onChange, onUserInputClear, onUserInputPresenceChange, onUserInputStart, taskId]);

  return null;
}

/** The plugin controlling the editor's editable state */
function EditablePlugin({ editable }: { editable: boolean }) {
  const [editor] = useLexicalComposerContext();

  useEffect(() => {
    editor.setEditable(editable);
  }, [editor, editable]);

  return null;
}

function E2ELexicalInputBridgePlugin({ inputTestId }: { inputTestId?: string }) {
  const [editor] = useLexicalComposerContext();

  useEffect(() => {
    if (!inputTestId || typeof document === "undefined") {
      return;
    }

    const bridge = {
      focus: () => editor.focus(),
      getEditorState: () => editor.getEditorState(),
      getText: () => getEditorMarkdown(editor.getEditorState()),
      setText: (text: string) => replaceEditorText(editor, text),
      setTextWithPluginMentions: (text: string) =>
        replaceEditorTextWithPluginMentions(editor, text),
      setEditorStateJson: (editorStateJson: string) =>
        replaceEditorStateJson(editor, editorStateJson),
    };

    let attachedInput: HTMLElement | null = null;
    const detachBridge = (input: HTMLElement | null) => {
      if (
        input &&
        (input as { __forgeLexicalInputE2E?: typeof bridge }).__forgeLexicalInputE2E === bridge
      ) {
        delete (input as { __forgeLexicalInputE2E?: typeof bridge }).__forgeLexicalInputE2E;
      }
      input?.removeAttribute("data-e2e-lexical-bridge");
    };
    const attachBridge = (input: HTMLElement | null) => {
      if (attachedInput && attachedInput !== input) {
        detachBridge(attachedInput);
      }
      attachedInput = input;
      if (!input) {
        return;
      }

      // E2E needs to drive real Lexical state; changing only the DOM contenteditable would bypass editor update,
      // easily typing text into the main input by mistake and detaching test conclusions from product behavior.
      Object.defineProperty(input, "__forgeLexicalInputE2E", {
        configurable: true,
        value: bridge,
      });
      input.setAttribute("data-e2e-lexical-bridge", "ready");
    };

    const resolveInput = (rootElement: HTMLElement | null) => {
      if (rootElement?.getAttribute("data-testid") === inputTestId) {
        return rootElement;
      }
      return document.querySelector<HTMLElement>(`[data-testid="${inputTestId}"]`);
    };

    let retryTimer: number | null = null;
    const tryAttachBridge = () => {
      const nextInput = resolveInput(editor.getRootElement());
      attachBridge(nextInput);
      if (nextInput && retryTimer !== null) {
        window.clearInterval(retryTimer);
        retryTimer = null;
      }
    };
    const unregisterRoot = editor.registerRootListener((rootElement, previousRootElement) => {
      if (previousRootElement !== rootElement) {
        detachBridge(previousRootElement);
      }
      // The E2E bridge used to query the DOM only once in an effect.
      // If the editor root mounts later than the plugin or gets remounted by Lexical, the bridge would be missing forever.
      attachBridge(resolveInput(rootElement));
    });

    tryAttachBridge();
    // In the edit scenario, ChatPromptEditor's initialValue backfill, Lexical root registration and
    // the React DOM commit order may span multiple frames. The short polling only re-hangs the test bridge, taking no part in product behavior.
    retryTimer = window.setInterval(tryAttachBridge, 100);

    return () => {
      unregisterRoot();
      if (retryTimer !== null) {
        window.clearInterval(retryTimer);
      }
      detachBridge(attachedInput);
    };
  }, [editor, inputTestId]);

  return null;
}

function PromptHistoryPlugin({
  entries,
  disabled,
}: {
  entries: readonly string[];
  disabled?: boolean;
}) {
  const [editor] = useLexicalComposerContext();
  const historyIndexRef = useRef<number | null>(null);
  const applyingHistoryRef = useRef(false);

  useEffect(() => {
    if (historyIndexRef.current !== null && entries[historyIndexRef.current] === undefined) {
      historyIndexRef.current = null;
    }
  }, [entries]);

  useEffect(() => {
    return editor.registerUpdateListener(({ dirtyElements, dirtyLeaves, editorState }) => {
      if (dirtyElements.size === 0 && dirtyLeaves.size === 0) {
        return;
      }

      if (applyingHistoryRef.current) {
        applyingHistoryRef.current = false;
        return;
      }

      const currentIndex = historyIndexRef.current;
      if (currentIndex === null) {
        return;
      }

      if (entries[currentIndex] === undefined) {
        historyIndexRef.current = null;
        return;
      }

      if (getEditorMarkdown(editorState) !== entries[currentIndex]) {
        historyIndexRef.current = null;
      }
    });
  }, [editor, entries]);

  const applyHistoryEntry = useCallback(
    (nextIndex: number | null, nextValue: string) => {
      historyIndexRef.current = nextIndex;
      applyingHistoryRef.current = true;
      // Use the dedicated HISTORY_NAVIGATION_UPDATE_TAG instead of the generic PROGRAMMATIC_UPDATE_TAG,
      // so SlashCommandPlugin can tell "history backfill" from "user typing a slash query",
      // preventing the panel from reopening when a history entry containing / is backfilled and swallowing later arrow keys at COMMAND_PRIORITY_CRITICAL.
      editor.update(
        () => {
          const root = $getRoot();
          root.clear();
          for (const line of nextValue.split("\n\n")) {
            const paragraph = $createParagraphNode();
            if (line) {
              paragraph.append($createTextNode(line));
            }
            root.append(paragraph);
          }
          root.getLastChild()?.selectEnd();
        },
        { tag: HISTORY_NAVIGATION_UPDATE_TAG },
      );
    },
    [editor],
  );

  const handleHistoryNavigation = useCallback(
    (direction: "up" | "down") => (event: KeyboardEvent | null) => {
      if (!event) return false;

      if (
        disabled ||
        event.shiftKey ||
        event.ctrlKey ||
        event.metaKey ||
        event.altKey ||
        event.isComposing
      ) {
        return false;
      }

      const text = getEditorMarkdown(editor.getEditorState());
      const currentIndex = historyIndexRef.current;

      // History navigation takes over up/down keys only on "empty input" or "already in history browsing",
      // avoiding stealing multi-line input's original cursor movement.
      if (currentIndex === null && text.length > 0) {
        return false;
      }

      const result = navigatePromptHistory(entries, currentIndex, direction);
      if (!result.shouldHandle) {
        return false;
      }

      event.preventDefault();
      applyHistoryEntry(result.nextIndex, result.nextValue);
      return true;
    },
    [applyHistoryEntry, disabled, editor, entries],
  );

  useEffect(() => {
    const unregisterUp = editor.registerCommand(
      KEY_ARROW_UP_COMMAND,
      handleHistoryNavigation("up"),
      COMMAND_PRIORITY_HIGH,
    );
    const unregisterDown = editor.registerCommand(
      KEY_ARROW_DOWN_COMMAND,
      handleHistoryNavigation("down"),
      COMMAND_PRIORITY_HIGH,
    );

    return () => {
      unregisterUp();
      unregisterDown();
    };
  }, [editor, handleHistoryNavigation]);

  return null;
}

function isCollapsedSelectionAtEditorStart(): boolean {
  const selection = $getSelection();
  if (!$isRangeSelection(selection) || !selection.isCollapsed()) {
    return false;
  }

  const [startPoint] = selection.getStartEndPoints() ?? [];
  if (!startPoint || startPoint.offset !== 0) {
    return false;
  }

  const root = $getRoot();
  const startNode = startPoint.getNode();
  if (startPoint.type === "text") {
    const firstTextNode = root.getAllTextNodes()[0] ?? null;
    return firstTextNode?.is(startNode) ?? root.getTextContentSize() === 0;
  }

  if (startNode.is(root)) {
    return true;
  }

  const firstDescendant = root.getFirstDescendant();
  return firstDescendant?.is(startNode) ?? root.getTextContentSize() === 0;
}

function LeadingChineseSlashAliasPlugin({ disabled }: { disabled?: boolean }) {
  const [editor] = useLexicalComposerContext();

  useEffect(() => {
    if (disabled) {
      return;
    }

    const handleBeforeInput = (event: InputEvent) => {
      let shouldNormalize = false;
      editor.getEditorState().read(() => {
        shouldNormalize = shouldNormalizeLeadingChineseSlashAliasInput({
          data: event.data,
          inputType: event.inputType,
          isAtEditorStart: isCollapsedSelectionAtEditorStart(),
          isComposing: event.isComposing,
        });
      });

      if (!shouldNormalize) {
        return;
      }

      // With a Chinese IME, a user wanting to type `/` at the input's first position to summon a command
      // may actually type the ideographic comma `、`. Here only a genuinely hand-typed `、` at the very start of the whole text is intercepted
      // and normalized to a standard `/` immediately, avoiding the ideographic comma spreading into a second matching syntax for slash commands.
      event.preventDefault();
      editor.update(
        () => {
          if (!isCollapsedSelectionAtEditorStart()) {
            return;
          }

          const selection = $getSelection();
          if (!$isRangeSelection(selection)) {
            return;
          }

          selection.insertText(STANDARD_SLASH_TRIGGER);
        },
        { tag: PROGRAMMATIC_UPDATE_TAG },
      );
    };

    return editor.registerRootListener((rootElement, previousRootElement) => {
      previousRootElement?.removeEventListener("beforeinput", handleBeforeInput as EventListener);
      rootElement?.addEventListener("beforeinput", handleBeforeInput as EventListener);
    });
  }, [disabled, editor]);

  return null;
}

function PasteCapturePlugin({
  disabled,
  onPaste,
}: {
  disabled?: boolean;
  onPaste?: (event: ChatComposerPasteEvent) => void;
}) {
  const [editor] = useLexicalComposerContext();

  useEffect(() => {
    if (!onPaste) {
      return;
    }

    const handlePaste = (event: ClipboardEvent) => {
      if (disabled) {
        return;
      }

      const wasDefaultPrevented = event.defaultPrevented;
      onPaste(event);
      if (event.defaultPrevented && !wasDefaultPrevented) {
        // After a long text has been turned into an attachment, Lexical's follow-up paste command must be blocked,
        // or both "the attachment exists and the body was also inserted" would duplicate the content.
        event.stopImmediatePropagation();
      }
    };

    return editor.registerRootListener((rootElement, previousRootElement) => {
      previousRootElement?.removeEventListener("paste", handlePaste, {
        capture: true,
      });
      rootElement?.addEventListener("paste", handlePaste, { capture: true });
    });
  }, [disabled, editor, onPaste]);

  return null;
}

/** Expose focus / clear / getText to the outside */
export function insertEditorMention(
  editor: LexicalEditor,
  mention: ComposerMentionPrefill,
  selectionState?: EditorState,
) {
  const selection = selectionState?.read(() => $getSelection()?.clone() ?? null);
  editor.update(
    () => {
      // Once the overlay takes focus the Lexical selection is lost; restore the pre-menu cursor, avoiding overwriting the whole draft.
      // The draft may have been replaced while the menu was open; when the old node no longer exists the selection must not be restored, or Lexical throws.
      if ($isRangeSelection(selection)) {
        if ($getNodeByKey(selection.anchor.key) && $getNodeByKey(selection.focus.key)) {
          $setSelection(selection);
        } else {
          $getRoot().selectEnd();
        }
      }
      let target = $getSelection();
      if (!$isRangeSelection(target)) target = $getRoot().selectEnd();
      const trailing = $createTextNode(" ");
      target.insertNodes([$createPromptMentionNode(mention), trailing]);
      trailing.selectEnd();
    },
    { tag: PROGRAMMATIC_UPDATE_TAG },
  );
}

function EditorApiPlugin({
  editorApiRef,
}: {
  editorApiRef?: React.MutableRefObject<LexicalChatInputHandle | null>;
}) {
  const [editor] = useLexicalComposerContext();

  useEffect(() => {
    if (!editorApiRef) {
      return;
    }

    const voiceText = createVoiceTextWriter(editor);
    editorApiRef.current = {
      clear: () => resetEditor(editor),
      clearHistory: () => {
        editor.dispatchCommand(CLEAR_HISTORY_COMMAND, undefined);
      },
      focus: () => editor.focus(),
      getEditorState: () => editor.getEditorState(),
      getMarkdown: () => getEditorMarkdown(editor.getEditorState()),
      getText: () => getEditorMarkdown(editor.getEditorState()),
      appendText: (text: string) => appendEditorPlainText(editor, text),
      appendFileMention: (
        label: string,
        value: string,
        markdown: string,
        data?: MentionItemData,
        trailingText = " ",
      ) => appendEditorFileMention(editor, label, value, markdown, data, trailingText),
      beginVoiceText: voiceText.beginVoiceText,
      setVoiceText: voiceText.setVoiceText,
      endVoiceText: voiceText.endVoiceText,
      insertMention: (mention, selectionState) =>
        insertEditorMention(editor, mention, selectionState),
      prependMentionIfMissing: (mention) => prependEditorMentionIfMissing(editor, mention),
      setMention: (mention, trailingText) =>
        replaceEditorWithMention(editor, mention, trailingText),
      setText: (text: string) => replaceEditorText(editor, text),
      setTextWithPluginMentions: (text: string) =>
        replaceEditorTextWithPluginMentions(editor, text),
      setEditorStateJson: (editorStateJson: string) =>
        replaceEditorStateJson(editor, editorStateJson),
      setSkillMention: (skillName: string, markdown = `$${skillName}`, trailingText = " ") =>
        replaceEditorWithSkillMention(editor, skillName, markdown, trailingText),
      setSlashCommandMention: (
        commandName: string,
        markdown = `/${commandName}`,
        trailingText = " ",
      ) => replaceEditorWithSlashCommandMention(editor, commandName, markdown, trailingText),
    };

    return () => {
      editorApiRef.current = null;
    };
  }, [editor, editorApiRef]);

  return null;
}

interface LexicalChatInputProps {
  placeholder?: string;
  disabled?: boolean;
  submitDisabled?: boolean;
  allowSubmitWhenEmpty?: boolean;
  enterSubmits?: boolean;
  onSubmit: (text: string) => LexicalSubmitResult;
  onModifiedSubmit?: (text: string) => LexicalSubmitResult;
  onChange?: (text: string) => void;
  onUserInputClear?: () => void;
  onUserInputPresenceChange?: (presence: UserInputPresence) => void;
  onUserInputStart?: () => void;
  onFocus?: () => void;
  triggerPanelContainer?: HTMLElement | null;
  workspacePath: string;
  workspaceIdentity?: string;
  taskId: string | null;
  /** Affects only the Skill reference directory; the draft may use the prewarm Session runtime. */
  skillCatalogSessionId?: string | null;
  inputTestId?: string;
  editorApiRef?: React.MutableRefObject<LexicalChatInputHandle | null>;
  promptHistory?: readonly string[];
  avoidIosInputFocusZoom?: boolean;
  compactPlaceholder?: boolean;
  onWhiteboardMentionSelected?: (boardId: string) => void | Promise<void>;
  onPaste?: (event: ChatComposerPasteEvent) => void;
  excludedSlashCommandNames?: readonly string[];
  /** App-level local slash commands (like `/side`) execute a UI action on selection, never sending. */
  appSlashCommands?: readonly AppSlashCommand[];
  /** The mention (@/#) panel switch. Explicitly off while the v4 data surface is unready; the entry stays. */
  enableMentionPanel?: boolean;
  /** Extra plugins the caller mounts in the same LexicalComposer (like design-mode element token sync) */
  extraPlugins?: React.ReactNode;
}

const EDITOR_THEME = {
  paragraph: "m-0",
};

export function LexicalChatInput({
  placeholder,
  disabled = false,
  submitDisabled = false,
  allowSubmitWhenEmpty = false,
  enterSubmits = true,
  onSubmit,
  onModifiedSubmit,
  onChange,
  onUserInputClear,
  onUserInputPresenceChange,
  onUserInputStart,
  onFocus,
  triggerPanelContainer,
  workspacePath,
  workspaceIdentity,
  taskId,
  skillCatalogSessionId,
  inputTestId,
  editorApiRef,
  promptHistory = [],
  avoidIosInputFocusZoom = false,
  compactPlaceholder = false,
  onWhiteboardMentionSelected,
  onPaste,
  excludedSlashCommandNames,
  appSlashCommands,
  extraPlugins,
  enableMentionPanel = true,
}: LexicalChatInputProps) {
  const inputMountedAtRef = useRef(Date.now());
  const lastReadyLogKeyRef = useRef<string | null>(null);
  const activeTaskProvider = useChatViewActiveTaskProvider(
    taskId,
    workspacePath,
    workspaceIdentity,
  );
  useEffect(() => {
    const readyLogKey = [
      workspaceIdentity ?? workspacePath,
      taskId ?? "draft",
      activeTaskProvider,
      triggerPanelContainer ? "trigger-ready" : "trigger-missing",
    ].join("|");
    if (lastReadyLogKeyRef.current === readyLogKey) {
      return;
    }
    lastReadyLogKeyRef.current = readyLogKey;

    let frameId: number | null = null;
    const logReady = () => {
      logger.info("[LexicalChatInput] Input editor first frame done", {
        durationMs: Date.now() - inputMountedAtRef.current,
        activeTaskProvider,
        disabled,
        hasPromptHistory: promptHistory.length > 0,
        submitDisabled,
        taskId,
        triggerPanelReady: Boolean(triggerPanelContainer),
        workspaceIdentity: workspaceIdentity ?? null,
        workspacePath,
      });
    };

    // Lexical editor initialization, the slash/mention plugins and the external portal belong to different components.
    // Measuring at the browser's next frame here aligns with the composer shell's first frame and toolbar portal ready.
    if (typeof requestAnimationFrame === "function") {
      frameId = requestAnimationFrame(logReady);
    } else {
      logReady();
    }

    return () => {
      if (frameId !== null) {
        cancelAnimationFrame(frameId);
      }
    };
  }, [
    activeTaskProvider,
    disabled,
    promptHistory.length,
    submitDisabled,
    taskId,
    triggerPanelContainer,
    workspaceIdentity,
    workspacePath,
  ]);
  const handleSubmit = useCallback(
    (text: string) => {
      const submitResult = onSubmit(text);
      requestAnimationFrame(() => {
        editorApiRef?.current?.focus();
      });
      return submitResult;
    },
    [editorApiRef, onSubmit],
  );
  // Lexical's ContentEditable props are a mutually exclusive union type,
  // where aria-placeholder, once present, requires placeholder to exist at the same time.
  // Writing ternary JSX directly used to make TypeScript lose this linked constraint when merging the two branches, falsely reporting placeholder missing.
  const contentEditableProps: React.ComponentProps<typeof ContentEditable> = placeholder
    ? {
        "aria-placeholder": placeholder,
        placeholder: (
          <div
            className={`pointer-events-none absolute left-0 top-0 ${compactPlaceholder ? "line-clamp-2" : ""} ${resolveMobileInputTextSizeClassName(
              {
                avoidIosInputFocusZoom,
              },
            )} text-foreground-subtlest`}
          >
            {placeholder}
          </div>
        ),
      }
    : {
        placeholder: null,
      };

  const contentEditable = (
    <ContentEditable
      // Bugfix: a mention node is a fixed-line-height inline-flex chip, and ordinary body text inheriting the browser's normal line-height
      // would compute baselines in a different line box when typing continues after a token; here body line height is explicitly converged, and phone remote control may use 16px to prevent iOS focus zoom.
      className={`min-h-10 max-h-40 overflow-y-auto ${resolveMobileInputTextSizeClassName({
        avoidIosInputFocusZoom,
      })} text-foreground outline-none`}
      data-testid={inputTestId}
      onFocus={onFocus}
      {...contentEditableProps}
    />
  );

  const initialConfig = useMemo(
    () => ({
      namespace: "ChatInput",
      theme: EDITOR_THEME,
      nodes: [PromptMentionNode],
      // Recreating LexicalComposer initialConfig every render would record the input-area subtree as a props change;
      // the config content is itself static, and a fixed reference avoids unrelated state updates bubbling through the composer subtree.
      onError: (error: Error) => {
        logger.error("[LexicalChatInput] editor error:", error);
      },
    }),
    [],
  );

  return (
    <div className="relative flex-1">
      <LexicalComposer initialConfig={initialConfig}>
        <div className="relative">
          <PlainTextPlugin contentEditable={contentEditable} ErrorBoundary={LexicalErrorBoundary} />
          <HistoryPlugin />
          <PromptClipboardPlugin />
          <TextContentPlugin
            onChange={onChange}
            onUserInputClear={onUserInputClear}
            onUserInputPresenceChange={onUserInputPresenceChange}
            onUserInputStart={onUserInputStart}
            taskId={taskId}
          />
          <KeyboardPlugin
            onSubmit={handleSubmit}
            onModifiedSubmit={onModifiedSubmit}
            disabled={disabled}
            submitDisabled={submitDisabled}
            allowSubmitWhenEmpty={allowSubmitWhenEmpty}
            enterSubmits={enterSubmits}
          />
          <PromptHistoryPlugin entries={promptHistory} disabled={disabled} />
          <EditablePlugin editable={!disabled} />
          <E2ELexicalInputBridgePlugin inputTestId={inputTestId} />
          <EditorApiPlugin editorApiRef={editorApiRef} />
          <LeadingChineseSlashAliasPlugin disabled={disabled} />
          <PasteCapturePlugin disabled={disabled} onPaste={onPaste} />
        </div>
        <SlashCommandPlugin
          workspacePath={workspacePath}
          workspaceIdentity={workspaceIdentity}
          sessionId={skillCatalogSessionId ?? taskId}
          provider={activeTaskProvider}
          container={triggerPanelContainer}
          disabled={disabled}
          excludedCommandNames={excludedSlashCommandNames}
          appCommands={appSlashCommands}
        />
        {enableMentionPanel ? (
          <MentionPlugin
            workspacePath={workspacePath}
            workspaceIdentity={workspaceIdentity}
            sessionId={skillCatalogSessionId ?? taskId}
            provider={activeTaskProvider}
            container={triggerPanelContainer}
            disabled={disabled}
            onWhiteboardMentionSelected={onWhiteboardMentionSelected}
          />
        ) : null}
        {extraPlugins}
      </LexicalComposer>
    </div>
  );
}

/** A simple error boundary */
function LexicalErrorBoundary({ children }: { children: React.ReactNode }) {
  return <>{children}</>;
}
