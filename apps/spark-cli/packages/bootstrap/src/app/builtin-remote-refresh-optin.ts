/**
 * The standalone CLI used to ask the vendor's server for a newer built-in
 * provider list on every start (and print a warning when that failed).
 * For a private custom-provider setup that is an unrequested vendor call, so
 * it is now OFF unless the user asks for it with SPARK_BUILTIN_REMOTE_REFRESH=1.
 * Off means: no network request, no warning. Never blocks anything either way.
 */
export function isBuiltinRemoteRefreshEnabled(
  env: Readonly<Record<string, string | undefined>>,
): boolean {
  const value = env.SPARK_BUILTIN_REMOTE_REFRESH?.trim().toLowerCase();
  return value === "1" || value === "true" || value === "yes" || value === "on";
}
