/**
 * **Any script value** in a workflow run (the artifact returned at top level, an item of `report(item)`) -> text shown to the model or the reader.
 * Rules: string as is; otherwise `JSON.stringify(v, null, 2)`; when stringify returns undefined or throws,
 * fall back to `String(v)`; `undefined` returns `undefined` (so the caller makes the whole field absent).
 *
 * It originally lived in contracts (dynamic-workflow-run.port.ts), because its three cross-package consumers at the time: the completion notification's
 * `<result>` / `<reports>` (core), `resultText` on the runtime task entry (core, the only source of TaskOutput),
 * and `workflowRuns.reports[].preview` (the v4 projection, the line in the details page Results area), had to produce
 * byte-for-byte identical text. After a fourth consumer appeared it moved here: the reduction of `reports[].preview` sinks with the shared
 * reducer into this package (workflow-runs-reducer.ts), and the dependency direction is contracts -> shared, so this package
 * cannot import contracts. contracts keeps a re-export in place, and the consumers on the core side change not one line.
 *
 * By the same token no length limit is set here: the notification side has a 120k truncation, the TaskOutput side has an artifact budget, the projection side has
 * `maxReportPreviewLength`, and the bounds belong to their own boundaries.
 *
 * The artifact shape is unconstrained: record, array, string, number, null are all legal, so there is no `isRecord` gate here
 * (the original implementation took the value from `output.response` of the legacy `Workflow`, exactly the cause of that desktop-measured bug).
 */
export function serializeWorkflowArtifact(value: unknown): string | undefined {
  if (value === undefined) return undefined;
  if (typeof value === "string") return value;
  try {
    // JSON.stringify returns undefined for undefined / function / symbol, and throws on circular references:
    // both cases fall back to String(value), and the value is never dropped wholesale.
    const text = JSON.stringify(value, null, 2);
    return text === undefined ? String(value) : text;
  } catch {
    return String(value);
  }
}
