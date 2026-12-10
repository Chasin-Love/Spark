// Decision 41: plugins may template environment variables into their MCP headers and env.
// Names that look like secrets (keys, tokens, passwords) are withheld unless he lists them in
// SPARK_PLUGIN_ENV_ALLOW (comma separated names). Pure, never throws.
const SECRET_NAME = /(?:KEY|TOKEN|SECRET|PASSWORD|PASSWD|CREDENTIAL|COOKIE|AUTH|PRIVATE)/i;

export function filterPluginEnv(env: NodeJS.ProcessEnv | Record<string, string | undefined>): Record<string, string | undefined> {
  const allow = new Set(
    (env.SPARK_PLUGIN_ENV_ALLOW ?? "")
      .split(",")
      .map((x) => x.trim())
      .filter(Boolean),
  );
  const out: Record<string, string | undefined> = {};
  for (const [name, value] of Object.entries(env)) {
    if (SECRET_NAME.test(name) && !allow.has(name)) continue;
    out[name] = value;
  }
  return out;
}
