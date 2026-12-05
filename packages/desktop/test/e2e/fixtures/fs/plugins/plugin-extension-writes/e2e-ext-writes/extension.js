// E2E extension fixture (docs/plugins/extension-host.md sections 17.3, 17.8, P3c): pure JS, no build needed.
// The composer.status command re-reads e2e-ext-writes-step.json next to the plugin directory on every click (written by the case), executing the
// ctx.sessions.* operations inside in order; each operation's result or error code is written as one E2E_WRITES_RESULT line (results carry only identity and status, no prompts).
// When an operation carries subscribeRows, it subscribes to the session's rows as soon as the result has one, reproducing the "subscribe right after create" timing, logging the first event or error code.
// When an operation carries watchRows (or the operation name is watchRows), it keeps subscribing to this session's rows, writing one E2E_WRITES_WATCH line per event:
// this turn's state (turnHeader's state), the assistant text's total character count, the event count; a subscription ending in error writes ended=<error code>. unwatchRows unsubscribes.
import { readFile } from "node:fs/promises";
import { join } from "node:path";

/** Subscribe to rows, wait for the first event or error, then unsubscribe. */
function probeRows(ctx, sessionId, label) {
  return new Promise((resolve) => {
    let subscription = null;
    let done = false;
    const finish = (line) => {
      if (done) return;
      done = true;
      ctx.log.info(`E2E_WRITES_ROWS ${label} session=${sessionId} ${line}`);
      subscription?.dispose();
      resolve();
    };
    subscription = ctx.sessions.onDidChangeRows(
      { sessionId },
      (event) =>
        finish(`kind=${event.kind} rows=${event.kind === "reset" ? event.rows.length : 0}`),
      (error) => finish(`error=${error.code}`),
    );
    if (done) subscription.dispose();
  });
}

const watches = new Map();

/** Keep subscribing to rows: for every push of the host's row mirror, log one summary line (no bodies). */
function watchRows(ctx, sessionId) {
  watches.get(sessionId)?.dispose();
  const rows = new Map();
  let events = 0;
  const subscription = ctx.sessions.onDidChangeRows(
    { sessionId },
    (event) => {
      if (event.kind === "reset") {
        rows.clear();
        for (const row of event.rows) rows.set(row.rowId, row);
      } else if (event.kind === "rows") {
        for (const row of event.upserted) rows.set(row.rowId, row);
      }
      events += 1;
      const all = [...rows.values()];
      const turns = all.filter((row) => row.kind === "turnHeader").map((row) => row.state);
      const replyChars = all
        .filter((row) => row.kind === "assistantText")
        .reduce((sum, row) => sum + (typeof row.text === "string" ? row.text.length : 0), 0);
      ctx.log.info(
        `E2E_WRITES_WATCH session=${sessionId} kind=${event.kind} turns=${turns.join(",")} replyChars=${replyChars} events=${events}`,
      );
    },
    (error) => {
      watches.delete(sessionId);
      ctx.log.info(`E2E_WRITES_WATCH session=${sessionId} ended=${error?.code ?? "unknown"}`);
    },
  );
  watches.set(sessionId, subscription);
  return { watching: sessionId };
}

async function runOp(ctx, op) {
  if (op.name === "watchRows") return watchRows(ctx, op.input.sessionId);
  if (op.name === "unwatchRows") {
    watches.get(op.input.sessionId)?.dispose();
    watches.delete(op.input.sessionId);
    return { unwatched: op.input.sessionId };
  }
  return ctx.sessions[op.name](op.input);
}

export async function activate(ctx) {
  const root = join(ctx.extension.path, "..");
  ctx.commands.register("run-step", async () => {
    const step = JSON.parse(await readFile(join(root, "e2e-ext-writes-step.json"), "utf8"));
    for (const [index, op] of step.ops.entries()) {
      const label = `seq=${step.seq} index=${index} op=${op.name}`;
      try {
        const result = await runOp(ctx, op);
        ctx.log.info(`E2E_WRITES_RESULT ${label} ok=${JSON.stringify(result ?? null)}`);
        const sessionId = result?.session?.sessionId;
        if (op.subscribeRows && sessionId) await probeRows(ctx, sessionId, label);
        if (op.watchRows && sessionId) watchRows(ctx, sessionId);
      } catch (error) {
        // An extension error's message is fixed copy (session-control error text carries no paths or bodies).
        ctx.log.info(
          `E2E_WRITES_RESULT ${label} error=${error?.code ?? "unknown"} message=${JSON.stringify(error?.message ?? "")}`,
        );
      }
    }
    ctx.log.info(`E2E_WRITES_DONE seq=${step.seq}`);
  });
  ctx.slots.update("run", { text: "E2E writes", tooltip: "E2E_WRITES" });
  ctx.log.info(`E2E_WRITES_ACTIVATED plugin=${ctx.extension.id}`);
}

export function deactivate() {}
