import { readdir, readFile } from "node:fs/promises";
import { join } from "node:path";
import type { SiteCommand } from "../contract.ts";

/**
 * Panel menu items come from the plugin's own `commands/*.md`, so the prompt is maintained in one place (technical plan 4.4).
 * frontmatter takes only description and argument-hint, both single-line scalars.
 */
export async function readCommands(
  commandsDir: string,
): Promise<SiteCommand[]> {
  const files = (await readdir(commandsDir))
    .filter((file) => file.endsWith(".md"))
    .sort();
  const commands: SiteCommand[] = [];
  for (const file of files) {
    const fields = parseFrontmatter(
      await readFile(join(commandsDir, file), "utf8"),
    );
    if (!fields.description) continue;
    commands.push({
      name: file.slice(0, -".md".length),
      description: fields.description,
      ...(fields["argument-hint"]
        ? { argumentHint: fields["argument-hint"] }
        : {}),
    });
  }
  return commands;
}

export function parseFrontmatter(text: string): Record<string, string> {
  const match = /^---\r?\n([\s\S]*?)\r?\n---/.exec(text);
  const fields: Record<string, string> = {};
  if (!match) return fields;
  for (const line of match[1].split(/\r?\n/)) {
    const pair = /^([A-Za-z][\w-]*):\s*(.*)$/.exec(line);
    if (!pair) continue;
    fields[pair[1]] = unquote(pair[2].trim());
  }
  return fields;
}

function unquote(value: string): string {
  if (
    value.length >= 2 &&
    value[0] === value.at(-1) &&
    (value[0] === '"' || value[0] === "'")
  )
    return value.slice(1, -1);
  return value;
}
