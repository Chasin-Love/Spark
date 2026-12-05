import type { ModelSelection } from "./model-selection.js";
import type { BuiltInSubagentName } from "./subagents-types.js";
import type { WorkspaceHookDefinition, WorkspaceHookEventName } from "./workspace-hook-config.js";

export interface RemoteSyncWriteAccessResult {
  ok: boolean;
  path: string;
  error?: string;
}

/**
 * The service shape shared by every category of data sync (docs/remote/data-sync.md).
 * Both ends implement the same set of methods, the Renderer dispatches by category; the comparison logic is done in Renderer pure functions.
 */

/** The reason an entry cannot take part in sync. exportBlockedReason is judged by the source end, and overwriteBlockedReason by the target end. */
export type DataSyncBlockedReason =
  | "size-limit"
  | "contains-symlink"
  | "target-symlink"
  | "compat-directory"
  /** The same-named inline plugin on the target end is not under `~/.spark/plugins` (for example a checkout under development). */
  | "external-directory"
  /** The whole category cannot be imported on the target end: what actually takes effect on the remote is the `~/.agents` compatible config (MCP), and a push would invalidate it. */
  | "target-compat-config"
  /** marketplace plugin: the local source has been deleted (Orphaned Installed Plugin). */
  | "source-removed"
  /** marketplace plugin: the latest version of the remote source differs from the local version, so it cannot be updated. */
  | "remote-latest-mismatch"
  /** marketplace plugin: a local-directory-type source mirror does not support dependencies across marketplaces. */
  | "cross-marketplace-dependency"
  /** marketplace plugin: the source type (such as npm) does not support sync. */
  | "unsupported-source";

/** A lightweight signature: file count + total bytes. A difference is judged as different content, and the full hash is computed only when they are the same. */
export interface DataSyncItemSignature {
  fileCount: number;
  totalBytes: number;
}

/**
 * Subagent category: the dependencies referenced by name in frontmatter (only the string form supported at runtime; an object-form MCP is an inline config and does not depend on the target end).
 * The popup judges what is missing using the target-end lists of the MCP / skills categories in the same popup, with names matched by each category's alignment rule (trim + lowercase).
 */
export interface DataSyncItemDependencies {
  mcpServers?: string[];
  skills?: string[];
}

/** Subagent category: the display info of the built-in agent model override. Alignment and comparison still go by key and contentHash. */
export interface DataSyncModelOverrideSummary {
  modelId: string;
  reasoningLevel?: string;
}

export interface DataSyncListItem {
  /** The alignment key; the same on both ends is regarded as the same item. */
  key: string;
  name: string;
  description?: string;
  /** Plugin category: the Plugin id (`name@marketplace`, keeping case). */
  pluginId?: string;
  /** Present only for entries with a reliable version source (for example store install metadata). */
  version?: string;
  /** Compared by version only (marketplace plugins): the same version means already synced, and no content hash is computed. */
  versionOnly?: boolean;
  /** As the target: the latest version this entry's source can currently install (for a marketplace plugin, the version in that end's catalog). */
  latestVersion?: string;
  signature?: DataSyncItemSignature;
  /** The hash of a JSON-type entry is very cheap and can be returned directly in list; for directory types leave it empty and call contentHashes on demand. */
  contentHash?: string;
  enabled: boolean;
  /** The reason it cannot be exported as a source. */
  exportBlockedReason?: DataSyncBlockedReason;
  /** The reason it cannot be overwritten as a target. */
  overwriteBlockedReason?: DataSyncBlockedReason;
  /** Subagent category: the referenced MCP servers and skills (used only for inline hints, and not affecting row state or checking). */
  dependencies?: DataSyncItemDependencies;
  /** Subagent category: the model override row of a built-in agent, from which the popup shows an explanation row (docs/remote/data-sync.md, 'Subagents'). */
  builtInModelOverride?: DataSyncModelOverrideSummary;
  /**
   * Skills category: within the same end, the key of the nearest skill whose directory contains this entry's directory.
   * When parent and child skills are pushed together, the popup uses it to put the child skill and the topmost selected ancestor in the same batch (the child skill is written along with the parent directory).
   */
  parentKey?: string;
}

