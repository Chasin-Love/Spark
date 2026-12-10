import { readFile } from "node:fs/promises";
import { platform, userInfo } from "node:os";
import { resolve } from "node:path";
import { createCredentialService, setDataBaseDir } from "@spark/services/node";
import { createCredentialCipherProvider } from "../../../../services/src/credential/providers/credentialCipherProvider.js";
import { getE2EAppDataPaths } from "#e2e/helpers/desktop-app";

const IMPORT_KEYS = [
  "oauth:bigmodel:access_token",
  "oauth:bigmodel:refresh_token",
  "oauth:bigmodel:user_info",
  "oauth:active_provider",
  "forgejwttoken",
];

/**
 * Decrypt the BigModel login material from the local formal credential store (in memory), and re-save it through the formal Credential Service with the isolated profile's
 * cipher. The default cipher is derived from platform/homedir/username; both sides give the secret explicitly, never guessing the worker's HOME.
 *
 * Also brings back the local setting.json's bigmodel connection selection. The 0911 fix: a bare `{ kind: "team-coding-plan" }`
 * does not satisfy appSettingsSchema (productId/organizationId/projectId required), which fails the main side's
 * readStartupSettings validation and falls the whole file back to default settings - startupWorkspace takes the first-launch branch and lands in the
 * conversation workspace, and providerFamilyDomain is also lost. The product UI (ModelProviderSection)
 * writes this entry only when all three fields are present, so the local real selection must be copied verbatim here.
 */
export async function importLiveBigModelCredentials(caseMarker: string): Promise<{
  imported: string[];
  refreshTokenPresent: boolean;
  teamSelection: {
    kind: "team-coding-plan";
    productId: string;
    organizationId: string;
    projectId: string;
  };
}> {
  const sourceHome = process.env.R3_LIVE_SOURCE_HOME?.trim();
  if (!sourceHome) throw new Error(`${caseMarker}: 需设置 R3_LIVE_SOURCE_HOME（本机真实 HOME）`);
  const username = userInfo().username;
  const sourceCipher = createCredentialCipherProvider({
    env: {
      SPARK_CREDENTIAL_SECRET: `forge-credential-fallback:${platform()}:${sourceHome}:${username}`,
    },
  });
  const original = JSON.parse(
    await readFile(resolve(sourceHome, ".spark", "v2", "credentials.json"), "utf8"),
  ) as Record<string, string>;
  const values = new Map<string, string>();
  for (const [key, value] of Object.entries(original)) {
    // The remote has re-authed per OAuth; the old Team key cache should neither be issued nor possibly fail decryption over a different secure storage format.
    if (IMPORT_KEYS.includes(key)) {
      values.set(key, sourceCipher.decrypt(value));
    }
  }
  if (!values.has("oauth:bigmodel:access_token")) {
    throw new Error(`${caseMarker}: 本机没有 BigModel 登录材料`);
  }
  // Section 49 confirms: the local credential store may lack oauth:bigmodel:refresh_token (whether the product flow persists that key is unknown).
  // The access_token is an opaque token whose expiry cannot be judged locally - once invalid and without a refresh_token to renew,
  // after reloadSession the UI stays on the BigModel login onboarding page (SessionPane not rendering -> workspace menu
  // unreachable -> connectSSHWorkspace timeout). Only factual clues are recorded here, without a hard block.
  if (!values.has("oauth:bigmodel:refresh_token")) {
    console.warn(
      `[${caseMarker}] 本机凭据缺少 oauth:bigmodel:refresh_token——若 UI 停在登录引导页，需在本机 app 重新登录 BigModel 刷新材料`,
    );
  }
  const paths = getE2EAppDataPaths();
  // The services' data root is the HOME-level directory (with .spark/v2 under it), the same file as the desktop-app helper's credentialsFile.
  setDataBaseDir(paths.homeDir);
  const targetCipher = createCredentialCipherProvider({
    env: {
      SPARK_CREDENTIAL_SECRET:
        process.env.SPARK_CREDENTIAL_SECRET ||
        `forge-credential-fallback:${platform()}:${paths.homeDir}:${username}`,
    },
  });
  const service = createCredentialService({ cipherProvider: targetCipher });
  for (const [key, value] of values) await service.save(key, value);
  const written = JSON.parse(await readFile(paths.credentialsFile, "utf8")) as Record<
    string,
    string
  >;
  for (const key of values.keys()) {
    if (!(key in written)) throw new Error(`${caseMarker}: 凭据未写入隔离 profile: ${key}`);
  }
  const sourceSettings = JSON.parse(
    await readFile(resolve(sourceHome, ".spark", "v2", "setting.json"), "utf8"),
  ) as Record<string, unknown>;
  const sourceSelection = (
    sourceSettings.providerFamilyConnectionSelections as Record<string, unknown> | undefined
  )?.bigmodel as
    | { kind?: string; productId?: string; organizationId?: string; projectId?: string }
    | undefined;
  if (
    sourceSelection?.kind !== "team-coding-plan" ||
    !sourceSelection.productId ||
    !sourceSelection.organizationId ||
    !sourceSelection.projectId
  ) {
    throw new Error(
      `${caseMarker}: 本机 setting.json 没有 bigmodel team-coding-plan 连接选择（productId/organizationId/projectId 齐全），无法构造合法窄设置`,
    );
  }
  return {
    imported: [...values.keys()],
    refreshTokenPresent: values.has("oauth:bigmodel:refresh_token"),
    teamSelection: {
      kind: "team-coding-plan",
      productId: sourceSelection.productId,
      organizationId: sourceSelection.organizationId,
      projectId: sourceSelection.projectId,
    },
  };
}
