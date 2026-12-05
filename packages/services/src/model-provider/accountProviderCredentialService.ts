import type { ProviderFamilyDomain, ProjectAccessTokenMaterial } from "@spark/shared";
import {
  isSameOAuthAccountMaterial,
  type OAuthAccountMaterial,
} from "#src/oauth/repo/oauthCredentialRepo.js";
import { createServiceLogger } from "../logger/serviceLogger.js";

const log = createServiceLogger("account-project-token");
interface AccountProviderCredentialServiceOptions {
  readonly loadOAuthAccountMaterial: (
    family: ProviderFamilyDomain,
  ) => Promise<OAuthAccountMaterial | null>;
  readonly resolveProviderMaterial: (
    family: ProviderFamilyDomain,
    accessToken: string,
    accountIdentity: string,
    rejectedProjectTokenFingerprint?: string,
  ) => Promise<ProjectAccessTokenMaterial | null>;
}
interface LoadCodingPlanApiKeyInput {
  readonly providerId: string;
  readonly family: ProviderFamilyDomain;
  readonly accountIdentity: string;
  readonly forceRefresh?: boolean;
  readonly rejectedProjectTokenFingerprint?: string;
}
export interface AccountProviderCredentialService {
  loadCodingPlanApiKey(input: LoadCodingPlanApiKeyInput): Promise<string | null>;
  loadCodingPlanMaterial(
    input: LoadCodingPlanApiKeyInput,
  ): Promise<ProjectAccessTokenMaterial | null>;
}

/** The old method name keeps a private call contract; the return value is now a request-scoped Token and never reads or writes the long-term Key cache. */
export function createAccountProviderCredentialService(
  options: AccountProviderCredentialServiceOptions,
): AccountProviderCredentialService {
  const pending = new Map<string, Promise<ProjectAccessTokenMaterial | null>>();
  return {
    async loadCodingPlanApiKey(input) {
      return (await this.loadCodingPlanMaterial(input))?.token ?? null;
    },
    async loadCodingPlanMaterial(input) {
      const account = await options.loadOAuthAccountMaterial(input.family);
      if (!account || account.accountIdentity !== input.accountIdentity) return null;
      // The Map holds only in-process concurrency state; a login-state change must not join an old account's request.
      const key = JSON.stringify([input.family, account, input.rejectedProjectTokenFingerprint]);
      const existing = pending.get(key);
      if (existing) return existing;
      const operation = (async () => {
        const token = await options.resolveProviderMaterial(
          input.family,
          account.accessToken,
          account.accountIdentity,
          input.rejectedProjectTokenFingerprint,
        );
        if (
          !isSameOAuthAccountMaterial(account, await options.loadOAuthAccountMaterial(input.family))
        ) {
          log.warn(undefined, "The sign-in state changed while the project token was being issued, dropping the result", {
            family: input.family,
          });
          throw new Error("project_token_scope_invalidated");
        }
        return token ?? null;
      })();
      pending.set(key, operation);
      try {
        return await operation;
      } finally {
        if (pending.get(key) === operation) pending.delete(key);
      }
    },
  };
}
