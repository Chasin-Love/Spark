import { useCallback, useEffect, useRef, useState } from "react";
import type { Hook } from "@spark/shared";
import type { IHooksService } from "@spark/services";
import { toast } from "@/components/ui/toast.js";
import { useServices } from "@/hooks/useServices.js";
import { useSparkIntl } from "@/i18n/IntlProvider.js";
import { logger } from "@/logger.js";
import { useHooksStore } from "@/store/hooksStore.js";
import {
  findWorkspaceHookCommandBinding,
  findWorkspaceHookReviewBinding,
  useWorkspaceHookReviewStore,
} from "@/store/workspaceHookReviewStore.js";
import { trustWorkspaceHookWithReview } from "./workspaceHookReviewCommands.js";
import {
  didWorkspaceHookReviewSettle,
  resolveWorkspaceHookReasonCodeMessageId,
  shouldSilenceStaleRejection,
} from "./workspaceHookTrustState.js";

export function useWorkspaceHookInlineTrust(input: {
  workspacePath?: string | null;
  workspaceIdentity?: string;
  authorityKey?: string;
  hooksService?: IHooksService;
  rpcReady?: boolean;
  /**
   * The load target of the list, defaulting to workspacePath/workspaceIdentity. When a managed worktree is reviewed the discovery path is the
   * worktree and the identity is the project key (D23): review/command binding still match by project, while refresh and session-less
   * authorization must discover by worktree, otherwise the digest of the source repository would be written (ZP-20261110-06).
   */
  hooksTarget?: { workspacePath: string; workspaceIdentity?: string };
}) {
  const { intl } = useSparkIntl();
  const contextServices = useServices();
  const loadWorkspacePath = input.hooksTarget?.workspacePath ?? input.workspacePath;
  const loadWorkspaceIdentity = input.hooksTarget
    ? input.hooksTarget.workspaceIdentity
    : input.workspaceIdentity;
  // The PluginScopeMenu of Settings can select a (remote) workspace that is not the currently active one.
  // If the list refresh after trust and the settings pre-trust fallback went through the context services of useServices() (pointing at the host of the active
  // tab), the RPC would hit the wrong host; during remote-waiting the fallback would even send an out-of-bounds RPC to the
  // disconnected proxy. Therefore hooksService must be passed in by the caller as the service resolved by the target workspace, and
  // when rpcReady=false the fallback and refresh are disabled - the trust chain would rather be unavailable than hit the wrong host.
  const hooksService =
    input.rpcReady === false
      ? undefined
      : (input.hooksService ??
        (input.rpcReady === true ? contextServices.hooksService : undefined));
  const canUseHooksService = hooksService !== undefined;
  const refreshHooks = useHooksStore((state) => state.refresh);
  const [trustingHookId, setTrustingHookId] = useState<string | null>(null);
  const activeReview = useWorkspaceHookReviewStore((state) =>
    findWorkspaceHookReviewBinding(state.bindings, input.workspacePath, input.workspaceIdentity),
  );
  const activeReviewInteractionId = activeReview?.request.interactionId;
  const hasWorkspaceGrantAuthority =
    canUseHooksService && Boolean(hooksService!.grantWorkspaceHookTrust);
  const trustActionAvailable = useWorkspaceHookReviewStore(
    (state) =>
      hasWorkspaceGrantAuthority ||
      Boolean(
        findWorkspaceHookReviewBinding(
          state.bindings,
          input.workspacePath,
          input.workspaceIdentity,
        ) ??
        findWorkspaceHookCommandBinding(
          state.commandBindings,
          input.workspacePath,
          input.workspaceIdentity,
        ),
      ),
  );

  // After the review binding ends, refresh the list, so that Trust already persisted does not leave the inline button on an old snapshot.
  const previousReviewInteractionId = useRef(activeReviewInteractionId);
  useEffect(() => {
    const settled = didWorkspaceHookReviewSettle({
      previousInteractionId: previousReviewInteractionId.current,
      currentInteractionId: activeReviewInteractionId,
    });
    previousReviewInteractionId.current = activeReviewInteractionId;
    if (!settled || !loadWorkspacePath || !canUseHooksService) return;
    // The triple and the service are captured at the same moment, to prevent a scope switch during the refresh wait from polluting the new workspace.
    const service = hooksService!;
    const target = {
      workspacePath: loadWorkspacePath,
      workspaceIdentity: loadWorkspaceIdentity,
      authorityKey: input.authorityKey,
    };
    void refreshHooks(service, target);
  }, [
    activeReviewInteractionId,
    canUseHooksService,
    hooksService,
    input.authorityKey,
    loadWorkspaceIdentity,
    loadWorkspacePath,
    refreshHooks,
  ]);

  const trustHook = useCallback(
    async (hook: Hook) => {
      if (!canUseHooksService) return;
      const service = hooksService!;
      setTrustingHookId(hook.id);
      try {
        const result = await trustWorkspaceHookWithReview({
          hook,
          workspacePath: input.workspacePath,
          workspaceIdentity: input.workspaceIdentity,
          grantWorkspacePath: loadWorkspacePath,
          ...(service.grantWorkspaceHookTrust
            ? {
                grantWithoutSession: (target) => service.grantWorkspaceHookTrust!(target),
              }
            : {}),
        });
        if (!result.accepted) {
          const currentBinding = findWorkspaceHookReviewBinding(
            useWorkspaceHookReviewStore.getState().bindings,
            input.workspacePath,
            input.workspaceIdentity,
          );
          const hasLivePendingBinding = Boolean(currentBinding);
          if (
            !shouldSilenceStaleRejection({
              reasonCode: result.reasonCode,
              hasLivePendingBinding,
            })
          ) {
            toast(
              intl.formatMessage({
                id: resolveWorkspaceHookReasonCodeMessageId(result.reasonCode),
              }),
            );
          }
          return;
        }
        // After success, refresh atomically by the target at initiation time; if the scope has switched during the wait, the store guard discards it.
        await refreshHooks(service, {
          workspacePath: loadWorkspacePath,
          workspaceIdentity: loadWorkspaceIdentity,
          authorityKey: input.authorityKey,
        });
      } catch (cause) {
        logger.error("[workspace-hook-trust] Inline trust command failed", { cause });
        toast(cause instanceof Error ? cause.message : String(cause));
      } finally {
        setTrustingHookId(null);
      }
    },
    [
      canUseHooksService,
      hooksService,
      input.authorityKey,
      input.workspaceIdentity,
      input.workspacePath,
      intl,
      loadWorkspaceIdentity,
      loadWorkspacePath,
      refreshHooks,
    ],
  );

  return {
    activeReviewInteractionId,
    trustActionAvailable,
    trustingHookId,
    trustHook,
  };
}
