import { useCallback, useEffect, useRef, useState } from "react";
import type { SparkModelTrajectory } from "@spark/services";
import { logger } from "@/logger.js";
import { useSparkTaskService } from "@/hooks/useSparkTaskService.js";

export interface ModelTrajectoryState {
  loading: boolean;
  data: SparkModelTrajectory | null;
  error: string | null;
}

const INITIAL_STATE: ModelTrajectoryState = {
  loading: false,
  data: null,
  error: null,
};

function getErrorMessage(error: unknown): string {
  if (error instanceof Error) {
    return error.message || error.name || String(error);
  }
  return String(error);
}

/**
 * Reads the model call trajectory (model-io) of a task/session.
 *
 * Path resolution and file reading are both closed out in sparkTaskService.getModelTrajectory (host side);
 * desktop reads the local machine and mobile remote control reads the remote host, and the UI only consumes structured results.
 */
export function useModelTrajectory(
  workspacePath: string,
  taskId: string | null,
  workspaceIdentity?: string,
): ModelTrajectoryState & { refresh: () => void } {
  const sparkTaskService = useSparkTaskService(workspacePath, undefined, workspaceIdentity);
  const [state, setState] = useState<ModelTrajectoryState>(INITIAL_STATE);
  const [reloadToken, setReloadToken] = useState(0);
  const requestVersionRef = useRef(0);

  const refresh = useCallback(() => {
    setReloadToken((token) => token + 1);
  }, []);

  useEffect(() => {
    let disposed = false;

    if (!taskId) {
      requestVersionRef.current += 1;
      setState(INITIAL_STATE);
      return () => {
        disposed = true;
      };
    }

    const requestVersion = requestVersionRef.current + 1;
    requestVersionRef.current = requestVersion;
    setState({ loading: true, data: null, error: null });

    void sparkTaskService
      .getModelTrajectory({ taskId })
      .then((data) => {
        if (disposed || requestVersionRef.current !== requestVersion) {
          return;
        }
        setState({ loading: false, data, error: null });
      })
      .catch((error: unknown) => {
        if (disposed || requestVersionRef.current !== requestVersion) {
          return;
        }
        const message = getErrorMessage(error);
        logger.warn("[useModelTrajectory] Failed to read the model call trajectory", {
          workspacePath,
          taskId,
          workspaceIdentity,
          error: message,
        });
        setState({ loading: false, data: null, error: message });
      });

    return () => {
      disposed = true;
    };
  }, [sparkTaskService, taskId, workspaceIdentity, workspacePath, reloadToken]);

  return { ...state, refresh };
}
