import { mkdir } from "node:fs/promises";
import { createHash } from "node:crypto";
import { join, resolve } from "node:path";
import type {
  CustomCommandRoot,
  HookConfig,
  HookEventName,
  HookMatcherConfig,
  HookPluginContext,
  PluginConfig,
  PluginDiagnostic,
  PluginDiscoverRequest,
  PluginHookDetail,
  PluginLoadOutcome,
  PluginManifest,
  PluginUiSurfaceDefinition,
  PluginMetadata,
  PluginPort,
  SkillRoot,
} from "@spark/contracts";
import {
  HookEventName as HookEventNameValue,
  HookMatcherConfigSchema,
  SPARK_INLINE_PLUGIN_MARKETPLACE,
  isSparkOfficialMarketplaceId,
  LEGACY_OFFICIAL_PLUGIN_MARKETPLACE,
  SPARK_OFFICIAL_PLUGIN_MARKETPLACE,
} from "@spark/contracts";
import {
  directoryExistsAsync,
  isNotFoundError,
  isRecord,
  parsePathList,
  resolveInside,
  sanitizePluginId,
  throwIfAborted,
  PluginMaterialCache,
  type PluginMaterialReader,
  pluginSourcesChanged,
  isPluginMaterialChange,
  rethrowPluginMaterialInterrupt,
  waitForPluginQuery,
} from "./helpers.js";
import { parsePluginManifest, pluginManifestName } from "./discovery/index.js";
import { loadPluginMcpServerDefinitions, resolvePluginMcpServers } from "./mcp.js";
import { parsePluginUiSurfaces } from "./ui-surfaces.js";
import { createHookPluginContext, listPluginHookSources } from "./hook-sources.js";
import { checkPluginScripts } from "./plugin-script-watch.js";
import {
  countSkillFiles,
  materializeCommandMetadataRoot,
  warnEmptyDeclaredSkillRoots,
  enumeratePluginComponents,
} from "./plugin-components.js";
import {
  listInstalledPluginRecordsAsync,
  normalizeAuthorValue,
  resolveInstalledPluginRootAsync,
} from "./marketplace.js";
import { loadBundledOfficialPluginRoots } from "./official-marketplace.js";
import type {
  LoadedPlugin,
  PluginAbortOptions,
  PluginCandidate,
  PluginComponents,
} from "./types.js";
import * as workspacePlugins from "./workspace-plugin-declaration/index.js";

export {
  addMarketplace,
  applyClaudePluginIcons,
  describeMarketplacePlugin,
  enrichCachedClaudeMarketplaceIcons,
  ensureDefaultPluginMarketplaces,
  ensureMarketplaceManifestAvailable,
  getPluginDataDir,
  installMarketplacePlugin,
  listInstalledPluginRecords,
  loadKnownMarketplacesSync,
  loadMarketplaceManifestSync,
  normalizeAuthorValue,
  parseEntryExtensionSummary,
  parseEntryStoreListing,
  parsePluginIconSources,
  parseMarketplaceSourceInput,
  readPluginSourceIdentityPin,
  readPluginSourceSha,
  removeMarketplace,
  uninstallMarketplacePlugin,
  updateMarketplace,
  validateMarketplacePlugin,
  validateLocalPluginPath,
  validateMarketplaceSource,
  type DescribeMarketplacePluginResult,
  type InstalledPluginRecord,
  type KnownMarketplaceRecord,
  type MarketplaceSource,
  type PluginComponentGroup,
  type PluginComponentItem,
  type PluginComponentKind,
  type PluginExtensionSummary,
  type PluginManifestDisplayMetadata,
  type PluginMarketplaceEntry,
  type PluginMarketplaceManifest,
} from "./marketplace.js";

export {
  writeBundledOfficialMarketplacePartition,
  writeCdnOfficialMarketplacePartition,
} from "./official-marketplace.js";

export { getPluginSourceDiagnosticCode } from "./source-errors.js";

export { inspectWorkspacePluginRoot, workspacePluginRootKey } from "./workspace-plugin-declaration/index.js";

export {
  comparePluginUpdate,
  comparePluginVersions,
  type PluginUpdateStatus,
} from "./version-compare.js";

const SPARK_MANIFEST_PATH = join(".spark-plugin", "plugin.json");
const FORGE_MANIFEST_PATH = join(".forge-plugin", "plugin.json");
const CLAUDE_MANIFEST_PATH = join(".claude-plugin", "plugin.json");
const CODEX_MANIFEST_PATH = join(".codex-plugin", "plugin.json");
const FIRST_PLUGIN_PRIORITY = 1_000;
const PRIORITY_STEP = 10;

