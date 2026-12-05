import { mkdir, readdir, readFile } from "node:fs/promises";
import { basename, dirname, join } from "node:path";
import type {
  CustomCommandRoot,
  PluginComponentGroup,
  PluginComponentItem,
  PluginComponentKind,
  PluginDiagnostic,
  PluginManifest,
  SkillRoot,
} from "@spark/contracts";
import {
  directoryExistsAsync,
  fileExistsAsync,
  writePluginTextIfChanged,
  type PluginMaterialReader,
  rethrowPluginMaterialInterrupt,
  isMissingPathAsync,
  parsePathList,
  isRecord,
  resolveInside,
} from "./helpers.js";
import { createHookPluginContext, listPluginHookEventNames } from "./hook-sources.js";
import {
  applyCommandMetadataFrontmatter,
  readMarkdownFrontmatters,
} from "./markdown-frontmatter.js";
import { loadPluginMcpServerDefinitions } from "./mcp.js";
import { scanSkillFilesUnderRoot } from "../skills/scan.js";
import type { LoadedPlugin } from "./types.js";

// The component grouping type definition has moved up to @spark/contracts (PluginMetadata needs to reference it), and is re-exported here to keep the external contract stable.
export type { PluginComponentGroup, PluginComponentItem, PluginComponentKind };

/**
 * Enumerates the names and descriptions of each kind of component on a resolved plugin root directory. Pure file reads, using only node:path/fs across platforms.
 * The manifest is read by the caller and passed in (may be null); a missing directory or no frontmatter is skipped or the description is omitted,
 * and a single component's exception does not block the whole enumeration.
 */
export async function enumeratePluginComponents(
  rootPath: string,
  manifest: PluginManifest | null,
  options: { diagnostics?: PluginDiagnostic[]; loaded?: LoadedPlugin } = {},
): Promise<PluginComponentGroup[]> {
  const groups: PluginComponentGroup[] = [];
  const agentItems = await collectMarkdownComponents(
    rootPath,
    manifest?.agents,
    "agents",
    options.loaded?.materials,
  );
  if (agentItems.length > 0) groups.push({ kind: "agent", items: agentItems });

  const commandItems = await collectMarkdownComponents(
    rootPath,
    manifest?.commands,
    "commands",
    options.loaded?.materials,
  );
  if (commandItems.length > 0) groups.push({ kind: "command", items: commandItems });

  // Trust boundary: the rootPath of component enumeration is the plugin root, and the scan unconditionally does not follow symlinks;
  // it does not depend on whether loaded is complete (it also takes effect in the marketplace describe path where manifest parsing failed).
  const skillItems = await collectSkillComponents(
    rootPath,
    manifest?.skills,
    options.loaded?.materials,
  );
  if (skillItems.length > 0) groups.push({ kind: "skill", items: skillItems });

  const hookItems = await collectHookComponents(manifest, options);
  if (hookItems.length > 0) groups.push({ kind: "hook", items: hookItems });

  const mcpItems = await collectMcpComponents(manifest, options);
  if (mcpItems.length > 0) groups.push({ kind: "mcp", items: mcpItems });

  return groups;
}

/** command/agent: .md files under the default directory + the extra paths declared by the manifest, reading frontmatter name/description.*/
async function collectMarkdownComponents(
  rootPath: string,
  manifestField: unknown,
  defaultDir: "commands" | "agents",
  materials?: PluginMaterialReader,
): Promise<PluginComponentItem[]> {
  const items: PluginComponentItem[] = [];
  const seen = new Set<string>();

  // Object-form declarations ({ name: { source|content, description } }) take the declared description directly.
  if (isRecord(manifestField)) {
    for (const [rawName, rawMeta] of Object.entries(manifestField)) {
      const name = rawName.trim();
      if (!name || seen.has(name)) continue;
      seen.add(name);
      const description =
        isRecord(rawMeta) && typeof rawMeta.description === "string"
          ? rawMeta.description.trim()
          : undefined;
      items.push(description ? { name, description } : { name });
    }
  }

  const dirs = await collectComponentDirs(rootPath, manifestField, defaultDir, materials);
  for (const dir of dirs) {
    let entries: string[];
    try {
      entries = (await (materials?.directory(dir) ?? readdir(dir, { withFileTypes: true })))
        .filter((dirent) => dirent.isFile() && dirent.name.endsWith(".md"))
        .map((dirent) => dirent.name);
    } catch (error) {
      rethrowPluginMaterialInterrupt(error);
      continue;
    }
    const frontmatters = await readMarkdownFrontmatters(
      entries.map((name) => join(dir, name)),
      materials,
    );
    for (const [index, fileName] of entries.entries()) {
      const baseName = fileName.slice(0, -".md".length);
      const path = join(dir, fileName);
      const fm = frontmatters[index]!;
      const name = fm.name ?? baseName;
      if (seen.has(name)) continue;
      seen.add(name);
      items.push({
        name,
        ...(fm.description ? { description: fm.description } : {}),
        ...(defaultDir === "agents" ? { path } : {}),
      });
    }
  }
  return items;
}

