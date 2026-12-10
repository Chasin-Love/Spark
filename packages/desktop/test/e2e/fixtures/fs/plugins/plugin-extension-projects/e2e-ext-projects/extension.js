// E2E extension fixture (docs/plugins/extension-host.md sections 17.4, 18.1 H7, P3c-2): pure JS, no build needed.
// The composer.status command re-reads e2e-ext-projects-step.json next to the plugin directory on every click (written by the case), executing the
// operations inside in order: writeAgents writes AGENTS.md in ctx.extension.dataPath/workspace; parallel issues a set of ctx.sessions.* operations at once;
// the rest are single ctx.sessions.* operations. Each operation's result or error code is written as one E2E_PROJECTS_RESULT line (identity and status only).
import { mkdir, readFile, writeFile } from "node:fs/promises";
import { join } from "node:path";

async function runOp(ctx, op) {
  if (op.name === "writeAgents") {
    const workspace = join(ctx.extension.dataPath, "workspace");
    await mkdir(workspace, { recursive: true });
    await writeFile(join(workspace, "AGENTS.md"), `# E2E plugin persona\n\n${op.input.marker}\n`);
    return { workspace };
  }
  return ctx.sessions[op.name](op.input);
}

export async function activate(ctx) {
  const root = join(ctx.extension.path, "..");
  ctx.commands.register("run-step", async () => {
    const step = JSON.parse(await readFile(join(root, "e2e-ext-projects-step.json"), "utf8"));
    for (const [index, op] of step.ops.entries()) {
      const ops = op.name === "parallel" ? op.ops : [op];
      await Promise.all(
        ops.map(async (item, part) => {
          const label = `seq=${step.seq} index=${index}.${part} op=${item.name}`;
          try {
            const result = await runOp(ctx, item);
            ctx.log.info(`E2E_PROJECTS_RESULT ${label} ok=${JSON.stringify(result ?? null)}`);
          } catch (error) {
            ctx.log.info(`E2E_PROJECTS_RESULT ${label} error=${error?.code ?? "unknown"}`);
          }
        }),
      );
    }
    ctx.log.info(`E2E_PROJECTS_DONE seq=${step.seq}`);
  });
  ctx.slots.update("run", { text: "E2E projects", tooltip: "E2E_PROJECTS" });
  ctx.log.info(
    `E2E_PROJECTS_ACTIVATED plugin=${ctx.extension.id} dataPath=${JSON.stringify(ctx.extension.dataPath)}`,
  );
}

export function deactivate() {}
