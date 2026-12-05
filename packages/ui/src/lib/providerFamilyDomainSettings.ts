import type { ISettingService } from "@spark/services";
import {
  type AppSettings,
  type ProviderFamilyConnectionSelectionSettings,
  type ProviderFamilyDomain,
} from "@spark/shared";

export function resolveLogoutProviderFamilyDomain(params: {
  currentDomain: ProviderFamilyDomain | null | undefined;
}): ProviderFamilyDomain | null {
  void params;
  return null;
}

export async function setProviderFamilyDomain(
  settingService: Pick<ISettingService, "get" | "update">,
  domain: ProviderFamilyDomain,
): Promise<void> {
  const currentSettings = await settingService.get();
  await settingService.update(
    {
      providerFamilyDomain: domain,
      providerFamilyDomainUpdatedAt: Date.now(),
      providerFamilyDomainMigrated: true,
      // A WelcomeScreen OAuth login means the user chose the same family's Coding Plan/OAuth mode.
      // Writing only providerFamilyDomain would keep the apiKey mode written earlier by the API Key entry, leaving the user stuck on API Key even after a successful login.
      providerFamilyConnectionSelections: buildOAuthProviderFamilySelections(
        domain,
        currentSettings.providerFamilyConnectionSelections,
      ),
    },
    {
      // Reason: the login entry also writes the full mapping and must share the CAS admission with the Composer.
      providerFamilyDomain: currentSettings.providerFamilyDomain,
      providerFamilyConnectionSelections: currentSettings.providerFamilyConnectionSelections,
      providerFamilyDomainUpdatedAt: currentSettings.providerFamilyDomainUpdatedAt ?? 0,
    },
  );
}

export function buildOAuthProviderFamilySelections(
  domain: ProviderFamilyDomain,
  currentSelections: ProviderFamilyConnectionSelectionSettings | null | undefined,
): ProviderFamilyConnectionSelectionSettings {
  return {
    ...currentSelections,
    [domain]: { kind: "individual-coding-plan" },
  };
}

export async function clearProviderFamilyDomain(
  settingService: Pick<ISettingService, "update">,
): Promise<void> {
  await settingService.update({
    // Reason for the cleanup: an undefined passed through RPC to providerFamilyDomain is easily swallowed.
    // settingService normalizes an empty string into undefined, so after logout/unbind the old domain is no longer filtered to.
    providerFamilyDomain: "" as AppSettings["providerFamilyDomain"],
    providerFamilyDomainUpdatedAt: Date.now(),
    providerFamilyDomainMigrated: true,
  });
}
