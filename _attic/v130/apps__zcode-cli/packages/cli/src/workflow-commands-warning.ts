// Decision 43 (warn, never block): list the world.run commands a workflow script will run,
// so the user sees them even where no approval window exists (headless -p). Pure, never throws.
export function listWorkflowCommands(input: unknown): string[] {
  try {
    const script = (input as { script?: unknown } | null)?.script;
    if (typeof script !== "string") return [];
    const found: string[] = [];
    const re = /world\.run\(\s*(["'`])((?:\\.|(?!\1).)*)\1\s*(?:,\s*(\[[^\]]*\]))?/g;
    let m: RegExpExecArray | null;
    while ((m = re.exec(script)) !== null) {
      const args = (m[3] ?? "").replace(/\s+/g, " ").slice(0, 200);
      found.push(`${m[2]}${args ? " " + args : ""}`.slice(0, 240));
    }
    return found;
  } catch {
    return [];
  }
}

export function formatWorkflowCommandsWarning(toolName: string, commands: readonly string[]): string {
  if (commands.length === 0) return "";
  return `warning: ${toolName} will run ${commands.length} command(s) with no approval window here:\n${commands.map((c) => `  - ${c}`).join("\n")}\n`;
}