/** The priority interval of plugin skill roots; the live skill directory is assigned in the same candidate order as startup discovery.*/
export const PLUGIN_SKILL_ROOT_PRIORITY = { first: FIRST_PLUGIN_PRIORITY, step: PRIORITY_STEP };
const PLUGIN_DISCOVERY_REBUILD_LIMIT = 3;
const UNSUPPORTED_COMPONENT_KEYS = ["channels", "lspServers", "outputStyles", "settings"] as const;
const SUPPORTED_HOOK_EVENTS = new Set<string>(Object.values(HookEventNameValue));

interface PluginHookInspection {
  details: PluginHookDetail[];
  events: Partial<Record<HookEventName, HookMatcherConfig[]>>;
}

export interface NodePluginAdapterOptions {
  storageRoot: string;
}

export class NodePluginAdapter implements PluginPort {
  private readonly materials = new PluginMaterialCache();
  invalidate(): void {
    this.materials.invalidate();
  }
  dispose(): void {
    this.materials.dispose();
  }

  async discoverPlugins(
    request: PluginDiscoverRequest,
    options?: PluginAbortOptions,
  ): Promise<PluginLoadOutcome> {
    const signal = options?.signal
      ? AbortSignal.any([options.signal, this.materials.signal])
      : this.materials.signal;
    return waitForPluginQuery(this.discoverCurrent(request, options), signal);
  }

  private async discoverCurrent(
    request: PluginDiscoverRequest,
    options?: PluginAbortOptions,
  ): Promise<PluginLoadOutcome> {
    for (let attempt = 0; attempt < PLUGIN_DISCOVERY_REBUILD_LIMIT; attempt += 1) {
      this.materials.signal.throwIfAborted();
      throwIfAborted(options);
      const scope = JSON.stringify([
        resolve(request.workingDirectory),
        request.workspaceIdentity?.trim() || resolve(request.workingDirectory),
        request.remoteSessionId?.trim() ?? "",
        resolve(request.storageRoot || this.options.storageRoot),
      ]);
      const materials = this.materials.reader(scope);
      try {
        const outcome = await this.loadDiscovery(request, options, materials);
        throwIfAborted(options);
        if (await materials.validate()) return outcome;
      } catch (error) {
        if (!isPluginMaterialChange(error)) throw error;
      }
    }
    throw pluginSourcesChanged();
  }

  constructor(private readonly options: NodePluginAdapterOptions) {}

