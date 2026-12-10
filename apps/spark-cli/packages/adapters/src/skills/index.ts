// ============================================================
// Node Skill Adapter
// ============================================================

import { open, readFile, realpath, stat } from "node:fs/promises";
import { basename, dirname, join, resolve } from "node:path";
import type {
  SkillContent,
  SkillDiagnostic,
  SkillLoadOutcome,
  SkillMetadata,
  SkillOperationOptions,
  SkillPort,
  SkillRoot,
} from "@spark/contracts";
import { SkillNotFoundError } from "@spark/contracts";
import { resolveDefaultSkillRoots, type SkillRootResolutionOptions } from "./roots.js";
import { scanSkillFilesUnderRoot } from "./scan.js";

const MAX_DESCRIPTION_LENGTH = 1024;
const SAFE_FRONTMATTER_KEYS = new Set([
  "name",
  "description",
  "when_to_use",
  "license",
  "metadata",
]);
const DEFAULT_MAX_SKILL_BYTES = 100_000;
const MAX_PLUGIN_MANIFEST_SEARCH_DEPTH = 5;
const PLUGIN_MANIFEST_RELATIVE_PATHS = [
  ".spark-plugin/plugin.json",
  ".forge-plugin/plugin.json",
  ".claude-plugin/plugin.json",
  ".codex-plugin/plugin.json",
  ".cursor-plugin/plugin.json",
] as const;

export interface NodeSkillAdapterOptions extends SkillRootResolutionOptions {
  // The set of disabled SKILL.md absolute paths (from config.json's skill.<path>.enable=false).
  // A hit skill is removed at the discovery stage, keeping discover/load/inspect consistent end to end.
  disabledPaths?: Iterable<string>;
  /** Plugin name cache shared across instances: every reread of a live directory creates a new adapter; passing the same one avoids repeated upward manifest lookups.*/
  pluginNameCache?: Map<string, Promise<string | undefined>>;
}

export class NodeSkillAdapter implements SkillPort {
  private readonly disabledPathList: string[];
  private disabledPaths?: Promise<ReadonlySet<string>>;
  private readonly pluginNameBySkillRoot: Map<string, Promise<string | undefined>>;

  constructor(private readonly options: NodeSkillAdapterOptions = {}) {
    this.disabledPathList = Array.from(options.disabledPaths ?? []);
    this.pluginNameBySkillRoot = options.pluginNameCache ?? new Map();
  }

  async discoverSkills(
    request: { workingDirectory: string; roots?: SkillRoot[] },
    options?: SkillOperationOptions,
  ): Promise<SkillLoadOutcome> {
    throwIfAborted(options);

    const workingDirectory = resolve(request.workingDirectory);
    const roots = request.roots ?? (await resolveDefaultSkillRoots(workingDirectory, this.options));
    const diagnostics: SkillDiagnostic[] = [];
    const selected = new Map<string, SkillMetadata>();
    let totalDiscovered = 0;

    for (const root of roots.toSorted((a, b) => a.priority - b.priority)) {
      throwIfAborted(options);
      const skillPaths = await this.skillFilesUnderRoot(root, diagnostics);
      for (const path of skillPaths) {
        throwIfAborted(options);
        const parsed = await this.parseSkill(path, root, diagnostics);
        if (!parsed) continue;
        if (await this.isDisabledSkillPath(parsed.path)) continue;
        totalDiscovered++;
        // Same-name skills may come from different skill ecosystems or versions, so dedup cannot go by name alone; the path is the install item's identity.
        if (selected.has(parsed.path)) {
          continue;
        }
        selected.set(parsed.path, parsed);
      }
    }

    return {
      skills: Array.from(selected.values()).toSorted((a, b) => a.name.localeCompare(b.name)),
      diagnostics,
      totalDiscovered,
    };
  }

  async loadSkill(
    request: { name: string; workingDirectory: string; roots?: SkillRoot[]; maxBytes?: number },
    options?: SkillOperationOptions,
  ): Promise<SkillContent> {
    throwIfAborted(options);

    const outcome = await this.discoverSkills(
      {
        workingDirectory: request.workingDirectory,
        roots: request.roots,
      },
      options,
    );
    const metadata = outcome.skills.find((skill) => matchesSkillRequest(skill, request.name));
    if (!metadata) {
      throw new SkillNotFoundError(request.name);
    }

    return readSkillContent(metadata, request.maxBytes);
  }

  private async skillFilesUnderRoot(
    skillRoot: SkillRoot,
    diagnostics: SkillDiagnostic[],
  ): Promise<string[]> {
    try {
      return await scanSkillRoot(skillRoot);
    } catch (error) {
      if (isNotFoundError(error)) {
        return [];
      }
      diagnostics.push({
        code: "skill_scan_failed",
        severity: "warning",
        message:
          error instanceof Error ? error.message : `Failed to scan skill root: ${skillRoot.path}`,
        path: skillRoot.path,
      });
      return [];
    }
  }

