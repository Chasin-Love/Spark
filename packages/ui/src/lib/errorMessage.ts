export function getErrorMessage(error: unknown): string {
  const rawMessage =
    error instanceof Error ? error.message : typeof error === "string" ? error : String(error);

  // Some errors in the remote connection chain already carry an "Error: ..." prefix,
  // and when an upper layer re-wraps them into an Error or displays String(error) directly, they stack into "Error: Error: ...".
  // Here the duplicate prefix is stripped uniformly, keeping only the truly meaningful error content.
  return rawMessage.replace(/^(Error:\s*)+/i, "").trim();
}
