import {
  resolveBigModelApiOrigin,
  resolveZaiBusinessBaseUrl,
  type ApiClient,
  type ProviderFamilyDomain,
} from "@spark/shared";
import type { LegacyTeamConnection } from "#src/setting/legacyAccountConnectionSettings.js";
import type {
  RemoteCustomerInfo,
  RemoteEnvelope,
} from "#src/model-provider/accountProviderApiTypes.js";

/** For old connection import only: reads OAuth user info read-only, does not depend on the current Provider, and does not request a team Key. Delete after the old version is retired. */
export function createLegacyTeamOrganizationResolver(dependencies: {
  apiClient: ApiClient;
  loadOAuthTokenSet: (
    family: ProviderFamilyDomain,
  ) => Promise<{
    accessToken: string;
    forgeJwtToken?: string | null;
    sessionRevision?: string | null;
    accountIdentity?: string;
    forgeUserId?: string;
  } | null>;
}): (connection: LegacyTeamConnection) => Promise<string | null> {
  return async ({ family, projectId }) => {
    const tokens = await dependencies.loadOAuthTokenSet(family);
    const token = tokens?.accessToken.trim();
    if (!token || (family === "bigmodel" && token === tokens?.forgeJwtToken)) return null;
    const origin =
      family === "zai"
        ? resolveZaiBusinessBaseUrl(process.env)
        : resolveBigModelApiOrigin(process.env);
    const response = await dependencies.apiClient.request(
      `${origin}/api/biz/customer/getCustomerInfo`,
      {
        method: "GET",
        timeoutMs: 15_000,
        // Both business domains use the raw OAuth token; do not add Bearer or use a model API Key.
        headers: { Authorization: token, "Content-Type": "application/json" },
      },
    );
    if (!response.ok) return null;
    const payload = (await response.json()) as RemoteEnvelope<RemoteCustomerInfo>;
    if (payload.code !== undefined && payload.code !== 0 && payload.code !== 200) return null;
    // An account switch makes the old query lose authority; even if the project ID happens to match, the organization must not be written to the new account.
    const latest = await dependencies.loadOAuthTokenSet(family);
    if (
      latest?.accessToken.trim() !== token ||
      latest?.forgeJwtToken !== tokens?.forgeJwtToken ||
      latest?.sessionRevision !== tokens?.sessionRevision ||
      latest?.accountIdentity !== tokens?.accountIdentity ||
      latest?.forgeUserId !== tokens?.forgeUserId
    )
      return null;
    const organizations = new Set(
      (payload.data?.organizations ?? [])
        .filter((org) => org.projects?.some((project) => project.projectId?.trim() === projectId))
        .map((org) => org.organizationId?.trim())
        .filter((id): id is string => Boolean(id)),
    );
    return organizations.size === 1 ? [...organizations][0]! : null;
  };
}