  private async parseSkill(
    path: string,
    root: SkillRoot,
    diagnostics: SkillDiagnostic[],
  ): Promise<SkillMetadata | null> {
    let rawContent: string;
    try {
      rawContent = await readFile(path, "utf8");
    } catch (error) {
      if (isNotFoundError(error)) return null;
      diagnostics.push({
        code: "skill_read_failed",
        severity: "warning",
        message: error instanceof Error ? error.message : `Failed to read skill: ${path}`,
        path,
      });
      return null;
    }

    const frontmatter = extractFrontmatter(rawContent);
    // A hand-written skill without frontmatter can still load by directory name, avoiding a no-fix-value error on the settings page/CLI.
    const parsed = frontmatter
      ? parseFlatYaml(frontmatter, path, diagnostics)
      : { values: {}, keys: [] };
    const name =
      parseScalar(parsed.values.name) ?? (frontmatter ? undefined : basename(dirname(path)));
    if (!name) {
      diagnostics.push({
        code: "skill_missing_name",
        severity: "error",
        message: `Skill frontmatter must include a name: ${path}`,
        path,
      });
      return null;
    }
    const rawDescription = parseScalar(parsed.values.description);
    if (!rawDescription && frontmatter) {
      diagnostics.push({
        code: "skill_missing_description",
        severity: "error",
        message: `Skill frontmatter must include a description: ${path}`,
        path,
        skillName: name,
      });
      return null;
    }
    // Warn, never block: a long description used to drop the whole skill. Keep it, cut the
    // description to the limit (the listing stays small) and report a warning.
    const fullDescription = rawDescription ?? "";
    const description = fullDescription.slice(0, MAX_DESCRIPTION_LENGTH);
    if (fullDescription.length > MAX_DESCRIPTION_LENGTH) {
      diagnostics.push({
        code: "skill_description_too_long",
        severity: "warning",
        message: `Skill description is too long and was shortened to ${MAX_DESCRIPTION_LENGTH} characters: ${name}`,
        path,
        skillName: name,
      });
    }

    // Third-party / legacy skills often carry extension fields like version, homepage.
    // These fields do not affect loading and are no longer surfaced as warnings; only the conservative safeToAutoLoad judgment is kept.
    const pluginAlias = await this.resolvePluginSkillAlias(name, root);

    return {
      name,
      description,
      whenToUse: parseScalar(parsed.values.when_to_use),
      ...pluginAlias,
      ...(root.namespace ? { qualifiedName: `${root.namespace}/${name}` } : {}),
      path,
      directory: dirname(path),
      rootPath: root.path,
      scope: root.scope,
      source: root.source,
      safeToAutoLoad: parsed.keys.every((key) => SAFE_FRONTMATTER_KEYS.has(key)),
      frontmatterKeys: parsed.keys,
      policy: {
        allowImplicitInvocation: true,
      },
    };
  }

  private async isDisabledSkillPath(path: string): Promise<boolean> {
    const disabledPaths = await this.resolveDisabledPaths();
    const resolvedPath = resolve(path);
    if (disabledPaths.has(resolvedPath)) {
      return true;
    }
    const canonicalPath = await realpath(resolvedPath).catch(() => resolvedPath);
    // The UI may write a symlink target's real path into config, while the agent scans by the link path under ~/.spark/skills.
    // Both the scanned path and the real path are compared, so the same SKILL.md cannot bypass the disable switch through a different path form.
    return disabledPaths.has(canonicalPath);
  }

  /** Disabled paths are registered once together with their real paths; resolved asynchronously at the first judgment.*/
  private resolveDisabledPaths(): Promise<ReadonlySet<string>> {
    // Fix reason: the constructor used to resolve disabled paths with realpathSync. Every reread of a live directory creates a new adapter,
    // so the synchronous IO repeated with every reread and blocked the event loop. Now it resolves asynchronously at the first judgment; the result is unchanged.
    this.disabledPaths ??= Promise.all(
      this.disabledPathList.map(async (path) => {
        const resolvedPath = resolve(path);
        const canonicalPath = await realpath(resolvedPath).catch(() => undefined);
        return canonicalPath && canonicalPath !== resolvedPath
          ? [resolvedPath, canonicalPath]
          : [resolvedPath];
      }),
    ).then((paths) => new Set(paths.flat()));
    return this.disabledPaths;
  }

