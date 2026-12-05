// E2E extension fixture (docs/plugins/extension-host.md section 16.6): pure JS, no build needed.
// The search command is the composer.mention entry's target: takes { query }, returns a candidate array.
// The shorter the query, the slower the return (1.5 extra seconds per missing character, immediate at 4+ characters): while typing fast, an old query's result arrives after a newer query's,
// and E2E uses this to verify the Renderer only adopts the latest one. Runtime evidence goes to the log (E2E_MENTION_*), nothing beyond the candidate content.
const SLOW_STEP_MS = 1500;
const FAST_LENGTH = 4;

export function activate(ctx) {
  ctx.commands.register("search", async ({ scope, args }) => {
    const query = String(args?.query ?? "");
    const delay = Math.max(0, FAST_LENGTH - query.length) * SLOW_STEP_MS;
    ctx.log.info(
      `E2E_MENTION_QUERY q=${JSON.stringify(query)} scope=${scope.kind}:${scope.sessionId ?? ""} delay=${delay}`,
    );
    await new Promise((resolve) => setTimeout(resolve, delay));
    ctx.log.info(`E2E_MENTION_DONE q=${JSON.stringify(query)}`);
    const tag = query || "all";
    return [1, 2, 3].map((n) => ({
      id: `${tag}-${n}`,
      label: `E2E ${tag} #${n}`,
      description: `Candidate ${n} for "${query}"`,
      icon: "file-text",
      insertText: `E2E_MENTION_INSERT[${tag}#${n}]`,
    }));
  });
}

export function deactivate() {}
