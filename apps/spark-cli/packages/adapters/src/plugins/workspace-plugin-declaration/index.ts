import { createHash } from "node:crypto";
import { readFile } from "node:fs/promises";
import { join, relative, resolve, sep } from "node:path";
import type {
  PluginDiscoverRequest,
  PluginManifest,
  PluginWorkspaceTrust,
  WorkspacePluginDiscovery,
} from "@spark/contracts";
import { SPARK_INLINE_PLUGIN_MARKETPLACE } from "@spark/contracts";
import { parsePluginManifest } from "../discovery/index.js";
import { resolveInside } from "../helpers.js";
import { STANDARD_HOOKS_PATH } from "../hook-sources.js";
import { extractHookCommands, findScriptPaths } from "../plugin-script-watch.js";
import type { LoadedPlugin, PluginCandidate } from "../types.js";
import type { WorkspacePluginTextReader } from "./contract.js";

// ============================================================
// The declaration digest of a project directory plugin (docs/plugins/workspace-plugin-dir-trust.md).
// The digest covers the plugin manifest, the raw text of the Hook/MCP declaration files, and the in-plugin scripts that Hook commands point to (#41/R553:
// project directory trust must cover the scripts the hook invokes, and replacing run.sh via git pull returns it to pending trust).
// When any of these files changes, the user-domain trust record no longer hits, and the plugin goes back to "pending trust". Other files such as the skill body do not enter the digest.
// Startup discovery, the live inventory in an open session and the settings-page trust write share this file, guaranteeing that all three compute the same digest for the same plugin.
// ============================================================

// v2: the digest now includes the in-plugin scripts that Hook commands point to (#41/R553). The digest of old trust records does not match,
// so an already trusted project plugin goes back to "pending trust" once after the upgrade, and re-confirming restores it.
const DIGEST_VERSION = 2;
const MCP_DECLARATION_PATH = ".mcp.json";
/** The same manifest lookup order as plugin discovery: the first one that exists takes effect.*/
const MANIFEST_PATHS = [
  join(".spark-plugin", "plugin.json"),
  join(".zcode-plugin", "plugin.json"),
  join(".claude-plugin", "plugin.json"),
  join(".codex-plugin", "plugin.json"),
];

export type { WorkspacePluginDeclarationContract, WorkspacePluginTextReader } from "./contract.js";

/** The key of the plugin root relative to the workspace directory, always using \`/\`; a managed worktree and the source repository therefore get the same key.*/
export function workspacePluginRootKey(workspaceRoot: string, rootPath: string): string {
  const key = relative(resolve(workspaceRoot), resolve(rootPath)).split(sep).join("/");
  return key === "" ? "." : key;
}

/**
 * Computes the declaration digest. Files taking part: the manifest, \`hooks/hooks.json\`, \`.mcp.json\`, and the files that \`hooks\` / \`mcpServers\`
 * in the manifest reference by path (paths that leave the plugin root are ignored just as in discovery),
 * plus the in-plugin script files that Hook commands actually point to (#41/R553).
 * Hook/MCP declarations inlined in the manifest are covered by the raw manifest text. A missing file is recorded as null,
 * and a newly added declaration file likewise changes the digest.
 */
export async function computeWorkspacePluginDeclarationDigest(input: {
  pluginRoot: string;
  rootPath: string;
  manifestPath: string;
  manifest: PluginManifest;
  readText: WorkspacePluginTextReader;
}): Promise<string> {
  const hookDeclarationPaths = [
    join(input.rootPath, STANDARD_HOOKS_PATH),
    ...referencedPaths(input.rootPath, input.manifest.hooks),
  ];
  const paths = new Set<string>([
    input.manifestPath,
    join(input.rootPath, MCP_DECLARATION_PATH),
    ...hookDeclarationPaths,
    ...referencedPaths(input.rootPath, input.manifest.mcpServers),
  ]);
  const readEntry = async (path: string) => {
    const text = await input.readText(path);
    return {
      path: relative(input.rootPath, path).split(sep).join("/"),
      // Normalize line endings, so that the same declaration does not get a different digest under different checkout line-ending settings.
      text: text === undefined ? null : text.replace(/\r\n/gu, "\n"),
    };
  };
  const declarationFiles = await Promise.all([...paths].map(readEntry));
  // #41/R553: the in-plugin scripts that the commands in Hook declarations (hooks.json, manifest path references and inline hooks) point to
  // also go into the digest; a change in script content is equivalent to a declaration change, and the plugin goes back to pending trust.
  const hookCommands: string[] = [...extractHookCommands(input.manifest.hooks)];
  for (const hookPath of hookDeclarationPaths) {
    const text = declarationFiles.find(
      (file) => file.path === relative(input.rootPath, hookPath).split(sep).join("/"),
    )?.text;
    if (text == null) continue;
    try {
      hookCommands.push(...extractHookCommands(JSON.parse(text)));
    } catch {
      // A non-JSON Hook declaration file: the raw text is already in the digest, and command extraction is skipped.
    }
  }
  const scriptFiles = await Promise.all(
    findScriptPaths(hookCommands, input.rootPath).map((rel) => readEntry(join(input.rootPath, rel))),
  );
  const files = [...declarationFiles, ...scriptFiles];
  // Reason for the fix (!3742 SG-03): localeCompare depends on the process locale, so the same plugin would get a different digest under different language settings.
  files.sort((left, right) => (left.path < right.path ? -1 : left.path > right.path ? 1 : 0));
  return createHash("sha256")
    .update(JSON.stringify({ version: DIGEST_VERSION, pluginRoot: input.pluginRoot, files }))
    .digest("hex");
}