  private async resolvePluginSkillAlias(
    skillName: string,
    root: SkillRoot,
  ): Promise<Pick<SkillMetadata, "pluginId" | "pluginName" | "qualifiedName"> | undefined> {
    if (root.source !== "plugin") return undefined;
    const pluginName = await this.resolvePluginName(root);
    if (!pluginName) return undefined;

    return {
      ...(root.pluginId ? { pluginId: root.pluginId } : {}),
      pluginName,
      qualifiedName: `${pluginName}:${skillName}`,
    };
  }

  private async resolvePluginName(root: SkillRoot): Promise<string | undefined> {
    const resolvedRoot = resolve(root.path);
    // The cache can be shared across rereads: the key carries pluginId, and an inline plugin renamed in place changes the id, so the old name is not reused.
    const key = `${root.pluginId ?? ""}\0${resolvedRoot}`;
    let cached = this.pluginNameBySkillRoot.get(key);
    if (!cached) {
      const pending = readPluginNameForSkillRoot(resolvedRoot);
      this.pluginNameBySkillRoot.set(key, pending);
      // When no name was read (for example the manifest is being written), nothing is cached; the next reread looks it up again.
      void pending.then((name) => {
        if (name === undefined) this.pluginNameBySkillRoot.delete(key);
      });
      cached = pending;
    }
    return cached;
  }
}

export function createNodeSkillAdapter(options: NodeSkillAdapterOptions = {}): NodeSkillAdapter {
  return new NodeSkillAdapter(options);
}

/**
 * Scans one skill root per source. The discovery stage shares this one rule with the live catalog's check before it reads a plugin's body.
 * A manifest's skills entry can point to a single skill directory or to a root containing multiple skills.
 * A plugin's single-skill entry no longer implicitly includes sub-skills; user-level and project-level roots keep their original scan scope.
 * Trust boundary: plugin-scope content is untrusted, so symlinks are not followed (both directory-level and file-level escapes are
 * rejected); user-level roots keep following, and the symlink skill-import capability is unchanged.
 */
export function scanSkillRoot(root: Pick<SkillRoot, "path" | "source">): Promise<string[]> {
  return scanSkillFilesUnderRoot(root.path, {
    followSymbolicLinks: root.source !== "plugin",
    stopAtSkill: root.source === "plugin",
  });
}

/** Reads a resolved skill's body: strips frontmatter; reads only the first maxBytes bytes when over the cap.*/
export async function readSkillContent(
  metadata: SkillMetadata,
  maxBytes = DEFAULT_MAX_SKILL_BYTES,
): Promise<SkillContent> {
  const info = await stat(metadata.path);
  const truncated = info.size > maxBytes;
  const buffer = truncated
    ? await readFirstBytes(metadata.path, maxBytes)
    : await readFile(metadata.path);
  const rawContent = buffer.toString("utf8");
  const content = stripFrontmatter(rawContent).trim();

  return {
    metadata,
    content,
    baseDirectory: metadata.directory,
    bytesRead: buffer.byteLength,
    sizeBytes: info.size,
    truncated,
  };
}

function extractFrontmatter(content: string): string | null {
  const normalized = content.replace(/^\uFEFF/, "");
  if (!normalized.startsWith("---")) return null;
  const lines = normalized.split(/\r?\n/);
  if (lines[0]?.trim() !== "---") return null;
  const endIndex = lines.findIndex((line, index) => index > 0 && line.trim() === "---");
  if (endIndex <= 0) return null;
  return lines.slice(1, endIndex).join("\n");
}

function stripFrontmatter(content: string): string {
  const normalized = content.replace(/^\uFEFF/, "");
  if (!normalized.startsWith("---")) return content;
  const lines = normalized.split(/\r?\n/);
  const endIndex = lines.findIndex((line, index) => index > 0 && line.trim() === "---");
  if (endIndex <= 0) return content;
  return lines.slice(endIndex + 1).join("\n");
}

function parseFlatYaml(
  frontmatter: string,
  path: string,
  diagnostics: SkillDiagnostic[],
): { values: Record<string, string>; keys: string[] } {
  const values: Record<string, string> = {};
  const keys: string[] = [];
  const lines = frontmatter.split(/\r?\n/);

  for (let index = 0; index < lines.length; index += 1) {
    const line = lines[index] ?? "";
    if (line.trim().length === 0 || line.trim().startsWith("#")) continue;
    if (/^\s/.test(line)) continue;

    const separator = line.indexOf(":");
    if (separator <= 0) {
      diagnostics.push({
        code: "skill_invalid_frontmatter",
        severity: "warning",
        message: `Invalid frontmatter line ${index + 1} in ${basename(path)}`,
        path,
      });
      continue;
    }

    const key = line.slice(0, separator).trim();
    const value = line.slice(separator + 1).trim();
    keys.push(key);
    const blockStyle = parseBlockScalarStyle(value);
    if (blockStyle) {
      // The Agent side reading only the top-level \`description: >\` used to skip the following indented lines,
      // so a legitimate multi-line trigger description under \`.agents/skills\` reached the model as just \`>\`.
      const block = readBlockScalar(lines, index + 1, blockStyle);
      values[key] = block.value;
      index = block.nextIndex - 1;
    } else {
      values[key] = value;
    }
  }

  return { values, keys };
}

