import { isRequestSecuritySpec } from "./request-security-edition/index.js";
export interface E2EStartupCredentialSeedOptions {
  specs?: string[];
  remoteProfile?: boolean;
  accountMock?: boolean;
  legacyAuthToken: string;
  restoredOAuthCredentials: Record<string, string>;
}

export function createE2EStartupCredentialSeed(
  options: E2EStartupCredentialSeedOptions,
): Record<string, string> {
  // Root cause: the remote replay runner's default fake OAuth triggers the real control plane's login-expired popup, covering the SSH prerequisite entry.
  // Replay starts from an anonymous Personal Provider; live cases still import real credentials in their own steps.
  if (options.remoteProfile) return {};
  const requiresSparkJwt = options.specs?.some((spec) => {
    const fileName = spec.replaceAll("\\", "/").split("/").at(-1);
    return (
      // The marketing placement specs are split by topic into marketing-touch-delivery*.test.ts, and the claim cases all need a local JWT.
      fileName?.startsWith("marketing-touch-delivery") ||
      fileName === "conversation-session-share-popover.test.ts" ||
      fileName === "marketing-touch-entitlement.test.ts" ||
      // The Rewards dedicated case goes through the local control plane and needs to verify both OAuth and JWT injection.
      fileName === "marketing-touch-rewards.test.ts" ||
      fileName === "jwt-401-auto-logout.test.ts" ||
      // Voice input shows only for logged-in users, and the ticket request carries sparkjwttoken.
      fileName === "composer-voice-input.test.ts" ||
      isRequestSecuritySpec(fileName) ||
      fileName === "coding-plan-upgrade-webview-refresh-provider.test.ts" ||
      fileName === "start-plan-manual-claim-experience.test.ts" ||
      fileName === "provider-family-responsive.test.ts" ||
      fileName === "conversation-session-offpeak-subagent-model-inheritance.test.ts" ||
      // The Team regression replaces only HTTP, still going through real credential resolution; a missing JWT is rejected before creation.
      fileName === "conversation-session-off-peak-team-plan.test.ts" ||
      fileName === "conversation-session-off-peak-invalid-ticket.test.ts"
    );
  });
  // Bug cause: the default fake OAuth, even without a JWT, still reaches the real account control plane and triggers the expired popup.
  // Empty credentials by default; only explicit account mocks or JWT dedicated cases use synthetic identities, no longer excluding ordinary cases one by one.
  if (!options.accountMock && !requiresSparkJwt) return {};
  const restoredOAuthCredentials = { ...options.restoredOAuthCredentials };
  if (!requiresSparkJwt) delete restoredOAuthCredentials.forgejwttoken;
  return {
    auth_token: options.legacyAuthToken,
    ...restoredOAuthCredentials,
  };
}
