import { readFile } from "node:fs/promises";
import { dirname, join, resolve } from "node:path";
import { z } from "zod";
import type { RegressionReport, RegressionRow } from "#contract";
import { atomicWrite } from "#regression/persistence";
import { median } from "#regression/report";

const count = z.number().int().nonnegative();
const metric = z.number().nonnegative().nullable();
const parallel = z.object({ models: count.positive(), cases: count.positive() });
const reportSchema = z.object({
  schemaVersion: z.literal(1).optional(),
  runId: z.string().optional(),
  status: z.enum(["running", "completed", "cancelled", "error"]).optional(),
  startedAt: z.string(),
  updatedAt: z.string().optional(),
  endedAt: z.string().nullable().optional(),
  configHash: z.string(),
  listHash: z.string(),
  revision: count,
  dryRun: z.boolean(),
  execution: z
    .object({
      concurrency: parallel.extend({ providers: count.positive() }),
      targets: z.array(
        z.object({ providerId: z.string(), modelIds: z.array(z.string()), concurrency: parallel }),
      ),
    })
    .optional(),
  reasoningTask: z.object({
    id: z.string(),
    prompt: z.string(),
    maxOutputTokens: count.positive().nullable(),
    timeoutMs: count.positive(),
  }),
  rows: z.array(
    z.object({
      providerId: z.string(),
      modelId: z.string(),
      caseId: z.string(),
      reasoningLevel: z.string(),
      repetition: count.positive(),
      status: z.enum([
        "pending",
        "running",
        "passed",
        "failed",
        "skipped",
        "untested",
        "cancelled",
        "review",
      ]),
      startedAt: z.string().nullable().optional(),
      endedAt: z.string().nullable().optional(),
      maxOutputTokens: count.positive().optional(),
      executionPath: z.enum(["session", "websearch-handler", "adapter-probe"]).optional(),
      requestCount: count.optional(),
      detail: z.string(),
      reasoningTokens: metric,
      reasoningCharacters: metric,
      firstTextMs: metric,
      durationMs: metric,
      finishReason: z.string().nullable(),
      answer: z.string(),
      requestParameters: z.array(z.record(z.string(), z.unknown())),
      parameterCheck: z.enum(["matched", "mismatch", "unobserved"]),
    }),
  ),
});

export function parseReport(value: unknown): RegressionReport {
  return reportSchema.parse(value);
}
const escape = (value: unknown) =>
  String(value ?? "Not provided")
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;")
    .replaceAll("'", "&#39;");
const labels: Record<RegressionRow["status"], string> = {
  pending: "Not completed (queued)",
  running: "Not completed (running)",
  passed: "passed",
  failed: "failed",
  skipped: "skipped",
  untested: "not run",
  cancelled: "canceled",
  review: "needs review",
};
function summary(rows: RegressionRow[]) {
  return Object.entries(labels)
    .map(([status, label]) => `${label} ${rows.filter((r) => r.status === status).length}`)
    .join(" · ");
}
function table(headers: string[], rows: unknown[][]) {
  return `<div class="scroll"><table><thead><tr>${headers.map((h) => `<th>${escape(h)}</th>`).join("")}</tr></thead><tbody>${rows.map((row) => `<tr>${row.map((v) => `<td>${escape(v)}</td>`).join("")}</tr>`).join("")}</tbody></table></div>`;
}

