import type { ServiceAuthorityMode } from "@spark/shared";

export type SparkAgentPresentationSurface = "desktop";

export interface SparkAgentPresentationHostFacts {
  runtimeSurface?: "desktop_local_host" | "remote_workspace_host";
  serviceAuthorityMode?: ServiceAuthorityMode;
  /** Main has completed the server-side single-feature gray-release ruling; when not provided, keep the historical Host assembly semantics. */
  desktopContextPromptEnabled?: boolean;
}

export function resolveSparkAgentPresentationSurface(
  facts: SparkAgentPresentationHostFacts,
): SparkAgentPresentationSurface | undefined {
  // Desktop presentation capability must be derived from the trusted assembly facts the Host already has, and each caller must not repeat an independent switch.
  // A plain HTTP/manual app-server lacks these two facts and stays terminal, to avoid spreading the Desktop prompt outward.
  const isDesktopHost =
    facts.runtimeSurface === "desktop_local_host" ||
    facts.serviceAuthorityMode === "desktop-attached-remote";
  if (!isDesktopHost || facts.desktopContextPromptEnabled === false) {
    return undefined;
  }
  return "desktop";
}
