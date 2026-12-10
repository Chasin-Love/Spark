export const AUTOMATION_MUTATION_TOOL_NAMES = ["CronCreate", "CronUpdate", "CronDelete"] as const;

export function mergeAutomationMutationToolDenylist(
  current: readonly string[] | undefined,
): string[] {
  const merged = new Set(current);
  for (const toolName of AUTOMATION_MUTATION_TOOL_NAMES) {
    merged.add(toolName);
  }
  return [...merged];
}

// The idle-dispatch round denies only OffPeakCreate (preventing off-peak tasks from recursively spawning themselves and scheduling forever); OffPeakList is read-only and kept.
// A separate constant, never merged into AUTOMATION_MUTATION_TOOL_NAMES -- the cron automation round
// explicitly allows OffPeakCreate (scheduled spawning of off-peak tasks), and mixing it in would make the automation round wrongly deny.
export const OFF_PEAK_MUTATION_TOOL_NAMES = ["OffPeakCreate"] as const;

export function mergeOffPeakMutationToolDenylist(current: readonly string[] | undefined): string[] {
  const merged = new Set(current);
  for (const toolName of OFF_PEAK_MUTATION_TOOL_NAMES) {
    merged.add(toolName);
  }
  return [...merged];
}