export function renderHtmlReport(report: RegressionReport): string {
  const groups = new Map<string, Map<string, RegressionRow[]>>();
  for (const row of report.rows) {
    let models = groups.get(row.providerId);
    if (!models) {
      models = new Map();
      groups.set(row.providerId, models);
    }
    const rows = models.get(row.modelId) ?? [];
    rows.push(row);
    models.set(row.modelId, rows);
  }
  const terminal = report.rows.filter(
    (r) => r.status !== "pending" && r.status !== "running",
  ).length;
  const runStatus =
    report.status === "running"
      ? "Not wrapped up (may still be running or already interrupted)"
      : report.status === "completed"
        ? "Round finished (see case results for pass status)"
        : report.status === "cancelled"
          ? "Round canceled"
          : report.status === "error"
            ? "Run error"
            : "Not recorded (legacy result)";
  const content = [...groups]
    .map(([provider, models]) => {
      const target = report.execution?.targets.find((t) => t.providerId === provider);
      return `<section><h2>${escape(provider)}</h2><p>Model concurrency: ${escape(target?.concurrency.models ?? "not recorded")} · case concurrency per model: ${escape(target?.concurrency.cases ?? "not recorded")}</p>${[
        ...models,
      ]
        .map(([model, rows]) => {
          const reasoning = rows.filter((r) => r.caseId === "REASON-001");
          const levels = [...new Set(reasoning.map((r) => r.reasoningLevel))];
          return `<article><h3>${escape(model)}</h3><p>${escape(summary(rows))}</p>
        ${table(
          [
            "Case",
            "Level",
            "Run",
            "Result",
            "Execution path",
            "Requests",
            "Output budget",
            "Thinking tokens",
            "Thinking chars",
            "First-text ms",
            "Total ms",
            "Finish reason",
            "Param check",
          ],
          rows.map((r) => [
            r.caseId,
            r.reasoningLevel,
            r.repetition,
            labels[r.status],
            r.executionPath ?? "not recorded",
            r.requestCount ?? "not recorded",
            r.executionPath === "session"
              ? "product dynamic budget (see request parameters)"
              : (r.maxOutputTokens ?? "not recorded"),
            r.reasoningTokens,
            r.reasoningCharacters,
            r.firstTextMs,
            r.durationMs,
            r.finishReason,
            r.parameterCheck,
          ]),
        )}
        ${
          reasoning.length
            ? `<h4>Same-case reasoning-level comparison</h4><p>Single-run results are in the table above; the table below only aggregates medians over passing samples, and a sample count of 1 is that single observation. Truncated, failed or unfinished items do not participate; unknown metrics are not zero-filled.</p>${table(
                [
                  "Level",
                  "Passed / Total",
                  "Thinking tokens (samples)",
                  "Thinking chars (samples)",
                  "First-text ms",
                  "Total ms",
                ],
                levels.map((level) => {
                  const all = reasoning.filter((r) => r.reasoningLevel === level);
                  const passed = all.filter((r) => r.status === "passed");
                  const stat = (key: "reasoningTokens" | "reasoningCharacters") =>
                    `${median(passed.map((r) => r[key])) ?? "n/a"} (${passed.filter((r) => r[key] !== null).length})`;
                  return [
                    level,
                    `${passed.length} / ${all.length}`,
                    stat("reasoningTokens"),
                    stat("reasoningCharacters"),
                    median(passed.map((r) => r.firstTextMs)),
                    median(passed.map((r) => r.durationMs)),
                  ];
                }),
              )}`
            : ""
        }
        ${rows.map((r) => `<details><summary>${escape(`${r.caseId} / ${r.reasoningLevel} / ${r.repetition} · ${labels[r.status]}`)}</summary><p>${escape(r.detail)}</p><p>Started: ${escape(r.startedAt ?? "not recorded")} · Ended: ${escape(r.endedAt ?? "not recorded")}</p><h4>Request parameters</h4><pre>${escape(JSON.stringify(r.requestParameters, null, 2))}</pre><h4>Final answer</h4><pre>${escape(r.answer || "no final answer yet")}</pre></details>`).join("")}
      </article>`;
        })
        .join("")}</section>`;
    })
    .join("");
  return `<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1"><meta http-equiv="Content-Security-Policy" content="default-src 'none'; style-src 'unsafe-inline'; base-uri 'none'; form-action 'none'"><title>Provider Model Regression Report</title><style>
    :root{color-scheme:light dark;font-family:system-ui,sans-serif;line-height:1.6;background:light-dark(#f6f7f9,#151719);color:light-dark(#19212c,#e6e9ee)}
    body{max-width:1400px;margin:auto;padding:24px}h1,h2,h3{line-height:1.3}section,header{background:light-dark(#fff,#21252a);border:1px solid light-dark(#d8dee6,#414953);border-radius:12px;padding:24px;margin-bottom:24px}article{border-top:1px solid light-dark(#d8dee6,#414953);padding:16px 0}p,summary,pre{overflow-wrap:anywhere}.scroll{overflow-x:auto}table{border-collapse:collapse;width:100%;font-size:14px}th,td{padding:10px;text-align:left;border-bottom:1px solid light-dark(#d8dee6,#414953);white-space:nowrap}th{background:light-dark(#eef1f5,#30363d)}details{border:1px solid light-dark(#d8dee6,#414953);border-radius:6px;padding:12px;margin:12px 0}summary{cursor:pointer;font-weight:600}pre{white-space:pre-wrap;font-family:ui-monospace,monospace}progress{width:100%;accent-color:#5389e8}@media(max-width:600px){body{padding:10px}section,header{padding:14px}}@media print{body{max-width:none}.scroll{overflow:visible}th,td{white-space:normal}}
    </style></head><body><header><h1>Provider Model Regression Report</h1><p>session: Spark session; websearch-handler: product search; adapter-probe: low-level probe. Needs-review is not an adaptation failure; a probe failure does not directly mean an App fault.</p><p>${escape(runStatus)} · ${report.dryRun ? "preview only, model not called" : "live run"}</p><p>Results recorded ${terminal} / ${report.rows.length}</p><progress aria-label="recorded results progress" max="${Math.max(1, report.rows.length)}" value="${terminal}"></progress><p>${escape(summary(report.rows))}</p><p>Run: ${escape(report.runId ?? "not recorded")}<br>Started: ${escape(report.startedAt)}<br>Snapshot: ${escape(report.updatedAt ?? "not recorded")}<br>Ended: ${escape(report.endedAt ?? "not recorded")}<br>Revision: ${report.revision}<br>Config fingerprint: ${escape(report.configHash)}<br>Manifest fingerprint: ${escape(report.listHash)}</p><p>Global concurrency config: ${escape(report.execution ? JSON.stringify(report.execution.concurrency) : "not recorded")}</p><p>Test output budget: ${escape(report.reasoningTask.maxOutputTokens ?? "each model's configured limit")} · per-item timeout: ${report.reasoningTask.timeoutMs} ms</p><details><summary>Reasoning task: ${escape(report.reasoningTask.id)}</summary><pre>${escape(report.reasoningTask.prompt)}</pre></details><p>An architecture-task pass only means the request, parameters and non-empty answer passed; design quality awaits human review. Length is not required to grow monotonically; parallel timings are this round's observations only, not a strict performance benchmark. An unfinished status does not indicate whether the process is still running. Reasoning content is not saved.</p></header>${content}</body></html>`;
}

export async function generateHtmlReport(input: string, output?: string): Promise<string> {
  const destination = resolve(output ?? join(dirname(resolve(input)), "report.html"));
  if (destination === resolve(input)) throw new Error("HTML output must not overwrite the JSON input");
  const report = parseReport(JSON.parse(await readFile(input, "utf8")));
  await atomicWrite(destination, renderHtmlReport(report));
  return destination;
}
