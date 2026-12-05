import { BIGMODEL_PROVIDER_ID } from "@spark/shared";

const ACTIVE_PROVIDER_KEY = "oauth:active_provider";
const SPARK_JWT_TOKEN_KEY = "zcodejwttoken";

interface BigModelStartPlanZcodeJwtCredentialService {
  load(key: string): Promise<string | null>;
}

export async function resolveBigModelStartPlanZcodeJwt(params: {
  credentialService?: BigModelStartPlanZcodeJwtCredentialService;
  provider?: { readonly apiKey?: string | null } | null;
  trustCachedZcodeJwt?: boolean;
}): Promise<string> {
  const activeProvider = (await params.credentialService?.load(ACTIVE_PROVIDER_KEY))?.trim() || "";
  if (params.trustCachedZcodeJwt === true || activeProvider === BIGMODEL_PROVIDER_ID) {
    const credentialJwt = (await params.credentialService?.load(SPARK_JWT_TOKEN_KEY))?.trim() || "";
    if (credentialJwt) {
      return credentialJwt;
    }
  }

  // The spark JWT must be persisted during the BigModel OAuth callback phase using the authorization-code body.
  // Start Plan balance queries/runtime consume only the already-saved JWT or the provider copy, and no longer use
  // the BigModel access_token to build a provider+access_token body for a temporary exchange, avoiding /oauth/token 400.
  return params.provider?.apiKey?.trim() || "";
}
