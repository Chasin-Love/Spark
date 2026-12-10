/**
 * CN entry (zai_cn) new-account fixture: the account never registered BigModel.
 * The Spark principal and JWT are valid; the login response and profile carry only the Spark principal, with no bigmodel linked block.
 * The spec and the account control-plane mock share these values, avoiding two separately written identities that make the profile not match.
 */
export const CN_UNLINKED_E2E_USER_ID = "zcode-cn-new-user";
export const CN_UNLINKED_E2E_SPARK_JWT = "e2e-cn-unlinked-zcode-jwt";
export const CN_UNLINKED_E2E_UPSTREAM_TOKEN = "e2e-cn-unlinked-upstream-oauth";

/** An explicitly successful but unlinked profile: it must not be read as a query failure, and it must not produce link material. */
export function buildCnUnlinkedProfileResponse() {
  return {
    code: 0,
    data: { user: { user_id: CN_UNLINKED_E2E_USER_ID, name: "CN New User" } },
  };
}

/** The CN login session in the isolated credential file; only writes the OAuth namespace the current product reads. */
export function buildCnUnlinkedSessionCredentials(): Record<string, string> {
  return {
    "oauth:active_provider": "zai_cn",
    "oauth:session_revision": "e2e-cn-unlinked-revision",
    "oauth:zai_cn:access_token": CN_UNLINKED_E2E_UPSTREAM_TOKEN,
    "oauth:zai_cn:user_info": JSON.stringify({
      user_id: CN_UNLINKED_E2E_USER_ID,
      name: "CN New User",
    }),
    zcodejwttoken: CN_UNLINKED_E2E_SPARK_JWT,
  };
}