  private async loadDiscovery(
    request: PluginDiscoverRequest,
    options: PluginAbortOptions | undefined,
    materials: PluginMaterialReader,
  ): Promise<PluginLoadOutcome> {
    if (!request.config.enabled) return emptyOutcome();

    const diagnostics: PluginDiagnostic[] = [];
    const dataRoot = join(request.storageRoot || this.options.storageRoot, "data");
    const candidates = await this.resolveCandidates(request, diagnostics, materials, options);
    const commandRoots: CustomCommandRoot[] = [];
    const hooks: PluginLoadOutcome["hooks"] = {};
    const mcpServers: PluginLoadOutcome["mcpServers"] = {};
    const plugins: PluginMetadata[] = [];
    const seen = new Set<string>();
    const skillRoots: SkillRoot[] = [];
    let priority = FIRST_PLUGIN_PRIORITY;

    for (const candidate of candidates) {
      throwIfAborted(options);
      const loaded = await loadPlugin(candidate, diagnostics, materials);
      if (!loaded) continue;
      // After a built-in (official) plugin is "uninstalled", only a suppressedBuiltins marker is written in the user config. Here at the discovery layer
      // filter by the plugin's authoritative id (manifest name @ marketplace), without depending on whether the cache files have been physically deleted:
      // this way, even if an app upgrade left behind an old-version cache directory, or a session facade holds a stale config, an uninstalled built-in plugin
      // will not be rediscovered. It applies only to the official source, and inline/cache (marketplace installs) are unaffected.
      if (loaded.source === "official" && request.config.suppressedBuiltins.includes(loaded.id)) {
        continue;
      }
      if (seen.has(loaded.id)) {
        diagnostics.push({
          code: "plugin_duplicate_id",
          message: `Duplicate plugin ignored: ${loaded.id}`,
          path: loaded.rootPath,
          pluginId: loaded.id,
          severity: "warning",
        });
        continue;
      }
      seen.add(loaded.id);
      // A component preparation failure of a single plugin removes only that plugin. Before the fix the exception interrupted the whole startup load, and one bad plugin made session creation fail.
      try {
        warnUnsupportedComponents(loaded, diagnostics);

        // candidate.defaultEnabled cannot access the plugin id when the candidate is constructed,
        // so the "default on" list provided by bootstrap is layered on here (matched by \`<name>@<marketplace>\`).
        const candidateDefaultEnabled =
          candidate.defaultEnabled ||
          (request.officialPluginsEnabledByDefault?.has(loaded.id) ?? false);
        // A project plugin awaiting trust is force-disabled: Hooks, MCP, skills and commands are not parsed, and a disabled plugin does not load Agents either.
        const workspaceTrust = await workspacePlugins.trustOf(request, candidate, loaded);
        const enabled =
          workspaceTrust?.state !== "pending" &&
          resolveEnabled(request.config, loaded.id, candidateDefaultEnabled);
        const dataPath = join(dataRoot, sanitizePluginId(loaded.id));
        // mcpServerNames is generated only from the component.mcpServers parsed after enabling,
        // so the built-in MCP of a plugin that is not enabled would be completely invisible on the management page. Here the declared names are read first for read-only display in the UI,
        // and actual runtime injection still uses only the component.mcpServers parsed in the enabled branch.
        const mcpServerDefinitions = await loadPluginMcpServerDefinitions({ diagnostics, loaded });
        // #41a: hook sources are read only once, and the digest serves both the consent decision and the #76 script-change hint.
        const hookSources = await listPluginHookSources({ diagnostics: [], loaded }).catch(() => []);
        const hookDigest = computePluginHookDigest(hookSources.map((source) => source.rawHooks));
        const hooksRunnable = canRunPluginHooks({
          loaded,
          hookDigest,
          hasHooks: hookSources.length > 0,
          consents: request.pluginHookConsents,
          workspaceTrusted: workspaceTrust?.state === "trusted",
        });
        if (!hooksRunnable) {
          diagnostics.push({
            code: "plugin_hooks_need_consent",
            message: `Hooks of plugin ${loaded.id} are not running yet. Review its commands on the plugin settings page and allow them there (or set SPARK_PLUGIN_HOOKS_ALLOW=${loaded.id}).`,
            path: loaded.manifestPath,
            pluginId: loaded.id,
            severity: "warning",
          });
        }
        // #76 (13-A, warn-only): scripts a hook runs are outside plugin trust; say so once if one changed.
        if (hooksRunnable && !isSparkOfficialMarketplaceId(loaded.marketplace)) {
          const changedScripts = await checkPluginScripts({
            pluginRoot: loaded.rootPath,
            rawHooks: hookSources.map((source) => source.rawHooks),
            storeFile: join(dataRoot, ".script-digests", `${sanitizePluginId(loaded.id)}.json`),
          });
          if (changedScripts.length > 0) {
            diagnostics.push({
              code: "plugin_script_changed",
              message: `A script run by hooks of plugin ${loaded.id} changed since last time: ${changedScripts.join(", ")}. Plugin trust does not cover script contents. Nothing is blocked.`,
              path: loaded.manifestPath,
              pluginId: loaded.id,
              severity: "warning",
            });
          }
        }
        const hookInspection = await inspectPluginHooks({
          dataPath,
          diagnostics,
          loaded,
          runnable: hooksRunnable,
        });
        const component = enabled
          ? await resolveEnabledComponents({
              allowedEnvNames: request.config.allowedEnvNames,
              dataPath,
              diagnostics,
              env: request.env ?? {},
              hookEvents: hooksRunnable ? hookInspection.events : {},
              hookDetails: hookInspection.details,
              loaded,
              mcpServerDefinitions,
              options: request.config.options[loaded.id] ?? {},
              priority,
              workingDirectory: request.workingDirectory,
            })
          : emptyComponents(hookInspection.details);
        const declaredMcpServerNames = Object.keys(mcpServerDefinitions);
        const metadata = await createPluginMetadata(
          loaded,
          component,
          dataPath,
          enabled,
          declaredMcpServerNames,
          request.config.options[loaded.id] ?? {},
          // Plugin UI panel entries (A5): parsed regardless of the enabled state, and the entries of disabled plugins are filtered by listUiSurfaces.
          parsePluginUiSurfaces({ loaded, declaredMcpServerNames, diagnostics }),
        );
        // #41a: the settings page uses this to show "the hook needs consent" and the current declaration digest (consent is for this set of commands).
        if (!isSparkOfficialMarketplaceId(loaded.marketplace) && hookSources.length > 0) {
          metadata.hookConsentRequired = true;
          metadata.hookDigest = hookDigest;
        }
        // Merged into the shared result only after everything parses successfully, so a failed plugin leaves no partial components.
        priority += PRIORITY_STEP;
        Object.assign(mcpServers, component.mcpServers);
        mergeHookEvents(hooks, component.hooks);
        skillRoots.push(...component.skillRoots);
        commandRoots.push(...component.commandRoots);
        plugins.push(workspaceTrust ? { ...metadata, workspaceTrust } : metadata);
      } catch (error) {
        // A material change or cancellation has to be handed to the outer layer to rebuild or end this discovery, and must not be recorded as a single plugin failure.
        rethrowPluginMaterialInterrupt(error);
        diagnostics.push({
          code: "plugin_load_failed",
          message: error instanceof Error ? error.message : String(error),
          path: loaded.rootPath,
          pluginId: loaded.id,
          severity: "error",
        });
      }
    }

    return {
      commandRoots,
      diagnostics,
      hooks,
      mcpServers,
      plugins,
      skillRoots,
    };
  }

