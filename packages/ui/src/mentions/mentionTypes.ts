export type MentionCategory =
  | "files"
  | "skills"
  | "commands"
  | "subagents"
  | "whiteboards"
  | "sessions"
  | "plugins"
  /** Candidate given by a plugin composer.mention entry (docs/plugins/extension-host.md §16.6): serialized as the insertText original. */
  | "extensions"
  /** A page element picked in the built-in browser design mode (it does not enter the @ candidate panel, and is inserted only by picking) */
  | "elements";

export interface MentionItemData {
  kind?: "file" | "directory" | "whiteboard";
  path?: string;
  relativePath?: string;
  /** Used only for candidate display; the execution path and the canonical link do not depend on the root name. */
  rootName?: string;
  boardId?: string;
  scope?: "built-in" | "workspace" | "user" | "plugin";
  source?: "built-in" | "user" | "plugin";
  model?: string;
  /** The stable identity of a Plugin reference (`name@marketplace`), the canonical link target; the label does not take part in identity. */
  pluginId?: string;
  /**
   * plugins: the store listing's original icon, for UI only, and must be loaded after HTTPS validation.
   * extensions: the Lucide icon name given by the candidate, and only icons in the extension icon whitelist are rendered (others show the generic plugin icon).
   */
  icon?: string;
}

export interface MentionItem {
  id: string;
  category: MentionCategory;
  label: string;
  description: string;
  value: string;
  markdown: string;
  keywords?: string[];
  data?: MentionItemData;
  /**
   * A localized display name used only for panel rendering (such as the displayName of a Plugin listing).
   * `label` is both the panel text and the label of the chip/markdown carrier; localizing `label` directly would make the
   * composer chip and the message bubble (rebuilt from the markdown label) display inconsistently; the panel display name goes through this field separately.
   */
  displayLabel?: string;
  /** Disabled state (V1 same-name Plugin conflict failing closed): visible in the panel but not selectable. */
  disabled?: boolean;
  /** The reason for being disabled, shown in the weak-info slot on the right of the candidate row. */
  disabledReason?: string;
}

export interface MentionCategoryResult {
  items: MentionItem[];
  groups?: Array<{ id: string; title: string; items: MentionItem[] }>;
  loading: boolean;
  error: Error | null;
  emptyText: string;
  title: string;
  refresh?: () => Promise<void>;
}
