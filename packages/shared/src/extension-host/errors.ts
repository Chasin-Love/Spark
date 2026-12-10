// Extension error codes (docs/plugins/extension-host.md section 7.1). Always judge by code, never by the error text.

export const EXTENSION_ERROR_CODES = [
  "not-declared",
  "invalid-input",
  "disposed",
  "host-unavailable",
  "internal",
  // P3 (section 17.3): capabilities that need authorization, and the session facade.
  /** The manifest declared a tier but the user has not granted it yet (or the plugin update added permissions and awaits reconfirmation). */
  "not-granted",
  /** The protocol version declared in the manifest does not match the host (section 17.6). */
  "incompatible",
  /** The target is outside the authorized scope (session-control forbidden). */
  "forbidden",
  /** The target or host capability is temporarily unavailable (session-control unavailable). */
  "unavailable",
  /** Conflicts with the owner's current state (session-control conflict). */
  "conflict",
  /** The call was canceled (aborted on a generation change, disconnect, or authorization revoked). */
  "cancelled",
  /** Over the limit (for example concurrent in-flight waits). */
  "limit-exceeded",
] as const;
export type ExtensionErrorCode = (typeof EXTENSION_ERROR_CODES)[number];

export class ExtensionError extends Error {
  readonly code: ExtensionErrorCode;

  constructor(code: ExtensionErrorCode, message: string) {
    super(message);
    this.name = "ExtensionError";
    this.code = code;
  }
}

/** After crossing RPC the class instance is lost, leaving only name and code (@spark/rpc passes code through). Judge by fields. */
export function isExtensionError(
  error: unknown,
): error is { code: ExtensionErrorCode; message: string } {
  if (!error || typeof error !== "object") return false;
  const code = (error as { code?: unknown }).code;
  return typeof code === "string" && (EXTENSION_ERROR_CODES as readonly string[]).includes(code);
}
