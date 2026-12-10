import { defaultUsageDir, ledgerSummaryToCsv, readLedger, summarizeLedger } from "@spark/core";
import type { RunContext } from "@spark/shared-types";
import { join } from "node:path";

const USAGE_COMMAND_USAGE = "Usage: spark usage [summary|csv]";

/** Local token and cost ledger report. Reads only the owner-only file on this machine. */
export function runUsageCommand(
  ctx: RunContext,
  args: string[],
  env: NodeJS.ProcessEnv = process.env,
): number {
  const subcommand = args[0] ?? "summary";
  if (args.length > 1 || (subcommand !== "summary" && subcommand !== "csv")) {
    ctx.stderr.write(`${USAGE_COMMAND_USAGE}\n`);
    return 2;
  }
  const rows = summarizeLedger(readLedger(join(defaultUsageDir(env), "usage-ledger.jsonl")));
  if (subcommand === "csv") {
    ctx.stdout.write(ledgerSummaryToCsv(rows));
    return 0;
  }
  if (rows.length === 0) {
    ctx.stdout.write("No model calls recorded yet.\n");
    return 0;
  }
  for (const r of rows) {
    const cost = r.costUsd === null ? "price unknown" : `$${r.costUsd.toFixed(4)}`;
    const partial = r.costUsd !== null && r.unpricedCalls > 0 ? ` (+${r.unpricedCalls} unpriced)` : "";
    ctx.stdout.write(
      `${r.day}  ${r.provider}/${r.model}  calls ${r.calls}  in ${r.inputTokens}  out ${r.outputTokens}  ${cost}${partial}\n`,
    );
  }
  return 0;
}