  private async resolveCandidates(
    request: PluginDiscoverRequest,
    diagnostics: PluginDiagnostic[],
    materials: PluginMaterialReader,
    options?: PluginAbortOptions,
  ): Promise<PluginCandidate[]> {
    const candidates: PluginCandidate[] = [];
    for (const rootPath of request.config.dirs) {
      candidates.push({
        defaultEnabled: true,
        marketplace: SPARK_INLINE_PLUGIN_MARKETPLACE,
        rootPath: resolve(rootPath),
        source: "inline",
      });
    }
    candidates.push(...workspacePlugins.candidatesOf(request.workspacePlugins, candidates));
    for (const rootPath of request.officialPluginRoots ?? []) {
      candidates.push({
        defaultEnabled: false,
        marketplace: SPARK_OFFICIAL_PLUGIN_MARKETPLACE,
        rootPath: resolve(rootPath),
        source: "official",
      });
    }
    candidates.push(
      ...(await scanOfficialCache(request.storageRoot, diagnostics, materials, options)).map(
        (rootPath) => ({
          defaultEnabled: false,
          marketplace: SPARK_OFFICIAL_PLUGIN_MARKETPLACE,
          rootPath,
          source: "official" as const,
        }),
      ),
    );
    for (const name of [
      "installed_plugins.json",
      ".installed_plugins.json.backup",
      ".installed_plugins.json.transaction.json",
    ]) {
      try {
        await materials.observe(join(request.storageRoot, name));
      } catch (error) {
        rethrowPluginMaterialInterrupt(error);
      }
    }
    for (const installed of await listInstalledPluginRecordsAsync(request.storageRoot)) {
      candidates.push({
        defaultEnabled: false,
        marketplace: installed.marketplace,
        rootPath: await resolveInstalledPluginRootAsync(request.storageRoot, installed),
        source: "cache",
      });
    }
    return candidates;
  }
}

export function createNodePluginAdapter(options: NodePluginAdapterOptions): NodePluginAdapter {
  return new NodePluginAdapter(options);
}

export async function discoverNodePlugins(
  request: PluginDiscoverRequest,
  options?: PluginAbortOptions,
): Promise<PluginLoadOutcome> {
  const adapter = createNodePluginAdapter({ storageRoot: request.storageRoot });
  try {
    return await adapter.discoverPlugins(request, options);
  } finally {
    adapter.dispose();
  }
}

async function createPluginMetadata(
  loaded: LoadedPlugin,
  component: PluginComponents,
  dataPath: string,
  enabled: boolean,
  declaredMcpServerNames: string[],
  configuredOptions: Record<string, string | number | boolean>,
  uiSurfaces: PluginUiSurfaceDefinition[],
): Promise<PluginMetadata> {
  // The manifest's author/homepage serve as a fallback source for the info area of the detail page (the store listing takes priority).
  const author = normalizeAuthorValue(loaded.manifest.author);
  const homepage =
    typeof loaded.manifest.homepage === "string" && loaded.manifest.homepage.trim().length > 0
      ? loaded.manifest.homepage
      : undefined;
  return {
    ...(author?.name ? { author: author.name } : {}),
    ...(author?.url ? { authorUrl: author.url } : {}),
    ...(homepage ? { homepage } : {}),
    commandRootCount: component.commandRoots.length,
    // The detail UI used to get names from plugin.skillCount (the authoritative count) + a UI-side join (filtering the
    // skillsService result by pluginName), and the two data sources were separate. A disabled plugin goes through emptyComponents() so skillCount=0,
    // and the UI join produces no names for a disabled plugin (\`if (!enabled) continue\` in skillsService), so that: when disabled
    // the whole skill group disappeared, and when enabled there was only a count and no names. Here it is changed to an authoritative enumeration of the plugin root directory (independent of the enabled state),
    // delivering names + descriptions directly along with the list, and the UI no longer needs a fragile join.
    components: await enumeratePluginComponents(loaded.rootPath, loaded.manifest, { loaded }),
    configuredOptions: { ...configuredOptions },
    dataPath,
    declaredMcpServerNames,
    description: loaded.manifest.description,
    enabled,
    id: loaded.id,
    manifestPath: loaded.manifestPath,
    marketplace: loaded.marketplace,
    mcpServerNames: Object.keys(component.mcpServers),
    name: loaded.manifest.name,
    hookDetails: component.hookDetails,
    rootPath: loaded.rootPath,
    skillCount: component.skillCount,
    skillRootCount: component.skillRoots.length,
    source: loaded.source,
    ...(uiSurfaces.length > 0 ? { uiSurfaces } : {}),
    userConfig: loaded.manifest.userConfig,
    version: loaded.manifest.version,
  };
}

