// E2E extension fixture (docs/plugins/extension-host.md section 18.1): the host capabilities Jarvis needs, pure JS, no build needed.
// - View home: scope "app" (H5), opened from nav.primary; the page calls the describe tool to read the instance id and scope.
// - On activation, reports ctx.extension.dataPath and whether the directory exists (H6), plus the models.list result (H9).
// - Nav entry unread badge (H11): set to 3 on activation; the view tool setBadge changes it to a number, "dot" or null (clear).
// - The view tool requestGrants calls grants.request (H12), logging the returned effective tier.
// - The view tool notify calls notifications.show (H8), logging the result (nothing beyond the title and body).
// - Each activation increments a counter file in dataPath, logging the previous value (data survives an App restart, H6);
//   the current extension process's pid is written next to the plugin directory, which the case uses to kill the process.
// Runtime evidence is written to the log (E2E_JARVISHOST_*).
import { readFile, stat, writeFile } from "node:fs/promises";
import { join } from "node:path";

export async function activate(ctx) {
  const dataPath = ctx.extension.dataPath;
  const isDirectory = await stat(dataPath).then(
    (info) => info.isDirectory(),
    () => false,
  );
  ctx.log.info(`E2E_JARVISHOST_DATAPATH ${JSON.stringify({ dataPath, isDirectory })}`);
  const counterPath = join(dataPath, "e2e-activations.json");
  const previous = await readFile(counterPath, "utf8").then(
    (text) => Number(JSON.parse(text).count) || 0,
    () => 0,
  );
  await writeFile(counterPath, JSON.stringify({ count: previous + 1 }));
  ctx.log.info(`E2E_JARVISHOST_DATA previous=${previous} count=${previous + 1}`);
  await writeFile(
    join(ctx.extension.path, "..", "e2e-ext-jarvis-host-state.json"),
    JSON.stringify({ pid: process.pid }),
  );
  ctx.views.register("home", {
    entry: "./view.html",
    onDidOpen(view) {
      ctx.log.info(
        `E2E_JARVISHOST_VIEW_OPEN instance=${view.id} scope=${view.scope.kind} session=${view.sessionId ?? "none"}`,
      );
      view.onDidClose(() => ctx.log.info(`E2E_JARVISHOST_VIEW_CLOSE instance=${view.id}`));
    },
    tools: {
      notify: {
        description: "Show a system notification",
        inputSchema: { type: "object", properties: { view: { type: "string" } } },
        run: async (input) => {
          try {
            const result = await ctx.notifications.show({
              title: "E2E title",
              body: "E2E body",
              ...(input?.view ? { target: { view: input.view } } : {}),
            });
            ctx.log.info(`E2E_JARVISHOST_NOTIFY ok ${JSON.stringify(result)}`);
            return result;
          } catch (error) {
            ctx.log.info(`E2E_JARVISHOST_NOTIFY error code=${error?.code ?? "unknown"}`);
            return { error: error?.code ?? "unknown" };
          }
        },
      },
      requestGrants: {
        description: "Ask the host to show the consent dialog",
        inputSchema: { type: "object", properties: {} },
        run: async () => {
          try {
            const result = await ctx.grants.request();
            ctx.log.info(`E2E_JARVISHOST_GRANTS ok granted=${result.granted.join(",")}`);
            return result;
          } catch (error) {
            ctx.log.info(`E2E_JARVISHOST_GRANTS error code=${error?.code ?? "unknown"}`);
            return { error: error?.code ?? "unknown" };
          }
        },
      },
      setBadge: {
        description: "Set the nav badge",
        inputSchema: { type: "object", properties: { badge: {} } },
        run: (input) => {
          ctx.slots.update("home", { badge: input?.badge ?? null });
          return { badge: input?.badge ?? null };
        },
      },
      describe: {
        description: "Describe this view instance",
        inputSchema: { type: "object", properties: {} },
        run: (_input, call) => ({
          instance: call.view.id,
          scope: call.view.scope.kind,
          sessionId: call.view.sessionId ?? null,
        }),
      },
    },
  });
  ctx.slots.update("home", { badge: 3 });
  // Do not block activation: getView waits until the model selection service is ready.
  ctx.models.list().then(
    (models) => ctx.log.info(`E2E_JARVISHOST_MODELS ok ${JSON.stringify(models)}`),
    (error) => ctx.log.info(`E2E_JARVISHOST_MODELS error code=${error?.code ?? "unknown"}`),
  );
}

export function deactivate() {}
