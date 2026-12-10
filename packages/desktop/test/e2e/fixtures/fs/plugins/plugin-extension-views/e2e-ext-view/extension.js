// E2E extension fixture (docs/plugins/extension-host.md sections 8-11): pure JS, no build needed.
// - View context uses writing style one (host helper): the page calls the snapshot tool via window.forge to read the context composition,
//   and subscribes to the state resource; on context / workbench changes, view.notify refreshes the page.
// - composer.status shows the generation rate; clicking executes the command, opening the view via ctx.views.open.
// - Subscribes to the App environment (ctx.env), logging language changes.
// Runtime evidence goes to the log (E2E_VIEW_*), collected by E2E from the Main log.
import { writeFile } from "node:fs/promises";
import { join } from "node:path";

export async function activate(ctx) {
  const stateUri = `ui://${ctx.extension.id}/state`;
  const views = new Set();
  let revision = 0;
  const notify = (sessionId) => {
    revision += 1;
    for (const view of views) {
      if (!sessionId || view.sessionId === sessionId) view.notify(stateUri);
    }
  };
  // Writing style one's open callback (section 16.11): registered when the instance opens, removed when it closes.
  const track = (view) => {
    views.add(view);
    ctx.log.info(`E2E_VIEW_DID_OPEN instance=${view.id} scope=${view.scope.kind}`);
    view.onDidClose(() => {
      views.delete(view);
      ctx.log.info(`E2E_VIEW_CLOSED instance=${view.id}`);
    });
  };

  ctx.context.onDidChange((event) => {
    ctx.log.info(
      `E2E_VIEW_CONTEXT_CHANGED sessionId=${event.sessionId} revision=${event.revision}`,
    );
    notify(event.sessionId);
  });
  ctx.workbench.onDidChange((event) => {
    ctx.log.info(
      `E2E_VIEW_WORKBENCH ${JSON.stringify(event.sessions.map(({ sessionId, isDraft, focused }) => ({ sessionId, isDraft, focused })))}`,
    );
    notify();
  });
  ctx.models.onDidGenerate((metrics) => {
    ctx.slots.update(
      "tps",
      {
        text: `${metrics.outputTokensPerSecond.toFixed(2)} tok/s`,
        // The precise value carries the model, output tokens and time to first token (the host models.onDidGenerate final event, section 10).
        tooltip: `E2E_TPS ${metrics.phase} ${metrics.model.modelId} out=${metrics.outputTokens ?? ""} ttft=${metrics.timeToFirstTokenMs ?? ""}`,
      },
      { sessionId: metrics.sessionId },
    );
    ctx.log.info(
      `E2E_VIEW_TPS phase=${metrics.phase} tps=${metrics.outputTokensPerSecond} requestId=${metrics.requestId} outputTokens=${metrics.outputTokens ?? ""} ttft=${metrics.timeToFirstTokenMs ?? ""}`,
    );
  });
  ctx.slots.update("tps", { text: "E2E tps", tooltip: "E2E_TPS idle" });
  // The silent slot is only declared in the manifest and never gets text: the host does not show it (section 6, "shown only when text is set").
  // App environment (section 16.11): the first event after subscribing is the current language, then changes are pushed.
  ctx.env.onDidChange((env) => ctx.log.info(`E2E_VIEW_ENV_CHANGED locale=${env.locale}`));
  ctx.env.get().then(
    (env) => ctx.log.info(`E2E_VIEW_ENV_GET locale=${env.locale}`),
    (error) => ctx.log.info(`E2E_VIEW_ENV_GET error=${error?.code}`),
  );

  ctx.commands.register("open-context", async (call) => {
    const scope = call.scope.kind === "session" ? { sessionId: call.scope.sessionId } : undefined;
    await ctx.views.open("context", scope);
    ctx.log.info(`E2E_VIEW_OPENED_BY_COMMAND scope=${call.scope.kind}`);
  });

  ctx.views.register("context", {
    entry: "./view.html",
    onDidOpen: track,
    tools: {
      snapshot: {
        description: "Read the context composition of the view's session",
        inputSchema: { type: "object", properties: {} },
        run: async (_input, call) => {
          const composition = call.view.sessionId
            ? await ctx.context.get({ sessionId: call.view.sessionId })
            : null;
          const sessions = await ctx.workbench.visibleSessions();
          return {
            composition,
            sessions,
            scope: call.view.scope,
            revision,
            instance: call.view.id,
          };
        },
      },
      rendered: {
        description: "The page reports what it rendered",
        inputSchema: { type: "object" },
        run: (input, call) => {
          ctx.log.info(`E2E_VIEW_RENDERED ${JSON.stringify({ instance: call.view.id, ...input })}`);
          return { ok: true };
        },
      },
    },
    resources: {
      [stateUri]: { mimeType: "application/json", read: async () => JSON.stringify({ revision }) },
    },
  });

  // The views.open capability's local validation: an undeclared view throws not-declared inside the extension process.
  try {
    await ctx.views.open("undeclared");
  } catch (error) {
    ctx.log.info(`E2E_VIEW_OPEN_NOT_DECLARED ${error?.code}`);
  }

  await writeFile(
    join(ctx.extension.path, "..", "e2e-ext-view-state.json"),
    JSON.stringify({ pid: process.pid, activatedAt: Date.now() }),
  );
}

export function deactivate() {}