async function resolveEnabledComponents(input: {
  dataPath: string;
  diagnostics: PluginDiagnostic[];
  env: Record<string, string | undefined>;
  hookDetails: PluginHookDetail[];
  allowedEnvNames?: readonly string[];
  hookEvents: Partial<Record<HookEventName, HookMatcherConfig[]>>;
  loaded: LoadedPlugin;
  mcpServerDefinitions: Record<string, unknown>;
  options: Record<string, string | number | boolean>;
  priority: number;
  workingDirectory: string;
}): Promise<PluginComponents> {
  await mkdir(input.dataPath, { recursive: true });

  const skillRoots = await resolvePluginSkillRoots(input, input.priority);
  return {
    commandRoots: await resolveCommandRoots(input, input.priority + 1),
    hooks: input.hookEvents,
    hookDetails: input.hookDetails,
    mcpServers: resolvePluginMcpServers({
      ...input,
      definitions: input.mcpServerDefinitions,
    }),
    // The plugin page has to show the real number of skills. It used to count only the number of skills roots,
    // so a plugin like document-skills that has multiple SKILL.md files under one root would be shown as 1.
    skillCount: await countSkillFiles(skillRoots, input.loaded.materials),
    skillRoots,
  };
}

/**
 * #41a (R548, DECISIONS #41): the hook commands of a third-party plugin must first get consent per plugin before running.
 * What is consented to is exactly the set of hook declarations shown at the time (identified by digest), and a changed declaration has to be confirmed again.
 * Hooks of the official marketplace stay as they were; SPARK_PLUGIN_HOOKS_ALLOW is still the manual allow channel.
 */
export function canRunPluginHooks(input: {
  loaded: LoadedPlugin;
  hookDigest: string;
  hasHooks: boolean;
  consents?: Readonly<Record<string, string>>;
  /** docs/plugins/workspace-plugin-dir-trust.md: one workspace trust admits every
   * component, hooks included (the v2 declaration digest covers hooks.json and the
   * scripts hook commands point at), so a trusted workspace plugin needs no separate
   * hook consent. Any declaration change flips the plugin back to pending. */
  workspaceTrusted?: boolean;
}): boolean {
  if (!input.hasHooks) return true;
  if (isSparkOfficialMarketplaceId(input.loaded.marketplace)) return true;
  if (input.workspaceTrusted === true) return true;
  if (input.consents?.[input.loaded.id] === input.hookDigest) return true;
  const allow = (process.env.SPARK_PLUGIN_HOOKS_ALLOW ?? "")
    .split(",")
    .map((x) => x.trim())
    .filter(Boolean);
  return allow.includes("*") || allow.includes(input.loaded.id);
}

/** A stable digest of the plugin hook declaration content: a changed declaration is equivalent to "another set of commands" and needs consent again.*/
export function computePluginHookDigest(rawHooks: readonly unknown[]): string {
  return createHash("sha256").update(JSON.stringify(rawHooks)).digest("hex");
}

function warnUnsupportedComponents(loaded: LoadedPlugin, diagnostics: PluginDiagnostic[]): void {
  for (const key of UNSUPPORTED_COMPONENT_KEYS) {
    if (key in loaded.manifest) {
      diagnostics.push({
        code: "plugin_unsupported_component",
        message: `Plugin component is diagnostic-only in this Spark runtime: ${key}`,
        path: loaded.manifestPath,
        pluginId: loaded.id,
        severity: "warning",
      });
    }
  }
}

/** The plugin skill root resolution shared by startup discovery and the live skill directory: the explicit declaration and the default \`skills/\` rule exist in only this one copy.*/
export async function resolvePluginSkillRoots(
  input: { diagnostics: PluginDiagnostic[]; loaded: LoadedPlugin },
  priority: number,
): Promise<SkillRoot[]> {
  await warnEmptyDeclaredSkillRoots(input);
  return await resolveComponentRoots("skills", input, priority);
}

