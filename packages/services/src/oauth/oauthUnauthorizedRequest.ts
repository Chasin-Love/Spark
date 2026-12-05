import {
  BIGMODEL_PROVIDER_ID,
  ZAI_PROVIDER_ID,
  buildBigModelApiUrl,
  buildRuntimeZaiBusinessUrl,
} from "@spark/shared";
import type { ICredentialService } from "#src/credential/credential.js";
import { resolveBigModelUserinfoUrl } from "#src/oauth/providers/bigmodelProviderConfig.js";
import { resolveZaiUserinfoUrl } from "#src/oauth/providers/zaiProviderConfig.js";

import {
  isSameOAuthAccountMaterial,
  type OAuthAccountMaterial,
} from "#src/oauth/repo/oauthCredentialRepo.js";

function tryResolveHttpUrl(resolve: () => string | URL): URL | null {
  try {
    const url = new URL(resolve());
    return url.protocol === "http:" || url.protocol === "https:" ? url : null;
  } catch {
    return null;
  }
}

const OAUTH_BUSINESS_PREFIXES = ["/api/biz/", "/api/pay/"] as const;

async function isCurrentBusinessOAuthCredentialRequest(options: {
  input: string | URL;
  headers: Headers;
  credentialService: Pick<ICredentialService, "load">;
  env?: NodeJS.ProcessEnv;
}): Promise<boolean> {
  const authorization = options.headers.get("authorization")?.trim() ?? "";
  if (!authorization) return false;

  const provider = await options.credentialService.load("oauth:active_provider");
  if (!(await isOAuthBusinessRequest({ ...options, provider }))) return false;

  const accessToken = (
    await options.credentialService.load(`oauth:${provider}:access_token`)
  )?.trim();
  if (!accessToken || (authorization !== accessToken && authorization !== `Bearer ${accessToken}`))
    return false;
  // The platform may switch while reading the disk, and the 401 of a token left over from the previous platform must not be used to clean the current login.
  return (await options.credentialService.load("oauth:active_provider")) === provider;
}

export async function isOAuthBusinessRequest(options: {
  input: string | URL;
  credentialService?: Pick<ICredentialService, "load">;
  env?: NodeJS.ProcessEnv;
  provider?: string | null;
}): Promise<boolean> {
  const provider =
    options.provider ?? (await options.credentialService?.load("oauth:active_provider"));
  if (provider !== BIGMODEL_PROVIDER_ID && provider !== ZAI_PROVIDER_ID) return false;
  const env = options.env ?? process.env;
  const requestUrl = tryResolveHttpUrl(() => options.input);
  if (!requestUrl) return false;
  const buildBusinessUrl = (path: string) =>
    provider === BIGMODEL_PROVIDER_ID
      ? buildBigModelApiUrl(env, path)
      : buildRuntimeZaiBusinessUrl(env, path);
  // The business token is also used for PAT issuing and payment; checking only the three identity interfaces would miss the invalidation of those entries.
  // Exact matching of domain/environment and token is still the current credential classifier's job, and a model PAT will not be taken as a login token.
  if (
    OAUTH_BUSINESS_PREFIXES.some((path) => {
      const expected = tryResolveHttpUrl(() => buildBusinessUrl(path));
      return (
        expected !== null &&
        requestUrl.origin === expected.origin &&
        requestUrl.pathname.startsWith(expected.pathname)
      );
    })
  )
    return true;
  const userinfo = tryResolveHttpUrl(() =>
    provider === BIGMODEL_PROVIDER_ID
      ? resolveBigModelUserinfoUrl(env)
      : resolveZaiUserinfoUrl(env),
  );
  return (
    userinfo !== null &&
    requestUrl.origin === userinfo.origin &&
    requestUrl.pathname === userinfo.pathname
  );
}

/** Host-private read-only identity verification material, not entering RPC, config or logs. */
export async function resolveOAuthBusinessCredentialValidationRequest(options: {
  input: string | URL;
  headers: Headers;
  credentialService: Pick<ICredentialService, "load">;
  env?: NodeJS.ProcessEnv;
}): Promise<{ url: string; authorization: string; emptyBodyMeansInvalid: boolean } | null> {
  const provider = await options.credentialService.load("oauth:active_provider");
  if (provider !== BIGMODEL_PROVIDER_ID && provider !== ZAI_PROVIDER_ID) return null;
  if (!(await isCurrentBusinessOAuthCredentialRequest(options))) return null;
  if ((await options.credentialService.load("oauth:active_provider")) !== provider) return null;
  const env = options.env ?? process.env;
  const url = tryResolveHttpUrl(() =>
    provider === BIGMODEL_PROVIDER_ID
      ? buildBigModelApiUrl(env, "/api/biz/customer/getCustomerInfo")
      : buildRuntimeZaiBusinessUrl(env, "/api/biz/customer/getCustomerInfo"),
  );
  if (!url) return null;
  const token = options.headers
    .get("authorization")!
    .trim()
    .replace(/^Bearer\s+/i, "");
  return {
    url: url.toString(),
    // customerInfo on both platforms requires the bare business token; adding Bearer would misjudge a format rejection as a login invalidation.
    authorization: token,
    // After BigModel logout customerInfo returns a zero-byte 200; this does not extend to ZAI or to any empty business response.
    emptyBodyMeansInvalid: provider === BIGMODEL_PROVIDER_ID,
  };
}

export async function isCurrentOAuthBusinessCredentialRequest(options: {
  input: string | URL;
  headers: Headers;
  credentialService: Pick<ICredentialService, "load">;
  env?: NodeJS.ProcessEnv;
}): Promise<boolean> {
  return isCurrentBusinessOAuthCredentialRequest(options);
}

/** Recognizes only the associated business JWT of the same main session; does not interpret the failure of a PAT or dual-JWT request as an association invalidation. */
export async function resolveAssociatedOAuthCredentialRequest(options: {
  input: string | URL;
  headers: Headers;
  loadMaterial: () => Promise<OAuthAccountMaterial | null>;
  env?: NodeJS.ProcessEnv;
}): Promise<OAuthAccountMaterial | null> {
  if (
    !(await isOAuthBusinessRequest({
      input: options.input,
      provider: BIGMODEL_PROVIDER_ID,
      env: options.env,
    }))
  )
    return null;
  const authorization = options.headers.get("authorization")?.trim();
  if (!authorization) return null;
  const material = await options.loadMaterial();
  if (!material || material.loginProvider === BIGMODEL_PROVIDER_ID) return null;
  const token = material.accessToken.trim();
  if (!token || (authorization !== token && authorization !== `Bearer ${token}`)) return null;
  return isSameOAuthAccountMaterial(material, await options.loadMaterial()) ? material : null;
}

// Only the candidate request is judged here; the actual logout must be rechecked by OAuthService inside the session mutation queue, and must not rely on an async old snapshot.
export async function isCurrentOAuthCredentialRequest(options: {
  input: string | URL;
  headers: Headers;
  credentialService: Pick<ICredentialService, "load">;
  env?: NodeJS.ProcessEnv;
}): Promise<boolean> {
  const authorization = options.headers.get("authorization")?.trim() ?? "";
  if (!authorization) return false;
  const currentJwt = (await options.credentialService.load("zcodejwttoken"))?.trim() ?? "";
  if (currentJwt && authorization === `Bearer ${currentJwt}`) return true;
  return isCurrentBusinessOAuthCredentialRequest(options);
}
