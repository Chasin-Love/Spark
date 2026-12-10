import type { ForgeSessionStateSnapshot } from "@spark/shared";
import type {
  ForgeSessionWorkspaceTarget,
  ForgeTaskTarget,
} from "#src/forge-session/forgeSession.js";

function getWorkspaceKey(target: ForgeSessionWorkspaceTarget): string {
  return target.workspaceIdentity?.trim() || target.workspacePath;
}

function getSessionScopedKey(target: ForgeTaskTarget): string {
  return `${getWorkspaceKey(target)}\0${target.sessionId}`;
}

export function createForgeDeferredDraftRegistry() {
  const sessionKeys = new Set<string>();

  return {
    remember(params: ForgeSessionWorkspaceTarget, snapshot: ForgeSessionStateSnapshot): void {
      sessionKeys.add(
        getSessionScopedKey({
          workspacePath: snapshot.session.workspace.workspacePath,
          workspaceIdentity:
            snapshot.session.workspace.workspaceIdentity ?? params.workspaceIdentity,
          sessionId: snapshot.session.sessionId,
        }),
      );
    },

    has(target: ForgeTaskTarget): boolean {
      return sessionKeys.has(getSessionScopedKey(target));
    },

    forget(target: ForgeTaskTarget): void {
      sessionKeys.delete(getSessionScopedKey(target));
    },
  };
}
