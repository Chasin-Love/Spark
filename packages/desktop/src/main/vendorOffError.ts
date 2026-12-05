// Electron-free so tests can load it alone.
export function isVendorOffError(
  e: unknown,
  env: Record<string, string | undefined> = process.env,
): boolean {
  const text =
    e instanceof Error
      ? e.message
      : typeof e === "object" && e !== null && typeof (e as { message?: unknown }).message === "string"
        ? (e as { message: string }).message
        : String(e);
  if (text.includes("vendor endpoints are off")) return true;
  // An error that crossed the host-to-main bridge can arrive as an empty object with its text lost.
  // With the vendor switch off, that is the expected "request not sent" case, not a failure.
  const emptyObject =
    typeof e === "object" && e !== null && !(e instanceof Error) && Object.keys(e).length === 0;
  return emptyObject && env["SPARK_ALLOW_VENDOR_ENDPOINTS"]?.trim() !== "1";
}
