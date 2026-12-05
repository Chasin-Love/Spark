import {
  type PluginMaterialReader,
  rethrowPluginMaterialInterrupt,
  PLUGIN_MATERIAL_READ_CONCURRENCY,
} from "./helpers.js";
import { readFile } from "node:fs/promises";

/** Read in batches to avoid starting all file IO at once; the array order keeps the existing priority of same-named components.*/
export async function readMarkdownFrontmatters(paths: string[], materials?: PluginMaterialReader) {
  const results = [];
  for (let offset = 0; offset < paths.length; offset += PLUGIN_MATERIAL_READ_CONCURRENCY) {
    results.push(
      ...(await Promise.all(
        paths
          .slice(offset, offset + PLUGIN_MATERIAL_READ_CONCURRENCY)
          .map((path) => readMarkdownFrontmatter(path, materials)),
      )),
    );
  }
  return results;
}

/**
 * Lightweight Markdown frontmatter extraction, supporting YAML block scalars (\`>\` folded / \`|\` literal, and the \`+\`/\`-\` chomping variants).
 *
 * When the plugin marketplace detail (plugins/describe) read \`name\`/\`description\` with a one-line regex, on meeting
 * a block scalar such as \`description: >\` it took the indicator \`>\` as the description itself, so each item in the skill list was left with a description of just \`>\`.
 * Here the same block-scalar parsing rules as the skills adapter are reused (see skills/index.ts), and the following indented lines are
 * correctly folded/joined into the full description; a missing frontmatter or missing key degrades gracefully to "omitted", and nothing is ever fabricated.
 *
 * Extracts only the two scalar keys name / description (consistent with what the skills/commands detail display needs), and does no full YAML parsing.
 */
export async function readMarkdownFrontmatter(
  filePath: string,
  materials?: PluginMaterialReader,
): Promise<{
  name?: string;
  description?: string;
}> {
  let content: string;
  try {
    if (materials) return await materials.parsed(filePath, "frontmatter", parseMarkdownFrontmatter);
    content = await readFile(filePath, "utf8");
  } catch (error) {
    rethrowPluginMaterialInterrupt(error);
    return {};
  }
  return parseMarkdownFrontmatter(content);
}

/** Pure-function version: parses the frontmatter of Markdown text directly, which makes it easy for unit tests to cover the block-scalar branch.*/
export function parseMarkdownFrontmatter(content: string): {
  name?: string;
  description?: string;
} {
  const frontmatter = extractFrontmatter(content);
  if (frontmatter === null) return {};
  const values = parseFlatYamlScalars(frontmatter);
  const result: { name?: string; description?: string } = {};
  const name = parseScalar(values.name);
  if (name) result.name = name;
  const description = parseScalar(values.description);
  if (description) result.description = description;
  return result;
}

function extractFrontmatter(content: string): string | null {
  const normalized = content.replace(/^﻿/, "");
  if (!normalized.startsWith("---")) return null;
  const lines = normalized.split(/\r?\n/);
  if (lines[0]?.trim() !== "---") return null;
  const endIndex = lines.findIndex((line, index) => index > 0 && line.trim() === "---");
  if (endIndex <= 0) return null;
  return lines.slice(1, endIndex).join("\n");
}

/** Parses top-level \`key: value\`; a block scalar (\`>\`/\`|\`) gathers the following indented lines into the same key. Keeps only scalar string values.*/
function parseFlatYamlScalars(frontmatter: string): Record<string, string> {
  const values: Record<string, string> = {};
  const lines = frontmatter.split(/\r?\n/);
  for (let index = 0; index < lines.length; index += 1) {
    const line = lines[index] ?? "";
    if (line.trim().length === 0 || line.trim().startsWith("#")) continue;
    // An indented line belongs to the content of the previous block scalar, and the top-level scan skips it.
    if (/^\s/.test(line)) continue;
    const separator = line.indexOf(":");
    if (separator <= 0) continue;
    const key = line.slice(0, separator).trim();
    const value = line.slice(separator + 1).trim();
    if (key in values) continue;
    const blockStyle = parseBlockScalarStyle(value);
    if (blockStyle) {
      const block = readBlockScalar(lines, index + 1, blockStyle);
      values[key] = block.value;
      index = block.nextIndex - 1;
    } else {
      values[key] = value;
    }
  }
  return values;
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
    // A non-empty, non-indented line marks the end of the block scalar (back to a top-level key).
    if (line.trim().length > 0 && !/^\s/.test(line)) break;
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

/** Folded style (\`>\`): line breaks within a paragraph fold into spaces, and blank lines separate paragraphs.*/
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
  if (current.length > 0) paragraphs.push(current.join(" "));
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

export function applyCommandMetadataFrontmatter(
  markdown: string,
  metadata: Record<string, unknown>,
): string {
  const frontmatter = new Map<string, string>();
  if (typeof metadata.description === "string" && metadata.description.trim()) {
    frontmatter.set("description", metadata.description.trim());
  }
  if (typeof metadata.argumentHint === "string" && metadata.argumentHint.trim()) {
    frontmatter.set("argument-hint", metadata.argumentHint.trim());
  }
  if (typeof metadata.model === "string" && metadata.model.trim()) {
    frontmatter.set("model", metadata.model.trim());
  }
  if (Array.isArray(metadata.allowedTools)) {
    const allowedTools = metadata.allowedTools
      .filter((tool): tool is string => typeof tool === "string" && tool.trim().length > 0)
      .map((tool) => tool.trim());
    if (allowedTools.length > 0) frontmatter.set("allowed-tools", allowedTools.join(", "));
  }
  if (frontmatter.size === 0) return markdown;
  const body = stripMarkdownFrontmatter(markdown).trimStart();
  return `---\n${Array.from(frontmatter, ([key, value]) => `${key}: ${value}`).join("\n")}\n---\n\n${body}`;
}

function stripMarkdownFrontmatter(markdown: string): string {
  const normalized = markdown.replace(/^\uFEFF/, "");
  if (!normalized.startsWith("---")) return markdown;
  const lines = normalized.split(/\r?\n/);
  if (lines[0]?.trim() !== "---") return markdown;
  const endIndex = lines.findIndex((line, index) => index > 0 && line.trim() === "---");
  return endIndex > 0 ? lines.slice(endIndex + 1).join("\n") : markdown;
}
