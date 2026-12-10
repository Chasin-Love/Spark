import type { SparkSessionStateSnapshot } from "@spark/shared";
import type {
  SparkSessionWorkspaceTarget,
  SparkTaskTarget,
} from "#src/spark-session/sparkSession.js";

function getWorkspaceKey(target: SparkSessionWorkspaceTarget): string {
  return target.workspaceIdentity?.trim() || target.workspacePath;
}

function getSessionScopedKey(target: SparkTaskTarget): string {
  return `${getWorkspaceKey(target)}\0${target.sessionId}`;
}

export function createSparkDeferredDraftRegistry() {
  const sessionKeys = new Set<string>();

  return {
    remember(params: SparkSessionWorkspaceTarget, snapshot: SparkSessionStateSnapshot): void {
      sessionKeys.add(
        getSessionScopedKey({
          workspacePath: snapshot.session.workspace.workspacePath,
          workspaceIdentity:
            snapshot.session.workspace.workspaceIdentity ?? params.workspaceIdentity,
          sessionId: snapshot.session.sessionId,
        }),
      );
    },

    has(target: SparkTaskTarget): boolean {
      return sessionKeys.has(getSessionScopedKey(target));
    },

    forget(target: SparkTaskTarget): void {
      sessionKeys.delete(getSessionScopedKey(target));
    },
  };
}
