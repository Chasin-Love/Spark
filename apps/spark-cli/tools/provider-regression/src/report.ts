import type { RegressionReport } from "#contract";

export function redact(text: string, secrets: readonly string[]): string {
  let result = text;
  for (const secret of [...secrets].sort((a, b) => b.length - a.length))
    if (secret) result = result.split(secret).join("[REDACTED]");
  // Generic Key prefixes match only at word boundaries, to avoid wrongly deleting sk- inside ordinary identifiers such as task-platform.
  return result
    .replace(/\bsk-[\w-]+/g, "[REDACTED]")
    .replace(/(Bearer\s+)[^\s"\\]+/gi, "$1[REDACTED]");
}
export function median(values: (number | null)[]): number | null {
  const sorted = values.filter((v): v is number => v !== null).sort((a, b) => a - b);
  if (!sorted.length) return null;
  const middle = Math.floor(sorted.length / 2);
  return sorted.length % 2 ? sorted[middle] : (sorted[middle - 1] + sorted[middle]) / 2;
}
const cell = (value: unknown) =>
  String(value ?? "Not provided")
    .replaceAll("|", "\\|")
    .replace(/[\r\n]+/g, " ")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;");
export function renderReport(report: RegressionReport): string {
  const counts = [
    "passed",
    "review",
    "failed",
    "skipped",
    "untested",
    "cancelled",
    "pending",
    "running",
  ]
    .map((s) => `${s}: ${report.rows.filter((r) => r.status === s).length}`)
    .join(" · ");
  const lines = [
    "# Provider Regression Report",
    "",
    `Time: ${report.startedAt} · revision ${report.revision} · ${report.dryRun ? "preview only" : "live run"}`,
    `Config fingerprint: ${report.configHash}`,
    `Manifest fingerprint: ${report.listHash}`,
    "",
    counts,
    "Execution path: session = Spark session; websearch-handler = product search; adapter-probe = low-level probe. review = needs review; a probe failure does not directly mean an App fault.",
    "",
    `Reasoning task: ${report.reasoningTask.id} · configured output budget: ${report.reasoningTask.maxOutputTokens ?? "model limit"} token (actually bounded by the model limit) · timeout: ${report.reasoningTask.timeoutMs} ms`,
    "",
    report.reasoningTask.prompt
      .split("\n")
      .map((line) => `> ${line}`)
      .join("\n"),
    "",
    "An architecture-task pass only means the call, parameters and non-empty answer passed; design quality awaits human review.",
    "",
    "| Provider | Model | Case | Level | Run | Result | Execution path | Requests | Thinking tokens | Visible thinking chars | First-text ms | Total ms | Param check | Notes |",
    "| --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- |",
  ];
  for (const r of report.rows)
    lines.push(
      `| ${[r.providerId, r.modelId, r.caseId, r.reasoningLevel, r.repetition, r.status, r.executionPath, r.requestCount, r.reasoningTokens, r.reasoningCharacters, r.firstTextMs, r.durationMs, r.parameterCheck, r.detail].map(cell).join(" | ")} |`,
    );
  lines.push(
    "",
    "## Same-case per-level comparison (medians)",
    "",
    "Only passing samples with the metric are used; missing values are not zero-filled. Visible text may be a summary, and length differences are not the sole criterion for a level taking effect.",
    "",
    "| Provider | Model | Level | Passed/Total | Thinking tokens (samples) | Chars (samples) | First-text ms | Total ms |",
    "| --- | --- | --- | --- | --- | --- | --- | --- |",
  );
  const groups = new Map<string, typeof report.rows>();
  for (const r of report.rows.filter((r) => r.caseId === "REASON-001")) {
    const key = JSON.stringify([r.providerId, r.modelId, r.reasoningLevel]);
    groups.set(key, [...(groups.get(key) ?? []), r]);
  }
  for (const rows of groups.values()) {
    const passed = rows.filter((r) => r.status === "passed");
    const first = rows[0];
    const stat = (key: "reasoningTokens" | "reasoningCharacters") =>
      `${cell(median(passed.map((r) => r[key])))} (${passed.filter((r) => r[key] !== null).length})`;
    lines.push(
      `| ${[first.providerId, first.modelId, first.reasoningLevel, `${passed.length}/${rows.length}`, stat("reasoningTokens"), stat("reasoningCharacters"), median(passed.map((r) => r.firstTextMs)), median(passed.map((r) => r.durationMs))].map(cell).join(" | ")} |`,
    );
  }
  lines.push("", "## Architecture-task final answers (for human review)", "");
  for (const r of report.rows.filter((r) => r.caseId === "REASON-001" && r.answer)) {
    lines.push(
      `### ${cell(r.providerId)} / ${cell(r.modelId)} / ${cell(r.reasoningLevel)} / run ${r.repetition}`,
      "",
      r.answer
        .split("\n")
        .map((line) => `> ${line}`)
        .join("\n"),
      "",
    );
  }
  lines.push("", "Reasoning content is not saved. This result covers only the listed models and cases; context and output capacity upper bounds were not verified.", "");
  return lines.join("\n");
}
