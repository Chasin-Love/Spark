import type { CustomCommandRoot } from "../commands/index.js";
import type { HookEventName, HookMatcherConfig } from "../hooks/index.js";
import type { McpServerConfig } from "../interfaces/mcp.port.js";
import type { SkillRoot } from "../skills/index.js";
import type { ExecutionContext, TraceContext } from "../tracing/tracer.js";

export const SPARK_OFFICIAL_PLUGIN_MARKETPLACE = "spark-plugins-official";
// LEGACY COMPAT: previous official marketplace id. User settings (marketplace registrations,
// enabled-plugin keys like `name@zcode-plugins-official`) and on-disk marketplace/cache folders
// written before the rename still carry it; read both, write only the new id.
export const LEGACY_OFFICIAL_PLUGIN_MARKETPLACE = "zcode-plugins-official";
export const CLAUDE_OFFICIAL_PLUGIN_MARKETPLACE = "claude-plugins-official";
export const SPARK_INLINE_PLUGIN_MARKETPLACE = "inline";
export const SPARK_PLUGIN_HOST_COMMAND = "__zcode-plugin-host";
/**
 * Hidden subcommand: the dynamic workflow sandbox child-process entry (`__zcode-dwf-child <entry path>`; the last argv slot is the
 * entry file path written by the harness; the payload never travels the command line).
 *
 * Same family, same mechanism as {@link SPARK_PLUGIN_HOST_COMMAND}: the SEA single-file binary does not interpret Node CLI flags,
 * so the harness default `node --max-old-space-size=... <entry>` spawn hands the flags to the strict
 * parseArgs under SEA and fails every time. Under SEA it re-execs this binary instead, dispatched by `run.ts` **before** parseArgs.
 * The constant lives in contracts rather than dynamic-workflow-runtime: the latter deliberately does not depend on contracts (the app-free proof),
 * and bootstrap hands it to the harness as argsPrefix after the SEA judgment.
 */
export const SPARK_DWF_CHILD_COMMAND = "__zcode-dwf-child";

export function isOfficialMarketplaceId(id: string): boolean {
  // LEGACY COMPAT: the previous official id still designates the official marketplace.
  return isSparkOfficialMarketplaceId(id) || id === CLAUDE_OFFICIAL_PLUGIN_MARKETPLACE;
}

/** True for the official Spark marketplace under either its current or its legacy id. */
export function isSparkOfficialMarketplaceId(id: string): boolean {
  return id === SPARK_OFFICIAL_PLUGIN_MARKETPLACE || id === LEGACY_OFFICIAL_PLUGIN_MARKETPLACE;
}

/** Maps a possibly legacy official marketplace id to the current canonical id; other ids pass through. */
export function canonicalOfficialMarketplaceId(id: string): string {
  return id === LEGACY_OFFICIAL_PLUGIN_MARKETPLACE ? SPARK_OFFICIAL_PLUGIN_MARKETPLACE : id;
}

export type PluginSource = "official" | "inline" | "cache";
export type PluginDiagnosticSeverity = "warning" | "error";

export type PluginDiagnosticCode =
  | "plugin_startup_timeout"
  | "plugin_root_not_found"
  | "plugin_manifest_not_found"
  | "plugin_manifest_invalid"
  | "plugin_component_path_invalid"
  | "plugin_unsupported_component"
  | "plugin_skill_root_empty"
  | "plugin_mcp_read_failed"
  | "plugin_mcp_invalid"
  | "plugin_mcp_server_disabled"
  | "plugin_hook_read_failed"
  | "plugin_hook_invalid"
  | "plugin_hook_unsupported_event"
  | "plugin_dependency_invalid"
  | "plugin_dependency_missing"
  | "plugin_dependency_cycle"
  | "plugin_dependency_cross_marketplace"
  | "plugin_marketplace_invalid"
  | "plugin_marketplace_declaration_reserved"
  | "plugin_git_unavailable"
  | "plugin_archive_fetch_failed"
  | "plugin_marketplace_source_unsupported"
  | "plugin_validation_deferred"
  | "plugin_variable_missing"
  // A sensitive-option private file unreadable (corrupted or I/O failure): treated as empty; the diagnostic carries only the file path, no values.
  | "plugin_secrets_unreadable"
  | "plugin_duplicate_id"
  | "plugin_load_failed"
  | "plugin_not_found"
  | "plugin_ambiguous_name"
  | "plugin_hooks_need_consent"
  // #41d (R635): the repo plugins.enabledPlugins enable has no user-domain consent record for this workspace, so it did not take effect.
  | "plugin_enable_needs_workspace_consent"
  | "plugin_script_changed";