export interface DataSyncListResult {
  items: DataSyncListItem[];
  homeDir: string;
  /** The reason the whole category cannot be imported as a target; when it has a value, all rows of that category are unselectable. */
  importBlockedReason?: DataSyncBlockedReason;
}

/**
 * The workspace mapping passed by entries with project context (the connection wizard, the Header, the sidebar project menu): local project path -> remote project path.
 * Categories that need path rewriting (MCP) do the workspace rewrite and then the home rewrite when comparing and pushing; other categories ignore it. The settings page entry does not pass it.
 */
export interface DataSyncWorkspaceMapping {
  sourceWorkspacePath: string;
  targetWorkspacePath: string;
}

export interface DataSyncContentHashesResult {
  /** Contains only keys that still exist and can be computed. */
  hashes: Record<string, string>;
}

export type DataSyncImportMode = "createOnly" | "overwrite";

export interface DataSyncImportItem {
  key: string;
  mode: DataSyncImportMode;
  /** Required on overwrite: the content hash of the target item when the list was loaded, recomputed before import, and a mismatch returns conflict. */
  expectedTargetHash?: string;
}

export type DataSyncImportStatus = "created" | "updated" | "skipped" | "conflict" | "failed";

export interface DataSyncImportResultItem {
  key: string;
  status: DataSyncImportStatus;
  error?: string;
}

export interface DataSyncImportResult {
  results: DataSyncImportResultItem[];
}

/** The device sync state written to this machine after each push ends. */
export type DeviceSyncResult = "success" | "partial" | "failed";

export interface DeviceSyncState {
  lastSyncAt: number;
  lastResult: DeviceSyncResult;
}

/**
 * The categories distinguished by category of the user config sync channel (`user-config-sync`): subagents, commands and hooks share this one channel.
 * A new category appends its id here, and registers its payload type in UserConfigSyncPayloadMap.
 */
export type UserConfigSyncCategory = "subagents" | "commands" | "hooks";

/** The result of a subagent export, which is also the input of the import. Transferred as the original file bytes, without form serialization. */
export interface SubagentDataSyncPayload {
  sourceHomeDir: string;
  items: Array<{
    /** name lowercased. */
    key: string;
    name: string;
    /** The file name under the source end's user agents root directory; kept when newly created on the target end. */
    fileName: string;
    /** The file bytes after the source end completes the markdown migration. */
    content: Uint8Array;
    enabled: boolean;
  }>;
  /** The selected built-in agent model overrides; the key is the state ID of the built-in agent (`built-in:built-in:<name lowercase>`). */
  builtInModelOverrides: Array<{
    key: string;
    name: BuiltInSubagentName;
    modelSelection: ModelSelection;
  }>;
}

/** The result of a command export, which is also the input of the import. Transferred as the original file bytes, without the form save interface. */
export interface CommandDataSyncPayload {
  sourceHomeDir: string;
  items: Array<{
    /** The relative path with `.md` removed, lowercased, for example `/git/commit`. */
    key: string;
    /** The command name keeping case, for example `/Git/commit`. */
    name: string;
    /** The path relative to the command root directory, uniformly separated by `/` (for example `git/commit.md`); kept when newly created on the target end. */
    relativePath: string;
    content: Uint8Array;
    enabled: boolean;
  }>;
}

/** The result of a hook export, which is also the input of the import. Each hook definition counts as one item, transferred as the original definition object (including pass-through fields). */
export interface HookDataSyncPayload {
  sourceHomeDir: string;
  /** `hooks.enabled === true` of the source end `config.json`; the target end uses it only to turn on the root-level switch, and never turns it off. */
  rootEnabled: boolean;
  items: Array<{
    /** The normalized hash of 'event + matcher + type + command' (process adds args, command adds shell). */
    key: string;
    event: WorkspaceHookEventName;
    /** The matcher of the group it is in; a group without a matcher does not carry this field. */
    matcher?: string;
    definition: WorkspaceHookDefinition;
  }>;
}

export interface UserConfigSyncPayloadMap {
  subagents: SubagentDataSyncPayload;
  commands: CommandDataSyncPayload;
  hooks: HookDataSyncPayload;
}
