// E2E extension fixture (docs/plugins/extension-host.md section 18.1 H2): pure JS, no build needed.
// The composer.status entry draft executes start-draft on click: opens a new prefilled draft via ctx.workbench.startDraft,
// the same path as the GitLab panel's "Review with Spark". Odd clicks use the current workspace, even clicks pass the command scope's workspace explicitly.
// After the first click, also tries two non-compliant inputs (overlong, blank), both should report invalid-input inside the extension process.
// The log records only the click ordinal, length and result, not the text itself.
const DRAFT_TEXT =
  "E2E_START_DRAFT review https://gitlab.example.com/group/project/-/merge_requests/7";
const TEXT_LIMIT = 4000;

export function activate(ctx) {
  let clicks = 0;
  ctx.slots.update("draft", { text: "E2E draft", tooltip: "E2E_START_DRAFT" });
  ctx.commands.register("start-draft", async (call) => {
    clicks += 1;
    const click = clicks;
    const workspace = call.scope.kind === "app" ? undefined : call.scope.workspace;
    const explicit = click % 2 === 0 && workspace !== undefined;
    // No "#N" suffix: # is the input box's session mention trigger, and the cursor resting after it opens the mention panel.
    const text = `${DRAFT_TEXT} (click ${click})`;
    try {
      await ctx.workbench.startDraft(explicit ? { text, workspace } : { text });
      ctx.log.info(
        `E2E_START_DRAFT ok click=${click} workspace=${explicit ? "explicit" : "current"} chars=${text.length}`,
      );
    } catch (error) {
      ctx.log.info(`E2E_START_DRAFT failed click=${click} code=${error?.code ?? "unknown"}`);
    }
    if (click !== 1) return;
    for (const [name, bad] of [
      ["too-long", "x".repeat(TEXT_LIMIT + 1)],
      ["blank", "   "],
    ]) {
      try {
        await ctx.workbench.startDraft({ text: bad });
        ctx.log.info(`E2E_START_DRAFT_INVALID ${name} ok`);
      } catch (error) {
        ctx.log.info(`E2E_START_DRAFT_INVALID ${name} code=${error?.code ?? "unknown"}`);
      }
    }
  });
}

export function deactivate() {}
