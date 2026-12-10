// Spark decision 43 (TUI and GUI half): an AmendWorkflow edit that adds a world.run command the
// earlier script did not have must go through the approval window, even for the session's own run.
// Pure helpers, never throw.
export function listWorkflowRunCommands(script: unknown): string[] {
  try {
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

/** Commands present in `next` and absent from `previous` (de-duplicated, order kept, at most 20). */
export function newWorkflowRunCommands(previous: unknown, next: unknown): string[] {
  const before = new Set(listWorkflowRunCommands(previous));
  const added: string[] = [];
  for (const command of listWorkflowRunCommands(next)) {
    if (!before.has(command) && !added.includes(command)) added.push(command);
    if (added.length >= 20) break;
  }
  return added;
}
