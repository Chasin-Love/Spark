// E2E extension fixture (docs/plugins/extension-host.md section 15): pure JS, no build needed.
// On activation, sets the composer.status App-scope text; commands write the click count per call scope; registers the launch-page entry's view.
// Keep the text short (like a real "42 tok/s"), so the draft's narrow input box can still show the text.
// Also writes the runtime guardrail results into the log, for E2E to collect as evidence from the Main log.
import { writeFile } from "node:fs/promises";
import { join } from "node:path";

let clicks = 0;

export async function activate(ctx) {
  const envKeys = Object.keys(process.env).sort();
  ctx.log.info(`E2E_EXT_ENV_KEYS ${JSON.stringify(envKeys)}`);

  let frozen = false;
  try {
    ctx.slots.extra = 1;
  } catch {
    frozen = true;
  }
  ctx.log.info(
    `E2E_EXT_CTX_FROZEN ${frozen && Object.isFrozen(ctx) && Object.isFrozen(ctx.slots)}`,
  );

  let exitCode = "none";
  try {
    process.exit(0);
  } catch (error) {
    exitCode = error?.code ?? "unknown";
  }
  ctx.log.info(`E2E_EXT_EXIT_BLOCKED ${exitCode}`);

  try {
    ctx.slots.update("undeclared", { text: "x" });
  } catch (error) {
    ctx.log.info(`E2E_EXT_NOT_DECLARED ${error?.code}`);
  }

  ctx.commands.register("bump", (call) => {
    clicks += 1;
    const scope =
      call.scope.kind === "session"
        ? { sessionId: call.scope.sessionId }
        : call.scope.kind === "workspace"
          ? { workspace: call.scope.workspace }
          : "app";
    ctx.slots.update(
      "status",
      { text: `E2E #${clicks}`, tooltip: "E2E_EXT_TOOLTIP_CLICKED" },
      scope,
    );
    ctx.log.info(`E2E_EXT_COMMAND_RUN scope=${call.scope.kind} clicks=${clicks}`);
  });
  ctx.slots.update("status", { text: "E2E ok", tooltip: "E2E_EXT_TOOLTIP" });
  // The launch-page entry open-panel's view: after the extension process stops the entry still shows but cannot open (section 16.1).
  ctx.views.register("panel", { entry: "./view.html" });
  // The entry broken references an undeclared view, so only it is unavailable; the Window Host does not hand it to the extension process.
  try {
    ctx.slots.update("broken", { text: "x" });
  } catch (error) {
    ctx.log.info(`E2E_EXT_UNUSABLE_ITEM ${error?.code}`);
  }

  await writeFile(
    join(ctx.extension.path, "..", "e2e-ext-status-state.json"),
    JSON.stringify({ pid: process.pid, envKeys, activatedAt: Date.now() }),
  );
  // Uncaught errors in the extension are only logged and attributed to this plugin, without letting the extension process exit.
  setTimeout(() => {
    throw new Error("E2E_EXT_UNCAUGHT");
  }, 10);
}

export function deactivate() {}