/**
 * skill: when there is a declaration only the declared paths are used, otherwise the default skills directory is used.
 * A single-skill entry does not additionally scan subdirectories; deduped by file path and final name.
 */
async function collectSkillComponents(
  rootPath: string,
  manifestField: unknown,
  materials?: PluginMaterialReader,
): Promise<PluginComponentItem[]> {
  const items: PluginComponentItem[] = [];
  const seenFiles = new Set<string>();
  const seenNames = new Set<string>();
  const dirs = await collectComponentDirs(rootPath, manifestField, "skills", materials);
  for (const dir of dirs) {
    let skillFiles: string[];
    try {
      skillFiles = await (materials?.skillFiles(dir) ??
        scanSkillFilesUnderRoot(dir, { followSymbolicLinks: false, stopAtSkill: true }));
    } catch (error) {
      rethrowPluginMaterialInterrupt(error);
      continue;
    }
    const freshFiles = skillFiles.filter((skillFile) => {
      if (seenFiles.has(skillFile)) return false;
      seenFiles.add(skillFile);
      return true;
    });
    const frontmatters = await readMarkdownFrontmatters(freshFiles, materials);
    for (const [index, skillFile] of freshFiles.entries()) {
      const fallbackName = basename(dirname(skillFile));
      const fm = frontmatters[index]!;
      const name = fm.name ?? fallbackName;
      if (seenNames.has(name)) continue;
      seenNames.add(name);
      items.push(fm.description ? { name, description: fm.description } : { name });
    }
  }
  return items;
}

/** hook: reuses the loader's source discovery rules, but takes only event names for detail display, and does not construct executable hooks.*/
async function collectHookComponents(
  manifest: PluginManifest | null,
  options: { diagnostics?: PluginDiagnostic[]; loaded?: LoadedPlugin },
): Promise<PluginComponentItem[]> {
  if (options.loaded) {
    return (
      await listPluginHookEventNames({
        diagnostics: options.diagnostics ?? [],
        loaded: options.loaded,
      })
    ).map((name) => ({ name }));
  }
  if (!manifest) return [];
  return collectInlineHookEvents(manifest.hooks).map((name) => ({ name }));
}

/** mcp: reuses the pure-read parsing by which the loader reads \`.mcp.json\` + \`manifest.mcpServers\`, and shows only the raw server names.*/
async function collectMcpComponents(
  manifest: PluginManifest | null,
  options: { diagnostics?: PluginDiagnostic[]; loaded?: LoadedPlugin },
): Promise<PluginComponentItem[]> {
  if (options.loaded) {
    return Object.keys(
      await loadPluginMcpServerDefinitions({
        diagnostics: options.diagnostics ?? [],
        loaded: options.loaded,
      }),
    )
      .map((name) => name.trim())
      .filter((name) => name.length > 0)
      .map((name) => ({ name }));
  }
  if (!manifest || !isRecord(manifest.mcpServers)) return [];
  return Object.keys(manifest.mcpServers)
    .map((name) => name.trim())
    .filter((name) => name.length > 0)
    .map((name) => ({ name }));
}

function collectInlineHookEvents(value: unknown): string[] {
  const hooksField =
    isRecord(value) && isRecord((value as Record<string, unknown>).hooks)
      ? ((value as Record<string, unknown>).hooks as Record<string, unknown>)
      : value;
  if (!isRecord(hooksField)) return [];
  const seen = new Set<string>();
  const names: string[] = [];
  for (const event of Object.keys(hooksField)) {
    const name = event.trim();
    if (!name || seen.has(name)) continue;
    seen.add(name);
    names.push(name);
  }
  return names;
}