export interface PluginUserConfigOption {
  default?: string | number | boolean;
  description?: string;
  title?: string;
  required?: boolean;
  sensitive?: boolean;
  type?: "string" | "number" | "boolean" | "directory" | "file";
}

export type PluginOptionValue = string | number | boolean;
export type PluginOptionValues = Record<string, PluginOptionValue>;

export type PluginMarketplaceSourceConfig =
  | { source: "url"; headers?: Record<string, string>; url: string }
  | { path?: string; ref?: string; repo: string; source: "github"; sparsePaths?: string[] }
  | { path?: string; ref?: string; source: "git"; sparsePaths?: string[]; url: string }
  | { package: string; source: "npm" }
  | { source: "file"; path: string }
  | { source: "directory"; path: string };

export interface PluginMarketplaceConfig {
  source: PluginMarketplaceSourceConfig;
}

export interface PluginHookDetail {
  args?: string[];
  async?: boolean;
  command: string;
  event: HookEventName;
  matcher?: string;
  runnable: boolean;
  shell?: true | string;
  sourcePath: string;
  statusMessage?: string;
  timeout?: number;
  timeoutMs?: number;
  type: "command" | "process";
}

/** The component grouping types of the detail UI, in display order: agent / command / skill / hook / mcp. */
export type PluginComponentKind = "agent" | "command" | "skill" | "hook" | "mcp";

export interface PluginComponentItem {
  name: string;
  /** The discovered agent source file path; for CLI loading only, not projected into the component detail protocol. */
  path?: string;
  /** The description from the component frontmatter / manifest; omitted when missing, never forged. */
  description?: string;
}

export interface PluginComponentGroup {
  kind: PluginComponentKind;
  items: PluginComponentItem[];
}

/**
 * Store info (Store Listing): the display metadata a marketplace catalog entry carries, describing "how it is presented in the store";
 * it does not affect plugin function. All fields optional; the UI applies the degradation matrix when missing (letter avatar / hidden blocks / omitted info rows).
 */
export interface PluginStoreListing {
  /** The card/detail display name; falls back to the plugin name slug when missing. */
  displayName?: string;
  displayNameI18n?: Record<string, string>;
  /** The localized versions of the catalog entry description (the description body has its own field). */
  descriptionI18n?: Record<string, string>;
  /** The icon image: an https URL or a built-in plugin local asset path. */
  icon?: string;
  category?: string;
  /** The maintenance attribution inside the official marketplace; takes no part in execution permission or install-source judgments. */
  publisherType?: "official" | "community";
  author?: string;
  authorUrl?: string;
  homepage?: string;
  privacyPolicy?: string;
  termsOfService?: string;
  /** The detail page hero banner image. */
  heroImage?: string;
  /** The detail page example prompt capsules; clicking one starts a new session prefilled. */
  examplePrompts?: string[];
  examplePromptsI18n?: Record<string, string[]>;
  /**
   * Usable only with a paid plan: the catalog entry declares `requiresPaidPlan: true`, and the store card and detail page
   * show a hint icon right of the title. It expresses "conditions of use", not that the plugin itself is a paid product,
   * so it takes no part in install gating or billing; the name binds no concrete plan product, so a plan rename never expires the field.
   */
  requiresPaidPlan?: boolean;
  /**
   * The visible regions the catalog entry declares: `cn` domestic, `global` overseas. The store shows only the matching plugins for the current login region;
   * absent means visible in all regions. The CLI keeps only these two values, deduped, and writes nothing when filtering leaves it empty.
   * Affects store display only, never install or run (docs/plugin-marketplace-ui-ux.md "Targeted display by login region").
   */
  regions?: PluginStoreRegion[];
}

/** The regions of store targeted display: `cn` the domestic login entry, `global` the overseas login entry. */
export type PluginStoreRegion = "cn" | "global";

