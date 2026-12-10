// E2E extension fixture (docs/plugins/extension-host.md section 16.8, PLM-EXT-P2E): pure JS, no build needed.
// On activation, writes one line each at info, warn and error, then one line over 4KB (should be truncated in the buffer) and one stdout line;
// each command execution writes one more line at each of the three levels. The log holds only fixed markers, no environment variables.
import { writeFile } from "node:fs/promises";
import { join } from "node:path";

let runs = 0;

export async function activate(ctx) {
  ctx.log.info(`E2E_LOGS_ACTIVATE_INFO pid=${process.pid}`);
  ctx.log.warn("E2E_LOGS_ACTIVATE_WARN");
  ctx.log.error("E2E_LOGS_ACTIVATE_ERROR");
  ctx.log.info(`E2E_LOGS_LONG ${"x".repeat(6000)}`);
  // console.* is attributed to the plugin in the plugin context (same as ctx.log), no longer unattributed [stdout] lines.
  console.log("E2E_LOGS_STDOUT");
  console.warn("E2E_LOGS_CONSOLE_WARN");

  ctx.commands.register("emit", () => {
    runs += 1;
    ctx.log.info(`E2E_LOGS_COMMAND_INFO run=${runs}`);
    ctx.log.warn(`E2E_LOGS_COMMAND_WARN run=${runs}`);
    ctx.log.error(`E2E_LOGS_COMMAND_ERROR run=${runs}`);
  });
  ctx.slots.update("emit", { text: "E2E logs" });

  await writeFile(
    join(ctx.extension.path, "..", "e2e-ext-logs-state.json"),
    JSON.stringify({ pid: process.pid, activatedAt: Date.now() }),
  );
}

export function deactivate() {}
