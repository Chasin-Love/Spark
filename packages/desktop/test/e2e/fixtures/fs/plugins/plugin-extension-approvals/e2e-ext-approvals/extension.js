// E2E extension fixture (docs/plugins/extension-host.md section 17.12, P3e): pure JS, no build needed.
// The composer.status command re-reads e2e-ext-approvals-step.json next to the plugin directory on every click (written by the case), executing the operations inside in order:
// - watch / unwatch: subscribe or unsubscribe ctx.sessions.onDidChangeInteractions, writing one E2E_APPROVALS_EVENT line per event
//   (session, mode, interaction ids and kinds, approval option kind:optionId); a subscription ending in error writes E2E_APPROVALS_WATCH_ERROR.
// - watchRows / unwatchRows: subscribe or unsubscribe this session's rows, writing one E2E_APPROVALS_ROWS line per event (a tool row's
//   tool name:status, without arguments and output).
// - The rest are single ctx.sessions.* operations; the result or error code is written as one E2E_APPROVALS_RESULT line.
import { readFile } from "node:fs/promises";
import { join } from "node:path";

const watches = new Map();
const rowWatches = new Map();

/** The status of tool rows in the row mirror (a toolCall row's status): the plugin uses it to draw "waiting for your confirmation" and execution results. */
function watchRows(ctx, sessionId) {
  rowWatches.get(sessionId)?.dispose();
  const rows = new Map();
  const subscription = ctx.sessions.onDidChangeRows(
    { sessionId },
    (event) => {
      if (event.kind === "reset") {
        rows.clear();
        for (const row of event.rows) rows.set(row.rowId, row);
      } else if (event.kind === "rows") {
        for (const row of event.upserted) rows.set(row.rowId, row);
      }
      const tools = [...rows.values()]
        .filter((row) => row.kind === "toolCall")
        .map((row) => `${row.toolName}:${row.status}`);
      ctx.log.info(
        `E2E_APPROVALS_ROWS session=${sessionId} kind=${event.kind} tools=${tools.join(",")}`,
      );
    },
    (error) => {
      rowWatches.delete(sessionId);
      ctx.log.info(`E2E_APPROVALS_ROWS session=${sessionId} ended=${error?.code ?? "unknown"}`);
    },
  );
  rowWatches.set(sessionId, subscription);
  return { watchingRows: sessionId };
}

function describeInteraction(interaction) {
  const options =
    interaction.payload.kind === "permission"
      ? [
          ...interaction.payload.options.map((option) => `${option.kind}:${option.optionId}`),
          ...(interaction.payload.fullAccessOption
            ? [`fullAccess:${interaction.payload.fullAccessOption.optionId}`]
            : []),
        ]
      : // Questions carry each question's options (the label in the host projection), and E2E asserts the options the plugin sees match the ones the model gave.
        (interaction.payload.questions ?? []).flatMap((question) => [
          `question:${question.question}`,
          ...question.options.map((option) => `choice:${option.label}`),
        ]);
  return { id: interaction.interactionId, kind: interaction.kind, options };
}

function watch(ctx, sessionId) {
  watches.get(sessionId)?.dispose();
  const subscription = ctx.sessions.onDidChangeInteractions(
    { sessionId },
    (event) => {
      ctx.log.info(
        `E2E_APPROVALS_EVENT session=${event.sessionId} mode=${event.mode} interactions=${JSON.stringify(
          event.interactions.map(describeInteraction),
        )}`,
      );
    },
    (error) => {
      watches.delete(sessionId);
      ctx.log.info(
        `E2E_APPROVALS_WATCH_ERROR session=${sessionId} error=${error?.code ?? "unknown"}`,
      );
    },
  );
  watches.set(sessionId, subscription);
  return { watching: sessionId };
}

async function runOp(ctx, op) {
  if (op.name === "watch") return watch(ctx, op.input.sessionId);
  if (op.name === "watchRows") return watchRows(ctx, op.input.sessionId);
  if (op.name === "unwatchRows") {
    rowWatches.get(op.input.sessionId)?.dispose();
    rowWatches.delete(op.input.sessionId);
    return { unwatchedRows: op.input.sessionId };
  }
  if (op.name === "unwatch") {
    watches.get(op.input.sessionId)?.dispose();
    watches.delete(op.input.sessionId);
    return { unwatched: op.input.sessionId };
  }
  return ctx.sessions[op.name](op.input);
}

export async function activate(ctx) {
  const root = join(ctx.extension.path, "..");
  ctx.commands.register("run-step", async () => {
    const step = JSON.parse(await readFile(join(root, "e2e-ext-approvals-step.json"), "utf8"));
    for (const [index, op] of step.ops.entries()) {
      const label = `seq=${step.seq} index=${index} op=${op.name}`;
      try {
        const result = await runOp(ctx, op);
        ctx.log.info(`E2E_APPROVALS_RESULT ${label} ok=${JSON.stringify(result ?? null)}`);
      } catch (error) {
        ctx.log.info(`E2E_APPROVALS_RESULT ${label} error=${error?.code ?? "unknown"}`);
      }
    }
    ctx.log.info(`E2E_APPROVALS_DONE seq=${step.seq}`);
  });
  ctx.slots.update("run", { text: "E2E approvals", tooltip: "E2E_APPROVALS" });
  ctx.log.info(
    `E2E_APPROVALS_ACTIVATED plugin=${ctx.extension.id} dataPath=${JSON.stringify(ctx.extension.dataPath)}`,
  );
}

export function deactivate() {
  for (const subscription of watches.values()) subscription.dispose();
  watches.clear();
}
