// E2E extension fixture (docs/plugins/extension-host.md sections 17.3, 17.7): pure JS, no build needed.
// Probes the session read capability once on activation and on every language change (env.onDidChange):
// - ctx.sessions.listSessions({}): on success log E2E_SESSIONS_LIST ... ok count=N ids=..., on failure log error=<code>.
// - For each session in the list, ctx.sessions.readSession({ sessionId, view: "messages" }): log E2E_SESSIONS_READ,
//   recording only message count, roles and whether the test marker E2E_EXT_SESSIONS is present, no bodies.
const PLUGIN = "e2e-ext-sessions@inline";
const MARKER = "E2E_EXT_SESSIONS";

async function probe(ctx, reason) {
  let list;
  try {
    list = await ctx.sessions.listSessions({});
  } catch (error) {
    ctx.log.info(
      `E2E_SESSIONS_LIST plugin=${PLUGIN} reason=${reason} error=${error?.code ?? "unknown"}`,
    );
    return;
  }
  const ids = list.sessions.map((item) => item.session.sessionId);
  ctx.log.info(
    `E2E_SESSIONS_LIST plugin=${PLUGIN} reason=${reason} ok count=${ids.length} ids=${ids.join(",")}`,
  );
  for (const sessionId of ids) {
    try {
      const read = await ctx.sessions.readSession({ sessionId, view: "messages" });
      const messages = read.view === "messages" ? read.messages : [];
      const roles = [...new Set(messages.map((message) => message.role))].sort().join(",");
      const marker = messages.some((message) => message.text.includes(MARKER));
      ctx.log.info(
        `E2E_SESSIONS_READ plugin=${PLUGIN} reason=${reason} id=${sessionId} view=${read.view} messages=${messages.length} roles=${roles} marker=${marker}`,
      );
    } catch (error) {
      ctx.log.info(
        `E2E_SESSIONS_READ plugin=${PLUGIN} reason=${reason} id=${sessionId} error=${error?.code ?? "unknown"}`,
      );
    }
  }
}

export function activate(ctx) {
  void probe(ctx, "activate");
  ctx.env.onDidChange(({ locale }) => {
    void probe(ctx, `locale-${locale}`);
  });
}

export function deactivate() {}
