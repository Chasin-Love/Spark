/** The management entries share a stable error-code mapping; the Host's raw errors stay in logs and details only, never turning straight into user copy. */
export function getSourceServerManagementErrorMessage(
  cause: unknown,
  formatMessage: (descriptor: { id: string }) => string,
): string {
  const code = cause && typeof cause === "object" && "code" in cause ? cause.code : undefined;
  if (typeof code === "string") {
    const messageId = `settings.source.error.${code}`;
    const translated = formatMessage({ id: messageId });
    if (translated !== messageId) return translated;
  }
  return formatMessage({ id: "settings.source.operationFailed" });
}