async function resolveCommandRoots(
  input: { dataPath: string; diagnostics: PluginDiagnostic[]; loaded: LoadedPlugin },
  priority: number,
): Promise<CustomCommandRoot[]> {
  const roots = await resolveComponentRoots<CustomCommandRoot>(
    "commands",
    input,
    priority,
    createHookPluginContext(input.loaded, input.dataPath),
  );
  const generatedRoot = await materializeCommandMetadataRoot(input, priority + 1);
  if (generatedRoot) roots.push(generatedRoot);
  return roots;
}

async function inspectPluginHooks(input: {
  dataPath: string;
  diagnostics: PluginDiagnostic[];
  loaded: LoadedPlugin;
  runnable: boolean;
}): Promise<PluginHookInspection> {
  const inspection = emptyHookInspection();
  for (const source of await listPluginHookSources({
    diagnostics: input.diagnostics,
    loaded: input.loaded,
  })) {
    const loaded = parsePluginHookEvents({
      diagnostics: input.diagnostics,
      loaded: input.loaded,
      pluginDataPath: input.dataPath,
      rawHooks: source.rawHooks,
      runnable: input.runnable,
      sourcePath: source.sourcePath,
      wrapper: source.wrapper,
    });
    mergeHookInspection(inspection, loaded);
  }

  return inspection;
}

function parsePluginHookEvents(input: {
  diagnostics: PluginDiagnostic[];
  loaded: LoadedPlugin;
  pluginDataPath: string;
  rawHooks: unknown;
  runnable: boolean;
  sourcePath: string;
  wrapper: boolean;
}): PluginHookInspection {
  const hooksRoot = input.wrapper
    ? isRecord(input.rawHooks)
      ? input.rawHooks.hooks
      : undefined
    : input.rawHooks;
  const inspection = emptyHookInspection();
  if (!isRecord(hooksRoot)) {
    input.diagnostics.push({
      code: "plugin_hook_invalid",
      message: input.wrapper
        ? "Plugin hooks file must contain a hooks object"
        : "Plugin manifest hooks entry must be an object, a path, or an array",
      path: input.sourcePath,
      pluginId: input.loaded.id,
      severity: "error",
    });
    return inspection;
  }

  const plugin = createHookPluginContext(input.loaded, input.pluginDataPath, input.sourcePath);
  for (const [eventName, matcherConfigs] of Object.entries(hooksRoot)) {
    if (!SUPPORTED_HOOK_EVENTS.has(eventName)) {
      input.diagnostics.push({
        code: "plugin_hook_unsupported_event",
        message: `Plugin hook event is not supported by this Spark runtime: ${eventName}`,
        path: input.sourcePath,
        pluginId: input.loaded.id,
        severity: "warning",
      });
      continue;
    }
    if (!Array.isArray(matcherConfigs)) {
      input.diagnostics.push({
        code: "plugin_hook_invalid",
        message: `Plugin hook event must be an array: ${eventName}`,
        path: input.sourcePath,
        pluginId: input.loaded.id,
        severity: "error",
      });
      continue;
    }

    const event = eventName as HookEventName;
    for (const matcherConfig of matcherConfigs) {
      const validation = HookMatcherConfigSchema.safeParse(matcherConfig);
      if (!validation.success) {
        input.diagnostics.push({
          code: "plugin_hook_invalid",
          message: `Invalid plugin hook matcher for ${eventName}: ${validation.error.issues
            .map((issue) => `${issue.path.join(".")}: ${issue.message}`)
            .join("; ")}`,
          path: input.sourcePath,
          pluginId: input.loaded.id,
          severity: "error",
        });
        continue;
      }
      const withPlugin: HookMatcherConfig = {
        ...validation.data,
        hooks: validation.data.hooks.map((hook) => attachPluginToHook(hook, plugin)),
      };
      (inspection.events[event] ??= []).push(withPlugin);
      for (const hook of validation.data.hooks) {
        inspection.details.push(
          toPluginHookDetail({
            event,
            hook,
            ...(validation.data.matcher !== undefined ? { matcher: validation.data.matcher } : {}),
            runnable: input.runnable,
            sourcePath: input.sourcePath,
          }),
        );
      }
    }
  }

  return inspection;
}