/** Resolves component directories; an explicit skills declaration takes priority, and other components keep the default directory merge rule.*/
async function collectComponentDirs(
  rootPath: string,
  manifestField: unknown,
  defaultDir: string,
  materials?: PluginMaterialReader,
): Promise<string[]> {
  const dirs: string[] = [];
  const seen = new Set<string>();
  const add = (raw: string): void => {
    const resolvedPath = resolveInside(rootPath, raw.replace(/^\.\//, ""));
    if (!resolvedPath || seen.has(resolvedPath)) return;
    seen.add(resolvedPath);
    dirs.push(resolvedPath);
  };
  const defaultPath = join(rootPath, defaultDir);
  if (
    (defaultDir !== "skills" || manifestField === undefined) &&
    (await (materials?.directoryExists(defaultPath) ?? directoryExistsAsync(defaultPath)))
  )
    add(defaultDir);
  if (typeof manifestField === "string") add(manifestField);
  else if (Array.isArray(manifestField)) {
    for (const value of manifestField) if (typeof value === "string") add(value);
  }
  return dirs;
}

/**
 * Emits a diagnostic when the skills paths explicitly declared by the manifest have no usable skills, so that a path config error does not fail silently.
 * The declared set is computed independently of the roots list, so an empty default skills/ directory is not falsely reported; missing path, empty directory and
 * symlink escape each keep an actionable diagnostic message, and permission errors are left to the actual scan path to report.
 */
export async function warnEmptyDeclaredSkillRoots(input: {
  diagnostics: PluginDiagnostic[];
  loaded: LoadedPlugin;
}): Promise<void> {
  const declared = parsePathList(input.loaded.manifest.skills);
  if (declared.length === 0) return;
  const seenPaths = new Set<string>();
  for (const rawPath of declared) {
    const resolved = resolveInside(input.loaded.rootPath, rawPath);
    if (!resolved || seenPaths.has(resolved)) continue;
    seenPaths.add(resolved);
    // The missing-path decision recognizes only ENOENT/ENOTDIR (the exact classification of stat), and permission errors such as EACCES
    // must not be misreported as "does not exist": there is no evidence to conclude then, so the warning is skipped, and the skill adapter
    // emits skill_scan_failed when it scans the same directory.
    // message is distinguished by cause: "path does not exist" is a manifest misconfiguration, "exists but has no skills"
    // is a content problem, and "symlink escapes the plugin root" is a security rejection; the three are fixed in different ways;
    // code stays single, so the UI does not need to be aware of the classification.
    if (await (input.loaded.materials?.missing(resolved) ?? isMissingPathAsync(resolved))) {
      input.diagnostics.push({
        code: "plugin_skill_root_empty",
        message: `Plugin skills path does not exist: ${rawPath}`,
        path: resolved,
        pluginId: input.loaded.id,
        severity: "warning",
      });
      continue;
    }
    // Trust boundary: a declared path is plugin content, and the scan does not follow symlinks (directory-level/file-level escapes
    // are all rejected, including Windows junctions). A linked root/linked SKILL.md scans as empty and falls into the "no skills at all"
    // warning below, and is not misreported as "does not exist" (the lexical path itself exists).
    let skillFiles: string[];
    try {
      skillFiles = await (input.loaded.materials?.skillFiles(resolved) ??
        scanSkillFilesUnderRoot(resolved, { followSymbolicLinks: false, stopAtSkill: true }));
    } catch (error) {
      rethrowPluginMaterialInterrupt(error);
      continue;
    }
    if (skillFiles.length > 0) continue;
    input.diagnostics.push({
      code: "plugin_skill_root_empty",
      message: `Plugin skills path does not contain any skills: ${rawPath}`,
      path: resolved,
      pluginId: input.loaded.id,
      severity: "warning",
    });
  }
}

export async function countSkillFiles(
  skillRoots: SkillRoot[],
  materials?: PluginMaterialReader,
): Promise<number> {
  // The skill recognition rules converge into the shared scan helper; overlapping declared entries still need dedup by file path.
  // Also corrects a drift: recognizing only isDirectory() would miss symlinked skill subdirectories, and after unifying on the helper they are counted too.
  // The helper swallows only ENOENT; a permission error (EACCES etc.) is thrown, and here that root is counted as 0 under the original semantics,
  // and the real skill_scan_failed diagnostic is emitted by the skill adapter when it scans the same directory at runtime.
  // Trust boundary: this consumes only plugin roots (the product of resolveSkillRoots), and does not follow symlinks.
  const seenFiles = new Set<string>();
  for (const skillRoot of skillRoots) {
    try {
      const files = await (materials?.skillFiles(skillRoot.path, skillRoot.source !== "plugin") ??
        scanSkillFilesUnderRoot(skillRoot.path, {
          followSymbolicLinks: skillRoot.source !== "plugin",
          stopAtSkill: skillRoot.source === "plugin",
        }));
      for (const file of files) {
        seenFiles.add(file);
      }
    } catch (error) {
      rethrowPluginMaterialInterrupt(error);
      // The overview count degrades to 0; scan diagnostics are the skill adapter's responsibility.
    }
  }
  return seenFiles.size;
}

export async function materializeCommandMetadataRoot(
  input: { dataPath: string; diagnostics: PluginDiagnostic[]; loaded: LoadedPlugin },
  priority: number,
): Promise<CustomCommandRoot | null> {
  const spec = input.loaded.manifest.commands;
  if (!isRecord(spec)) return null;

  const generatedRoot = join(input.dataPath, "generated-commands");
  let wroteCommand = false;
  await mkdir(generatedRoot, { recursive: true });

  for (const [rawName, rawMetadata] of Object.entries(spec)) {
    if (!isRecord(rawMetadata)) {
      input.diagnostics.push({
        code: "plugin_manifest_invalid",
        message: `Plugin command metadata must be an object: ${rawName}`,
        path: input.loaded.manifestPath,
        pluginId: input.loaded.id,
        severity: "error",
      });
      continue;
    }

    const name = normalizeGeneratedCommandName(rawName);
    if (!name) {
      input.diagnostics.push({
        code: "plugin_manifest_invalid",
        message: `Invalid plugin command name: ${rawName}`,
        path: input.loaded.manifestPath,
        pluginId: input.loaded.id,
        severity: "error",
      });
      continue;
    }

    const source = typeof rawMetadata.source === "string" ? rawMetadata.source : undefined;
    const content = typeof rawMetadata.content === "string" ? rawMetadata.content : undefined;
    if ((source && content) || (!source && !content)) {
      input.diagnostics.push({
        code: "plugin_manifest_invalid",
        message: `Plugin command '${rawName}' must provide exactly one of source or content`,
        path: input.loaded.manifestPath,
        pluginId: input.loaded.id,
        severity: "error",
      });
      continue;
    }

    let markdown = content;
    if (source) {
      const sourcePath = resolveInside(input.loaded.rootPath, trimRelativePrefix(source));
      if (!sourcePath) {
        input.diagnostics.push({
          code: "plugin_component_path_invalid",
          message: `Plugin command source escapes plugin root: ${source}`,
          path: input.loaded.manifestPath,
          pluginId: input.loaded.id,
          severity: "error",
        });
        continue;
      }
      if (
        !(await (input.loaded.materials?.fileExists(sourcePath) ?? fileExistsAsync(sourcePath)))
      ) {
        input.diagnostics.push({
          code: "plugin_component_path_invalid",
          message: `Plugin command source file not found: ${source}`,
          path: sourcePath,
          pluginId: input.loaded.id,
          severity: "error",
        });
        continue;
      }
      markdown = await (input.loaded.materials?.text(sourcePath) ?? readFile(sourcePath, "utf8"));
    }
    if (markdown === undefined) continue;

    // The marketplace manifest supports a commands object mapping and inline content.
    // Spark's custom command loader scans only markdown root directories, so low-risk command content is
    // materialized into the plugin data directory; the generated path is not exposed outside the plugin root, and the command itself is not executed.
    await writePluginTextIfChanged(
      join(generatedRoot, `${name}.md`),
      applyCommandMetadataFrontmatter(markdown, rawMetadata),
    );
    wroteCommand = true;
  }

  return wroteCommand
    ? {
        path: generatedRoot,
        plugin: createHookPluginContext(input.loaded, input.dataPath),
        priority,
        scope: input.loaded.source === "official" ? "system" : "user",
        source: "plugin",
      }
    : null;
}

function normalizeGeneratedCommandName(name: string): string | null {
  const normalized = name.trim().replace(/^\/+/, "").toLowerCase();
  if (!/^[a-z0-9][a-z0-9_:-]{0,63}$/.test(normalized)) return null;
  return normalized;
}

function trimRelativePrefix(path: string): string {
  return path.replace(/^\.\//, "");
}
