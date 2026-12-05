import { isNonRetryableWorkspacePrepareError, type SparkProvider } from "@spark/shared";

export function shouldAutoRetryWorkspacePrepare(errorMessage: string) {
  // Bugfix: the remote Spark Agent in Docker often fails due to resource mismatch, missing optional dependencies, or the process exiting right at startup.
  // These errors previously did not hit the "no automatic retry" list, so draft-state warm-up kept returning to loading, and to the user it looked stuck forever.
  // Here "exit before initialization / timeout / missing dependency" are uniformly treated as deterministic failures, automatic retry stops, and the UI settles to failed as soon as possible.
  // Bugfix: when the provider is not logged in, prepareWorkspace triggers OAuth; if the user does not finish logging in,
  // the earlier automatic retry kept re-launching the same flow, causing "login popping up repeatedly / loading forever".
  // Here missing auth / login timeout are also treated as not automatically retryable, handing it to the user to retry manually and trigger the next login.
  // Bugfix: the non-retryable error patterns affect both the UI automatic retry and the service MCP-fallback.
  // The central definition in shared is reused here, to avoid each side maintaining its own string list and falling out of sync again.
  return !isNonRetryableWorkspacePrepareError(errorMessage);
}

export function shouldRestartWorkspaceProcessBeforePrepareRetry(_params: {
  provider: SparkProvider;
  errorMessage: string;
}): boolean {
  // Only the glm provider remains: the restart-retry strategy for third-party CLI crash text is no longer needed.
  return false;
}