function parseBlockScalarStyle(value: string): "folded" | "literal" | null {
  if (/^>[+-]?$/.test(value)) return "folded";
  if (/^\|[+-]?$/.test(value)) return "literal";
  return null;
}

function readBlockScalar(
  lines: string[],
  startIndex: number,
  style: "folded" | "literal",
): { value: string; nextIndex: number } {
  const rawLines: string[] = [];
  let index = startIndex;
  while (index < lines.length) {
    const line = lines[index] ?? "";
    if (line.trim().length > 0 && !/^\s/.test(line)) {
      break;
    }
    rawLines.push(line);
    index += 1;
  }

  const indent = rawLines.reduce<number | null>((current, line) => {
    if (line.trim().length === 0) return current;
    const lineIndent = leadingWhitespaceLength(line);
    return current === null ? lineIndent : Math.min(current, lineIndent);
  }, null);
  const contentLines = rawLines.map((line) =>
    line.trim().length === 0 ? "" : line.slice(indent ?? 0),
  );
  return {
    value: style === "folded" ? foldBlockScalarLines(contentLines) : contentLines.join("\n").trim(),
    nextIndex: index,
  };
}

function leadingWhitespaceLength(value: string): number {
  const match = /^(\s*)/.exec(value);
  return match?.[1]?.length ?? 0;
}

function foldBlockScalarLines(lines: string[]): string {
  const paragraphs: string[] = [];
  let current: string[] = [];
  for (const line of lines) {
    const trimmed = line.trim();
    if (trimmed.length === 0) {
      if (current.length > 0) {
        paragraphs.push(current.join(" "));
        current = [];
      }
      continue;
    }
    current.push(trimmed);
  }
  if (current.length > 0) {
    paragraphs.push(current.join(" "));
  }
  return paragraphs.join("\n").trim();
}

function parseScalar(value: string | undefined): string | undefined {
  if (value === undefined) return undefined;
  const trimmed = value.trim();
  if (trimmed.length === 0) return undefined;
  if (
    (trimmed.startsWith('"') && trimmed.endsWith('"')) ||
    (trimmed.startsWith("'") && trimmed.endsWith("'"))
  ) {
    return trimmed.slice(1, -1).trim();
  }
  return trimmed;
}

export function matchesSkillRequest(skill: SkillMetadata, requestName: string): boolean {
  return skill.name === requestName || skill.qualifiedName === requestName;
}

async function readPluginNameForSkillRoot(skillRootPath: string): Promise<string | undefined> {
  let current = resolve(skillRootPath);
  for (let depth = 0; depth <= MAX_PLUGIN_MANIFEST_SEARCH_DEPTH; depth++) {
    for (const relativePath of PLUGIN_MANIFEST_RELATIVE_PATHS) {
      const pluginName = await readPluginNameFromManifest(join(current, relativePath));
      if (pluginName) return pluginName;
    }

    const parent = dirname(current);
    if (parent === current) break;
    current = parent;
  }
  return undefined;
}

async function readPluginNameFromManifest(manifestPath: string): Promise<string | undefined> {
  try {
    const manifest = JSON.parse(await readFile(manifestPath, "utf8")) as { name?: unknown };
    return typeof manifest.name === "string" && manifest.name.trim().length > 0
      ? manifest.name.trim()
      : undefined;
  } catch (error) {
    if (isNotFoundError(error)) return undefined;
    return undefined;
  }
}

async function readFirstBytes(path: string, maxBytes: number): Promise<Buffer> {
  const handle = await open(path, "r");
  try {
    const buffer = Buffer.alloc(Math.max(0, maxBytes));
    const { bytesRead } = await handle.read(buffer, 0, buffer.byteLength, 0);
    return buffer.subarray(0, bytesRead);
  } finally {
    await handle.close();
  }
}

export function isNotFoundError(error: unknown): boolean {
  return (
    typeof error === "object" &&
    error !== null &&
    "code" in error &&
    (error as { code?: unknown }).code === "ENOENT"
  );
}

export function throwIfAborted(options: SkillOperationOptions | undefined): void {
  if (options?.signal?.aborted) {
    throw new Error("Skill operation cancelled");
  }
}