export interface PluginManifest {
  agents?: unknown;
  author?: unknown;
  channels?: unknown;
  commands?: unknown;
  dependencies?: unknown;
  description?: string;
  homepage?: string;
  hooks?: unknown;
  keywords?: unknown;
  license?: string;
  lspServers?: unknown;
  mcpServers?: unknown;
  name: string;
  outputStyles?: unknown;
  repository?: string;
  settings?: unknown;
  skills?: unknown;
  /** Plugin UI: the `ui.surfaces[]` panel entry declarations, parsed by adapters. */
  ui?: unknown;
  userConfig?: Record<string, PluginUserConfigOption>;
  version?: string;
}

/** The panel lifecycle: the first version accepts session-level only; `draft` stays closed until needed. */
export type PluginUiSurfaceAvailability = "session";
/** The title: a single string or a locale-keyed map (`{ "zh-CN": "...", "en-US": "..." }`). */
export type PluginUiSurfaceTitle = string | Record<string, string>;
export interface PluginUiSurfaceDefinition {
  id: string;
  title: PluginUiSurfaceTitle;
  icon?: string;
  /** The runtime namespaced MCP server name (`plugin:${name}:${server}`); the UI calls mcp/uiReadResource with it directly. */
  server: string;
  /** The raw server key declared in the manifest, for diagnostics and display only. */
  declaredServer: string;
  /** Must start with `ui://`. */
  resourceUri: string;
  availability: PluginUiSurfaceAvailability;
}

export interface PluginConfig {
  /**
   * Env names a plugin may expand via ${NAME} in MCP secret sinks (env/headers/oauth
   * secrets). Exact names only. App-owned ZCODE_- and SPARK_-prefixed names keep their
   * historical behavior and are always allowed;
   * any other name not listed here fails resolution (DECISIONS #41 / R550-R551).
   * User config only: the project schema never picks this key.
   */
  allowedEnvNames?: string[];
  dirs: string[];
  enabled: boolean;
  enabledPlugins: Record<string, boolean>;
  extraKnownMarketplaces: Record<string, PluginMarketplaceConfig>;
  options: Record<string, PluginOptionValues>;
  suppressedBuiltins: string[];
}

export interface PluginMetadata {
  /** The author name in the manifest (plugin.json), normalized to a string; the detail page fallback when store info is missing. */
  author?: string;
  authorUrl?: string;
  commandRootCount: number;
  /**
   * The authoritative component manifest (name + optional description), enumerated by the loader over the plugin root at parse time,
   * independent of enablement. The detail UI shows it directly, no UI-side join over Skills/Commands/Agents needed.
   */
  components: PluginComponentGroup[];
  configuredOptions?: PluginOptionValues;
  dataPath: string;
  declaredMcpServerNames: string[];
  description?: string;
  enabled: boolean;
  /** The manifest (plugin.json) homepage; the detail page fallback when store info is missing. */
  homepage?: string;
  id: string;
  manifestPath: string;
  marketplace: string;
  mcpServerNames: string[];
  name: string;
  /**
   * #41a: this third-party plugin declares hooks and needs a per-plugin consent
   * before they run. The digest identifies the consented hook declarations; the
   * settings page shows the commands and writes consent for this digest.
   */
  hookConsentRequired?: boolean;
  hookDigest?: string;
  hookDetails: PluginHookDetail[];
  rootPath: string;
  skillCount: number;
  skillRootCount: number;
  source: PluginSource;
  /** The parsed result of manifest `ui.surfaces[]` (validated); absent when undeclared or all illegal. */
  uiSurfaces?: PluginUiSurfaceDefinition[];
  userConfig?: Record<string, PluginUserConfigOption>;
  version?: string;
  /** Present only on directory plugins declared by project config `plugins.dirs`; see docs/plugins/workspace-plugin-dir-trust.md. */
  workspaceTrust?: PluginWorkspaceTrust;
}

/**
 * The trust state of a project directory plugin. While pending the plugin is force-disabled and no component is parsed;
 * trusted means a user-domain record hits the current declared digest, and enablement falls back to config.
 */
export interface PluginWorkspaceTrust {
  state: "pending" | "trusted";
  /** The plugin root path relative to the workspace directory (`/`-separated); the locating key of the trust record. */
  pluginRoot: string;
  declarationDigest: string;
}

/** The discovery input of project directory plugins: candidate directories from project config, trust records from user-domain storage. */
export interface WorkspacePluginDiscovery {
  workspaceRoot: string;
  roots: string[];
  trusted: ReadonlyArray<{ pluginRoot: string; declarationDigest: string }>;
}

