import { SPARK_OFFICIAL_PLUGIN_MARKETPLACE } from "@spark/contracts";

// The store-listing seed of the built-in plugins (written verbatim into the entry raw of the official marketplace.json, with key names matching the CDN directory
// schema: displayName_i18n / examplePrompts_i18n etc.), parsed by reusing the adapter
// parseEntryStoreListing. icon points at the official assets CDN; on a request failure the UI degrades safely to the default icon.
export interface OfficialPluginListingSeed {
  displayName?: string;
  displayName_i18n?: Record<string, string>;
  description_i18n?: Record<string, string>;
  category?: string;
  author?: { name: string; url?: string };
  icon?: string;
  homepage?: string;
  privacyPolicy?: string;
  termsOfService?: string;
  heroImage?: string;
  examplePrompts?: string[];
  examplePrompts_i18n?: Record<string, string[]>;
}

export const OFFICIAL_BROWSER_USE_PLUGIN_NAME = "browser-use";
export const OFFICIAL_BROWSER_USE_PLUGIN_ID = `${OFFICIAL_BROWSER_USE_PLUGIN_NAME}@${SPARK_OFFICIAL_PLUGIN_MARKETPLACE}`;
export const OFFICIAL_VISUALIZE_PLUGIN_ID = `visualize@${SPARK_OFFICIAL_PLUGIN_MARKETPLACE}`;
/**
 * The node_repl host. It is not a user-facing plugin: no skill, no listing, not in the marketplace; its sole duty is
 * carrying `dist/mcp/server.js`, the runtime artifact shared by Browser Use and Computer Use.
 *
 * Why it needs to be a seed unit: the host artifact used to live inside the browser-use package, so
 * resolveBuiltInNodeReplMcpServers could only find it under the browser-use rootPath - with the browser-use
 * package missing, even an enabled Computer Use could not get the host. As a seed unit of its own, the two plugins
 * each contribute only their own domain assets, and whichever is enabled gets the same host.
 */
export const OFFICIAL_NODE_REPL_HOST_PLUGIN_NAME = "node-repl-host";
export const OFFICIAL_NODE_REPL_HOST_PLUGIN_ID = `${OFFICIAL_NODE_REPL_HOST_PLUGIN_NAME}@${SPARK_OFFICIAL_PLUGIN_MARKETPLACE}`;
export const OFFICIAL_CUA_PLUGIN_NAME = "computer-use";
export const OFFICIAL_CUA_PLUGIN_ID = `${OFFICIAL_CUA_PLUGIN_NAME}@${SPARK_OFFICIAL_PLUGIN_MARKETPLACE}`;

export interface OfficialPluginDefinition {
  /**
   * A recoverable entry after uninstall (suppression) carries no runtime info, so the store can only judge here whether it counts as a "UI plugin".
   * When a plugin-package manifest declares ui.surfaces it must also declare "ui"; a bootstrap test verifies the agreement.
   */
  componentTypes?: readonly string[];
  // A content-type plugin (no MCP server / no system dependencies) may be set to true,
  // so the user first `/skill <name>` works right away, without a prior `spark plugins enable`.
  // The default false keeps the original behavior of heavy plugins like ios-simulator / android-emulator.
  defaultEnabled?: boolean;
  listing?: OfficialPluginListingSeed;
  /**
   * An MCP server the host provides for this official plugin but that is not part of the plugin manifest.
   * Used only for product attribution and settings-page status display; at runtime the host identity is still kept.
   */
  hostMcpServerNames?: readonly string[];
  /**
   * When a build artifact embeds a value that differs per build without a version bump, point at the identity file the build script writes.
   * The seed records the file content into the marker, and a content change is treated as a version change.
   */
  buildIdentityPath?: string;
  name: string;
  /** Refuse to produce a partial official-plugin cache when the filesystem/SEA seed lacks any item. */
  requiredSeedPaths?: readonly string[];
  rootCandidates: readonly string[];
  /** Extra top-level paths intentionally staged as plugin runtime assets. */
  runtimeTopLevelPaths?: readonly string[];
  version: string;
}

const ZAI_AUTHOR = { name: "Spark" } as const;
// Vendor master switch: vendor CDN only when SPARK_ALLOW_VENDOR_ENDPOINTS=1, else inert 127.0.0.1:9.
const OFFICIAL_PLUGIN_ASSETS_BASE_URL =
  process.env.SPARK_ALLOW_VENDOR_ENDPOINTS === "1"
    ? "https://cdn-zcode.z.ai/zcode/official-plugin/assets"
    : "http://127.0.0.1:9/zcode/official-plugin/assets";

