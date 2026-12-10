/**
 * Build-time switch: when true the installer uses the Preview identity, while the backend environment is still decided separately by `SPARK_ENV`.
 * Typical use is `SPARK_ENV=production SPARK_PREVIEW_IDENTITY=1`, giving a `Spark Preview`
 * that connects to the production backend and can be installed side by side with the official version.
 */
export const SPARK_PREVIEW_IDENTITY_ENV = "SPARK_PREVIEW_IDENTITY";

const PRODUCTION_IDENTITY = Object.freeze({
  flavor: "production",
  appId: "dev.spark.app",
  productName: "Spark",
  linuxExecutableName: "spark",
  linuxPackageName: "spark",
  cuaHelperInstallVariant: null,
});

const PREVIEW_IDENTITY = Object.freeze({
  flavor: "preview",
  appId: "dev.spark.app.preview",
  productName: "Spark Preview",
  linuxExecutableName: "spark-preview",
  linuxPackageName: "spark-preview",
  cuaHelperInstallVariant: "preview",
});

export const desktopProductIdentities = Object.freeze({
  production: PRODUCTION_IDENTITY,
  preview: PREVIEW_IDENTITY,
});

function normalizeDesktopSparkEnv(env) {
  return env.SPARK_ENV?.trim().toLowerCase() === "production" ? "production" : "test";
}

/**
 * The switch has only one enabling spelling, `1` (`0` / empty = off), keeping the same semantics as the CI workflow rules and the release gate's
 * exact comparison `$SPARK_PREVIEW_IDENTITY == "1"`. Other spellings fail directly at build time,
 * to avoid something like `true` missing the match in the YAML routing layer but being treated as on at the script layer, putting a Preview package into the production acceptance directory.
 */
export function isPreviewIdentityRequested(env = process.env) {
  const value = env[SPARK_PREVIEW_IDENTITY_ENV]?.trim() ?? "";
  if (value === "1") {
    return true;
  }
  if (value === "" || value === "0") {
    return false;
  }
  throw new Error(
    `invalid ${SPARK_PREVIEW_IDENTITY_ENV}=${env[SPARK_PREVIEW_IDENTITY_ENV]}; expected 1 or 0`,
  );
}

/**
 * Product identity (flavor) and backend environment (`SPARK_ENV`) are two axes:
 * - `SPARK_ENV=test` is always Preview; the test backend must not overwrite a user's official install under the official `Spark` identity;
 * - `SPARK_ENV=production` is the official identity by default, and uses the Preview identity when `SPARK_PREVIEW_IDENTITY=1` is explicit.
 * An unknown `SPARK_ENV` continues to be treated as test, consistent with the fail-safe default of normalizeSparkEnv in the shared layer.
 */
export function resolveDesktopProductFlavor(env = process.env) {
  // Spark private copy (v145): the installed app is always plain "Spark" (production identity),
  // whatever SPARK_ENV is. The backend environment is decided separately; vendor hosts stay gated off.
  void isPreviewIdentityRequested;
  return "production";
}

export function resolveDesktopProductIdentity(env = process.env) {
  return desktopProductIdentities[resolveDesktopProductFlavor(env)];
}

/**
 * The artifact filename suffix marks the backend environment, not the identity: `_TEST` appears only on installers for the test backend.
 * A Preview package on the production backend is told apart from the official package by productName (`Spark Preview-<version>-...`).
 */
export function resolveDesktopArtifactSuffix(env = process.env) {
  return normalizeDesktopSparkEnv(env) === "test" ? "_TEST" : "";
}

/**
 * Returns the AppUserModelId used by the Windows Shell.
 *
 * The packaged state must reuse the appId of electron-builder, otherwise the AUMID in shortcuts, the Start menu index
 * and the running Electron process would be seen by Windows as three different apps. The dev state keeps the old identity,
 * to keep local debug shortcuts and official/Preview installers from contaminating each other.
 */
export function resolveWindowsAppUserModelIdForFlavor(flavor, runtime = { isPackaged: true }) {
  if (runtime.isPackaged === false) {
    // N7: a new id so a taskbar icon Windows cached for the older dev id cannot be reused.
    return "dev.spark.app.development.n7";
  }
  return desktopProductIdentities[flavor === "preview" ? "preview" : "production"].appId;
}

export function resolveWindowsAppUserModelId(env = process.env, runtime = { isPackaged: true }) {
  return resolveWindowsAppUserModelIdForFlavor(resolveDesktopProductFlavor(env), runtime);
}
