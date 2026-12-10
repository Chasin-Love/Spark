// the remote Spark Agent runs as "standalone node + compiled spark.cjs", not a native binary with per-platform embedded node.
// remote deploy already ships a standalone node (used to run zcode-server.cjs); the agent reuses it to execute spark.cjs.
//
// deploy layout: place spark.cjs at agents/<provider>/spark.cjs, then write a same-named wrapper - the executable entry
// the resolver expects (e.g. agents/glm/zcode-agent) - which runs spark.cjs with the remote node.
// this way the provider runtime resolver needs no native/JS distinction and looks for the zcode-agent executable as usual.
// dev and production share the same wrapper semantics.

export const REMOTE_AGENT_BUNDLE_NAME = "spark.cjs";

export function buildRemoteAgentBundleWrapper(runtimeResourceDir: string): string {
  return [
    "#!/bin/sh",
    "set -eu",
    'runtime_root="${SPARK_SERVER_RUNTIME_ROOT:-$HOME/.spark/server}"',
    `exec "$runtime_root/node" "$HOME/.spark/server/agents/${runtimeResourceDir}/${REMOTE_AGENT_BUNDLE_NAME}" "$@"`,
    "",
  ].join("\n");
}

export function isRemoteAgentBundleWrapperCurrent(
  content: string,
  runtimeResourceDir: string,
): boolean {
  return content.replace(/\r\n/g, "\n") === buildRemoteAgentBundleWrapper(runtimeResourceDir);
}