/**
 * Reads the disk directly to inspect a project plugin directory, for re-verifying the digest at trust write time.
 * Returns undefined when there is no usable manifest in the directory.
 */
export async function inspectWorkspacePluginRoot(input: {
  workspaceRoot: string;
  rootPath: string;
}): Promise<{ pluginName: string; pluginRoot: string; declarationDigest: string } | undefined> {
  const rootPath = resolve(input.rootPath);
  for (const relativePath of MANIFEST_PATHS) {
    const manifestPath = join(rootPath, relativePath);
    const text = await readTextIfExists(manifestPath);
    if (text === undefined) continue;
    let manifest: PluginManifest;
    try {
      manifest = parsePluginManifest(JSON.parse(text));
    } catch {
      // Consistent with discovery: when the first manifest that exists is invalid the plugin is unusable, with no fallback to the next directory.
      return undefined;
    }
    const pluginRoot = workspacePluginRootKey(input.workspaceRoot, rootPath);
    return {
      pluginName: manifest.name,
      pluginRoot,
      declarationDigest: await computeWorkspacePluginDeclarationDigest({
        pluginRoot,
        rootPath,
        manifestPath,
        manifest,
        readText: readTextIfExists,
      }),
    };
  }
  return undefined;
}

/** Project directory candidates; the same directory already registered by the user is loaded from the user source, and project trust is no longer required.*/
export function candidatesOf(
  workspace: WorkspacePluginDiscovery | undefined,
  userCandidates: readonly PluginCandidate[],
): PluginCandidate[] {
  const userRoots = new Set(userCandidates.map((candidate) => candidate.rootPath));
  return [...new Set((workspace?.roots ?? []).map((root) => resolve(root)))]
    .filter((rootPath) => !userRoots.has(rootPath))
    .map((rootPath) => ({
      defaultEnabled: true,
      marketplace: SPARK_INLINE_PLUGIN_MARKETPLACE,
      rootPath,
      source: "inline" as const,
      workspace: true,
    }));
}

/**
 * Admission of project directory plugins: the digest and the manifest are read from the same batch of discovery material, and when the material changes midway through this discovery it is rebuilt as a whole,
 * so the declaration the admission decision is based on is the declaration that is then parsed and executed.
 */
export async function trustOf(
  request: Pick<PluginDiscoverRequest, "workspacePlugins" | "workingDirectory">,
  candidate: PluginCandidate,
  loaded: LoadedPlugin,
): Promise<PluginWorkspaceTrust | undefined> {
  if (!candidate.workspace) return undefined;
  const workspace = request.workspacePlugins;
  const pluginRoot = workspacePluginRootKey(
    workspace?.workspaceRoot ?? request.workingDirectory,
    loaded.rootPath,
  );
  const materials = loaded.materials;
  const declarationDigest = await computeWorkspacePluginDeclarationDigest({
    pluginRoot,
    rootPath: loaded.rootPath,
    manifestPath: loaded.manifestPath,
    manifest: loaded.manifest,
    readText: async (path) =>
      materials
        ? (await materials.fileExists(path))
          ? await materials.text(path)
          : undefined
        : readTextIfExists(path),
  });
  const trusted =
    workspace?.trusted.some(
      (record) =>
        record.pluginRoot === pluginRoot && record.declarationDigest === declarationDigest,
    ) ?? false;
  return { state: trusted ? "trusted" : "pending", pluginRoot, declarationDigest };
}

export async function readTextIfExists(path: string): Promise<string | undefined> {
  try {
    return await readFile(path, "utf8");
  } catch (error) {
    const code = (error as NodeJS.ErrnoException).code;
    if (code === "ENOENT" || code === "ENOTDIR") return undefined;
    throw error;
  }
}

// Reason for the fix (!3742 CR-01): MCP loading recursively expands nested arrays by mcpSourcesFromSpec, and here only one level used to be looked at,
// so a declaration file referenced from a nested array did not enter the digest, and after it was changed the plugin did not go back to pending trust. The expansion rule must match loading.
function referencedPaths(rootPath: string, spec: unknown): string[] {
  if (Array.isArray(spec)) return spec.flatMap((item) => referencedPaths(rootPath, item));
  if (typeof spec !== "string") return [];
  const path = resolveInside(rootPath, spec);
  return path ? [path] : [];
}