export interface PluginDiagnostic {
  code: PluginDiagnosticCode;
  message: string;
  path?: string;
  pluginId?: string;
  severity: PluginDiagnosticSeverity;
}

// ============================================================
// The identity catalog contract of Plugin conversation references (@ Plugin capability hint).
// Semantics: the catalog freezes at Session (App) creation,
// carrying identity and capability "declarations" only; actually injected capabilities intersect with live inventory every turn.
// ============================================================

export interface PluginReferenceCatalogEntry {
  /** The stable Plugin ID: `${manifest.name}@${marketplace}`, the sole identity of the canonical plugin:// link. */
  pluginId: string;
  /** The manifest name (the base of the Skill/MCP/Subagent runtime namespaces); display and provenance matching only, not authoritative. */
  name: string;
  marketplace: string;
  /** The enablement at catalog freeze; disabled entries are kept for the `disabled_in_session` diagnostic and cannot be referenced. */
  enabled: boolean;
  /**
   * Other enabled Plugin stable IDs sharing manifest.name with this entry.
   * Non-empty means a V1 fail closed conflict: the Picker disables selection, the runtime skips it as ambiguous,
   * and last-write-wins or display-name guessing is forbidden.
   */
  conflictingPluginIds: string[];
  /** The identity-declared Skill qualified names (`${name}:${skill}`); from component enumeration, decoupled from live discovery. */
  skillQualifiedNames: string[];
  /** The identity-declared namespaced MCP server names (`plugin:${name}:${server}`). */
  mcpServerNames: string[];
  /** The identity-declared canonical Subagent names (`${name}:${agent}`); from component enumeration. */
  subagentNames: string[];
  /**
   * The Plugin root, only for runtime provenance tracing of live Skill/Subagent (rootPath prefix judgment).
   * Forbidden from entering provider reminders or protocol projections - a path is not part of the identifiers-only contract.
   */
  rootPath: string;
  /** The panel entry declaration (A5); for the host to look up panel definitions in the session-frozen catalog. */
  uiSurfaces?: PluginUiSurfaceDefinition[];
}

export interface PluginReferenceCatalog {
  plugins: PluginReferenceCatalogEntry[];
}

export interface PluginLoadOutcome {
  commandRoots: CustomCommandRoot[];
  diagnostics: PluginDiagnostic[];
  hooks: Partial<Record<HookEventName, HookMatcherConfig[]>>;
  mcpServers: Record<string, McpServerConfig>;
  /** The store listing keyed by full Plugin ID, for CLI/TUI display; takes no part in runtime identity judgments. */
  pluginListingsById?: Record<string, PluginStoreListing>;
  plugins: PluginMetadata[];
  skillRoots: SkillRoot[];
}

export interface PluginDiscoverRequest {
  workspaceIdentity?: string;
  remoteSessionId?: string;
  config: PluginConfig;
  env?: Record<string, string | undefined>;
  // bootstrap can pass in a list of official plugin ids "safe to enable by default",
  // so the user can use them without a prior `spark plugins enable` (e.g. the pure-content skill-creator).
  // Default empty; existing plugin behavior (including heavy ones like ios-simulator/android-emulator) is unchanged.
  officialPluginsEnabledByDefault?: ReadonlySet<string>;
  officialPluginRoots?: string[];
  /**
   * Per-plugin hook consent: pluginId to the consented hook-declaration digest
   * (DECISIONS #41 / R548: ask once per plugin before its hook commands run; a changed
   * hook declaration needs a new consent). Third-party plugins only; official
   * marketplace hooks are unaffected.
   */
  pluginHookConsents?: Readonly<Record<string, string>>;
  storageRoot: string;
  trace?: TraceContext;
  workingDirectory: string;
  /** The project `plugins.dirs` candidates; only a directory hitting a trust record is enabled. */
  workspacePlugins?: WorkspacePluginDiscovery;
}

export interface PluginOperationOptions {
  context?: ExecutionContext;
  signal?: AbortSignal;
}

export interface PluginPort {
  /** Clears reusable material after admin writes complete; cacheless implementations may omit it. */
  invalidate?(): void;
  discoverPlugins(
    request: PluginDiscoverRequest,
    options?: PluginOperationOptions,
  ): Promise<PluginLoadOutcome>;
}