export const OFFICIAL_NODE_REPL_HOST_REQUIRED_SEED_PATHS = ["dist/mcp/server.js"] as const;
const NODE_REPL_HOST_BUILD_IDENTITY_PATH = "dist/build-identity.json";

/** The build artifact of the viewer panel of the document plugins (documents / pdf / presentations / spreadsheets). */
export const OFFICIAL_OFFICE_INVOCATION_PATHS = [
  "scripts/spark_libreoffice.py",
  "scripts/libreoffice-profile/user/registrymodifications.xcu",
  "scripts/libreoffice-profile/user/basic/script.xlc",
  "scripts/libreoffice-profile/user/basic/dialog.xlc",
  "scripts/libreoffice-profile/user/basic/Standard/script.xlb",
  "scripts/libreoffice-profile/user/basic/Standard/dialog.xlb",
  "scripts/libreoffice-profile/user/basic/Standard/Spark.xba",
] as const;

export const OFFICIAL_OFFICE_VIEWER_RUNTIME_PATHS = [
  "dist/server.mjs",
  "dist/ui/assets.json",
  "dist/ui/panel.html",
] as const;

export const OFFICIAL_BROWSER_USE_REQUIRED_SEED_PATHS = [
  "docs/api.json",
  "docs/documents.json",
  "docs/overview.md",
  // documents.json has the recording lookup registered; without forcing a body validation, the seed would produce a partial plugin unable to read the recording guide.
  "docs/recording.md",
  "docs/workflow.md",
  "scripts/browser-client.mjs",
  "skills/control-browser/SKILL.md",
  "skills/web-gui-tester/SKILL.md",
] as const;

export const OFFICIAL_CUA_REQUIRED_SEED_PATHS = [
  "docs/computer-use.md",
  "scripts/computer-use-client.mjs",
  "skills/computer-use/SKILL.md",
] as const;

// Reason for the fix (2026-08-24): zcode-guide originally had no requiredSeedPaths, so a seed missing files would silently install a
// partial plugin with no diagnostics. Since 0.3.0, `/workflow` and the dynamic-workflows skill no longer ship with this plugin
// (the command is compiled into the CLI, the skill moved to packages/bundled-skills, see docs/dynamic-workflow/authoring.md);
// what is pinned here is the config-guide skill body.
export const OFFICIAL_SPARK_GUIDE_REQUIRED_SEED_PATHS = [
  "skills/zcode-configuration-guide/SKILL.md",
] as const;

// design is a pure content plugin (skill + design assets + a SessionStart hook, no MCP); the skill body reads references/
// and scripts/ on demand; the hook injects only a one-line pointer, and when the body is missing the hook exits silently and the skill can never be triggered in the session again.
// So here we pin the entry, the 11 rule files, the 7 bundled scripts, and the hook - a seed missing any item is refused instead of producing a partial cache.
export const OFFICIAL_DESIGN_REQUIRED_SEED_PATHS = [
  "skills/design/SKILL.md",
  "skills/design/references/app.md",
  "skills/design/references/catalog.md",
  "skills/design/references/check.md",
  "skills/design/references/create.md",
  "skills/design/references/deck.md",
  "skills/design/references/design-system.md",
  "skills/design/references/image.md",
  "skills/design/references/interact.md",
  "skills/design/references/motion.md",
  "skills/design/references/page.md",
  "skills/design/references/redesign.md",
  "skills/design/scripts/adapt-canvas.mjs",
  "skills/design/scripts/audit-page.js",
  "skills/design/scripts/audit.mjs",
  "skills/design/scripts/design-lint.mjs",
  "skills/design/scripts/design-tokens.mjs",
  "skills/design/scripts/import-design-system.mjs",
  "skills/design/scripts/probe.js",
  "hooks/hooks.json",
  "hooks/run-hook.cmd",
  "hooks/design-rules",
] as const;