function toPluginHookDetail(input: {
  event: HookEventName;
  hook: HookConfig;
  matcher?: string;
  runnable: boolean;
  sourcePath: string;
}): PluginHookDetail {
  const detail: PluginHookDetail = {
    command: input.hook.command,
    event: input.event,
    runnable: input.runnable,
    sourcePath: input.sourcePath,
    type: input.hook.type,
  };
  if (input.matcher !== undefined) detail.matcher = input.matcher;
  if (input.hook.statusMessage !== undefined) detail.statusMessage = input.hook.statusMessage;
  if (input.hook.timeoutMs !== undefined) detail.timeoutMs = input.hook.timeoutMs;
  if (input.hook.type === "process") {
    if (input.hook.args !== undefined) detail.args = input.hook.args;
    return detail;
  }
  if (input.hook.async !== undefined) detail.async = input.hook.async;
  if (input.hook.shell !== undefined) detail.shell = input.hook.shell;
  if (input.hook.timeout !== undefined) detail.timeout = input.hook.timeout;
  return detail;
}

function attachPluginToHook(hook: HookConfig, plugin: HookPluginContext): HookConfig {
  return {
    ...hook,
    plugin,
  };
}

function mergeHookEvents(
  target: Partial<Record<HookEventName, HookMatcherConfig[]>>,
  source: Partial<Record<HookEventName, HookMatcherConfig[]>>,
): void {
  for (const [eventName, matchers] of Object.entries(source) as Array<
    [HookEventName, HookMatcherConfig[]]
  >) {
    if (matchers.length > 0) {
      (target[eventName] ??= []).push(...matchers);
    }
  }
}

function mergeHookInspection(target: PluginHookInspection, source: PluginHookInspection): void {
  mergeHookEvents(target.events, source.events);
  target.details.push(...source.details);
}

function emptyHookInspection(): PluginHookInspection {
  return {
    details: [],
    events: {},
  };
}

async function resolveComponentRoots<T extends CustomCommandRoot | SkillRoot>(
  key: "commands" | "skills",
  input: { diagnostics: PluginDiagnostic[]; loaded: LoadedPlugin },
  priority: number,
  plugin?: HookPluginContext,
): Promise<T[]> {
  const paths = parsePathList(input.loaded.manifest[key]);
  const defaultPath = join(input.loaded.rootPath, key);
  // An explicit declaration of skills is the complete entry list, and the undeclared default directory must not be scanned in addition.
  if (
    (key !== "skills" || input.loaded.manifest.skills === undefined) &&
    (await (input.loaded.materials?.directoryExists(defaultPath) ??
      directoryExistsAsync(defaultPath)))
  ) {
    paths.unshift(key);
  }
  const roots: T[] = [];
  const seenPaths = new Set<string>();
  for (const rawPath of paths) {
    const path = resolveInside(input.loaded.rootPath, rawPath);
    if (!path) {
      input.diagnostics.push({
        code: "plugin_component_path_invalid",
        message: `Plugin ${key} path escapes plugin root: ${rawPath}`,
        path: input.loaded.manifestPath,
        pluginId: input.loaded.id,
        severity: "error",
      });
      continue;
    }
    if (seenPaths.has(path)) continue;
    seenPaths.add(path);
    roots.push({
      path,
      ...(plugin ? { plugin } : {}),
      ...(key === "skills" ? { pluginId: input.loaded.id } : {}),
      priority,
      scope: input.loaded.source === "official" ? "system" : "user",
      source: "plugin",
    } as T);
  }
  return roots;
}

async function scanOfficialCache(
  storageRoot: string,
  diagnostics: PluginDiagnostic[],
  materials: PluginMaterialReader,
  options?: PluginAbortOptions,
): Promise<string[]> {
  // An official plugin upgrade keeps the old-version cache directory; if all directories were traversed and then it were
  // "first come, first served" by plugin id, the old version would be loaded ahead of the current version the bundled marketplace points to.
  // The bundled shard is the authoritative list of assets shipped with the current app; when present only its cachePath is loaded.
  // The highest semver cannot simply be chosen, otherwise when the official side rolls back a version the old cache would still be wrongly loaded.
  try {
    await materials.observe(
      join(
        storageRoot,
        "marketplaces",
        SPARK_OFFICIAL_PLUGIN_MARKETPLACE,
        "bundled-marketplace.json",
      ),
    );
  } catch (error) {
    rethrowPluginMaterialInterrupt(error);
  }
  const bundledRoots = await loadBundledOfficialPluginRoots(storageRoot);
  if (bundledRoots !== undefined) {
    throwIfAborted(options);
    return bundledRoots;
  }

  // LEGACY COMPAT: caches written before the marketplace rename live under the legacy id folder;
  // scan the current folder first, then the legacy one, with the current folder winning per plugin name.
  const cacheRoots = [
    join(storageRoot, "cache", SPARK_OFFICIAL_PLUGIN_MARKETPLACE),
    join(storageRoot, "cache", LEGACY_OFFICIAL_PLUGIN_MARKETPLACE),
  ];
  try {
    const roots: string[] = [];
    const seenPluginNames = new Set<string>();
    for (const cacheRoot of cacheRoots) {
      for (const pluginEntry of await materials.directory(cacheRoot)) {
        throwIfAborted(options);
        if (!pluginEntry.isDirectory()) continue;
        if (seenPluginNames.has(pluginEntry.name)) continue;
        seenPluginNames.add(pluginEntry.name);
        const pluginDir = join(cacheRoot, pluginEntry.name);
        for (const versionEntry of await materials.directory(pluginDir)) {
          if (versionEntry.isDirectory()) roots.push(join(pluginDir, versionEntry.name));
        }
      }
    }
    return roots;
  } catch (error) {
    rethrowPluginMaterialInterrupt(error);
    if (isNotFoundError(error)) return [];
    diagnostics.push({
      code: "plugin_root_not_found",
      message: error instanceof Error ? error.message : `Failed to scan ${cacheRoots[0]}`,
      path: cacheRoots[0],
      severity: "warning",
    });
    return [];
  }
}

