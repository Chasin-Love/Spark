/**
 * Spark: the per-call _meta (absolute workspace path, workspace identity, session and trace ids)
 * is for local stdio servers only (the node_repl browser bridge and the office viewer read it).
 * Remote http/sse servers, which may belong to a third party, get none of it unless
 * SPARK_SEND_ATTRIBUTION_HEADERS=1 is set on purpose. Nothing is blocked; the call still runs.
 */
export function shouldSendMcpRequestMeta(
  serverType: string | undefined,
  env: Record<string, string | undefined> = process.env,
): boolean {
  if (serverType === "stdio") return true;
  return env["SPARK_SEND_ATTRIBUTION_HEADERS"] === "1";
}
