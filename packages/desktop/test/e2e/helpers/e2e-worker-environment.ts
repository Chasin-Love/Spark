const ASK_USER_QUESTION_AUTO_RESOLUTION_SETTING_SPEC =
  "conversation-session-ask-user-question-auto-resolution-setting.test.ts";

export function resolveAskUserQuestionClockScaleForWorker({
  requestedScale,
  specs,
}: {
  requestedScale?: string;
  specs: readonly string[];
}): string | undefined {
  const normalizedRequestedScale = requestedScale?.trim();
  if (normalizedRequestedScale) return normalizedRequestedScale;
  return specs.some((spec) =>
    spec.replaceAll("\\", "/").endsWith(`/${ASK_USER_QUESTION_AUTO_RESOLUTION_SETTING_SPEC}`),
  )
    ? "20"
    : undefined;
}

/** Synthetic-credential tests do not touch the developer keychain; the native storage dedicated case must go through the real system backend. */
export function resolveE2ECredentialSecret(
  specs: readonly string[],
  configured?: string,
): string | undefined {
  if (configured) return configured;
  if (
    specs.some((spec) =>
      /\/system-credential-(storage|data-root|auto-reset|owner|owner-mcp)\.test\.ts$/.test(
        spec.replaceAll("\\", "/"),
      ),
    )
  )
    return undefined;
  return "e2e-credential-storage";
}

/**
 * The dedicated case accessing the real macOS keychain: before Main starts, the isolated HOME's Keychains must be linked to the system directory.
 * The owner dedicated case uses a native API boundary stand-in and needs no link.
 */
export function isNativeKeychainCredentialSpec(spec: string): boolean {
  return /\/system-credential-(storage|data-root|auto-reset)\.test\.ts$/.test(
    spec.replaceAll("\\", "/"),
  );
}