async function loadPlugin(
  candidate: PluginCandidate,
  diagnostics: PluginDiagnostic[],
  materials: PluginMaterialReader,
): Promise<LoadedPlugin | null> {
  if (!(await materials.directoryExists(candidate.rootPath))) {
    diagnostics.push({
      code: "plugin_root_not_found",
      message: `Plugin root does not exist: ${candidate.rootPath}`,
      path: candidate.rootPath,
      severity: "warning",
    });
    return null;
  }

  try {
    await materials.directory(candidate.rootPath);
  } catch (error) {
    // Listing the directory only reduces probing for missing entries; without enumeration permission the manifest can still be read by known paths.
    rethrowPluginMaterialInterrupt(error);
  }
  const manifestPath = await findManifest(candidate.rootPath, materials);
  if (!manifestPath) {
    diagnostics.push({
      code: "plugin_manifest_not_found",
      message: `Plugin manifest not found: ${candidate.rootPath}`,
      path: candidate.rootPath,
      severity: "error",
    });
    return null;
  }

  const manifest = await readManifest(manifestPath, diagnostics, materials, candidate.marketplace);
  if (!manifest) return null;
  return {
    id: `${manifest.name}@${candidate.marketplace}`,
    manifest,
    manifestPath,
    materials,
    marketplace: candidate.marketplace,
    rootPath: candidate.rootPath,
    source: candidate.source,
  };
}

async function findManifest(
  rootPath: string,
  materials: PluginMaterialReader,
): Promise<string | null> {
  const sparkPath = join(rootPath, SPARK_MANIFEST_PATH);
  if (await materials.fileExists(sparkPath)) {
    return sparkPath;
  }
  const forgePath = join(rootPath, FORGE_MANIFEST_PATH);
  if (await materials.fileExists(forgePath)) {
    return forgePath;
  }

  // Compatible with different manifest directory conventions, and the discovery phase falls back in a stable priority.
  const claudePath = join(rootPath, CLAUDE_MANIFEST_PATH);
  if (await materials.fileExists(claudePath)) {
    return claudePath;
  }
  const codexPath = join(rootPath, CODEX_MANIFEST_PATH);
  return (await materials.fileExists(codexPath)) ? codexPath : null;
}

async function readManifest(
  path: string,
  diagnostics: PluginDiagnostic[],
  materials: PluginMaterialReader,
  marketplace: string,
): Promise<PluginManifest | null> {
  let parsed: unknown;
  try {
    parsed = await materials.json(path);
    // MCP config loading uses the same parse function, so the first load and a hot update make the same choices for the same manifest.
    return parsePluginManifest(parsed);
  } catch (error) {
    rethrowPluginMaterialInterrupt(error);
    const name = pluginManifestName(parsed);
    const pluginId = name === undefined ? undefined : `${name}@${marketplace}`;
    diagnostics.push({
      code: "plugin_manifest_invalid",
      ...(pluginId ? { pluginId } : {}),
      message: error instanceof Error ? error.message : `Invalid plugin manifest: ${path}`,
      path,
      severity: "error",
    });
    return null;
  }
}

function emptyOutcome(): PluginLoadOutcome {
  return {
    commandRoots: [],
    diagnostics: [],
    hooks: {},
    mcpServers: {},
    plugins: [],
    skillRoots: [],
  };
}

function emptyComponents(hookDetails: PluginHookDetail[] = []): PluginComponents {
  return {
    commandRoots: [],
    hooks: {},
    hookDetails,
    mcpServers: {},
    skillCount: 0,
    skillRoots: [],
  };
}

function resolveEnabled(config: PluginConfig, id: string, defaultEnabled: boolean): boolean {
  return config.enabledPlugins[id] ?? defaultEnabled;
}
