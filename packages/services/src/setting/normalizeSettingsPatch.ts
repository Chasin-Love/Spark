import type { AppSettings } from "@spark/shared";

export function normalizeSettingsPatch(patch: Partial<AppSettings>): Partial<AppSettings> {
  const normalizedPatch = { ...patch };

  if (
    "locale" in normalizedPatch &&
    !("localePreference" in normalizedPatch) &&
    typeof normalizedPatch.locale === "string"
  ) {
    // locale now means only the resolved actual language, while localePreference means the user preference.
    // For legacy callers that only write locale, treat it as the user explicitly choosing a fixed language, so the next startup does not fall back to system.
    normalizedPatch.localePreference = normalizedPatch.locale;
  }

  if (
    "terminalFontFamily" in normalizedPatch &&
    typeof normalizedPatch.terminalFontFamily === "string"
  ) {
    // The terminal font override must support clearing back to the system profile's auto-detection.
    // RPC transport swallows undefined, so an empty string is normalized to undefined here, preventing the old font from lingering.
    const trimmedTerminalFontFamily = normalizedPatch.terminalFontFamily.trim();
    normalizedPatch.terminalFontFamily =
      trimmedTerminalFontFamily.length > 0 ? trimmedTerminalFontFamily : undefined;
  }

  if ("integratedTerminalShell" in normalizedPatch) {
    const selection = normalizedPatch.integratedTerminalShell;
    if (selection?.mode === "auto") {
      // The settings page's "auto select" means removing the user override, letting the Bash execution layer keep using the current platform's auto-detection.
      normalizedPatch.integratedTerminalShell = undefined;
    } else if (selection?.mode === "shell") {
      normalizedPatch.integratedTerminalShell = {
        ...selection,
        id: selection.id.trim(),
        label: selection.label.trim(),
        path: selection.path.trim(),
      };
    }
  }

  if ("httpProxy" in normalizedPatch && typeof normalizedPatch.httpProxy === "string") {
    // Clearing the proxy now means an explicit direct connection, no longer falling back to the user's shell environment variables.
    // RPC swallows undefined, so an empty string is normalized to undefined here, preventing the old proxy from staying in setting.json.
    const trimmedHttpProxy = normalizedPatch.httpProxy.trim();
    normalizedPatch.httpProxy = trimmedHttpProxy.length > 0 ? trimmedHttpProxy : undefined;
  }

  if (
    "httpProxyNoProxy" in normalizedPatch &&
    typeof normalizedPatch.httpProxyNoProxy === "string"
  ) {
    // No Proxy is part of the proxy policy; when clearing, the old value must be deleted,
    // otherwise on the next startup the agent/renderer would still bypass the explicit proxy.
    const trimmedHttpProxyNoProxy = normalizedPatch.httpProxyNoProxy.trim();
    normalizedPatch.httpProxyNoProxy =
      trimmedHttpProxyNoProxy.length > 0 ? trimmedHttpProxyNoProxy : undefined;
  }

  if (
    "httpProxyCaCertPath" in normalizedPatch &&
    typeof normalizedPatch.httpProxyCaCertPath === "string"
  ) {
    // The custom CA must come from the explicit path in the settings page; when the input is cleared the old value must be deleted,
    // otherwise after restart the agent would keep injecting NODE_EXTRA_CA_CERTS.
    const trimmedHttpProxyCaCertPath = normalizedPatch.httpProxyCaCertPath.trim();
    normalizedPatch.httpProxyCaCertPath =
      trimmedHttpProxyCaCertPath.length > 0 ? trimmedHttpProxyCaCertPath : undefined;
  }

  if (
    "zcodeEndpointOrigin" in normalizedPatch &&
    typeof normalizedPatch.zcodeEndpointOrigin === "string"
  ) {
    // Non-production endpoint overrides must support clearing via Reset; when RPC/JSON is unreliable with undefined, an empty string also returns to the default production domain.
    const trimmedSparkEndpointOrigin = normalizedPatch.zcodeEndpointOrigin.trim();
    normalizedPatch.zcodeEndpointOrigin =
      trimmedSparkEndpointOrigin.length > 0 ? trimmedSparkEndpointOrigin : undefined;
  }

  if (
    "providerFamilyDomain" in normalizedPatch &&
    typeof normalizedPatch.providerFamilyDomain === "string"
  ) {
    // The runtime domain must be cleared when exiting/unbinding the current provider family.
    // RPC transport swallows undefined, so an empty string is normalized to undefined here, preventing the old choice from still affecting registry filtering.
    const trimmedProviderFamilyDomain = normalizedPatch.providerFamilyDomain.trim();
    normalizedPatch.providerFamilyDomain =
      trimmedProviderFamilyDomain.length > 0 ? normalizedPatch.providerFamilyDomain : undefined;
  }

  if (
    "dynamicWorkflowMode" in normalizedPatch &&
    (normalizedPatch.dynamicWorkflowMode as string | undefined) === ""
  ) {
    // docs/dynamic-workflow/launch.md "The user's choice": choosing back the server-provided mode equals deleting the choice,
    // so installs can keep following the server flip. RPC swallows undefined, so the empty-string sentinel is normalized to deletion here.
    normalizedPatch.dynamicWorkflowMode = undefined;
  }

  return normalizedPatch;
}
