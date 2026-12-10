// E2E extension fixture (docs/plugins/extension-host.md sections 16.4, 16.5): pure JS, no build needed.
// - View nav: its view entry on nav.primary opens it.
// - View file: file.viewer opens it for .e2eview, the instance carrying view.input = { kind: "file", path, workspace }.
// The two views share one page; the page calls the describe tool to read the instance's viewId, scope and input, writing them into the body's data-*.
// Runtime evidence is written to the log (E2E_ENTRY_*); each activation writes the extension process pid into the state file, which E2E uses to kill the process.
import { writeFile } from "node:fs/promises";
import { join } from "node:path";

export async function activate(ctx) {
  const track = (view) => {
    ctx.log.info(
      `E2E_ENTRY_VIEW_OPEN view=${view.viewId} instance=${view.id} scope=${view.scope.kind} input=${JSON.stringify(view.input ?? null)}`,
    );
  };
  for (const viewId of ["nav", "file"]) {
    ctx.views.register(viewId, {
      entry: "./view.html",
      onDidOpen: track,
      tools: {
        describe: {
          description: "Describe this view instance",
          inputSchema: { type: "object", properties: {} },
          run: (_input, call) => ({
            viewId: call.view.viewId,
            instance: call.view.id,
            scope: call.view.scope.kind,
            input: call.view.input ?? null,
          }),
        },
      },
    });
  }
  await writeFile(
    join(ctx.extension.path, "..", "e2e-ext-entries-state.json"),
    JSON.stringify({ pid: process.pid, activatedAt: Date.now() }),
  );
}

export function deactivate() {}