export const OFFICIAL_PLUGIN_DEFINITIONS: readonly OfficialPluginDefinition[] = [
  {
    // The interactive view defaults to off, avoiding a default injection of fixed context; the old switch was closed once by the config migration.
    defaultEnabled: false,
    listing: {
      author: ZAI_AUTHOR,
      category: "productivity",
      displayName: "Visualize",
      displayName_i18n: { "zh-CN": "Interactive Views" },
      description_i18n: { "zh-CN": "Create interactive charts, explanations, and design previews in the conversation." },
    },
    name: "visualize",
    requiredSeedPaths: [
      "skills/visualize/SKILL.md",
      "skills/visualize/references/api.md",
      "skills/visualize/references/styles.md",
      "skills/visualize/tweak.md",
      "skills/visualize/LICENSE.md",
      "skills/visualize/scripts/render.py",
      "skills/visualize/assets/visualize.css",
      "skills/visualize/assets/visualize.html",
      "skills/visualize/assets/calendar.js",
      "skills/visualize/assets/runtime-manifest.json",
      "skills/visualize/scripts/vendor.py",
      "skills/visualize/assets/vendor/manifest.json",
      "skills/visualize/assets/vendor/floating-ui-core-1.7.3.min.js",
      "skills/visualize/assets/vendor/floating-ui-core-1.7.3.min.js.LICENSE",
      "skills/visualize/assets/vendor/floating-ui-dom-1.7.4.min.js",
      "skills/visualize/assets/vendor/floating-ui-dom-1.7.4.min.js.LICENSE",
      "skills/visualize/assets/vendor/lucide-1.17.0.js",
      "skills/visualize/assets/vendor/lucide-1.17.0.js.LICENSE",
      "skills/visualize/assets/vendor/d3-7.9.0.min.js",
      "skills/visualize/assets/vendor/d3-7.9.0.min.js.LICENSE",
      "skills/visualize/widgets/calendar.md",
      "skills/visualize/examples/calendar.html",
      "skills/visualize/assets/standalone-host-bridge.js",
      "skills/visualize/assets/standalone-shell.js",
    ],
    rootCandidates: [
      "packages/visualize-plugin",
      "../visualize-plugin",
      "../../visualize-plugin",
      "../../../visualize-plugin",
    ],
    version: "0.1.2",
  },
  {
    // No listing: the host does not enter the marketplace and is not exposed to users. It must always be available, because the node_repl registration gate
    // is "either Browser Use or Computer Use enabled" - the host itself takes no part in that judgment.
    //
    // The defaultEnabled here does not break the "content plugins only" convention (see the computer-use note below):
    // what the convention guards against is "inject the whole toolset and start the Helper on first launch", and the seed host does neither - whether the tools
    // enter the model tool pool is decided by the two capability plugins, and the Helper starts only on the first SDK call.
    defaultEnabled: true,
    // server.js embeds the CUA Helper build id (different on every CI pipeline), written out in sync by scripts/build.mjs.
    buildIdentityPath: NODE_REPL_HOST_BUILD_IDENTITY_PATH,
    name: OFFICIAL_NODE_REPL_HOST_PLUGIN_NAME,
    requiredSeedPaths: OFFICIAL_NODE_REPL_HOST_REQUIRED_SEED_PATHS,
    rootCandidates: [
      "packages/node-repl-host",
      "../node-repl-host",
      "../../node-repl-host",
      "../../../node-repl-host",
    ],
    version: "0.7.1",
  },
  {
    listing: {
      author: ZAI_AUTHOR,
      category: "developer-tools",
      displayName: "Android Emulator",
      displayName_i18n: { "zh-CN": "Android Emulator" },
      icon: `${OFFICIAL_PLUGIN_ASSETS_BASE_URL}/android-emulator/icon.png`,
      description_i18n: {
        "zh-CN": "Provides Android development workflows and emulator automation.",
      },
    },
    name: "android-emulator",
    rootCandidates: [
      "packages/android-emulator-plugin",
      "../android-emulator-plugin",
      "../../android-emulator-plugin",
      "../../../android-emulator-plugin",
    ],
    version: "0.1.3",
  },
  {
    // The manifest declares only the browser-use skill; the host node_repl MCP is injected independently, and the package additionally carries its server/client
    // runtime assets. Default-enabled governs only the "when/how to use the built-in browser" skill and browser bridge.
    defaultEnabled: true,
    hostMcpServerNames: ["node_repl"],
    listing: {
      author: ZAI_AUTHOR,
      category: "productivity",
      displayName: "Browser Use",
      displayName_i18n: { "zh-CN": "Browser Use" },
      icon: `${OFFICIAL_PLUGIN_ASSETS_BASE_URL}/browser-use/icon.png`,
      description_i18n: {
        "zh-CN": "Drive Spark's built-in browser to inspect web pages and verify interactions.",
      },
    },
    name: OFFICIAL_BROWSER_USE_PLUGIN_NAME,
    requiredSeedPaths: OFFICIAL_BROWSER_USE_REQUIRED_SEED_PATHS,
    rootCandidates: [
      "packages/browser-use-plugin",
      "../browser-use-plugin",
      "../../browser-use-plugin",
      "../../../browser-use-plugin",
    ],
    // When the plugin package/manifest version bumps forget the official seed version, the old cache directory keeps loading.
    // The package, manifest, and definition versions should stay in agreement, so the published content and the installed version never fork again.
    version: "0.5.2",
  },
  ...(
    [
      // Versions bump per plugin, with a fresh cache directory: since pdf 0.2.1 the panel carries the CJK font fallback; since 0.2.1 (pdf 0.2.2) the
      // server is shared by the sessions of a workspace, and the old-cache server, which does not distinguish sessions, cannot be carried over.
      // Since 0.2.10 (pdf 0.2.11) the visual-judge sub-agent is no longer provided; a fresh cache directory keeps old users from loading the old agents/ too.
      ["documents", "docx", "Documents", "Documents", "0.2.10"],
      ["pdf", "pdf", "PDF", "PDF", "0.2.11"],
      ["presentations", "pptx", "Presentations", "Presentations", "0.2.10"],
      ["spreadsheets", "xlsx", "Spreadsheets", "Spreadsheets", "0.2.10"],
    ] as const
  ).map(
    ([name, skill, displayName, englishName, version]): OfficialPluginDefinition => ({
      componentTypes: ["ui"],
      defaultEnabled: true,
      listing: {
        author: ZAI_AUTHOR,
        category: "productivity",
        displayName,
        displayName_i18n: { "zh-CN": englishName },
        // Reuse the already-published document icons, so the plugin split needs no new CDN assets.
        icon: `${OFFICIAL_PLUGIN_ASSETS_BASE_URL}/document-skills/icon.png`,
        description_i18n: { "zh-CN": `Create, edit, and review ${englishName} (${skill.toUpperCase()}).` },
      },
      name,
      // Since 0.2.0 the document plugins also provide a viewer panel: the MCP server and panel assets are built into dist/ by office-runtime,
      // and missing either would seed a partial plugin with a visible panel entry that cannot start.
      requiredSeedPaths: [
        `skills/${skill}/SKILL.md`,
        `skills/${skill}-viewer/SKILL.md`,
        ...OFFICIAL_OFFICE_VIEWER_RUNTIME_PATHS,
        ...OFFICIAL_OFFICE_INVOCATION_PATHS,
      ],
      rootCandidates: [
        `packages/${name}-plugin`,
        `../${name}-plugin`,
        `../../${name}-plugin`,
        `../../../${name}-plugin`,
      ],
      version,
    }),
  ),
  {
    // Spark: local stdio image search (server.mjs, Openverse by default); no vendor account or JWT needed.
    defaultEnabled: true,
    listing: {
      author: ZAI_AUTHOR,
      category: "productivity",
      displayName: "Image Search",
      displayName_i18n: { "zh-CN": "Image Search" },
      description_i18n: { "zh-CN": "Find illustrations and reference images." },
    },
    name: "image-search",
    requiredSeedPaths: [".mcp.json", "dist/server.mjs"],
    rootCandidates: [
      "packages/image-search-plugin",
      "../image-search-plugin",
      "../../image-search-plugin",
      "../../../image-search-plugin",
    ],
    version: "0.2.0",
  },
  {
    listing: {
      author: ZAI_AUTHOR,
      category: "developer-tools",
      displayName: "iOS Simulator",
      displayName_i18n: { "zh-CN": "iOS Simulator" },
      icon: `${OFFICIAL_PLUGIN_ASSETS_BASE_URL}/ios-simulator/icon.png`,
      description_i18n: {
        "zh-CN": "Provides iOS development workflows and simulator automation.",
      },
    },
    name: "ios-simulator",
    rootCandidates: [
      "packages/ios-simulator-plugin",
      "../ios-simulator-plugin",
      "../../ios-simulator-plugin",
      "../../../ios-simulator-plugin",
    ],
    version: "0.1.0",
  },
  {
    listing: {
      author: ZAI_AUTHOR,
      category: "utilities",
      displayName: "Restore Legacy Sessions",
      displayName_i18n: { "zh-CN": "Restore Legacy Sessions" },
      icon: `${OFFICIAL_PLUGIN_ASSETS_BASE_URL}/restore-legacy-sessions/icon.png`,
      description_i18n: {
        "zh-CN": "Restore legacy sessions as Spark tasks and session records.",
      },
    },
    name: "restore-legacy-sessions",
    rootCandidates: [
      "packages/restore-legacy-sessions-plugin",
      "../restore-legacy-sessions-plugin",
      "../../restore-legacy-sessions-plugin",
      "../../../restore-legacy-sessions-plugin",
    ],
    version: "0.1.0",
  },
  {
    defaultEnabled: true,
    name: "plugin-creator",
    version: "0.1.1",
    listing: {
      author: ZAI_AUTHOR,
      category: "utilities",
      displayName: "Plugin Creator",
      // The creator uses the client built-in icon, no longer borrowing the skill-creator remote image.
      displayName_i18n: { "zh-CN": "Plugin Creator" },
      description_i18n: {
        "zh-CN": "Develop and validate Spark plugins, with local dev marketplace install, trial, and update.",
      },
    },
    rootCandidates: [
      "packages/plugin-creator-plugin",
      "../plugin-creator-plugin",
      "../../plugin-creator-plugin",
      "../../../plugin-creator-plugin",
    ],
    requiredSeedPaths: [
      "skills/plugin-creator/SKILL.md",
      "skills/plugin-creator/scripts/create-basic-plugin.mjs",
      "skills/plugin-creator/scripts/marketplace-files.mjs",
      "skills/plugin-creator/scripts/upsert-dev-marketplace.mjs",
      "skills/plugin-creator/scripts/scaffold-files.mjs",
      "skills/plugin-creator/scripts/validate-plugin.mjs",
      "skills/plugin-creator/references/plugin-json-spec.md",
      "skills/plugin-creator/references/installing-and-updating.md",
    ],
  },
  {
    defaultEnabled: true,
    listing: {
      author: ZAI_AUTHOR,
      category: "utilities",
      displayName: "Skill Creator",
      displayName_i18n: { "zh-CN": "Skill Creator" },
      icon: `${OFFICIAL_PLUGIN_ASSETS_BASE_URL}/skill-creator/icon.png`,
      description_i18n: { "zh-CN": "Create, edit, and validate reusable Spark skills." },
    },
    name: "skill-creator",
    rootCandidates: [
      "packages/skill-creator-plugin",
      "../skill-creator-plugin",
      "../../skill-creator-plugin",
      "../../../skill-creator-plugin",
    ],
    version: "0.1.0",
  },
  {
    // A pure content plugin (commands + skills only, no MCP / no system dependencies), enabled by default,
    // so the user/agent gets the Spark config guide, the self-diagnosis skill, and the dynamic-workflow authoring guide out of the box.
    defaultEnabled: true,
    listing: {
      author: ZAI_AUTHOR,
      category: "utilities",
      displayName: "Spark Guide",
      displayName_i18n: { "zh-CN": "Spark Guide" },
      icon: `${OFFICIAL_PLUGIN_ASSETS_BASE_URL}/zcode-guide/icon.png`,
      description_i18n: {
        "zh-CN": "Provides the Spark configuration guide plus diagnostics for plugins, skills, MCP, commands, and hooks.",
      },
      examplePrompts: [
        "How do I configure MCP servers in Spark?",
        "Diagnose my current Spark setup",
      ],
      examplePrompts_i18n: {
        "zh-CN": ["How do I configure MCP servers in Spark?", "Help me diagnose my current Spark configuration"],
      },
    },
    name: "zcode-guide",
    requiredSeedPaths: OFFICIAL_SPARK_GUIDE_REQUIRED_SEED_PATHS,
    rootCandidates: [
      "packages/zcode-guide-plugin",
      "../zcode-guide-plugin",
      "../../zcode-guide-plugin",
      "../../../zcode-guide-plugin",
    ],
    version: "0.3.0",
  },
  {
    // Design workflows (HTML design drafts, interactive prototypes, HTML presentations). Pure content, off by default; the user may enable and disable it but not uninstall it.
    // The version bumps in sync with package.json / the two plugin.json / sea-official-plugin-assets.mjs.
    listing: {
      author: ZAI_AUTHOR,
      category: "productivity",
      displayName: "Design",
      // English name and description fall back to the manifest (displayName / description); only the zh-CN override lives here.
      displayName_i18n: { "zh-CN": "Design" },
      description_i18n: {
        "zh-CN": "Create web design mockups, prototypes, and slide decks; in a desktop local workspace, click elements to edit in the built-in browser.",
      },
      examplePrompts: ["Design a landing page for a budgeting app", "Build an 8-page HTML deck"],
      examplePrompts_i18n: {
        "zh-CN": ["Design a landing page for a budgeting app", "Make an 8-page HTML slide deck"],
      },
    },
    name: "design",
    requiredSeedPaths: OFFICIAL_DESIGN_REQUIRED_SEED_PATHS,
    rootCandidates: [
      "packages/design-plugin",
      "../design-plugin",
      "../../design-plugin",
      "../../../design-plugin",
    ],
    version: "0.8.0",
  },
  {
    // Product decision: computer control falls back to off by default, requiring the user to enable it explicitly on the settings page.
    // So no defaultEnabled is declared here - computer-use carries an MCP server and a system Helper dependency,
    // and default-on would mean injecting the whole toolset and starting the Helper on every new-user first launch.
    // The old "defaultEnabled is for content plugins only" convention is thereby restored whole.
    // The criterion is enabledPlugins[id] ?? defaultEnabled: a user who once enabled it on the settings page already has an explicit true persisted
    // and is unaffected by this default change. When changing back to default-on, sync
    // the list in packages/shared/src/plugin-marketplaces.ts (a bootstrap unit test mechanically compares the two),
    // isSparkCuaInternalFeatureEnabled (default true at the packaging layer), and the linkage semantics of the input-box entry hidden default.
    name: "computer-use",
    hostMcpServerNames: ["node_repl"],
    // The user-facing name is unified as "Computer Use". The package name and the producer workspace package stay zcode-cua,
    // for compatibility with the native Helper identity; the EN description baseline comes from the manifest
    // description, and only the zh-CN override lives here; resolveLocalizedText falls back to the manifest under en-US.
    listing: {
      author: ZAI_AUTHOR,
      category: "productivity",
      displayName: "Computer Use",
      displayName_i18n: { "zh-CN": "Computer Use" },
      description_i18n: {
        "zh-CN": "Automate desktop apps: an agent drives the mouse, keyboard, and UI elements to complete real tasks for you.",
      },
      // After the plugin was renamed computer-use, the CDN icon is still published under the zcode-cua directory; keep the asset path to avoid a 404.
      icon: `${OFFICIAL_PLUGIN_ASSETS_BASE_URL}/zcode-cua/icon.png`,
    },
    rootCandidates: [
      "packages/spark-cua-plugin",
      "../spark-cua-plugin",
      "../../spark-cua-plugin",
      "../../../spark-cua-plugin",
    ],
    requiredSeedPaths: OFFICIAL_CUA_REQUIRED_SEED_PATHS,
    // Bug root cause: the node_repl migration trimmed away the legacy MCP launcher together with the Sharp runtime the SDK still needs.
    // Dev/desktop stages the minimal Sharp closure here; the official cache must keep carrying node_modules,
    // otherwise the first screenshot after the seed atomic swap would report Cannot find module 'sharp'.
    runtimeTopLevelPaths: ["node_modules"],
    // The version here tracks the upstream zcode-cua runtime version, keeping the plugin UI display, cache paths, and
    // marketplace entries aligned; the concrete version is maintained by the atomic producer bump workflow.
    version: "0.6.6",
  },
];

// The ones marked defaultEnabled: true in the official-plugin definitions are joined into `<name>@<marketplace>` form
// and passed to the adapter so it enables them by default when the user has no explicit config (content plugins only).
// Note: every plugin-resolving entry (the CLI subcommand resolveSparkPlugins, the app-start resolveStartupPlugins)
// must pass this set to discoverNodePlugins, or defaultEnabled does not take effect.
export const DEFAULT_ENABLED_OFFICIAL_PLUGIN_IDS: ReadonlySet<string> = new Set(
  OFFICIAL_PLUGIN_DEFINITIONS.filter((definition) => definition.defaultEnabled).map(
    (definition) => `${definition.name}@${SPARK_OFFICIAL_PLUGIN_MARKETPLACE}`,
  ),
);

/**
 * MCP servers injected by the host CLI for official plugins (such as browser-use `node_repl`) carry no `plugin:` prefix on their server name,
 * so the resource manager must look up the owning official-plugin name in reverse when attributing them.
 */
export function resolveOfficialPluginNameByHostMcpServerName(
  serverName: string,
): string | undefined {
  return OFFICIAL_PLUGIN_DEFINITIONS.find((definition) =>
    definition.hostMcpServerNames?.includes(serverName),
  )?.name;
}
