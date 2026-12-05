import type { Hook } from "@spark/shared";
import { CircleAlert } from "lucide-react";
import { useSparkIntl } from "@/i18n/IntlProvider.js";

/** Keep the same judgment as the inline Trust button of HooksList, so the risk hint does not form a second review state. */
export function requiresWorkspaceHookTrust(hook: Hook): boolean {
  return Boolean(hook.workspaceHook) && hook.workspaceHook?.trustState !== "trusted_persistent";
}

export function hasWorkspaceHooksRequiringReview(hooks: readonly Hook[]): boolean {
  return hooks.some(requiresWorkspaceHookTrust);
}

export function shouldShowWorkspaceHookTrustNotice({
  hooks,
  loadedWorkspaceKey,
  rpcReady,
  targetWorkspaceKey,
}: {
  hooks: readonly Hook[];
  loadedWorkspaceKey: string | null;
  rpcReady: boolean;
  targetWorkspaceKey: string | null;
}): boolean {
  // hooksStore is a singleton, and after switching workspace the connecting phase may still retain the hooks of the previous
  // workspace. Show the security hint only when the current target is ready and the snapshot key matches,
  // to avoid attributing A's risk to the B that is being connected.
  return (
    rpcReady &&
    targetWorkspaceKey !== null &&
    loadedWorkspaceKey === targetWorkspaceKey &&
    hasWorkspaceHooksRequiringReview(hooks)
  );
}

/**
 * Show only the risk description of the current scope; review, navigation and switch interaction are still handled by the existing components.
 * worktreeSourcePath: when the settings page discovers a declaration by a managed worktree, it explains that the trust record is shared with the source repository (D23).
 */
export function WorkspaceHookTrustNotice({
  hooks,
  worktreeSourcePath,
}: {
  hooks: readonly Hook[];
  worktreeSourcePath?: string;
}) {
  const { intl } = useSparkIntl();

  if (!hasWorkspaceHooksRequiringReview(hooks)) return null;

  return (
    <div
      role="note"
      data-testid="workspace-hook-trust-notice"
      className="flex w-full items-start gap-3 rounded-lg border border-warning/30 bg-warning/10 px-4 py-3 text-ui-base text-foreground"
    >
      <CircleAlert className="mt-0.5 size-4 shrink-0 text-warning" aria-hidden="true" />
      <div className="flex min-w-0 flex-col gap-1">
        <p>{intl.formatMessage({ id: "settings.hooks.review.notice" })}</p>
        {worktreeSourcePath ? (
          <p
            data-testid="workspace-hook-worktree-notice"
            className="break-words text-ui-sm text-foreground-subtle"
          >
            {intl.formatMessage(
              { id: "settings.hooks.review.worktreeNotice" },
              { path: worktreeSourcePath },
            )}
          </p>
        ) : null}
      </div>
    </div>
  );
}
