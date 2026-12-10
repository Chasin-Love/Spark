/**
 * Reason for the hand-written declaration: `desktop-product-identity.mjs` is an ESM module shared by build scripts and the main process,
 * the repo does not enable allowJs, and without this file TS would treat the whole module as implicit any, so call sites in main lose type checking.
 * Reason for the merge conflict: this file once stayed on the old interface (identity carrying artifactSuffix, with only a single-axis
 * resolveWindowsAppUserModelId), while the implementation has split "product identity flavor" and "backend environment artifactSuffix" into two axes,
 * so main/index.ts importing resolveWindowsAppUserModelIdForFlavor reported TS2724.
 * When changing the .mjs exports, this file must be updated in sync.
 */
export type DesktopProductFlavor = "production" | "preview";

export interface DesktopProductIdentity {
  readonly flavor: DesktopProductFlavor;
  readonly appId: string;
  readonly productName: string;
  readonly linuxExecutableName: string;
  readonly linuxPackageName: string;
  readonly cuaHelperInstallVariant: "preview" | null;
}

export const SPARK_PREVIEW_IDENTITY_ENV: "SPARK_PREVIEW_IDENTITY";

export function isPreviewIdentityRequested(env?: Record<string, string | undefined>): boolean;
export function resolveDesktopProductFlavor(
  env?: Record<string, string | undefined>,
): DesktopProductFlavor;
export function resolveDesktopProductIdentity(
  env?: Record<string, string | undefined>,
): DesktopProductIdentity;
export function resolveDesktopArtifactSuffix(env?: Record<string, string | undefined>): string;
export function resolveWindowsAppUserModelIdForFlavor(
  flavor: DesktopProductFlavor,
  runtime?: { isPackaged: boolean },
): string;
export function resolveWindowsAppUserModelId(
  env?: Record<string, string | undefined>,
  runtime?: { isPackaged: boolean },
): string;
export const desktopProductIdentities: Readonly<{
  production: DesktopProductIdentity;
  preview: DesktopProductIdentity;
}>;
