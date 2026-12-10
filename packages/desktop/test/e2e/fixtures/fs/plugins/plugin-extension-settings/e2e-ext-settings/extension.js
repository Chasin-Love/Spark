// E2E extension fixture (docs/plugins/extension-host.md sections 16.7, 18.1 H1): pure JS, no build needed.
// - On env.onDidChange (current value first after subscribing, then on every language change), calls ctx.settings.get() and logs one E2E_SETTINGS_PROBE line.
// - ctx.settings.onDidChange: logs one E2E_SETTINGS_CHANGED line after this plugin's settings save or reset succeeds.
// - View account (writing style one): the login({ token }) tool calls ctx.settings.update to write the sensitive key, logout() clears it.
//   The same path as the GitLab panel's login and logout (section 18.2). The tool's return carries no token.
//   The setRegion({ region }) tool calls ctx.settings.update to write an ordinary key (non-sensitive values go into config.json).
// Records only hasToken, the token's length, region and key names, never the token itself (logs must not leak sensitive values).
function describe(values, source, extra = "") {
  const token = typeof values.token === "string" ? values.token : "";
  const keys = Object.keys(values).sort().join(",");
  return `${source} plugin=e2e-ext-settings${extra} hasToken=${token.length > 0} tokenLength=${token.length} region=${String(values.region ?? "")} keys=${keys}`;
}

export function activate(ctx) {
  ctx.env.onDidChange(({ locale }) => {
    ctx.settings
      .get()
      .then(({ values }) =>
        ctx.log.info(describe(values, "E2E_SETTINGS_PROBE", ` locale=${locale}`)),
      )
      .catch((error) => ctx.log.error(`E2E_SETTINGS_PROBE failed: ${error?.code ?? error}`));
  });
  ctx.settings.onDidChange(({ values }) => {
    ctx.log.info(describe(values, "E2E_SETTINGS_CHANGED"));
  });

  const run = async (name, update) => {
    try {
      await ctx.settings.update(update);
      ctx.log.info(`E2E_SETTINGS_UPDATE ${name} ok`);
      return { ok: true };
    } catch (error) {
      ctx.log.info(`E2E_SETTINGS_UPDATE ${name} code=${error?.code ?? "unknown"}`);
      return { ok: false, code: error?.code ?? "unknown" };
    }
  };
  ctx.views.register("account", {
    entry: "./view.html",
    tools: {
      login: {
        description: "Store the token in this plugin's settings",
        inputSchema: { type: "object", properties: { token: { type: "string" } } },
        run: (input) => run("login", { values: { token: String(input?.token ?? "") } }),
      },
      logout: {
        description: "Clear the token from this plugin's settings",
        inputSchema: { type: "object", properties: {} },
        run: () => run("logout", { clear: ["token"] }),
      },
      setRegion: {
        description: "Store a normal (non-sensitive) setting",
        inputSchema: { type: "object", properties: { region: { type: "string" } } },
        run: (input) => run("region", { values: { region: String(input?.region ?? "") } }),
      },
    },
  });
}

export function deactivate() {}
